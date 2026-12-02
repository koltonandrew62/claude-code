"""q2_ta: technical-analysis setups, exit plans built to turn a correct
direction into a WIN, a walk-forward quant gate, and a month manager that
stops as soon as the month is green.

What the DEV research found (2024-01..2025-08, 1h bars, engine pricing)
-----------------------------------------------------------------------
* The engine prices 0DTE options at IV = prior-day VXN. After 10:30 QQQ's
  realized moves are only ~0.55-0.68 of that, so a long option held to the
  15:30 flatten loses in either direction (deep ITM -12%, ATM -33% at iv 1.0
  with a random direction), and even a PERFECT direction call wins only ~67%
  of the time (deep ITM): the option's time value has to be paid first.
* Direction on 1h bars is close to a coin flip: a walk-forward gradient
  boosting model on ~20 TA features had a top decile of -8% per trade. The
  robust directional edge is late-day momentum: a 12:30 or 13:30 bar (or the
  last two bars) that moves >= 1 implied s.d. keeps going into the close
  (deep ITM held to the flatten: +18% per trade, 53% winners, positive in
  2024 and 2025 separately). Realized vol after such a bar is ~1x implied, so
  the option is no longer over-priced. Morning trend days (>= 1 s.d. from the
  open, price on the trend side of VWAP, the 9/21 EMAs and yesterday's close)
  are about break-even when held to the flatten.
* Trade structure decides the win rate. A dollar profit target on QQQ
  (u_target) is touched by the 1h highs / lows long before the close: trend
  setups with a $30 target win ~74% (vs 42% held to the flatten); a close-based
  exit when QQQ closes a bar >= 1 bar-s.d. against the entry (exit_signal)
  cuts the losers' tail without touching that win rate. Deep ITM (3 strikes in
  the money) needs the smallest QQQ move per dollar of profit and keeps the
  most value when wrong, so it is always the contract. Option-% stops,
  trailing stops and the $50 ratchet lowered both the win rate and the EV
  (on 1h bars the stop is checked before the target and noise hits it).
* A month is a gauntlet success if it ends green. With a monthly lock (no new
  trades once the month is up) the month is mostly decided by its first trade,
  so the first trade uses the high-probability target plan; after a loss the
  bot switches to the plans with the best expected value (impulses held to
  the flatten, trend days held with a QQQ stop) to win the month back.
  Measured on 21-trading-day windows starting on every DEV day (walk-forward
  tables, the bot's own engine-exact book), this raises P(green month) from
  ~0.76 (holding every trade, with the same lock) to ~0.87 at iv 1.0 (~0.92 at
  iv 0.7); the price is expected value: the average window falls from +6.6% to
  +4.6% (still positive).

Layers
------
1) TECHNICAL ANALYSIS proposes candidates at the close of a 1h bar (entry at
   the next bar's open):
   * IMPULSE (12:30 / 13:30 bars): the larger of the 1-bar and 2-bar log moves
     in implied s.d. of that span >= `imp_cand`; direction = the move's sign.
   * TREND (10:30 / 11:30 bars): move from today's open >= `trend_cand` implied
     s.d. of the elapsed time, with price on the trend side of VWAP, the 9/21
     EMAs and yesterday's close (multi-timeframe alignment).
   Class = setup x strength bin (< 1.5, >= 1.5 s.d.).
2) TRADE STRUCTURE: always 3 strikes ITM (strict), one position. The exit plan
   menu depends on the month's state (its realized P&L):
   * "target" mode (the month needs <= `tgt_max` dollars, e.g. its first trade):
     trend setups: a QQQ target worth what the month needs + `margin` dollars
     (u_target priced with the flatten's time value, so any earlier touch pays
     more) plus the close-based exit, or hold with a QQQ stop; impulses: a
     target of at least `imp_tmin` dollars, or hold to the flatten.
   * "recovery" mode (the month is down more than that): impulses held to the
     flatten; trend setups held with a QQQ stop `sk` implied s.d. away.
3) QUANT gate, walk-forward per calendar month M using only candidates dated
   before the first day of M:
   * every historical candidate is meta-labelled under every exit plan
     (hold; hold + stop; dollar targets $25/$50/$100/$200 + close exit) by
     simulating the exact trade with the engine's OptionPricer at `plan_iv`
     (ask in at the next open, bid out, $0.68/contract/side, the engine's
     stop-before-target and flatten rules, 3 strikes ITM, 1 contract);
   * per class x plan: P(win) = Beta-binomial posterior and EV = shrunk mean
     ROI. Priors worth `prior_n` trades: P from barrier math (driftless
     Brownian motion at implied vol: P(touch target) = 2(1-N(dist/sd)),
     P(hold ends past break-even) = 1-N(be/sd)), EV 0;
   * hold plans trade only if P(win) >= `p_hold` and EV >= `ev_hold` (0);
     target plans only if P(win) >= `p_tgt` and EV >= `ev_tgt`; the month's
     first trade needs P(win) >= `p_open` during its first `open_wait_days`
     trading days (wait for a high-probability opener); among the plans that
     pass, the bot takes the highest utility P(win) + `lam` x EV;
   * `ev_tgt` < 0 lets the month's opening target trade give up up to that
     much ROI in exchange for the high win probability (it is roughly the
     round-trip spread + fees). It is a month-level bet, so it is allowed only
     while the bot's own walk-forward track record (sum of the realized P&L of
     all previous months, each traded with tables fit before it) is >= 0.
4) MONEY MANAGEMENT (cash account, one position, deep ITM or nothing): fraction
   sizing at 45% of equity = one deep ITM contract (up to $6.74 at $1,500;
   two contracts would double the loss of a failed opener and make the
   month's recovery twice as hard: rolling P(green) 0.84 at 50% vs 0.87 at
   45%); month lock: no new trades once realized month P&L > `lock_pct` of
   the month's start equity; loss cap `cap_pct`. The bot keeps its own book
   with the engine's RiskManager / pick_contract / OptionPricer (at
   `book_iv`; it matched the engine's gauntlet trade for trade); live, use the
   account's real month-to-date P&L.

DEV gauntlet (defaults, 1h, $1,500 fresh each month)
---------------------------------------------------
iv 1.0: 20/20 months green, streak 20, 21 trades, 95.2% winners, average
        month +6.3% (sum +126%), worst month +0.4%.
iv 0.7: 20/20, streak 20, 21 trades, 95.2% winners, average month +7.8%.
Honest expectation: 19 of the 20 months were decided by a winning first
trade, but over all DEV windows the first trade wins ~70% and the month ends
green ~87% of the time (iv 1.0; ~92% at iv 0.7), with failing windows losing
~21% on average. The structure, thresholds and sizing were chosen on DEV
(the tables themselves are walk-forward), so DEV is in-sample for them.
Walk-forward calibration of the tables on DEV: predicted P(win) 0.66 ->
realized 0.72, 0.74 -> 0.76, 0.81 -> 0.80.

No look-ahead: candidate features use bars <= i of the same day plus prior-day
values (build_features); target / stop levels use the signal bar's close and
the clock only; the close-based exit uses closes of bars after the entry;
labels need the rest of the day, so they only train LATER months; the book
counts only trades closed at or before the decision bar. Half days (13:00
close) are calendar knowledge, as in the engine.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import BotConfig, ExecutionConfig
from ..options_math import _ncdf
from ..risk import RiskManager
from .base import ExitRules, Strategy


def _engine():
    """bot.backtest, imported lazily (it imports bot.strategies itself)."""
    from .. import backtest

    return backtest


FEE = 0.68  # $ per contract per side
YEAR_MIN = 390.0 * 252.0
T_GRID = (25.0, 50.0, 100.0, 200.0)
# label plans: name -> (dollar target per contract or None, QQQ stop?, close exit?)
PLANS = {"hold": (None, False, False), "hold_s": (None, True, False)}
PLANS.update({f"t{int(T)}": (T, False, True) for T in T_GRID})

DEFAULTS = dict(
    # --- TA candidates (bar_in_day of the SIGNAL bar on 1h data)
    imp_bars=(3, 4),  # 12:30, 13:30 bars -> entries 13:30, 14:30
    imp_windows=(1, 2),
    imp_cand=1.0,
    trend_bars=(1, 2),  # 10:30, 11:30 bars -> entries 11:30, 12:30
    trend_cand=1.0,
    strength_bins=(1.5,),
    strike_k=-3,  # 3 strikes in the money (deepest the engine scans)
    flatten_min=15 * 60 + 45,
    # --- trade structure
    margin=30.0,  # $ the month should end up by, on top of what it has lost
    tgt_max=100.0,  # target mode while the month needs at most this many $
    imp_tmin=50.0,  # smallest $ target per contract offered for impulses
    trd_tmin=0.0,  # smallest $ target per contract offered for trend setups
    cx=1.0,  # close-based exit of target trades: close >= cx bar-s.d. against the entry
    sk=0.5,  # QQQ stop of recovery trend trades, implied s.d. of the rest of the day
    # --- quant layer
    plan_iv=0.85,  # IV multiplier for the labels (gauntlet 1.0, owner's real fill ~0.7)
    book_iv=1.0,  # conservative pricing for the bot's own month book
    prior_n=20.0,
    p_hold=0.40,
    ev_hold=0.0,
    p_tgt=0.65,
    ev_tgt=-0.05,
    lam=1.5,  # plan utility = P(win) + lam x EV (ROI)
    p_open=0.60,  # min P(win) of the month's first trade (None = p_hold / p_tgt only)
    open_wait_days=10,  # ... applied during the month's first N trading days
    # --- money management
    risk_fraction=0.45,  # one deep ITM contract up to $6.74 at $1,500 (never two at normal prices)
    assumed_equity=1500.0,
    lock_pct=0.0,  # stop once realized month P&L > lock_pct x start equity
    house=False,  # True: also allow impulse holds whose whole premium fits in the month's cushion
    cap_pct=0.60,  # stop once realized month P&L < -cap_pct x start equity
)


def _day_open(f: pd.DataFrame) -> pd.Series:
    return f["open"].where(f["bar_in_day"] == 0).groupby(f["date"]).ffill()


class Q2TA(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="q2_ta",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=True,
                exit_on_opposite=False,
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        k = int(p["strike_k"])
        self.prefer_otm_strikes = (k, k)
        self.prefer_strict = True  # deep ITM or no trade
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": float(p["risk_fraction"]),
            "max_capital_pct": float(p["risk_fraction"]),
            "fraction_min_premium": 0.05,
            "fraction_max_premium": 20.0,
            "daily_max_loss_pct": 0.60,
        }
        self.diag: pd.DataFrame | None = None
        self.book: pd.DataFrame | None = None

    # ---------------------------------------------------------------- utils
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60)

    def _arrays(self, f: pd.DataFrame, interval: int) -> None:
        bt = _engine()
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        day_close = {d: (bt.EARLY_CLOSE_MIN if m < 15 * 60 else bt.CLOSE_MIN) for d, m in last_bar.items()}
        cmin = np.array([day_close[d] for d in dates])
        last_of_day = np.r_[dates[1:] != dates[:-1], True]
        flat_lead = bt.CLOSE_MIN - self.params["flatten_min"]
        self.A = dict(
            o=f["open"].to_numpy(float), h=f["high"].to_numpy(float), l=f["low"].to_numpy(float),
            c=f["close"].to_numpy(float), iv=f["vix_prev"].to_numpy(float), mod=mod, dates=dates, cmin=cmin,
            flat=((mod + interval) > (cmin - flat_lead)) | last_of_day, interval=interval, idx=f.index,
        )

    def _m_open(self, j: int) -> float:
        A = self.A
        return float(max(A["cmin"][j] - A["mod"][j], 0))

    def _m_mid(self, j: int) -> float:
        A = self.A
        mo = max(A["cmin"][j] - A["mod"][j], 0)
        me = max(A["cmin"][j] - (A["mod"][j] + A["interval"]), 0)
        return (mo + me) / 2.0

    def _flat_bar(self, e: int) -> int:
        """Bar at whose open the engine flattens a trade entered at bar e
        (labels only: uses the data's later bars)."""
        j = e + 1
        while not self.A["flat"][j]:
            j += 1
        return j

    def _flat_min(self, i: int) -> int:
        """Clock time (minutes) of the open of the bar at which the engine
        flattens, for the session of bar i: calendar + clock only."""
        A = self.A
        lead = _engine().CLOSE_MIN - self.params["flatten_min"]
        k = math.floor((A["cmin"][i] - lead - A["interval"] - 570) / A["interval"]) + 1
        return 570 + k * A["interval"]

    def _tradeable(self, i: int) -> bool:
        """An entry at the next bar's open happens before the flatten bar."""
        A = self.A
        return (A["mod"][i] + A["interval"]) < self._flat_min(i) and bool(np.isfinite(A["iv"][i]))

    def _strike(self, S: float, d: int) -> float:
        k = int(self.params["strike_k"])
        return float(math.floor(S) + k) if d > 0 else float(math.ceil(S) - k)

    def _bar_sd(self, i: int) -> float:
        A = self.A
        return A["c"][i] * A["iv"][i] * math.sqrt(A["interval"] / YEAR_MIN)

    # ------------------------------------------------------------------ TA
    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        p = self.params
        g = f.groupby("date")
        vix = f["vix_prev"]
        close = f["close"]
        bar = f["bar_in_day"].to_numpy()
        ok_iv = np.isfinite(vix.to_numpy())
        zs = []
        for w in p["imp_windows"]:
            w_open = g["open"].shift(w - 1)  # open of the bar w-1 bars back (same day)
            zs.append(np.log(close / w_open) / (vix * np.sqrt(interval * w / YEAR_MIN)))
        Z = pd.concat(zs, axis=1).fillna(0.0).to_numpy()
        zimp = Z[np.arange(len(Z)), np.abs(Z).argmax(axis=1)]
        dopen = _day_open(f)
        elapsed = f["min_from_open"] + interval
        ztr = (np.log(close / dopen) / (vix * np.sqrt(elapsed / YEAR_MIN))).to_numpy()
        tdir = np.sign(ztr)
        aligned = (
            (np.sign(close - f["vwap"]).to_numpy() == tdir)
            & (np.sign(f["ema_fast"] - f["ema_slow"]).to_numpy() == tdir)
            & (np.sign(close - f["pdc"]).to_numpy() == tdir)
        )
        is_imp = np.isin(bar, p["imp_bars"]) & (np.abs(zimp) >= p["imp_cand"]) & ok_iv
        is_tr = np.isin(bar, p["trend_bars"]) & (np.abs(ztr) >= p["trend_cand"]) & aligned & ok_iv & ~is_imp
        idx = np.flatnonzero(is_imp | is_tr)
        imp = is_imp[idx]
        z = np.where(imp, np.abs(zimp[idx]), np.abs(ztr[idx]))
        c = pd.DataFrame({
            "i": idx,
            "date": f["date"].to_numpy()[idx],
            "sbar": bar[idx],
            "dir": np.where(imp, np.sign(zimp[idx]), tdir[idx]).astype(int),
            "imp": imp.astype(int),
            "z": np.minimum(z, 3.0),
        })
        c["bin"] = np.searchsorted(np.asarray(p["strength_bins"], float), c["z"].to_numpy(), side="right")
        c["setup"] = np.where(c["imp"] == 1, "impulse", "trend")
        return c

    # ------------------------------------------------------- trade pricing
    def _target_S(self, pr, S0, K, d, iv, ask, need_ps, m_ref) -> float:
        """QQQ level at which the engine's exit bid (m_ref minutes left) is
        ask + need_ps (bisection)."""
        call = d > 0
        goal = ask + need_ps
        lo, hi = (S0 - 2.0, S0 + 80.0) if call else (S0 - 80.0, S0 + 2.0)
        for _ in range(40):
            mid = 0.5 * (lo + hi)
            if (pr.bid(mid, K, m_ref, iv, call) >= goal) == call:
                hi = mid
            else:
                lo = mid
        return hi if call else lo

    def _levels(self, pr, i: int, d: int, n: int, T: float | None, stop: bool):
        """u_target / u_stop for a signal at bar i (entry at i+1), from the
        signal bar's close and the clock only. T = $ for all n contracts."""
        A, p = self.A, self.params
        S0, iv = A["c"][i], A["iv"][i]
        K = self._strike(S0, d)
        m_e = float(max(A["cmin"][i] - (A["mod"][i] + A["interval"]), 0))  # at the entry open
        m_f = float(max(A["cmin"][i] - self._flat_min(i), 0))  # at the flatten open
        sd = S0 * iv * math.sqrt(max(m_e - m_f, 1.0) / YEAR_MIN)
        u_t = u_s = float("nan")
        if T is not None:
            ask = pr.ask(S0, K, m_e, iv, d > 0)
            # priced at the flatten's time value: any earlier touch pays more
            u_t = self._target_S(pr, S0, K, d, iv, ask, (T / max(n, 1) + 2 * FEE) / 100.0, m_f)
        if stop:
            u_s = S0 - d * p["sk"] * sd
        return u_t, u_s, sd

    def _simulate(self, pr, e: int, d: int, K: float, u_t: float, u_s: float, cx: float | None):
        """Engine rules for one position entered at the open of bar e:
        intrabar u_stop (first) / u_target, the close-based exit (decided at a
        bar's close, filled at the next open) and the flatten. Returns
        (ask, exit price per share, exit bar, reason, bar of the exit signal)."""
        A = self.A
        call = d > 0
        iv = A["iv"][e]
        S_in = A["o"][e]
        ask = pr.ask(S_in, K, self._m_open(e), iv, call)
        sdb = self._bar_sd(e - 1)
        j, pend = e, -1
        while True:
            if j >= len(A["o"]):  # the data ends with the trade still open (live: latest bar)
                return ask, float("nan"), j, "open", pend
            if j > e and (A["flat"][j] or pend >= 0):
                return ask, pr.bid(A["o"][j], K, self._m_open(j), iv, call), j, ("flatten" if pend < 0 else "close_exit"), pend
            mm = self._m_mid(j)
            fav, adv = (A["h"][j], A["l"][j]) if call else (A["l"][j], A["h"][j])
            if np.isfinite(u_s) and ((call and adv <= u_s) or (not call and adv >= u_s)):
                S_hit = min(u_s, A["o"][j]) if call else max(u_s, A["o"][j])
                return ask, max(pr.bid(S_hit, K, mm, iv, call), 0.0), j, "stop", -1
            if np.isfinite(u_t) and ((call and fav >= u_t) or (not call and fav <= u_t)):
                return ask, pr.bid(u_t, K, mm, iv, call), j, "target", -1
            if cx is not None and (A["c"][j] - S_in) * d <= -cx * sdb:
                pend = j
            j += 1

    def _label(self, c: pd.DataFrame) -> pd.DataFrame:
        """Meta-labels: ROI of every exit plan for every candidate at plan_iv
        (1 contract), plus barrier-math priors. Labels use the rest of the
        day: they only train months that start after the trade closed."""
        p, A = self.params, self.A
        pr = _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["plan_iv"]))
        n = len(A["o"])
        rows = []
        for i, d in zip(c["i"].to_numpy(), c["dir"].to_numpy()):
            e = i + 1
            rec = {f"{k}_{name}": np.nan for name in PLANS for k in ("roi", "p0")}
            rec["labeled"] = False
            if self._tradeable(i):
                # priors: signal close + clock only (also known live, before the next bar)
                S0, iv0 = A["c"][i], A["iv"][i]
                m_e = float(max(A["cmin"][i] - (A["mod"][i] + A["interval"]), 0))
                m_f = float(max(A["cmin"][i] - self._flat_min(i), 0))
                Kp = self._strike(S0, d)
                a0 = pr.ask(S0, Kp, m_e, iv0, d > 0)
                be = self._target_S(pr, S0, Kp, d, iv0, a0, 2 * FEE / 100.0, m_f)
                lv = {}
                for name, (T, st, xc) in PLANS.items():
                    lv[name] = u_t, u_s, sd = self._levels(pr, i, d, 1, T, st)
                    if T is not None:  # P(touch the target before the flatten)
                        p0 = 2.0 * (1.0 - _ncdf(abs(u_t - S0) / sd))
                    else:  # P(QQQ ends past the option's break-even)
                        p0 = 1.0 - _ncdf((be - S0) * d / sd)
                    rec[f"p0_{name}"] = p0 * (0.9 if (st or xc) else 1.0)
                # labels: the exact trade from the next open (needs the rest of the day)
                if e < n and A["dates"][e] == A["dates"][i] and not A["flat"][e]:
                    K = self._strike(A["o"][e], d)
                    for name, (T, st, xc) in PLANS.items():
                        u_t, u_s, _ = lv[name]
                        ask, x, j, why, _ = self._simulate(pr, e, d, K, u_t, u_s, p["cx"] if xc else None)
                        rec[f"roi_{name}"] = ((x - ask) * 100 - 2 * FEE) / (ask * 100 + FEE)
                    rec["labeled"] = True
            rows.append(rec)
        return pd.concat([c, pd.DataFrame(rows, index=c.index)], axis=1)

    # --------------------------------------------------------------- quant
    def _fit(self, tr: pd.DataFrame) -> dict:
        """Class statistics (wins, n, sum ROI) per class x plan from training
        candidates (dated before the month being traded)."""
        tr = tr[tr["labeled"] == True]  # noqa: E712
        stats = {}
        for (imp, b), g in tr.groupby(["imp", "bin"]):
            for name in PLANS:
                r = g[f"roi_{name}"].dropna()
                stats[(int(imp), int(b), name)] = (float((r > 0).sum()), float(len(r)), float(r.sum()))
        return stats

    def _posterior(self, stats: dict, r, name: str) -> tuple[float, float]:
        n0 = self.params["prior_n"]
        w, n, s = stats.get((int(r["imp"]), int(r["bin"]), name), (0.0, 0.0, 0.0))
        p0 = float(r[f"p0_{name}"]) if np.isfinite(r[f"p0_{name}"]) else 0.5
        return (w + n0 * p0) / (n + n0), s / (n + n0)  # EV prior 0

    def _target_posterior(self, stats: dict, r, T: float) -> tuple[float, float]:
        """P(win) / EV of a dollar target T per contract, log-interpolated on
        the label grid."""
        g = np.asarray(T_GRID)
        Tq = min(max(T, g[0]), g[-1])
        k = min(max(int(np.searchsorted(g, Tq, side="left")), 1), len(g) - 1)
        w = (math.log(Tq) - math.log(g[k - 1])) / (math.log(g[k]) - math.log(g[k - 1]))
        p0, e0 = self._posterior(stats, r, f"t{int(g[k - 1])}")
        p1, e1 = self._posterior(stats, r, f"t{int(g[k])}")
        return (1 - w) * p0 + w * p1, (1 - w) * e0 + w * e1

    # --------------------------------------------------------- the book
    def _setup_book(self) -> None:
        p = self.params
        bt = _engine()
        cfg = BotConfig()
        cfg.execution.iv_multiplier = p["book_iv"]
        cfg.risk.starting_equity = p["assumed_equity"]
        self._cfg = bt.apply_overrides(cfg, self)
        self._pr_book = bt.OptionPricer(self._cfg.execution)

    def _run_period(self, cm: pd.DataFrame, stats: dict, allow_neg: bool, pdays: list, label: str):
        """One fresh account period (a calendar month in the gauntlet): walk
        the period's candidates in time order with the bot's own book, decide
        each one, write the signals into self.S. Returns (period P&L, book
        rows, decisions)."""
        p, A, bt = self.params, self.A, _engine()
        cfg, pr_book = self._cfg, self._pr_book
        S = self.S
        dec, book = {}, []
        rm = RiskManager(cfg.risk, p["assumed_equity"])
        eq0 = p["assumed_equity"]
        day, pos = None, None
        n_closed, tday = 0, -1  # trades closed this period; trading-day index in the period
        for j, r in cm.sort_values("i").iterrows():
            i, d = int(r["i"]), int(r["dir"])
            if pos is not None and pos["exit_bar"] <= i:
                rm.on_close(pos["cost"], pos["proceeds"], pos["exit_date"])
                pos, n_closed = None, n_closed + 1
            if r["date"] != day:
                if pos is not None:  # cannot happen (flatten), kept for safety
                    rm.on_close(pos["cost"], pos["proceeds"], pos["exit_date"])
                    pos, n_closed = None, n_closed + 1
                day = r["date"]
                tday = pdays.index(pd.Timestamp(day).date())
                rm.start_day(pd.Timestamp(day).date())
            if pos is not None or not self._tradeable(i):
                continue
            pnl_m = rm.s.equity - eq0
            green = p["lock_pct"] is not None and pnl_m > p["lock_pct"] * eq0
            if green and not p["house"]:
                continue  # month is green: locked
            if p["cap_pct"] is not None and pnl_m < -p["cap_pct"] * eq0:
                continue
            e = i + 1
            t_entry = A["idx"][i] + pd.Timedelta(minutes=int(A["interval"]))
            ok, _ = rm.can_open(t_entry.to_pydatetime())
            if not ok:
                continue
            # --- trade structure from the month's state
            need = max(-pnl_m, 0.0) + p["margin"]
            m_e = float(max(A["cmin"][i] - (A["mod"][i] + A["interval"]), 0))
            pick_est = bt.pick_contract(d, A["c"][i], m_e, A["iv"][i], pr_book, cfg,
                                        self.tier_order, rm, self)
            n_est = pick_est[2].contracts if pick_est is not None else 1
            if green:
                # house money only: the whole premium must fit in the month's cushion,
                # so even a total loss leaves the month green; best-EV hold plans only
                cost_est = pick_est[2].cost if pick_est is not None else np.inf
                if r["imp"] != 1 or cost_est >= pnl_m - p["lock_pct"] * eq0:
                    continue
            target_mode = need <= p["tgt_max"] and not green
            opener = n_closed == 0
            # exit-plan menu: (name, $ target for all contracts or None, QQQ stop?, close exit)
            if r["imp"] == 1:
                menu = [("hold", None, False, None)]
                if target_mode:
                    menu.append(("t", max(need, p["imp_tmin"] * n_est), False, p["cx"]))
            else:
                menu = [("hold_s", None, True, None)]
                if target_mode:
                    menu.append(("t", max(need, p["trd_tmin"] * n_est), False, p["cx"]))
            # --- quant: P(win) / EV per plan, gate, then the best utility
            best = None
            scored = []
            for name, T, stop, cx in menu:
                if T is None:
                    pw, ev = self._posterior(stats, r, name)
                    p_req = p["p_hold"]
                    if opener and p["p_open"] is not None and tday < p["open_wait_days"]:
                        p_req = max(p_req, p["p_open"])  # wait for a high-probability opener
                    take = pw >= p_req and ev >= p["ev_hold"]
                else:
                    pw, ev = self._target_posterior(stats, r, T / n_est)
                    name = f"t{int(round(T / n_est))}"
                    take = pw >= p["p_tgt"] and ev >= (p["ev_tgt"] if allow_neg else max(p["ev_tgt"], 0.0))
                scored.append((name, round(pw, 3), round(ev, 3), take))
                if take and (best is None or pw + p["lam"] * ev > best[0]):
                    best = (pw + p["lam"] * ev, name, T, stop, cx, pw, ev)
            dec[j] = (None if best is None else best[1], scored, need)
            if best is None:
                continue
            _, plan, T, stop, cx, pw, ev = best
            u_t, u_s, _ = self._levels(pr_book, i, d, n_est, T, stop)
            S["sig"][i], S["u_tg"][i], S["u_st"][i], S["pw"][i], S["ev"][i] = d, u_t, u_s, pw, ev
            # --- book: the engine's fill at the next open, sized by the engine
            if e >= len(A["o"]):
                continue  # the next bar is not in the data yet (live: the latest bar)
            pick = bt.pick_contract(d, A["o"][e], self._m_open(e), A["iv"][e], pr_book, cfg,
                                    self.tier_order, rm, self)
            if pick is None:
                continue
            K, _, dsz = pick
            rm.on_open(dsz.cost)
            _, x, jx, why, jsig = self._simulate(pr_book, e, d, K, u_t, u_s, cx)
            if jsig >= 0:
                S["ex"][jsig] = True  # close-based exit: decided at that bar's close
            if why == "open":  # still open at the end of the data: nothing more to decide
                pos = dict(exit_bar=jx, cost=dsz.cost, proceeds=np.nan, exit_date=None)
                continue
            proceeds = dsz.contracts * (x * 100 - FEE)
            pos = dict(exit_bar=jx, cost=dsz.cost, proceeds=proceeds, exit_date=A["idx"][jx].date())
            book.append(dict(month=label, i=i, entry=A["idx"][e], exit=A["idx"][jx], dir=d, setup=r["setup"],
                             z=round(float(r["z"]), 2), plan=plan, p_win=round(pw, 3), ev=round(ev, 3),
                             need=round(need, 2), contracts=dsz.contracts, pnl=round(proceeds - dsz.cost, 2),
                             why=why))
        if pos is not None and pos["exit_date"] is not None:
            rm.on_close(pos["cost"], pos["proceeds"], pos["exit_date"])
        return rm.s.equity - eq0, book, dec

    # ------------------------------------------------------------ generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        interval = self._interval(f)
        out = pd.DataFrame(index=f.index)
        for col in ("signal",):
            out[col] = 0
        for col in ("u_target", "u_stop", "p_win", "ev"):
            out[col] = np.nan
        out["exit_signal"] = False
        self._arrays(f, interval)
        c = self._candidates(f, interval)
        if c.empty:
            return out
        c = self._label(c)
        c["month"] = pd.DatetimeIndex(c["date"]).to_period("M")
        self._setup_book()
        nf = len(f)
        self.S = dict(sig=np.zeros(nf, dtype=int), u_tg=np.full(nf, np.nan), u_st=np.full(nf, np.nan),
                      pw=np.full(nf, np.nan), ev=np.full(nf, np.nan), ex=np.zeros(nf, dtype=bool))
        dec, book = {}, []
        track = 0.0  # walk-forward record: realized P&L of all previous months
        for M in sorted(c["month"].unique()):
            # tables for month M: only candidates dated before its first day
            stats = self._fit(c[pd.DatetimeIndex(c["date"]) < M.start_time])
            pdays = sorted(set(d for d in self.A["dates"] if pd.Timestamp(d).to_period("M") == M))
            pnl, bk, dc = self._run_period(c[c["month"] == M], stats, track >= 0.0, pdays, str(M))
            book += bk
            dec.update(dc)
            track += pnl
        sig, u_tg, u_st = self.S["sig"], self.S["u_tg"], self.S["u_st"]
        pw_out, ev_out, ex_sig = self.S["pw"], self.S["ev"], self.S["ex"]
        out["signal"] = sig
        out["u_target"] = u_tg
        out["u_stop"] = u_st
        out["p_win"] = pw_out
        out["ev"] = ev_out
        out["exit_signal"] = ex_sig
        dd = pd.DataFrame.from_dict(dec, orient="index", columns=["plan", "menu", "need"])
        self.diag = c.join(dd)
        self.book = pd.DataFrame(book)
        return out
