"""q1_quant: technical-analysis candidates, a walk-forward probability model on top.

Layer 1 - technical analysis (proposes trades)
----------------------------------------------
At the close of each 1h bar from 10:30 to 13:30 (entries 11:30 .. 14:30) the
TA layer proposes a trade in the direction of an *impulse bar*: a bar whose
open->close move is at least `cand_z` implied hourly standard deviations
(prior-day VXN scaled to one bar). It attaches the context a chart trader
would read: the move's size, distance from VWAP in the trade's direction,
whether price closed beyond the prior-day high/low (support / resistance
break), the day's move from the open, the session range vs. what the
options price in (volatility regime), the time of day, RSI, the daily trend
and the gap.

Layer 2 - quant (decides)
-------------------------
Every historical candidate is *meta-labelled* by simulating the exact trade
the bot would make (strike choice, ask in / bid out, $0.68 fees per side,
the stop, the 15:30 flatten) with the engine's own OptionPricer, at
`label_iv_mult` x VXN (1.0 = the conservative, expensive-options world).
Label = 1 if the trade ended with a profit after costs.

For each calendar month M the model is refit on candidates dated strictly
before the first day of M, then scores M's candidates:

* P(win): Bayesian logistic regression (MAP, Gaussian prior on each
  coefficient). The prior is the TA thesis - bigger afternoon impulses that
  break away from VWAP are more likely to continue - and it is what decides
  in the first months, when there is no intraday history yet (1h data start
  2024-01-04). Each month adds data and the likelihood takes over.
* EV: P x (average winning return) - (1 - P) x (average losing return),
  both averages measured on the same history and shrunk toward a prior.
* A candidate trades only if P >= `p_min` and EV >= `ev_min`.
* Sizing: one static fraction of equity per trade (the engine sizes by a
  fixed `risk_fraction`), set near half-Kelly for the typical approved trade.

Exit: hold to the engine's flatten (15:30 bar open), a structural stop on
QQQ at the impulse bar's open (the impulse fully retraced = thesis dead) and
an optional option stop / trail. Contract: 2-3 strikes in the money (less
time value per unit of delta, so the over-priced implied volatility costs
less).

No look-ahead: every feature of row i is known at bar i's close (prior-day
data are shifted by build_features, intraday values are running values); a
label is only used for training once its trade has closed, and only in
months that start after it; the engine fills at the next bar's open.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import ExecutionConfig
from ..sizing import round_price
from .base import ExitRules, Strategy

DEFAULTS = dict(
    # --- TA candidate layer -------------------------------------------
    # Training candidates (meta-labelled history): every impulse bar with
    # |open->close| >= cand_z implied bar s.d. The model learns from all of them.
    cand_z=0.75,
    # Tradeable TA setups (subset): impulse >= setup_z (morning/midday bars)
    # or >= setup_z_late (bars closing 13:30 or later). None = cand_z.
    setup_z=None,
    setup_z_late=None,
    setup_close_min_lo=None,  # earliest bar close for a tradeable setup (None = close_min_lo)
    # bar CLOSE times (minutes after 09:30) whose impulse may be traded
    close_min_lo=60,  # 10:30
    close_min_hi=300,  # 14:30
    late_close_min=240,  # bars closing at/after 13:30 count as "afternoon"
    max_entries_per_day=2,
    rv_bars=35,  # ~5 sessions of 1h bars
    # --- trade / label definition -----------------------------------------
    otm_strikes=(-3, -2),  # 2-3 strikes in the money
    tp_pct=None,
    sl_pct=None,
    trail=None,  # (activate_pct, giveback_pct)
    impulse_stop=True,  # u_stop at the impulse bar's open
    exit_on_opposite=False,  # labels assume the trade is held to the flatten
    label_iv_mult=1.0,
    # --- quant layer --------------------------------------------------------
    p_min=0.50,
    ev_min=0.05,
    # Gaussian prior (mean, sd) per coefficient of the logistic model
    prior=(
        ("const", -0.45, 1.0),
        ("imp", 0.80, 0.5),  # clip(|z|, 0, 3) - 1
        ("vwap", 0.30, 0.5),  # clip(dir * vwap distance, -3, 4) / 2
        ("late", 0.60, 0.5),  # impulse bar closes 13:30 or later
        ("brk", 0.00, 0.5),  # closed beyond prior-day high (calls) / low (puts)
        ("vol", 0.00, 0.5),  # clip(session range / implied, 0, 4) - 1.2
    ),
    # win / loss size priors (returns on premium) and their weight in trades
    win_prior=0.80,
    loss_prior=0.50,
    size_prior_n=10.0,
    min_train=0,  # trade on the prior alone until this many labelled candidates
    trade_until=None,  # e.g. "2025-09-01": emit no signals (and fit nothing) from this date on
    # --- sizing --------------------------------------------------------------
    risk_fraction=0.35,
    # --- money management ----------------------------------------------------
    # Stop opening trades for the rest of the calendar month once the month's
    # realised P&L (re-simulated from the labelled trades with this sizing,
    # from `month_start_equity`) is >= lock_month_gain x month-start equity.
    # None disables it.
    lock_month_gain=None,
    month_start_equity=1500.0,
)

FEATS = ["imp", "vwap", "late", "brk", "vol"]


def _sigmoid(x):
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30, 30)))


def fit_map_logit(X: np.ndarray, y: np.ndarray, mu: np.ndarray, sd: np.ndarray, iters: int = 50) -> np.ndarray:
    """MAP logistic regression with independent Gaussian priors N(mu, sd^2).

    X includes the constant column. Newton-Raphson on the log posterior.
    """
    b = mu.copy()
    prec = 1.0 / (sd * sd)
    for _ in range(iters):
        p = _sigmoid(X @ b) if len(y) else np.zeros(0)
        g = (X.T @ (y - p) if len(y) else 0.0) - prec * (b - mu)
        W = p * (1 - p) if len(y) else np.zeros(0)
        H = -((X.T * W) @ X if len(y) else 0.0) - np.diag(prec)
        step = np.linalg.solve(H, g)
        b = b - step
        if np.max(np.abs(step)) < 1e-8:
            break
    return b


class _Pricer:
    """Vectorless copy of bot.backtest.OptionPricer (imported lazily there)."""

    def __init__(self, exe: ExecutionConfig):
        from ..backtest import OptionPricer  # lazy: backtest imports strategies

        self.p = OptionPricer(exe)

    def ask(self, *a):
        return self.p.ask(*a)

    def bid(self, *a):
        return self.p.bid(*a)


class Q1Quant(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        tr = p["trail"]
        exits = ExitRules(
            tp_pct=p["tp_pct"],
            sl_pct=p["sl_pct"],
            max_hold_min=None,
            use_underlying_levels=bool(p["impulse_stop"]),
            exit_on_opposite=bool(p["exit_on_opposite"]),
            trail_activate_pct=tr[0] if tr else None,
            trail_giveback_pct=tr[1] if tr else None,
            ratchet_step_usd=None,
        )
        super().__init__(name="q1_quant", params=p, exits=exits, tier_order=("fraction",))
        self.prefer_otm_strikes = tuple(p["otm_strikes"]) if p["otm_strikes"] else None
        self.prefer_premium = None
        self.prefer_strict = False
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": p["risk_fraction"],
            "max_capital_pct": max(p["risk_fraction"], 0.01),
            "fraction_min_premium": 0.30,
            "fraction_max_premium": 12.0,
            "daily_max_loss_pct": 0.60,
        }
        self.last_table: pd.DataFrame | None = None  # candidates, labels, predictions (for reports)

    # ------------------------------------------------------------ features
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60)

    def _features(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        p = self.params
        o, c = f["open"].to_numpy(float), f["close"].to_numpy(float)
        iv = f["vix_prev"].to_numpy(float)
        sd_bar = iv * np.sqrt(interval / (390.0 * 252.0))
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.log(c / o) / sd_bar
        z = np.where(np.isfinite(z), z, 0.0)
        d = np.sign(z)
        close_min = f["min_from_open"].to_numpy() + interval
        nb = (f["bar_in_day"].to_numpy() + 1).astype(float)
        sd_sess = sd_bar * np.sqrt(nb)
        with np.errstate(divide="ignore", invalid="ignore"):
            vwap_dist = np.log(c / f["vwap"].to_numpy(float)) / sd_bar
            rng = np.log(f["sess_high"].to_numpy(float) / f["sess_low"].to_numpy(float)) / sd_sess
            day_open = f.groupby("date")["open"].transform("first").to_numpy(float)
            z_day = np.log(c / day_open) / sd_sess
        brk = np.where(d > 0, c > f["pdh"].to_numpy(float), np.where(d < 0, c < f["pdl"].to_numpy(float), False))
        X = pd.DataFrame(index=f.index)
        X["z"] = z
        X["dir"] = d.astype(int)
        X["close_min"] = close_min
        X["imp"] = np.clip(np.abs(z), 0, 3) - 1.0
        X["vwap"] = np.clip(np.nan_to_num(d * vwap_dist), -3, 4) / 2.0
        X["late"] = (close_min >= p["late_close_min"]).astype(float)
        X["brk"] = brk.astype(float)
        X["vol"] = np.clip(np.nan_to_num(rng, nan=1.2), 0, 4) - 1.2
        X["day"] = np.clip(np.nan_to_num(d * z_day), -4, 4)
        # impulse relative to QQQ's own recent realized bar volatility (previous
        # `rv_bars` bars, current bar excluded): how unusual the move is for
        # the current regime, not just vs. the options' implied volatility
        lr = np.log(f["close"] / f["close"].shift(1))
        rv = lr.rolling(p["rv_bars"], min_periods=max(5, p["rv_bars"] // 2)).std().shift(1).to_numpy(float)
        with np.errstate(divide="ignore", invalid="ignore"):
            zr = np.abs(np.log(c / o)) / rv
        X["imp_rv"] = np.clip(np.nan_to_num(zr, nan=1.5), 0, 4) - 1.5
        z_s = p["setup_z"] if p["setup_z"] is not None else p["cand_z"]
        z_sl = p["setup_z_late"] if p["setup_z_late"] is not None else z_s
        lo_s = p["setup_close_min_lo"] if p["setup_close_min_lo"] is not None else p["close_min_lo"]
        X["is_setup"] = (
            (np.abs(z) >= np.where(X["late"].to_numpy() > 0, z_sl, z_s))
            & (close_min >= lo_s)
            & (close_min <= p["close_min_hi"])
            & np.isfinite(iv)
        )
        X["is_cand"] = (
            (np.abs(z) >= p["cand_z"])
            & (close_min >= p["close_min_lo"])
            & (close_min <= p["close_min_hi"])
            & np.isfinite(iv)
        )
        return X

    # -------------------------------------------------------------- labels
    def _label(self, f: pd.DataFrame, X: pd.DataFrame, interval: int) -> pd.DataFrame:
        """Simulate each candidate exactly as bot.backtest would (one trade)."""
        p = self.params
        exe = ExecutionConfig()
        exe.iv_multiplier = p["label_iv_mult"]
        pr = _Pricer(exe)
        fee = exe.commission_per_contract + exe.fees_per_contract
        o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        iv = f["vix_prev"].to_numpy(float)
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        cmin_of = {dd: (780 if m < 900 else 960) for dd, m in last_bar.items()}
        n = len(f)
        last = np.r_[dates[1:] != dates[:-1], True]
        lo_k, hi_k = p["otm_strikes"] or (0, 1)
        tp, sl, tr = p["tp_pct"], p["sl_pct"], p["trail"]
        out = []
        cand = X["is_cand"].to_numpy().copy()
        if p["trade_until"]:
            # development mode: never simulate (or later fit on) rows from this date on
            cand &= np.asarray(f.index.tz_localize(None) < pd.Timestamp(p["trade_until"]))
        for i in np.flatnonzero(cand):
            dr = int(X["dir"].iat[i])
            e = i + 1
            res = (np.nan, np.nan)
            if e < n and dates[e] == dates[i] and not math.isnan(iv[e]):
                cmin = cmin_of[dates[e]]

                def flat(j):
                    return (mod[j] + interval) > (cmin - 15) or last[j]

                if not flat(e) and 585 <= mod[e] <= 915:
                    is_call = dr > 0
                    S0 = o[e]
                    K = None
                    for k in range(-6, 8):
                        KK = (math.floor(S0) + k) if is_call else (math.ceil(S0) - k)
                        otm = math.ceil(((KK - S0) if is_call else (S0 - KK)) - 1e-9)
                        if lo_k <= otm <= hi_k and (K is None or abs(KK - S0) < abs(K - S0)):
                            K = KK
                    ask = pr.ask(S0, K, max(cmin - mod[e], 0), iv[e], is_call)
                    cost = ask * 100 + fee
                    u_stp = o[i] if p["impulse_stop"] else np.nan
                    peak, j, px = 0.0, e, None
                    while px is None:
                        m_open = max(cmin - mod[j], 0)
                        m_mid = (m_open + max(cmin - mod[j] - interval, 0)) / 2
                        if j != e and flat(j):
                            px = pr.bid(o[j], K, m_open, iv[j], is_call)
                            break
                        fav, adv = (h[j], l[j]) if is_call else (l[j], h[j])
                        b_open = pr.bid(o[j], K, m_open, iv[j], is_call)
                        b_adv = pr.bid(adv, K, m_mid, iv[j], is_call)
                        stops = []
                        if sl is not None:
                            lvl = round_price(ask * (1 - sl))
                            if b_adv <= lvl:
                                stops.append(min(lvl, b_open) if j != e else lvl)
                        if tr is not None and peak >= ask * (1 + tr[0]):
                            lvl = round_price(peak * (1 - tr[1]))
                            if b_adv <= lvl:
                                stops.append(min(lvl, b_open))
                        if not math.isnan(u_stp) and ((is_call and adv <= u_stp) or (not is_call and adv >= u_stp)):
                            s_hit = min(u_stp, o[j]) if is_call else max(u_stp, o[j])
                            stops.append(pr.bid(s_hit, K, m_mid, iv[j], is_call))
                        if stops:
                            px = max(max(stops), 0.0)
                            break
                        b_fav = pr.bid(fav, K, m_mid, iv[j], is_call)
                        if tp is not None:
                            lvl = round_price(ask * (1 + tp))
                            if b_fav >= lvl:
                                px = max(lvl, b_open) if j != e else lvl
                                break
                        peak = max(peak, b_fav)
                        j += 1
                        if j >= n or dates[j] != dates[e]:
                            jj = j - 1
                            px = pr.bid(c[jj], K, max(cmin - mod[jj] - interval, 0), iv[jj], is_call)
                    pnl = px * 100 - fee - cost
                    res = (pnl, pnl / cost)
            out.append((i, res[0], res[1]))
        L = pd.DataFrame(out, columns=["row", "pnl", "ret"])
        return L

    # ------------------------------------------------------- money management
    def _month_lock(self, s: pd.Series, T: pd.DataFrame, f: pd.DataFrame) -> pd.Series:
        """Zero the month's later signals once its realised P&L reaches the lock.

        Uses only trades that have already been closed: each emitted signal's
        outcome is its label (the same simulation the engine runs), applied
        in time order; a later signal sees the P&L of earlier trades only.
        Approximation: contracts = floor(risk_fraction * equity / cost).
        """
        p = self.params
        s = s.copy()
        lab = T.set_index("row")
        rows = np.flatnonzero(s.to_numpy() != 0)
        months = pd.PeriodIndex(f.index.tz_localize(None), freq="M")
        eq0 = p["month_start_equity"]
        cur_m, eq, pnl_m = None, eq0, 0.0
        for r in rows:
            m = months[r]
            if m != cur_m:
                cur_m, eq, pnl_m = m, eq0, 0.0
            if pnl_m >= p["lock_month_gain"] * eq0 and pnl_m > 0:
                s.iat[r] = 0
                continue
            if r not in lab.index:
                continue
            cost, pnl = lab.at[r, "pnl"] / lab.at[r, "ret"], lab.at[r, "pnl"]
            n = math.floor(p["risk_fraction"] * eq / cost)
            k = n if n >= 1 else p["risk_fraction"] * eq / cost
            pnl_m += k * pnl
            eq += k * pnl
        return s

    # ------------------------------------------------------------- generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        interval = self._interval(f)
        X = self._features(f, interval)
        L = self._label(f, X, interval)
        rows = L["row"].to_numpy()
        T = X.iloc[rows].copy()
        T["row"] = rows
        T["pnl"] = L["pnl"].to_numpy()
        T["ret"] = L["ret"].to_numpy()
        T["win"] = (T["pnl"] > 0).astype(float)
        T["date"] = pd.DatetimeIndex(f.index[rows].date)
        T["month"] = T["date"].dt.to_period("M")
        T = T[np.isfinite(T["pnl"])]

        names = [n for n, _, _ in p["prior"]]
        mu = np.array([m for _, m, _ in p["prior"]], dtype=float)
        sd = np.array([s for _, _, s in p["prior"]], dtype=float)
        feats = names[1:]
        T["p_win"] = np.nan
        T["ev"] = np.nan
        T["n_train"] = 0
        stop = pd.Timestamp(p["trade_until"]) if p["trade_until"] else None
        for m in sorted(T["month"].unique()):
            m_start = m.start_time
            if stop is not None and m_start >= stop:
                continue
            tr = T[T["date"] < m_start]  # strictly before the month starts
            te_idx = T.index[T["month"] == m]
            Xtr = np.column_stack([np.ones(len(tr))] + [tr[k].to_numpy(float) for k in feats])
            ytr = tr["win"].to_numpy(float)
            if len(tr) < p["min_train"]:
                b = mu
            else:
                b = fit_map_logit(Xtr, ytr, mu, sd)
            Xte = np.column_stack([np.ones(len(te_idx))] + [T.loc[te_idx, k].to_numpy(float) for k in feats])
            pw = _sigmoid(Xte @ b)
            wins, losses = tr.loc[tr["win"] > 0, "ret"], tr.loc[tr["win"] <= 0, "ret"]
            k0 = p["size_prior_n"]
            W = (wins.sum() + k0 * p["win_prior"]) / (len(wins) + k0)
            Lm = (-losses.sum() + k0 * p["loss_prior"]) / (len(losses) + k0)
            T.loc[te_idx, "p_win"] = pw
            T.loc[te_idx, "ev"] = pw * W - (1 - pw) * Lm
            T.loc[te_idx, "n_train"] = len(tr)

        go = T["is_setup"].astype(bool) & (T["p_win"] >= p["p_min"]) & (T["ev"] >= p["ev_min"])
        sig = np.zeros(len(f), dtype=int)
        ustop = np.full(len(f), np.nan)
        sel = T[go]
        sig[sel["row"].to_numpy()] = sel["dir"].to_numpy().astype(int)
        if p["impulse_stop"]:
            ustop[sel["row"].to_numpy()] = f["open"].to_numpy(float)[sel["row"].to_numpy()]
        s = pd.Series(sig, index=f.index)
        nth = (s != 0).astype(int).groupby(f["date"]).cumsum()
        s = s.where(nth <= p["max_entries_per_day"], 0)
        if stop is not None:
            s[f.index.tz_localize(None) >= stop] = 0
        if p["lock_month_gain"] is not None:
            s = self._month_lock(s, T, f)
        T["traded"] = go
        self.last_table = T
        out = pd.DataFrame(index=f.index)
        out["signal"] = s.astype(int)
        out["u_target"] = np.nan
        out["u_stop"] = np.where(s.to_numpy() != 0, ustop, np.nan)
        return out
