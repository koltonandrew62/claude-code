"""q1_ta: technical-analysis setups, a walk-forward quant probability gate,
and a trade structure built so a correct direction becomes a win.

What the dev research found (2024-01..2025-08, 1h bars, engine pricing)
-----------------------------------------------------------------------
* The engine prices every 0DTE option at IV = prior-day VXN. After 10:30 ET
  QQQ's realized hourly moves are only ~0.5-0.6 of that (0.48 in the last two
  hours), so a long option bought at a random time loses money in either
  direction. Even with PERFECT direction, an at-the-money option held from
  10:30 to the 15:30 flatten returns only +18% on average at iv 1.0, and a
  coin-flip direction loses 35%.
* Trade structure matters as much as direction: the deepest in-the-money
  strike the engine offers (3 strikes ITM) carries the least over-priced
  time value, so it needs only a ~0.15 implied-s.d. move to break even. It
  has the highest probability of ending in profit (about 0.5 on the setups
  below vs 0.4 at the money) at a small cost in expected value. Holding to
  the flatten beats profit targets and stops (the edge is in the fat right
  tail; targets cut it, stops get hit by noise).
* Setups (dev, k = -3, hold to the flatten):
  - AFTERNOON IMPULSE: the 12:30 or 13:30 hourly bar (or the last two bars
    together) moves >= 1 implied s.d. of its own span -> the move tends to
    continue into the close ("market intraday momentum" / dealer gamma
    hedging: Gao-Han-Li-Zhou 2018, Baltussen-Da-Lammers-Martens 2021).
    +18% per trade at iv 1.0, +26% at iv 0.7, ~50% winners. Below 1 s.d.
    there is no continuation.
  - MORNING TREND DAY: by the 09:30 or 10:30 bar close the move from today's
    open is >= 1 s.d. (implied, scaled to the elapsed time) and price is on
    the trend side of VWAP, of the 9/21 EMAs and of yesterday's close.
    About break-even at iv 1.0 (-3%..+7% by year), +6%..+22% at iv 0.7,
    ~48% winners. It is the frequency provider (about 4 a month).
  Everything else tried on 1h bars (prior-day levels, pivots, opening range,
  RSI, VWAP z-scores, gaps, daily mean reversion, first-hour direction,
  high realized-vol days, gradient boosting on all of them) was at or below
  break-even at iv 1.0 out of sample.

Layers
------
1) TECHNICAL ANALYSIS proposes candidates at the close of each 1h bar
   (direction, timing), with context features: impulse / trend strength in
   implied s.d., trend alignment (today's open, VWAP, EMA9/21), new session
   extreme in the trade direction, realized-range regime so far today, and
   the option's break-even hurdle.
2) QUANT estimates, per candidate, the probability that the trade ENDS IN
   PROFIT and its expected ROI, walk-forward per calendar month M using only
   candidates dated before the first day of M:
   * each historical candidate is labeled by simulating the exact trade with
     the engine's OptionPricer (ask in at the next open, bid out at the
     15:30 flatten open, $0.68/contract/side, IV = `label_iv` x VXN);
   * `be_z`: Black-Scholes break-even hurdle -- the underlying move the chosen
     strike needs by the flatten to cover spread, fees and decay, in implied
     s.d. of the holding period (solved per candidate from the signal bar);
   * P(win): L2 logistic regression on (strength, strength >= 1 s.d.,
     setup type, be_z, alignment, new extreme, range regime), blended with a
     per-class TA prior worth `prior_n` observations (in the first months
     there is no intraday history, so the prior decides);
   * EV: mean ROI of past candidates of the same class (setup x strength),
     shrunk to the prior the same way;
   * trade only if P(win) >= p_min and EV >= ev_min.
3) MONEY MANAGEMENT (cash account, one position at a time):
   * fraction-of-equity sizing (`risk_fraction`, a fraction of Kelly);
   * an afternoon impulse against an open morning position flips it;
   * monthly profit lock: once this month's realized P&L is above
     `month_lock_pct`, no new trades until next month; monthly loss cap:
     below -`month_loss_cap`, no new trades until next month. The strategy
     tracks its own closed trades (priced like the engine at `label_iv`);
     live, use the account's real month-to-date P&L. The lock does not create
     edge: it trades expected value for a higher chance a month ends green.

No look-ahead: features at row i use bars <= i of the same day plus
prior-day values; labels need the rest of the day, so they are only used to
train LATER months, and the lock/cap only count trades already closed before
the bar being decided.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..backtest import CLOSE_MIN, EARLY_CLOSE_MIN, OptionPricer
from ..config import ExecutionConfig
from .base import ExitRules, Strategy

DEFAULTS = dict(
    # --- TA setups (bar_in_day of the SIGNAL bar on 1h data; the trade
    # enters at the next bar's open)
    imp_bars=(3, 4),  # 12:30, 13:30 -> entries 13:30, 14:30
    imp_windows=(1, 2),  # impulse windows, in bars
    imp_cand=0.75,  # candidate threshold, implied s.d.
    imp_big=1.0,  # TA prior: impulses >= 1 s.d. continue
    trend_bars=(0, 1),  # 09:30, 10:30 -> entries 10:30, 11:30
    trend_cand=0.75,
    trend_big=1.0,
    strike_k=-3,  # strikes out of the money (-3 = deepest ITM in the engine)
    label_iv=1.0,  # IV multiplier for labels (gauntlet default, conservative)
    flatten_min=15 * 60 + 45,
    # --- quant gate
    p_min=0.40,
    ev_min=-0.02,
    prior_n=25.0,
    # (p_win, ev) priors per class: TA beliefs before any intraday history
    prior_imp_big=(0.50, 0.08),
    prior_imp_small=(0.33, -0.10),
    prior_trend_big=(0.47, 0.00),
    prior_trend_small=(0.40, -0.06),
    l2_C=0.5,
    min_train=40,
    # --- money management
    risk_fraction=0.30,
    month_lock_pct=0.02,  # None disables the monthly profit lock
    month_loss_cap=0.25,  # None disables the monthly loss cap
    flip_on_impulse=True,
)

FEATS = ["z", "big", "is_imp", "be_z", "align", "newext", "rng"]


def _day_open(f: pd.DataFrame) -> pd.Series:
    """Today's 09:30 open, carried forward within the day (causal)."""
    return f["open"].where(f["bar_in_day"] == 0).groupby(f["date"]).ffill()


class Q1TA(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="q1_ta",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=False,
                exit_on_opposite=bool(p["flip_on_impulse"]),
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        k = int(p["strike_k"])
        self.prefer_otm_strikes = (k, k)
        self.prefer_strict = False  # fall back to the nearest affordable strike
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": float(p["risk_fraction"]),
            "max_capital_pct": float(p["risk_fraction"]),
            "fraction_min_premium": 0.05,
            "fraction_max_premium": 20.0,
            "daily_max_loss_pct": 0.60,
        }
        self.diag: pd.DataFrame | None = None

    # ------------------------------------------------------------------ TA
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60)

    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        p = self.params
        g = f.groupby("date")
        vix = f["vix_prev"]
        close = f["close"]
        bar = f["bar_in_day"].to_numpy()
        ok_iv = np.isfinite(vix.to_numpy())

        # afternoon impulse: strongest of the 1- and 2-bar moves, in implied s.d.
        zs = []
        for w in p["imp_windows"]:
            w_open = g["open"].shift(w - 1)  # open of the bar w-1 bars back (same day)
            zs.append(np.log(close / w_open) / (vix * np.sqrt(interval * w / (390.0 * 252.0))))
        Z = pd.concat(zs, axis=1).fillna(0.0).to_numpy()
        zimp = Z[np.arange(len(Z)), np.abs(Z).argmax(axis=1)]

        # morning trend: move since today's open in implied s.d. of the elapsed time
        dopen = _day_open(f)
        elapsed = f["min_from_open"] + interval
        ztr = (np.log(close / dopen) / (vix * np.sqrt(elapsed / (390.0 * 252.0)))).to_numpy()
        tr_dir = np.sign(ztr)
        aligned = (
            (np.sign(close - f["vwap"]).to_numpy() == tr_dir)
            & (np.sign(f["ema_fast"] - f["ema_slow"]).to_numpy() == tr_dir)
            & (np.sign(close - f["pdc"]).to_numpy() == tr_dir)
        )

        is_imp = np.isin(bar, p["imp_bars"]) & (np.abs(zimp) >= p["imp_cand"]) & ok_iv
        is_tr = np.isin(bar, p["trend_bars"]) & (np.abs(ztr) >= p["trend_cand"]) & aligned & ok_iv & ~is_imp
        idx = np.flatnonzero(is_imp | is_tr)
        imp = is_imp[idx]
        z = np.where(imp, np.abs(zimp[idx]), np.abs(ztr[idx]))
        direction = np.where(imp, np.sign(zimp[idx]), tr_dir[idx]).astype(int)

        prev_hi = g["high"].cummax().groupby(f["date"]).shift(1)
        prev_lo = g["low"].cummin().groupby(f["date"]).shift(1)
        ivh = vix * np.sqrt(interval / (390.0 * 252.0))
        rng = (np.log(f["high"] / f["low"]) / ivh).groupby(f["date"]).transform(lambda s: s.expanding().mean())
        al = (np.sign(close - dopen) + np.sign(close - f["vwap"]) + np.sign(f["ema_fast"] - f["ema_slow"])) / 3.0
        c = pd.DataFrame({
            "i": idx,
            "date": f["date"].to_numpy()[idx],
            "sbar": bar[idx],
            "dir": direction,
            "is_imp": imp.astype(float),
            "z": np.minimum(z, 3.0),
        })
        big_thr = np.where(imp, p["imp_big"], p["trend_big"])
        c["big"] = (c["z"].to_numpy() >= big_thr).astype(float)
        c["align"] = al.to_numpy()[idx] * direction
        hi_new = (close > prev_hi).to_numpy()[idx]
        lo_new = (close < prev_lo).to_numpy()[idx]
        c["newext"] = np.where(direction > 0, hi_new, lo_new).astype(float)
        c["rng"] = np.minimum(rng.to_numpy()[idx], 4.0)
        return c

    # ------------------------------------------------------- trade pricing
    def _engine_arrays(self, f: pd.DataFrame, interval: int):
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        day_close = {d: (EARLY_CLOSE_MIN if m < 15 * 60 else CLOSE_MIN) for d, m in last_bar.items()}
        cmin = np.array([day_close[d] for d in dates])
        last_of_day = np.r_[dates[1:] != dates[:-1], True]
        flat_lead = CLOSE_MIN - self.params["flatten_min"]
        flatten_bar = ((mod + interval) > (cmin - flat_lead)) | last_of_day
        return mod, dates, cmin, flatten_bar

    def _strike(self, S: float, direction: int) -> float:
        k = int(self.params["strike_k"])
        return float(math.floor(S) + k) if direction > 0 else float(math.ceil(S) - k)

    def _price_candidates(self, f: pd.DataFrame, c: pd.DataFrame, interval: int) -> pd.DataFrame:
        """Break-even hurdle (uses only the signal bar and the clock) and the
        realized outcome of holding to the flatten (a LABEL that needs the rest
        of the day; it is only used to train models for LATER months and, for
        the lock, only once the trade has closed)."""
        p = self.params
        self._pr = pr = OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv"]))
        fee = 0.68 / 100.0
        o = f["open"].to_numpy(float)
        cl = f["close"].to_numpy(float)
        iv = f["vix_prev"].to_numpy(float)
        mod, dates, cmin, flatten_bar = self._engine_arrays(f, interval)
        self._arr = (o, iv, mod, dates, cmin, flatten_bar)
        flat_lead = CLOSE_MIN - p["flatten_min"]
        n = len(f)
        be, roi, xi, ent = [], [], [], []
        for i, d in zip(c["i"].to_numpy(), c["dir"].to_numpy()):
            is_call = d > 0
            # --- hurdle from the clock: entry at the next bar's open, exit at
            # the open of the engine's flatten bar.
            entry_start = mod[i] + interval
            k_flat = math.floor((cmin[i] - flat_lead - interval - 570) / interval) + 1
            flat_start = 570 + k_flat * interval
            if entry_start >= flat_start or not np.isfinite(iv[i]):
                be.append(np.nan); roi.append(np.nan); xi.append(-1); ent.append(np.nan)
                continue
            S0 = cl[i]
            K = self._strike(S0, d)
            m_entry = cmin[i] - entry_start
            m_exit = max(cmin[i] - flat_start, 0)
            ask0 = pr.ask(S0, K, m_entry, iv[i], is_call)
            target = ask0 + 2 * fee
            lo_s, hi_s = S0 - 40.0, S0 + 40.0
            for _ in range(40):  # bisection on the exit bid
                mid_s = 0.5 * (lo_s + hi_s)
                v = pr.bid(mid_s, K, m_exit, iv[i], is_call)
                if (v >= target) if is_call else (v < target):
                    hi_s = mid_s
                else:
                    lo_s = mid_s
            s_be = 0.5 * (lo_s + hi_s)
            sd_h = S0 * iv[i] * math.sqrt(max(m_entry - m_exit, 1) / (390.0 * 252.0))
            be.append((s_be - S0) * d / sd_h)
            # --- label: engine-exact entry at the next open, exit at the flatten open
            e = i + 1
            j = e
            while j < n and dates[j] == dates[i] and not flatten_bar[j]:
                j += 1
            if e >= n or dates[e] != dates[i] or flatten_bar[e] or j >= n or dates[j] != dates[i]:
                roi.append(np.nan); xi.append(-1); ent.append(np.nan)
                continue
            Ke = self._strike(o[e], d)
            a = pr.ask(o[e], Ke, max(cmin[e] - mod[e], 0), iv[e], is_call)
            b = pr.bid(o[j], Ke, max(cmin[j] - mod[j], 0), iv[e], is_call)
            roi.append(((b - a) * 100 - 2 * 0.68) / (a * 100 + 0.68))
            xi.append(j)
            ent.append(a)
        c = c.copy()
        c["be_z"] = np.clip(be, -3, 3)
        c["roi"] = roi
        c["exit_i"] = xi
        c["entry_px"] = ent
        return c

    def _roi_if_closed_at(self, r, j: int) -> float:
        """ROI of candidate r's trade if closed at the open of bar j (flip)."""
        o, iv, mod, dates, cmin, _ = self._arr
        e = int(r["i"]) + 1
        is_call = r["dir"] > 0
        Ke = self._strike(o[e], int(r["dir"]))
        b = self._pr.bid(o[j], Ke, max(cmin[j] - mod[j], 0), iv[e], is_call)
        a = r["entry_px"]
        return ((b - a) * 100 - 2 * 0.68) / (a * 100 + 0.68)

    # --------------------------------------------------------------- quant
    def _prior(self, te: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        p = self.params
        pp = np.empty(len(te)); pe = np.empty(len(te))
        for imp in (0.0, 1.0):
            for big in (0.0, 1.0):
                sel = (te["is_imp"].to_numpy() == imp) & (te["big"].to_numpy() == big)
                key = ("prior_imp_" if imp else "prior_trend_") + ("big" if big else "small")
                pp[sel], pe[sel] = p[key]
        return pp, pe

    def _fit_predict(self, tr: pd.DataFrame, te: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        p = self.params
        n0 = p["prior_n"]
        prior_p, prior_ev = self._prior(te)
        tr = tr.dropna(subset=FEATS + ["roi"])
        n = len(tr)
        p_model = prior_p.copy()
        y = (tr["roi"] > 0).astype(int).to_numpy()
        if n >= p["min_train"] and 0 < y.sum() < n:
            from sklearn.linear_model import LogisticRegression
            from sklearn.pipeline import make_pipeline
            from sklearn.preprocessing import StandardScaler

            m = make_pipeline(StandardScaler(), LogisticRegression(C=p["l2_C"], max_iter=1000))
            m.fit(tr[FEATS].to_numpy(), y)
            p_model = m.predict_proba(te[FEATS].fillna(0).to_numpy())[:, 1]
        w = n / (n + n0)
        p_hat = w * p_model + (1 - w) * prior_p
        # EV: shrunk mean ROI of past candidates of the same class
        ev_hat = np.empty(len(te))
        for imp in (0.0, 1.0):
            for big in (0.0, 1.0):
                sel = (te["is_imp"].to_numpy() == imp) & (te["big"].to_numpy() == big)
                if not sel.any():
                    continue
                past = tr.loc[(tr["is_imp"] == imp) & (tr["big"] == big), "roi"]
                ev_hat[sel] = (past.sum() + n0 * prior_ev[sel][0]) / (len(past) + n0)
        return p_hat, ev_hat

    # ------------------------------------------------------------ generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        interval = self._interval(f)
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["p_win"] = np.nan
        out["ev"] = np.nan
        c = self._candidates(f, interval)
        if c.empty:
            return out
        c = self._price_candidates(f, c, interval)
        c["month"] = pd.DatetimeIndex(c["date"]).to_period("M")
        c["p_win"] = np.nan
        c["ev"] = np.nan
        c["take"] = False
        c["roi_taken"] = np.nan
        sig = np.zeros(len(f), dtype=int)
        lock, cap, frac = p["month_lock_pct"], p["month_loss_cap"], p["risk_fraction"]
        for M in sorted(c["month"].unique()):
            # walk-forward: models / tables for month M see only candidates
            # dated before the first day of M (their outcomes closed that day).
            tr = c[pd.DatetimeIndex(c["date"]) < M.start_time]
            te_idx = c.index[c["month"] == M]
            ph, eh = self._fit_predict(tr, c.loc[te_idx])
            c.loc[te_idx, "p_win"] = ph
            c.loc[te_idx, "ev"] = eh
            # sequential pass through the month: gate, position, lock / cap
            mtd = 1.0  # month-to-date equity multiple from CLOSED trades
            pending: list[tuple[int, float]] = []  # (exit bar, roi) of open trades
            open_pos = None  # (candidate index, dir, exit bar) of today's position
            for j in te_idx:
                r = c.loc[j]
                i = int(r["i"])
                done = [t for t in pending if t[0] <= i]
                for _, rr in done:
                    mtd *= 1 + frac * rr
                pending = [t for t in pending if t[0] > i]
                if open_pos is not None and (open_pos[2] <= i or c.loc[open_pos[0], "date"] != r["date"]):
                    open_pos = None
                if lock is not None and mtd - 1 > lock:
                    continue
                if cap is not None and mtd - 1 < -cap:
                    continue
                if not (r["p_win"] >= p["p_min"] and r["ev"] >= p["ev_min"]):
                    continue
                if np.isnan(r["be_z"]):  # no entry possible before the flatten
                    continue
                if open_pos is not None:
                    # only an afternoon impulse against the open trade flips it
                    if not (p["flip_on_impulse"] and r["is_imp"] and r["dir"] != open_pos[1]):
                        continue
                    k0 = open_pos[0]
                    if c.loc[k0, "exit_i"] >= 0:
                        new_roi = self._roi_if_closed_at(c.loc[k0], i + 1)
                        pending = [t for t in pending if t != (int(c.loc[k0, "exit_i"]), float(c.loc[k0, "roi_taken"]))]
                        pending.append((i + 1, new_roi))
                        c.loc[k0, "roi_taken"] = new_roi
                    open_pos = None
                sig[i] = int(r["dir"])
                c.loc[j, "take"] = True
                if r["exit_i"] >= 0:  # outcome becomes known at the exit bar
                    pending.append((int(r["exit_i"]), float(r["roi"])))
                    c.loc[j, "roi_taken"] = float(r["roi"])
                    open_pos = (j, int(r["dir"]), int(r["exit_i"]))
                else:
                    open_pos = (j, int(r["dir"]), 1 << 60)
        out["signal"] = sig
        rows = f.index[c["i"].to_numpy()]
        out.loc[rows, "p_win"] = c["p_win"].to_numpy()
        out.loc[rows, "ev"] = c["ev"].to_numpy()
        self.diag = c
        return out
