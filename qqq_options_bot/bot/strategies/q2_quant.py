"""q2_quant: technical-analysis candidates, a walk-forward calibrated
probability engine, and money management built to maximize the chance that
a month ends in profit.

Research findings (DEV only: 2024-01..2025-08 on 1h bars, engine pricing)
---------------------------------------------------------------------------
* The engine prices 0DTE options at IV = prior-day VXN. After 10:30 ET QQQ's
  realized moves are only ~0.6 of that, so a long option bought at a random
  bar loses in either direction (3 strikes ITM held to the flatten: 34%
  winners, -$49 per contract at iv 1.0).
* Meta-labelling every bar x direction (4,118 candidates) and fitting
  walk-forward logistic / gradient-boosting models on 19 generic features
  (moves in implied s.d., VWAP, EMAs, RSI, gaps, prior-day levels, daily
  trend, vol regime, day of week) gave out-of-month AUC 0.52-0.55 and no
  positive-EV decile. Daily history 1999-2023 (open->close vs gap, prior
  returns, trend, VXN change) shows |corr| < 0.07. Generic ML finds no edge.
* The setup with a robust, monotonic edge in both 2024 and 2025 is the
  AFTERNOON IMPULSE (late-day momentum): a 12:30 or 13:30 hourly bar (or the
  last two bars) that moves >= ~1 implied s.d. keeps going into the close.
  Strength carries the edge (0.75-1 s.d.: 27% winners, -19% ROI; >= 1.5 s.d.:
  52-69% winners, +22..+47% ROI). Trend alignment, VWAP distance, position
  in the day's range and the vol regime add nothing out of sample.
* Profit targets raise the hit rate but cut the right tail where the EV
  lives (gated candidates, iv 1.0: hold 48% winners / +$18 per contract; a
  +$20 target 80% / -$23; a bar-close exit once +$20 57% / +$14). So a
  target is only used where it buys a green month (the month's first trade),
  everything else is held to the flatten or closed at a bar close once the
  month is safely green.

Layers
------
1) TECHNICAL ANALYSIS proposes candidates at the close of a 1h bar (entry at
   the next bar's open):
   * IMPULSE (12:30 / 13:30 bars): strongest of the 1- and 2-bar log moves
     in implied s.d. of its span, >= `imp_cand`; direction = the move's.
   * TREND (10:30 bar): move since today's open >= `trend_cand` implied s.d.
     of the elapsed time, with price on the trend side of VWAP, of the 9/21
     EMA and of yesterday's close.
   Context features (known at the bar's close, signed in the trade's
   direction): strength, move since the open (zo), VWAP distance (vw),
   position in today's range (ses), realized-range regime (rng), hours left.
2) QUANT (walk-forward: everything used in calendar month M is fit only on
   candidates dated before the first day of M):
   * meta-labels: every historical candidate is simulated with the engine's
     own OptionPricer at `label_iv` x VXN (ask in at the next open, bid out
     at the flatten open or at the target, 3 strikes ITM, $0.68 per contract
     per side). Two labels: HOLD (held to the flatten) and OPENER (carrying
     the month-opening target that locks the month);
   * P(win | hold): Bayesian (MAP) logistic regression with Gaussian priors
     encoding the TA thesis (prior alone decides 2024-01, which has no
     intraday history); EV = P x W - (1 - P) x L with W / L the shrunk mean
     winning / losing ROI of past candidates;
   * P(win | opener): the same machinery on the opener label (a touch-
     probability model; prior from Brownian touch odds: the target sits
     ~0.25 implied s.d. away, realized vol ~0.6x implied -> P ~ 0.70);
     its EV in dollars = P x gain - (1 - P) x mean miss loss (shrunk);
   * gate: P(win | hold) >= `p_min` and EV >= `ev_min`. Optional gates on
     the opener model (`open_p_min`, `open_ev_min`) and a Kelly check exist
     but are off: on DEV they lowered both the green-month rate and the
     average month (when the opener is refused the month opens with a hold
     trade instead, whose losses are larger).
3) MONEY MANAGEMENT (one position at a time, cash account):
   * fraction sizing (`risk_fraction`): one 3-strike-ITM contract on $1,500;
     when that is unaffordable, the engine's nearest-to-the-money contract
     (`fallback_min_premium`);
   * OPENER: the month's first trade carries an underlying target at the
     level where its P&L lifts the month to `lock_pct` + `tgt_buf` dollars
     (priced with 60 minutes left, so a hit at any time locks the month);
   * LOCK: once the month's realized P&L >= `lock_pct`, no new trades --
     except a "free roll" whose total loss the month's cushion covers;
   * later trades (after a losing opener) are held, and exit at the next
     open once a bar close puts the month >= the lock (`close_lock`);
   * an impulse against an open position flips it (exit_on_opposite);
   * late-month filler: with no trade yet and <= `late_days` weekdays left,
     the gate is lowered to `late_p_min` (a month with no trade cannot be a
     winning month);
   * loss cap `loss_cap` of month-start equity.
   The strategy keeps its own book (engine-exact: the engine's contract
   picker, sizing, settled cash, stop/target rules; checked trade by trade
   against run_backtest) to know the month's realized P&L; live, use the
   account's real month-to-date P&L instead.

DEV results (scripts/gauntlet.py, split dev, defaults)
-----------------------------------------------------
iv 1.0: 19/20 months profitable, longest streak 12, 23 trades, 82.6%
winners, average month +0.90%, worst month -60.7% (2025-01).
iv 0.7: 19/20, streak 12, 82.6% winners, average month +2.23%, worst -45.8%.
Over every rolling one-month window that starts on a DEV trading day (same
book, fresh $1,500): 90.6% of windows green, mean +2.5%, median +3.7%,
5th percentile -11.5%. Honest caveat: a month-opening trade wins ~76% of
the time (opener model, calibrated) but its expected value is about -$12
per trade at iv 1.0 (+$6 at iv 0.7); the green-month rate is bought with
an occasional large losing month. Thresholds and policies were chosen on
DEV, so these numbers are in-sample for those choices (the model fits
themselves are walk-forward).

No look-ahead: features at row i use bars <= i of the same day plus
prior-day values; labels need the rest of the day, so they only train
models for LATER months; the book only counts trades closed at or before
the bar being decided; targets come from the signal bar's close; the
latest session's close time comes from the exchange calendar, not from its
bars. Verified by regenerating signals from data cut at 164 bars (every
month start, 100 random bars, the bars right after each signal): identical
signals, targets and exit signals before every cut.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import BotConfig, ExecutionConfig
from ..risk import RiskManager
from ..sizing import round_price
from .base import ExitRules, Strategy

FEE = 0.68


def _engine():
    """bot.backtest, imported lazily (it imports bot.strategies itself)."""
    from .. import backtest

    return backtest


# Logistic-model features and their Gaussian priors (mean, sd). The prior
# encodes the TA thesis: strength drives the edge; morning trend trades are
# a weaker setup; trend alignment / VWAP distance / session extreme help a
# little. It decides alone in 2024-01 (no intraday history before
# 2024-01-04); the data take over as months accumulate.
PRIOR = (
    ("const", -0.30, 0.50),  # impulse of strength 1.0 s.d.: P(win) ~ 0.43
    ("trend", 0.00, 0.50),  # morning trend setup (vs impulse)
    ("str", 0.90, 0.40),  # clip(strength, 0, 3) - 1
    ("zo", 0.10, 0.25),  # clip(move since open in the trade's direction, -3, 3) / 2
    ("vw", 0.10, 0.25),  # clip(VWAP distance in bar s.d., -3, 4) / 2
    ("ses", 0.10, 0.25),  # position in today's range so far, -1..1
    ("rng", 0.00, 0.25),  # clip(realized range / implied, 0, 4) - 1.2
)
FEATS = [n for n, _, _ in PRIOR[1:]]

# Opener (touch) model: P(the month's first trade, carrying a small target
# that locks the month, ends in profit). Prior from Brownian touch odds: the
# target sits ~0.25 implied s.d. of the remaining time away; with realized
# vol ~0.6-0.65 of implied, P(touch) ~ 0.70 (logit ~0.85); stronger setups
# and more time left help.
OPEN_PRIOR = (
    ("const", 0.85, 0.50),
    ("trend", 0.00, 0.50),
    ("str", 0.50, 0.40),
    ("rng", 0.00, 0.25),
    ("tleft", 0.30, 0.30),  # (hours from entry to the flatten - 2) / 2
)
OPEN_FEATS = [n for n, _, _ in OPEN_PRIOR[1:]]

DEFAULTS = dict(
    # --- TA candidates (bar_in_day of the SIGNAL bar on 1h data)
    imp_bars=(3, 4),  # 12:30, 13:30 -> entries 13:30, 14:30
    imp_cand=0.75,
    trend_bars=(1,),  # 10:30 -> entry 11:30
    trend_cand=0.75,
    strike_k=-3,  # 3 strikes in the money (deepest the engine scans)
    label_iv=1.0,  # IV multiplier for the meta-labels (gauntlet default)
    book_iv=1.0,  # IV multiplier for the bot's own book
    flatten_min=15 * 60 + 45,
    data_cutoff=None,  # research only: e.g. "2025-09-01" ignores later rows entirely
    # --- quant gate
    p_min=0.50,
    ev_min=0.0,
    trend_mode="always",  # "always" | "first" (only as the month's first trade) | "late" (only as the late-month filler) | "never"
    late_days=8,  # weekdays left in the month that trigger the filler (None = off)
    late_p_min=0.45,
    late_ev_min=0.0,
    # opener (touch) model gate for the month's first trade; None = every
    # first trade that passes the main gate carries the month-locking target
    open_p_min=None,
    open_ev_min=-999.0,  # dollars
    open_needs_gate=True,  # the opener must also pass the main P(win)/EV gate
    open_loss_prior=200.0,  # prior mean loss of a missed opener, dollars
    kelly_mult=0.0,  # 0 disables the Kelly check
    win_prior=0.50,  # mean winning ROI prior
    loss_prior=0.40,  # mean |losing ROI| prior
    size_prior_n=20.0,
    prior=PRIOR,
    # --- money management
    risk_fraction=0.45,
    fallback_min_premium=0.5,
    assumed_equity=1500.0,
    lock_pct=0.02,  # None disables
    loss_cap=0.45,  # None disables
    tgt_mode="opener",  # "opener" = month-locking target on the first trade; None = hold; "need" / "recover" = targets on every / losing-month trades
    tgt_buf=5.0,  # dollars above the lock
    min_tgt=0.0,  # target never closer than this x premium
    tgt_time="late",  # pricing time of the target: "late" (60 min left), "early" (entry bar), "mixed"
    tgt_late_usd=5.0,  # "mixed": a hit in the last bar still nets at least this
    flip=True,
    open_stop=None,  # stop for target-carrying trades: this x the target distance on the other side
    close_lock=True,  # exit at the next open once a bar close puts the month >= lock
    lock_buf=5.0,  # dollars above the lock for the bar-close exit
    free_roll=True,  # keep trading after the lock while the cushion covers a total loss
)


def _is_half_day(d) -> bool:
    """NYSE 13:00 closes by the exchange's recurring rules: the day before
    Independence Day, the day after Thanksgiving, Christmas Eve (weekdays)."""
    d = pd.Timestamp(d)
    if d.weekday() >= 5:
        return False
    if d.month == 7 and d.day == 3 and pd.Timestamp(d.year, 7, 4).weekday() < 5:
        return True
    if d.month == 12 and d.day == 24:
        return True
    if d.month == 11 and d.weekday() == 4:
        thanksgiving = pd.Timestamp(d.year, 11, 1) + pd.offsets.WeekOfMonth(week=3, weekday=3)
        return d == thanksgiving + pd.Timedelta(days=1)
    return False


def _sigmoid(x):
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30, 30)))


def fit_map_logit(X: np.ndarray, y: np.ndarray, mu: np.ndarray, sd: np.ndarray, iters: int = 60) -> np.ndarray:
    """MAP logistic regression with independent Gaussian priors N(mu, sd^2)
    (X includes the constant column). Newton-Raphson on the log posterior."""
    b = mu.copy()
    prec = 1.0 / (sd * sd)
    for _ in range(iters):
        if len(y):
            p = _sigmoid(X @ b)
            g = X.T @ (y - p) - prec * (b - mu)
            H = -(X.T * (p * (1 - p))) @ X - np.diag(prec)
        else:
            g = -prec * (b - mu)
            H = -np.diag(prec)
        step = np.linalg.solve(H, g)
        b = b - step
        if np.max(np.abs(step)) < 1e-9:
            break
    return b


class Q2Quant(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="q2_quant",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=True,
                exit_on_opposite=bool(p["flip"]),
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        k = int(p["strike_k"])
        self.prefer_otm_strikes = (k, k)
        fb = p["fallback_min_premium"]
        # 3 strikes ITM; if that contract is not affordable (after losses or
        # when VXN is high), the engine's nearest-to-the-money contract with an
        # ask of at least `fallback_min_premium` (None = no trade)
        self.prefer_strict = fb is None
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": float(p["risk_fraction"]),
            "max_capital_pct": float(p["risk_fraction"]),
            "fraction_min_premium": 0.05 if fb is None else float(fb),
            "fraction_max_premium": 20.0,
            "daily_max_loss_pct": 0.60,
        }
        self.diag: pd.DataFrame | None = None
        self.coefs: dict = {}
        self.coefs_open: dict = {}

    # ---------------------------------------------------------------- utils
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60)

    def _arrays(self, f: pd.DataFrame, interval: int) -> None:
        bt = _engine()
        idx = f.index
        self.o = f["open"].to_numpy(float)
        self.h = f["high"].to_numpy(float)
        self.l = f["low"].to_numpy(float)
        self.c = f["close"].to_numpy(float)
        self.iv = f["vix_prev"].to_numpy(float)
        self.mod = (idx.hour * 60 + idx.minute).to_numpy()
        self.dates = np.array(idx.date)
        # Half days (13:00 close) are calendar knowledge; the engine detects
        # them the same way (the session's last bar starts before 15:00). The
        # latest session in the data may still be in progress (live, or a
        # truncation test), so its close comes from the exchange's recurring
        # half-day rules instead of from its bars.
        last_bar = pd.Series(self.mod, index=self.dates).groupby(level=0).max()
        day_close = {d: (bt.EARLY_CLOSE_MIN if m < 15 * 60 else bt.CLOSE_MIN) for d, m in last_bar.items()}
        if len(last_bar):
            d_last = last_bar.index[-1]
            day_close[d_last] = bt.EARLY_CLOSE_MIN if _is_half_day(d_last) else bt.CLOSE_MIN
        self.cmin = np.array([day_close[d] for d in self.dates])
        # the latest row may be mid-session (live): whether it is the day's
        # last bar comes from the clock, not from the next row's existence
        last_of_day = np.r_[self.dates[1:] != self.dates[:-1],
                            (self.mod[-1] + interval >= self.cmin[-1]) if len(self.mod) else True]
        flat_lead = bt.CLOSE_MIN - self.params["flatten_min"]
        self.flatten_bar = ((self.mod + interval) > (self.cmin - flat_lead)) | last_of_day
        self.n = len(f)
        self.interval = interval
        self._idx = idx

    def _strike(self, S: float, d: int) -> float:
        k = int(self.params["strike_k"])
        return float(math.floor(S) + k) if d > 0 else float(math.ceil(S) - k)

    # ------------------------------------------------------------------- TA
    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        p = self.params
        iv = f["vix_prev"].to_numpy(float)
        o, c = f["open"].to_numpy(float), f["close"].to_numpy(float)
        sdb = iv * math.sqrt(interval / (390.0 * 252.0))
        g = f.groupby("date")
        bar = f["bar_in_day"].to_numpy()
        with np.errstate(divide="ignore", invalid="ignore"):
            z1 = np.log(c / o) / sdb
            o2 = g["open"].shift(1).to_numpy(float)  # previous bar's open, same day
            z2 = np.log(c / o2) / (sdb * math.sqrt(2))
            dopen = f["open"].where(f["bar_in_day"] == 0).groupby(f["date"]).ffill().to_numpy(float)
            el = f["min_from_open"].to_numpy() + interval
            zo = np.log(c / dopen) / (iv * np.sqrt(el / (390.0 * 252.0)))
            vw = np.log(c / f["vwap"].to_numpy(float)) / sdb
            sh, sl = f["sess_high"].to_numpy(float), f["sess_low"].to_numpy(float)
            ses = (2 * c - sh - sl) / np.maximum(sh - sl, 1e-9)
            hl = np.log(f["high"].to_numpy(float) / f["low"].to_numpy(float)) / sdb
        z1, z2, zo, vw = (np.nan_to_num(a) for a in (z1, z2, zo, vw))
        rng = pd.Series(hl, index=f.index).groupby(f["date"]).transform(lambda s: s.expanding().mean()).to_numpy()
        ok = np.isfinite(iv)
        # impulse: strongest of the 1- and 2-bar moves
        zimp = np.where(np.abs(z1) >= np.abs(z2), z1, z2)
        is_imp = np.isin(bar, p["imp_bars"]) & (np.abs(zimp) >= p["imp_cand"]) & ok
        tr_dir = np.sign(zo)
        aligned = (
            (np.sign(c - f["vwap"].to_numpy(float)) == tr_dir)
            & (np.sign(f["ema_fast"].to_numpy(float) - f["ema_slow"].to_numpy(float)) == tr_dir)
            & (np.sign(c - f["pdc"].to_numpy(float)) == tr_dir)
        )
        is_tr = np.isin(bar, p["trend_bars"]) & (np.abs(zo) >= p["trend_cand"]) & aligned & ok & ~is_imp
        idx = np.flatnonzero(is_imp | is_tr)
        imp = is_imp[idx]
        d = np.where(imp, np.sign(zimp[idx]), tr_dir[idx]).astype(int)
        strength = np.where(imp, np.abs(zimp[idx]), np.abs(zo[idx]))
        cd = pd.DataFrame({
            "i": idx,
            "date": f["date"].to_numpy()[idx],
            "sbar": bar[idx],
            "dir": d,
            "trend": (~imp).astype(float),
            "strength": strength,
            "str": np.clip(strength, 0, 3) - 1.0,
            "zo": np.clip(zo[idx] * d, -3, 3) / 2.0,
            "vw": np.clip(vw[idx] * d, -3, 4) / 2.0,
            "ses": np.clip(ses[idx] * d, -1, 1),
            "rng": np.clip(np.nan_to_num(rng[idx], nan=1.2), 0, 4) - 1.2,
        })
        return cd

    # ------------------------------------------------------- trade simulation
    def _sim(self, pr, i: int, d: int, u_tgt: float = np.nan, stop_at: int | None = None,
             lock_need: float = np.nan, n_ct: int = 1, cost: float = 0.0, K: float | None = None,
             u_stp: float = np.nan):
        """One trade, engine-exact: signal at bar i's close, entry at bar i+1's
        open, 3 strikes ITM, exits: underlying target (intrabar, at the
        engine's price), bar-close lock (once the trade's mark at a bar close
        is worth >= lock_need dollars of P&L, exit at the next open via
        exit_signal), forced exit at the open of bar `stop_at` (a flip), or
        the flatten open. Returns (K, ask, exit_bid, exit_bar, reason)."""
        e = i + 1
        if e >= self.n or self.dates[e] != self.dates[i] or self.flatten_bar[e]:
            return None
        iv = self.iv[e]
        call = d > 0
        if K is None:
            K = self._strike(self.o[e], d)
        a = pr.ask(self.o[e], K, max(self.cmin[e] - self.mod[e], 0), iv, call)
        j = e
        while j < self.n and self.dates[j] == self.dates[e]:
            mo = max(self.cmin[j] - self.mod[j], 0)
            if j > e and (self.flatten_bar[j] or (stop_at is not None and j >= stop_at)):
                return K, a, pr.bid(self.o[j], K, mo, iv, call), j, "open"
            mm = (mo + max(self.cmin[j] - (self.mod[j] + self.interval), 0)) / 2.0
            if np.isfinite(u_stp):  # engine: stops are checked before targets
                adv = self.l[j] if call else self.h[j]
                if (call and adv <= u_stp) or (not call and adv >= u_stp):
                    S_hit = min(u_stp, self.o[j]) if call else max(u_stp, self.o[j])
                    return K, a, max(pr.bid(S_hit, K, mm, iv, call), 0.0), j, "stop"
            if np.isfinite(u_tgt):
                fav = self.h[j] if call else self.l[j]
                if (call and fav >= u_tgt) or (not call and fav <= u_tgt):
                    return K, a, pr.bid(u_tgt, K, mm, iv, call), j, "target"
            if np.isfinite(lock_need):
                me = max(self.cmin[j] - (self.mod[j] + self.interval), 0)
                mark = n_ct * (pr.bid(self.c[j], K, me, iv, call) * 100 - FEE) - cost
                if mark >= lock_need:
                    if j + 1 >= self.n:  # live: bar j is the latest bar; exit at the next open
                        return K, a, np.nan, j + 1, "lock pending"
                    m1 = max(self.cmin[j + 1] - self.mod[j + 1], 0)
                    return K, a, pr.bid(self.o[j + 1], K, m1, iv, call), j + 1, "lock"
            j += 1
        return None  # data ends before the exit (live: still open)

    def _label(self, cd: pd.DataFrame) -> pd.DataFrame:
        pr = _engine().OptionPricer(ExecutionConfig(iv_multiplier=self.params["label_iv"]))
        roi = np.full(len(cd), np.nan)
        for n, (i, d) in enumerate(zip(cd["i"].to_numpy(), cd["dir"].to_numpy())):
            r = self._sim(pr, int(i), int(d))
            if r is not None:
                _, a, b, _, _ = r
                roi[n] = ((b - a) * 100 - 2 * FEE) / (a * 100 + FEE)
        cd = cd.copy()
        cd["roi"] = roi
        # time left: hours from the entry bar's open to the flatten bar's open
        e_min = self.mod[np.minimum(cd["i"].to_numpy() + 1, self.n - 1)]
        cd["tleft"] = ((self.cmin[cd["i"].to_numpy()] - 30 - e_min) / 60.0 - 2.0) / 2.0
        # opener labels: the same trade carrying the month-opening target
        # (month P&L 0, engine sizing on assumed_equity), at label_iv
        p = self.params
        opnl = np.full(len(cd), np.nan)
        if p["lock_pct"] is not None:
            eq0 = float(p["assumed_equity"])
            need = p["lock_pct"] * eq0 + p["tgt_buf"]
            for n, (i, d) in enumerate(zip(cd["i"].to_numpy(), cd["dir"].to_numpy())):
                i, d = int(i), int(d)
                S0 = self.c[i]
                K = self._strike(S0, d)
                a_est = pr.ask(S0, K, max(self.cmin[i] - (self.mod[i] + self.interval), 0), self.iv[i], d > 0)
                n_ct = max(1, math.floor(p["risk_fraction"] * eq0 / (a_est * 100 + FEE)))
                u_t = self._target_level(pr, i, d, (need + 2 * FEE * n_ct) / (100 * n_ct), 60.0)
                r = self._sim(pr, i, d, u_t)
                if r is not None:
                    _, a, b, _, _ = r
                    opnl[n] = n_ct * ((b - a) * 100 - 2 * FEE)
        cd["open_pnl"] = opnl
        return cd

    # ---------------------------------------------------------------- quant
    def _fit_predict(self, tr: pd.DataFrame, te: pd.DataFrame, tag=None):
        p = self.params
        pri = p["prior"]
        mu = np.array([m for _, m, _ in pri])
        sd = np.array([s for _, _, s in pri])
        tr = tr.dropna(subset=["roi"])
        Xtr = np.column_stack([np.ones(len(tr))] + [tr[c].to_numpy(float) for c in FEATS])
        ytr = (tr["roi"].to_numpy() > 0).astype(float)
        b = fit_map_logit(Xtr, ytr, mu, sd)
        if tag is not None:
            self.coefs[tag] = dict(zip([n for n, _, _ in pri], np.round(b, 3)))
        Xte = np.column_stack([np.ones(len(te))] + [te[c].to_numpy(float) for c in FEATS])
        ph = _sigmoid(Xte @ b)
        n0 = p["size_prior_n"]
        w = tr.loc[tr["roi"] > 0, "roi"]
        lo = -tr.loc[tr["roi"] <= 0, "roi"]
        W = (w.sum() + n0 * p["win_prior"]) / (len(w) + n0)
        L = (lo.sum() + n0 * p["loss_prior"]) / (len(lo) + n0)
        ev = ph * W - (1 - ph) * L
        kelly = ph / max(L, 1e-6) - (1 - ph) / max(W, 1e-6)  # fraction of the stake
        return ph, ev, kelly, W, L

    def _fit_predict_open(self, tr: pd.DataFrame, te: pd.DataFrame, tag=None):
        """Opener touch model (same walk-forward rule): P(open win) and the
        opener's EV in dollars = P x gain - (1 - P) x mean miss loss (shrunk)."""
        p = self.params
        mu = np.array([m for _, m, _ in OPEN_PRIOR])
        sd = np.array([v for _, _, v in OPEN_PRIOR])
        tr = tr.dropna(subset=["open_pnl"])
        X = np.column_stack([np.ones(len(tr))] + [tr[c].to_numpy(float) for c in OPEN_FEATS])
        y = (tr["open_pnl"].to_numpy() > 0).astype(float)
        b = fit_map_logit(X, y, mu, sd)
        if tag is not None:
            self.coefs_open[tag] = dict(zip([n for n, _, _ in OPEN_PRIOR], np.round(b, 3)))
        Xt = np.column_stack([np.ones(len(te))] + [te[c].to_numpy(float) for c in OPEN_FEATS])
        po = _sigmoid(Xt @ b)
        n0 = p["size_prior_n"]
        gain = p["lock_pct"] * p["assumed_equity"] + p["tgt_buf"]
        miss = -tr.loc[tr["open_pnl"] <= 0, "open_pnl"]
        Lm = (miss.sum() + n0 * p["open_loss_prior"]) / (len(miss) + n0)
        return po, po * gain - (1 - po) * Lm

    # ----------------------------------------------------------------- book
    def _can_open(self, rm: RiskManager, i: int) -> bool:
        """The engine's risk check at the entry bar (i + 1)'s open."""
        e = min(i + 1, self.n - 1)
        return rm.can_open(pd.Timestamp(self._idx[e]).to_pydatetime())[0]

    def _passes(self, r, n_taken: int, period_end):
        """Quant gate. Normal: P(win) >= p_min and EV >= ev_min (trend
        setups only if `trend_mode` == "always"). Late in a period with no
        trade yet (<= `late_days` weekdays left, today included), the bar is
        lowered to `late_p_min` / `late_ev_min` and trend setups are allowed:
        a month with no trade cannot be a winning month."""
        p = self.params
        late = (p["late_days"] is not None and n_taken == 0 and period_end is not None
                and np.busday_count(np.datetime64(pd.Timestamp(r.date).date()),
                                    np.datetime64((pd.Timestamp(period_end) + pd.Timedelta(days=1)).date()))
                <= p["late_days"])
        if r.trend and p["trend_mode"] == "never":
            return False
        if r.trend and p["trend_mode"] == "late" and not late:
            return False
        if r.trend and p["trend_mode"] == "first" and n_taken > 0:
            return False
        if late:
            ok = r.p_win >= p["late_p_min"] and r.ev >= p["late_ev_min"]
        else:
            ok = r.p_win >= p["p_min"] and r.ev >= p["ev_min"]
        if n_taken > 0 or p["tgt_mode"] != "opener":
            return "hold" if ok else None
        # the month's first trade: carry the month-locking target when the
        # opener (touch) model approves it; otherwise trade it as a normal
        # hold trade if the main gate approves it
        if p["open_p_min"] is None:
            return "open" if ok else None
        if r.p_open >= p["open_p_min"] and r.ev_open >= p["open_ev_min"] and (ok or not p["open_needs_gate"]):
            return "open"
        return "hold" if ok else None

    def _cost_est(self, i: int, d: int, rm: RiskManager) -> float:
        """Worst-case loss of the trade the engine would buy (whole premium
        plus fees), estimated from bar i's close."""
        S0 = self.c[i]
        K = self._strike(S0, d)
        a = self._pr_book.ask(S0, K, max(self.cmin[i] - (self.mod[i] + self.interval), 0), self.iv[i], d > 0)
        # contract count: assume the cheapest the option can be (its intrinsic
        # value), since the real IV may be below the book's
        intrinsic = max((S0 - K) if d > 0 else (K - S0), 0.5)
        n = max(1, math.floor(min(self.params["risk_fraction"] * rm.s.equity, rm.s.settled_cash) / (intrinsic * 100 + FEE)))
        return n * (a * 100 + 2 * FEE) * 1.05  # 5% margin for the move to the next open

    def _stake(self, i: int, d: int, rm: RiskManager) -> float:
        """Cost of one contract as a fraction of equity (estimated at bar i's close)."""
        S0 = self.c[i]
        a = self._pr_book.ask(S0, self._strike(S0, d), max(self.cmin[i] - (self.mod[i] + self.interval), 0),
                              self.iv[i], d > 0)
        return (a * 100 + FEE) / max(rm.s.equity, 1.0)

    def _target_level(self, pr, i: int, d: int, need_ps: float, minutes: float = 60.0) -> float:
        """Underlying level where the option bid, priced with `minutes` to
        expiry, is need_ps above the entry ask estimated from bar i's close.
        60 minutes = the midpoint of the last bar before the flatten (the
        latest a target can fill: the most conservative pricing)."""
        call = d > 0
        S0 = self.c[i]
        K = self._strike(S0, d)
        m_e = max(self.cmin[i] - (self.mod[i] + self.interval), 0)
        goal = pr.ask(S0, K, m_e, self.iv[i], call) + need_ps
        lo_s, hi_s = (S0, S0 * 1.2) if call else (S0 * 0.8, S0)
        for _ in range(50):
            mid = 0.5 * (lo_s + hi_s)
            v = pr.bid(mid, K, minutes, self.iv[i], call)
            if (v >= goal) if call else (v < goal):
                hi_s = mid
            else:
                lo_s = mid
        return round(hi_s if call else lo_s, 4)

    def _open_stop(self, r, i: int, u_t: float) -> float:
        """Optional protective underlying stop for trades that carry a
        month-locking target: `open_stop` x the target's distance on the
        other side of the signal close (None = no stop)."""
        m = self.params["open_stop"]
        if m is None or not np.isfinite(u_t):
            return np.nan
        S0 = self.c[i]
        return S0 - m * (u_t - S0)

    def _month_target(self, r, i: int, rm: RiskManager, mode, eq0: float) -> float:
        """Intrabar underlying target for a new trade decided at bar i: the
        level at which the trade's P&L lifts the month to the lock plus
        `tgt_buf` (NaN = no target, hold to the flatten)."""
        p = self.params
        lock = p["lock_pct"]
        m_now = rm.s.equity - eq0
        if lock is None or not (p["tgt_mode"] == "need" or (p["tgt_mode"] == "recover" and m_now < 0)
                                or (p["tgt_mode"] == "opener" and mode == "open")):
            return np.nan
        pr = self._pr_book
        S0 = self.c[i]
        K = self._strike(S0, r.dir)
        a_est = pr.ask(S0, K, max(self.cmin[i] - (self.mod[i] + self.interval), 0), self.iv[i], r.dir > 0)
        n_est = max(1, math.floor(min(p["risk_fraction"] * rm.s.equity, rm.s.settled_cash) / (a_est * 100 + FEE)))
        need = lock * eq0 - m_now + p["tgt_buf"]
        need = max(need, p["min_tgt"] * a_est * 100 * n_est)
        ps = lambda usd: (usd + 2 * FEE * n_est) / (100 * n_est)
        if p["tgt_time"] == "late":
            return self._target_level(pr, i, r.dir, ps(need), 60.0)
        # priced at the entry bar's midpoint (an early hit nets `need`) ...
        m_mid = max(self.cmin[i] - (self.mod[i] + self.interval) - self.interval / 2.0, 1.0)
        u_t = self._target_level(pr, i, r.dir, ps(need), m_mid)
        if p["tgt_time"] == "mixed":
            # ... and never so close that a hit in the last bar nets < tgt_late_usd
            u2 = self._target_level(pr, i, r.dir, ps(p["tgt_late_usd"]), 60.0)
            u_t = max(u_t, u2) if r.dir > 0 else min(u_t, u2)
        return u_t

    def _book_month(self, cm: pd.DataFrame, sig: np.ndarray, tgt: np.ndarray, xsig: np.ndarray, rows: list,
                    period_end=None, stp: np.ndarray | None = None) -> None:
        """Sequential pass through one month with the bot's own book (engine
        sizing, settled cash, one position, flips). Only trades closed at or
        before the bar being decided count toward the month's P&L.
        `period_end` (default: the calendar month's last day) is used only to
        count the weekdays left in the period (calendar knowledge)."""
        p = self.params
        if stp is None:
            stp = np.full(len(sig), np.nan)
        if period_end is None and len(cm):
            period_end = (pd.Timestamp(cm["date"].iloc[0]) + pd.offsets.MonthEnd(0)).normalize()
        n_taken = 0
        bt = _engine()
        pr = self._pr_book
        eq0 = float(p["assumed_equity"])
        rm = RiskManager(self._cfg.risk, eq0)
        lock, cap = p["lock_pct"], p["loss_cap"]
        day = None
        pos = None  # dict(i, dir, exit_j, K, n, cost, bid_exit, reason)
        for r in cm.itertuples():
            i = int(r.i)
            if pos is not None and pos["exit_j"] <= i:
                rm.on_close(pos["cost"], pos["proceeds"], self.dates[pos["exit_j"]])
                pos = None
            if self.dates[i] != day:
                day = self.dates[i]
                rm.start_day(day)
            m = rm.s.equity - eq0
            taken = False
            reason = ""
            if lock is not None and m >= lock * eq0 and not (
                    p["free_roll"] and pos is None and m - self._cost_est(i, r.dir, rm) >= lock * eq0):
                # Locked for the month -- unless the month's cushion above the
                # lock covers losing this trade's whole premium ("free roll":
                # the month stays green even if the option expires worthless).
                reason = "locked"
            elif cap is not None and m <= -cap * eq0:
                reason = "loss cap"
            elif (mode := self._passes(r, n_taken, period_end)) is None:
                reason = "gate"
            elif p["kelly_mult"] and r.kelly * p["kelly_mult"] < self._stake(i, r.dir, rm):
                reason = "kelly"
            elif pos is not None and not (p["flip"] and r.dir != pos["dir"] and not r.trend):
                reason = "in position"
            elif pos is None and not self._can_open(rm, i):
                reason = "risk"
            else:
                taken = True
            if not taken:
                rows.append((r.Index, False, reason, np.nan, np.nan))
                continue
            e = i + 1
            if e >= self.n or self.dates[e] != self.dates[i] or self.flatten_bar[e]:
                if e >= self.n:  # live: the next bar is not known yet; the decision stands
                    sig[i] = r.dir
                    tgt[i] = self._month_target(r, i, rm, mode, eq0) if pos is None else np.nan
                rows.append((r.Index, False, "no entry bar", np.nan, np.nan))
                continue
            # a flip closes the open position at bar e's open
            if pos is not None:
                K0, n0_, call0 = pos["K"], pos["n"], pos["dir"] > 0
                b0 = pr.bid(self.o[e], K0, max(self.cmin[e] - self.mod[e], 0), self.iv[e], call0)
                proceeds0 = n0_ * (b0 * 100 - FEE)
                rows.append((pos["row"], True, "flipped", None, proceeds0 - pos["cost"]))
                rm.on_close(pos["cost"], proceeds0, self.dates[e])
                pos = None
                if not self._can_open(rm, i):  # the engine still exits on the opposite signal
                    sig[i] = r.dir
                    rows.append((r.Index, True, "flip, no entry", np.nan, np.nan))
                    continue
            # target from the month's realized P&L (known now)
            u_t = self._month_target(r, i, rm, mode, eq0)
            u_s = self._open_stop(r, i, u_t)
            sig[i] = r.dir
            tgt[i] = u_t
            stp[i] = u_s
            pick = bt.pick_contract(int(r.dir), self.o[e], max(self.cmin[e] - self.mod[e], 0), self.iv[e], pr,
                                    self._cfg, self.tier_order, rm, self)
            if pick is None:
                rows.append((r.Index, True, "no contract", u_t, np.nan))
                continue
            K, ask, dsz = pick
            rm.on_open(dsz.cost)
            n_taken += 1
            l_need = np.nan
            if p["close_lock"] and lock is not None and rm.s.equity - eq0 < lock * eq0:
                l_need = lock * eq0 + p["lock_buf"] - (rm.s.equity - eq0)
            res = self._sim(pr, i, int(r.dir), u_t, lock_need=l_need, n_ct=dsz.contracts, cost=dsz.cost, K=K,
                            u_stp=u_s)
            if res is None:
                rows.append((r.Index, True, "open at data end", u_t, np.nan))
                continue
            _, _, bx, j, why = res
            if why in ("lock", "lock pending"):
                xsig[j - 1] = True  # exit_signal at the bar close; the engine sells at bar j's open
            if why == "lock pending":
                rows.append((r.Index, True, why, u_t, np.nan))
                continue
            proceeds = dsz.contracts * (bx * 100 - FEE)
            pos = dict(i=i, dir=int(r.dir), exit_j=j, K=K, n=dsz.contracts, cost=dsz.cost, proceeds=proceeds,
                       row=r.Index)
            rows.append((r.Index, True, why, u_t, proceeds - dsz.cost))
        # trades still open at the month's last candidate settle on their own

    # ------------------------------------------------------------- generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        if p["data_cutoff"] is not None:
            # research mode: ignore every row dated on/after the cutoff (no
            # labels, fits or signals from those rows)
            cut = pd.Timestamp(p["data_cutoff"])
            cut = cut.tz_localize(f.index.tz) if f.index.tz is not None else cut
            full = f.index
            f = f[f.index < cut]
            res = self._generate(f)
            res = res.reindex(full)
            res["signal"] = res["signal"].fillna(0).astype(int)
            res["exit_signal"] = res["exit_signal"].fillna(False).astype(bool)
            return res
        return self._generate(f)

    def _generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        interval = self._interval(f)
        self._arrays(f, interval)
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["exit_signal"] = False
        cd = self._candidates(f, interval)
        if cd.empty:
            return out
        cd = self._label(cd)
        cd["month"] = pd.DatetimeIndex(cd["date"]).to_period("M")
        for col in ("p_win", "ev", "kelly", "p_open", "ev_open"):
            cd[col] = np.nan
        cfg = BotConfig()
        cfg.execution.iv_multiplier = p["book_iv"]
        self._cfg = _engine().apply_overrides(cfg, self)
        self._pr_book = _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["book_iv"]))
        sig = np.zeros(len(f), dtype=int)
        tgt = np.full(len(f), np.nan)
        xsig = np.zeros(len(f), dtype=bool)
        stp = np.full(len(f), np.nan)
        rows: list = []
        for M in sorted(cd["month"].unique()):
            # walk-forward: the model for month M sees only candidates dated
            # before the first day of M (their trades closed that same day)
            tr = cd[pd.DatetimeIndex(cd["date"]) < M.start_time]
            te = cd.index[cd["month"] == M]
            ph, ev, kel, W, L = self._fit_predict(tr, cd.loc[te], tag=str(M))
            cd.loc[te, "p_win"] = ph
            cd.loc[te, "ev"] = ev
            cd.loc[te, "kelly"] = kel
            if p["lock_pct"] is not None:
                po, evo = self._fit_predict_open(tr, cd.loc[te], tag=str(M))
                cd.loc[te, "p_open"] = po
                cd.loc[te, "ev_open"] = evo
            self._book_month(cd.loc[te], sig, tgt, xsig, rows, stp=stp)
        book = pd.DataFrame(rows, columns=["row", "take", "why", "u_tgt", "pnl"]).groupby("row").last()
        cd = cd.join(book)
        out["signal"] = sig
        out["u_target"] = tgt
        out["u_stop"] = stp
        out["exit_signal"] = xsig
        self.diag = cd
        return out
