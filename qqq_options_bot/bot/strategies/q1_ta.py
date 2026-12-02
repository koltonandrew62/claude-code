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
  the flatten beats profit targets, option stops, trailing stops and
  underlying stops at VWAP / today's open / the impulse bar's open (the edge
  is in the fat right tail; targets cut it, stops get hit by noise).
* Setups (dev, 3 strikes ITM, hold to the flatten):
  - AFTERNOON IMPULSE: the 12:30 or 13:30 hourly bar (or the last two bars
    together) moves >= 1 implied s.d. of its own span -> the move tends to
    continue into the close ("market intraday momentum" / dealer gamma
    hedging: Gao-Han-Li-Zhou 2018, Baltussen-Da-Lammers-Martens 2021).
    +18% per trade at iv 1.0, +26% at iv 0.7, ~50% winners. Below 1 s.d.
    there is no continuation (-19%).
  - TREND DAY: at the 10:30 or 11:30 bar close the move from today's open is
    >= 1 s.d. (implied, scaled to the elapsed time) and price is on the trend
    side of VWAP, of the 9/21 EMAs and of yesterday's close. -3% per trade at
    iv 1.0, +2% at iv 0.85, +6% at iv 0.7, 40-50% winners: it is mainly the
    frequency provider for the monthly lock below. (At 10:30 a 1 s.d. move is
    ordinary: the opening hour has realized/implied ~1.0, so that bar is not
    used.)
  Everything else tried on 1h bars (prior-day levels, pivots, opening range,
  RSI, VWAP z-scores, gaps, daily mean reversion, first-hour direction,
  high realized-vol days, walk-forward logistic / gradient boosting on all of
  them) was at or below break-even at iv 1.0 out of sample.

Layers
------
1) TECHNICAL ANALYSIS proposes candidates at the close of each 1h bar:
   direction and timing from the two setups above, plus context (strength in
   implied s.d., trend alignment, new session extreme, realized-range regime)
   kept in the diagnostics.
2) QUANT estimates, per candidate, the probability that the trade ENDS IN
   PROFIT and its expected ROI, walk-forward per calendar month M using only
   candidates dated before the first day of M:
   * every historical candidate is labeled by simulating the exact trade with
     the engine's OptionPricer (ask in at the next open, bid out at the
     15:30 flatten open, $0.68/contract/side, IV = `plan_iv` x VXN);
   * probability table: class = setup x strength bin (< 1, 1-1.5, >= 1.5
     s.d.); P(win) is the Beta-binomial posterior of the class win rate and
     EV the shrunk mean ROI, each with a TA prior worth `prior_n` trades (in
     the first months there is no intraday history, so the prior decides);
   * `be_z`: Black-Scholes break-even hurdle -- the underlying move the strike
     needs by the flatten to cover spread, fees and decay, in implied s.d. of
     the holding period (bisection on the engine's bid); trades whose hurdle
     exceeds `max_be_z` are refused;
   * trade only if P(win) >= p_min and EV >= ev_min.
   (A walk-forward L2 logistic regression on the context features was tried
   instead of the table: it learned noise and blocked good impulses.)
3) MONEY MANAGEMENT (cash account, one position at a time):
   * fraction sizing at the engine's 50% ceiling: on $1,500 that buys one
     deep ITM contract ($400-700); deep ITM or nothing (no ATM fallback);
   * an afternoon impulse against an open morning position flips it;
   * monthly profit lock: once this month's realized P&L is above
     `month_lock_pct`, no new trades until next month; monthly loss cap:
     below -`month_loss_cap`, no new trades until next month. The strategy
     keeps its own book of closed trades with the engine's contract choice
     (bot.backtest.pick_contract), whole contracts, settled cash and pricing
     at `book_iv`; live, use the account's real month-to-date P&L. The lock
     does not create edge: it trades expected value for a higher chance that
     a month ends green (dev iv 1.0: 9/20 green months without it, 16/20
     with it; average month +18.3% without, +11.4% with).

No look-ahead: features at row i use bars <= i of the same day plus
prior-day values; labels need the rest of the day, so they only train LATER
months, and the lock / cap only count trades closed before the bar being
decided. The day's close time (13:00 half days) is calendar knowledge, as in
the engine.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import BotConfig, ExecutionConfig
from ..risk import RiskManager
from .base import ExitRules, Strategy


def _engine():
    """bot.backtest, imported lazily: it imports bot.strategies itself, so a
    module-level import would be circular when this file is registered."""
    from .. import backtest

    return backtest

DEFAULTS = dict(
    # --- TA setups (bar_in_day of the SIGNAL bar on 1h data; the trade
    # enters at the next bar's open)
    imp_bars=(3, 4),  # 12:30, 13:30 -> entries 13:30, 14:30
    imp_windows=(1, 2),  # impulse windows, in bars
    imp_cand=0.75,  # candidate threshold, implied s.d.
    # 10:30, 11:30 -> entries 11:30, 12:30. The 09:30 bar is left out: the
    # opening hour normally moves ~1 implied s.d. (realized/implied ~1.0 vs
    # ~0.55 later), so a 1 s.d. move by 10:30 is not yet a trend.
    trend_bars=(1, 2),
    trend_cand=0.75,
    strike_k=-3,  # strikes out of the money (-3 = deepest ITM in the engine)
    # protective stops on the underlying (thesis invalidation); None = hold
    trend_stop=None,  # "vwap": back through VWAP, "open": back through today's open
    imp_stop=None,  # "bar": back through the signal bar's open, "win": the impulse window's open
    # IV multiplier used to price the labels the quant layer learns from:
    # midway between the backtest default (1.0 x VXN) and the 0.65-0.7 x VXN
    # implied by the owner's real fill on 2026-12-01.
    plan_iv=0.85,
    book_iv=1.0,  # conservative pricing for the lock / cap bookkeeping
    flatten_min=15 * 60 + 45,
    # --- quant gate: probability table, class = setup x strength bin
    strength_bins=(1.0, 1.5),  # edges in implied s.d. (below / between / above)
    p_min=0.40,
    ev_min=0.0,
    max_be_z=0.5,  # refuse trades needing > 0.5 implied s.d. just to break even
    prior_n=20.0,  # weight of the TA prior, in pseudo-trades
    # (P(win), EV) TA priors per strength bin, used alone before any history
    prior_imp=((0.33, -0.10), (0.48, 0.05), (0.52, 0.10)),
    prior_trend=((0.42, -0.04), (0.47, 0.00), (0.47, 0.00)),
    # --- money management
    risk_fraction=0.50,  # engine ceiling; buys 1-2 deep ITM contracts on $1,500
    assumed_equity=1500.0,  # month-start equity for the bot's own book
    # None = deep ITM strike or no trade. A number = if the deep ITM strike is
    # not affordable, take the nearest-to-the-money strike whose ask is at
    # least this much (i.e. still in the money) instead.
    fallback_min_premium=None,
    month_lock_pct=0.02,  # None disables the monthly profit lock
    month_loss_cap=0.40,  # None disables the monthly loss cap
    flip_on_impulse=True,
)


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
                use_underlying_levels=True,
                exit_on_opposite=bool(p["flip_on_impulse"]),
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        k = int(p["strike_k"])
        self.prefer_otm_strikes = (k, k)
        fb = p["fallback_min_premium"]
        self.prefer_strict = fb is None  # deep ITM or nothing (no at-the-money fallback)
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": float(p["risk_fraction"]),
            "max_capital_pct": float(p["risk_fraction"]),
            "fraction_min_premium": 0.05 if fb is None else float(fb),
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
        wbest = np.abs(Z).argmax(axis=1)
        zimp = Z[np.arange(len(Z)), wbest]
        W_open = pd.concat([g["open"].shift(w - 1) for w in p["imp_windows"]], axis=1).to_numpy()
        win_open = W_open[np.arange(len(Z)), wbest]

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
        c["bin"] = np.searchsorted(np.asarray(p["strength_bins"], float), c["z"].to_numpy(), side="right")
        c["align"] = al.to_numpy()[idx] * direction
        hi_new = (close > prev_hi).to_numpy()[idx]
        lo_new = (close < prev_lo).to_numpy()[idx]
        c["newext"] = np.where(direction > 0, hi_new, lo_new).astype(float)
        c["rng"] = np.minimum(rng.to_numpy()[idx], 4.0)
        stop = np.full(len(idx), np.nan)
        if p["imp_stop"] == "bar":
            stop = np.where(imp, f["open"].to_numpy()[idx], stop)
        elif p["imp_stop"] == "win":
            stop = np.where(imp, win_open[idx], stop)
        if p["trend_stop"] == "vwap":
            stop = np.where(~imp, f["vwap"].to_numpy()[idx], stop)
        elif p["trend_stop"] == "open":
            stop = np.where(~imp, dopen.to_numpy()[idx], stop)
        # a stop must sit on the losing side of the signal close
        bad = (direction * (close.to_numpy()[idx] - stop)) <= 0
        c["u_stop"] = np.where(bad, np.nan, stop)
        return c

    # ------------------------------------------------------- trade pricing
    def _engine_arrays(self, f: pd.DataFrame, interval: int):
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        bt = _engine()
        # Half days (13:00 close) are calendar knowledge; the engine detects
        # them the same way (last bar of the session starts before 15:00).
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        day_close = {d: (bt.EARLY_CLOSE_MIN if m < 15 * 60 else bt.CLOSE_MIN) for d, m in last_bar.items()}
        cmin = np.array([day_close[d] for d in dates])
        last_of_day = np.r_[dates[1:] != dates[:-1], True]
        flat_lead = bt.CLOSE_MIN - self.params["flatten_min"]
        flatten_bar = ((mod + interval) > (cmin - flat_lead)) | last_of_day
        return mod, dates, cmin, flatten_bar

    def _strike(self, S: float, direction: int) -> float:
        k = int(self.params["strike_k"])
        return float(math.floor(S) + k) if direction > 0 else float(math.ceil(S) - k)

    def _price_candidates(self, f: pd.DataFrame, c: pd.DataFrame, interval: int) -> pd.DataFrame:
        """Break-even hurdle (uses only the signal bar and the clock) and the
        realized outcome of holding to the flatten (LABELS that need the rest
        of the day: they only train models for LATER months and, for the
        lock / cap, only count once the trade has closed)."""
        p = self.params
        bt = _engine()
        pr_plan = bt.OptionPricer(ExecutionConfig(iv_multiplier=p["plan_iv"]))
        self._pr_book = pr_book = bt.OptionPricer(ExecutionConfig(iv_multiplier=p["book_iv"]))
        fee = 0.68 / 100.0
        o = f["open"].to_numpy(float)
        cl = f["close"].to_numpy(float)
        iv = f["vix_prev"].to_numpy(float)
        mod, dates, cmin, flatten_bar = self._engine_arrays(f, interval)
        self._arr = (o, iv, mod, dates, cmin, flatten_bar)
        flat_lead = bt.CLOSE_MIN - p["flatten_min"]
        n = len(f)
        be, roi, roib, xi, ent = [], [], [], [], []

        hi = f["high"].to_numpy(float)
        lo = f["low"].to_numpy(float)
        xs, xm = [], []

        def _roi(pr, e, S_x, m_x, d):
            K = self._strike(o[e], d)
            a = pr.ask(o[e], K, max(cmin[e] - mod[e], 0), iv[e], d > 0)
            b = pr.bid(S_x, K, m_x, iv[e], d > 0)
            return ((b - a) * 100 - 2 * 0.68) / (a * 100 + 0.68), a

        for i, d, us in zip(c["i"].to_numpy(), c["dir"].to_numpy(), c["u_stop"].to_numpy()):
            is_call = d > 0
            # --- hurdle from the clock: entry at the next bar's open, exit at
            # the open of the engine's flatten bar.
            entry_start = mod[i] + interval
            k_flat = math.floor((cmin[i] - flat_lead - interval - 570) / interval) + 1
            flat_start = 570 + k_flat * interval
            if entry_start >= flat_start or not np.isfinite(iv[i]):
                be.append(np.nan); roi.append(np.nan); roib.append(np.nan); xi.append(-1); ent.append(np.nan)
                xs.append(np.nan); xm.append(np.nan)
                continue
            S0 = cl[i]
            K = self._strike(S0, d)
            m_entry = cmin[i] - entry_start
            m_exit = max(cmin[i] - flat_start, 0)
            target = pr_plan.ask(S0, K, m_entry, iv[i], is_call) + 2 * fee
            lo_s, hi_s = S0 - 40.0, S0 + 40.0
            for _ in range(40):  # bisection on the exit bid
                mid_s = 0.5 * (lo_s + hi_s)
                v = pr_plan.bid(mid_s, K, m_exit, iv[i], is_call)
                if (v >= target) if is_call else (v < target):
                    hi_s = mid_s
                else:
                    lo_s = mid_s
            sd_h = S0 * iv[i] * math.sqrt(max(m_entry - m_exit, 1) / (390.0 * 252.0))
            be.append((0.5 * (lo_s + hi_s) - S0) * d / sd_h)
            # --- labels: engine-exact entry at the next open; exit at the
            # flatten open, or inside a bar at the underlying stop (engine rule:
            # fill at the stop or the bar's open if it gapped through, priced
            # with the time left at the bar's midpoint).
            e = i + 1
            if e >= n or dates[e] != dates[i] or flatten_bar[e]:
                roi.append(np.nan); roib.append(np.nan); xi.append(-1); ent.append(np.nan)
                xs.append(np.nan); xm.append(np.nan)
                continue
            j, S_x, m_x = e, np.nan, np.nan
            while j < n and dates[j] == dates[i]:
                if j > e and flatten_bar[j]:
                    S_x, m_x = o[j], max(cmin[j] - mod[j], 0)
                    break
                if np.isfinite(us) and ((is_call and lo[j] <= us) or (not is_call and hi[j] >= us)):
                    S_x = min(us, o[j]) if is_call else max(us, o[j])
                    m_x = (max(cmin[j] - mod[j], 0) + max(cmin[j] - mod[j] - interval, 0)) / 2.0
                    break
                j += 1
            if not np.isfinite(S_x):
                roi.append(np.nan); roib.append(np.nan); xi.append(-1); ent.append(np.nan)
                xs.append(np.nan); xm.append(np.nan)
                continue
            roi.append(_roi(pr_plan, e, S_x, m_x, d)[0])
            rb, a = _roi(pr_book, e, S_x, m_x, d)
            roib.append(rb)
            ent.append(a)
            xi.append(j)
            xs.append(S_x)
            xm.append(m_x)
        c = c.copy()
        c["be_z"] = np.clip(be, -3, 3)
        c["roi"] = roi  # at plan_iv: what the quant layer learns from
        c["roi_book"] = roib  # at book_iv: lock / cap bookkeeping
        c["exit_i"] = xi
        c["entry_px"] = ent  # book-priced entry (for flips)
        c["exit_S"] = xs
        c["exit_m"] = xm
        return c

    def _book_open(self, r, equity: float, settled: float):
        """The engine's own contract choice and size for candidate r, entering
        at the next bar's open (bot.backtest.pick_contract, book pricing)."""
        o, iv, mod, dates, cmin, _ = self._arr
        e = int(r["i"]) + 1
        rm = RiskManager(self._cfg.risk, equity)
        rm.s.settled_cash = settled
        pick = _engine().pick_contract(int(r["dir"]), o[e], max(cmin[e] - mod[e], 0), iv[e], self._pr_book, self._cfg,
                             self.tier_order, rm, self)
        if pick is None:
            return None
        K, ask, dsz = pick
        return K, dsz.contracts, dsz.cost

    def _book_close(self, r, K: float, n: int, cost: float, j: int | None = None) -> float:
        """$ P&L of the booked trade: closed at the open of bar j (a flip), or
        at its labeled exit (flatten or stop) when j is None."""
        o, iv, mod, dates, cmin, _ = self._arr
        e = int(r["i"]) + 1
        if j is None:
            S_x, m_x = r["exit_S"], r["exit_m"]
        else:
            S_x, m_x = o[j], max(cmin[j] - mod[j], 0)
        b = self._pr_book.bid(S_x, K, m_x, iv[e], r["dir"] > 0)
        return n * (b * 100 - 0.68) - cost

    # --------------------------------------------------------------- quant
    def _fit_predict(self, tr: pd.DataFrame, te: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        """Probability table: P(win) and EV per class (setup x strength bin),
        Beta-binomial / shrunk-mean posteriors with the TA prior worth
        `prior_n` past trades. `tr` must only hold candidates dated before
        the month being predicted."""
        p = self.params
        n0 = p["prior_n"]
        tr = tr.dropna(subset=["roi"])
        p_hat = np.full(len(te), np.nan)
        ev_hat = np.full(len(te), np.nan)
        for imp in (0.0, 1.0):
            priors = p["prior_imp"] if imp else p["prior_trend"]
            for b, (p0, e0) in enumerate(priors):
                sel = (te["is_imp"].to_numpy() == imp) & (te["bin"].to_numpy() == b)
                if not sel.any():
                    continue
                past = tr.loc[(tr["is_imp"] == imp) & (tr["bin"] == b), "roi"]
                p_hat[sel] = ((past > 0).sum() + n0 * p0) / (len(past) + n0)
                ev_hat[sel] = (past.sum() + n0 * e0) / (len(past) + n0)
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
        c["pnl_taken"] = np.nan
        sig = np.zeros(len(f), dtype=int)
        lock, cap = p["month_lock_pct"], p["month_loss_cap"]
        cfg = BotConfig()
        cfg.execution.iv_multiplier = p["book_iv"]
        self._cfg = _engine().apply_overrides(cfg, self)
        for M in sorted(c["month"].unique()):
            # walk-forward: tables for month M see only candidates dated
            # before the first day of M (their outcomes closed that same day).
            tr = c[pd.DatetimeIndex(c["date"]) < M.start_time]
            te_idx = c.index[c["month"] == M]
            ph, eh = self._fit_predict(tr, c.loc[te_idx])
            c.loc[te_idx, "p_win"] = ph
            c.loc[te_idx, "ev"] = eh
            # Sequential pass through the month with the bot's own book:
            # dollars, the engine's contract choice and sizing, settled cash
            # (sale proceeds settle the next business day); only CLOSED trades
            # count for the lock / cap.
            eq0 = eq = float(p["assumed_equity"])
            settled, day = eq, None
            pending: list[tuple[int, float]] = []  # (exit bar, $ P&L) of open trades
            open_pos = None  # (candidate index, dir, exit bar, K, contracts, cost)
            for j in te_idx:
                r = c.loc[j]
                i = int(r["i"])
                for _, pnl in [t for t in pending if t[0] <= i]:
                    eq += pnl
                pending = [t for t in pending if t[0] > i]
                if r["date"] != day:  # new session: everything settled overnight
                    day, settled, open_pos = r["date"], eq, None
                if open_pos is not None and open_pos[2] <= i:
                    open_pos = None
                if lock is not None and eq / eq0 - 1 > lock:
                    continue
                if cap is not None and eq / eq0 - 1 < -cap:
                    continue
                if not (r["p_win"] >= p["p_min"] and r["ev"] >= p["ev_min"]):
                    continue
                if np.isnan(r["be_z"]) or r["be_z"] > p["max_be_z"]:
                    continue  # no entry before the flatten, or the hurdle is too high
                if open_pos is not None:
                    # only an afternoon impulse against the open trade flips it
                    if not (p["flip_on_impulse"] and r["is_imp"] and r["dir"] != open_pos[1]):
                        continue
                if r["exit_i"] < 0:
                    # the next bar is not in the data yet (live: the latest bar):
                    # the decision stands; the book is updated when it is known.
                    sig[i] = int(r["dir"])
                    open_pos = None
                    continue
                eq_now = eq
                flip = None
                if open_pos is not None:
                    k0, _, x0, K0, n0_, c0 = open_pos
                    pnl_flip = self._book_close(c.loc[k0], K0, n0_, c0, i + 1)
                    flip = (k0, x0, pnl_flip)
                    eq_now = eq + pnl_flip
                book = self._book_open(r, eq_now, settled)
                if flip is not None:  # the engine exits on the opposite signal either way
                    k0, x0, pnl_flip = flip
                    pending = [t for t in pending if t[0] != x0]
                    pending.append((i + 1, pnl_flip))
                    c.loc[k0, "pnl_taken"] = pnl_flip
                    open_pos = None
                sig[i] = int(r["dir"])
                if book is None:  # engine will not find an affordable contract
                    continue
                K, n_ct, cost = book
                settled -= cost
                pnl = self._book_close(r, K, n_ct, cost)
                c.loc[j, "take"] = True
                c.loc[j, "pnl_taken"] = pnl
                c.loc[j, "roi_taken"] = pnl / cost
                pending.append((int(r["exit_i"]), pnl))
                open_pos = (j, int(r["dir"]), int(r["exit_i"]), K, n_ct, cost)
        out["signal"] = sig
        rows = f.index[c["i"].to_numpy()]
        us = np.where(sig[c["i"].to_numpy()] != 0, c["u_stop"].to_numpy(), np.nan)
        out.loc[rows, "u_stop"] = us
        out.loc[rows, "p_win"] = c["p_win"].to_numpy()
        out.loc[rows, "ev"] = c["ev"].to_numpy()
        self.diag = c
        return out
