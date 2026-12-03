"""cheap_expected_move: buy CHEAP 0DTE QQQ calls and puts (at the money to 3
strikes out of the money) in the hours when the move QQQ is expected to make
is large next to the move the option's price implies; one-hour holds, so the
cash recycles and several trades fit in one day.

RULEBOOK (every rule the strategy applies; parameter names in brackets)
=======================================================================
1. Bars. Hourly bars aligned to 09:30 only [BAR_MIN = 60]; any other spacing
   gives no signals (live: run with --interval 60). Why: the forecast and the
   implied move are per clock hour.
2. Signal bars. The bars starting 09:30, 10:30, 11:30, 12:30 and 13:30
   [signal_bars, minutes after the open: 0, 60, 120, 180, 240]. The engine
   buys at the next bar's open (10:30 .. 14:30), only inside
   RiskConfig.first_entry_time .. last_entry_time and before
   RiskConfig.flatten_time; the 14:30 bar leaves no full bar before the
   flatten.
3. Expected move (the volatility forecast). For each signal bar:
     implied s.d. of one hour  s = yesterday's VXN close x sqrt(60 / minutes
                                   per year) (what the option is priced on);
     realized ratios (Parkinson s.d. per hour from bar high/low, over s):
       today so far, the last bar, the previous session, and an EWMA of
       earlier sessions [rv_halflife = 5 sessions];
     x = forecast log(realized s.d. of the NEXT hour / s) = ridge regression
       [har_ridge = 1.0] on the logs of the four ratios plus one dummy per
       signal hour, fitted only on signal bars of earlier sessions (HAR-style
       walk-forward); no forecast before [har_min_days = 20] sessions.
   Why: realized volatility clusters (a wild morning predicts a wild
   afternoon), while the option is priced off yesterday's implied volatility.
4. Cheapness score. Black-Scholes: holding an at-the-money option for h hours
   with T hours left earns gamma ~ forecast variance and pays theta ~ implied
   variance; as a share of its price that is
       v = 0.5 x (h / T) x (e^(2x) - 1),
   h = the hold (rule 7), T = hours from the entry bar's open to 16:00.
   v > 0 means the option is cheap for the expected move. Why: one number
   that puts every hour of the day on the same footing (late-day options are
   far more sensitive to the variance gap).
5. Direction. Two modes per signal bar [modes]: "trend" buys in the
   direction of the day so far (QQQ above today's open -> call, below ->
   put); "fade" buys against it. No trade when QQQ is exactly at today's open.
   Which one trades is decided by rule 6 (walk-forward), not fixed.
6. Edge gate (walk-forward calibration, engine-exact labels). Every past
   candidate (bar x mode) is labelled with the ROI of the exact engine trade:
   the rule-8 strike bought at the next bar's ask, the rule-7 exits, fees =
   ExecutionConfig.commission_per_contract + fees_per_contract per side,
   priced at the EXPENSIVE end of the test range [label_iv_mult = 1.0,
   label_slippage = 0.03]. Per mode, a Bayesian linear regression
   ROI = w0 + w1 x v with prior "break even, no slope" worth [prior_n = 10]
   trades (noise variance shrunk toward the pooled label variance; slope
   prior scaled by the pooled variance of v) is fitted on candidates of
   sessions strictly before the candidate's own. A candidate trades only if
   its predicted ROI is > 0; if both modes of a bar pass (opposite
   directions), the higher predicted ROI wins. Why: the trade must have a
   positive expected return after costs at expensive prices, estimated only
   from the past; a mode that stops paying switches itself off.
7. Exits (quick, so cash recycles): time stop [hold_min = 60] - sold at the
   open of the bar after the entry bar; RiskConfig.flatten_time (15:45) for
   anything still open. No % stop, no profit target, no QQQ stop, no exit on
   an opposite signal (a one-hour hold ends first). Why: on dev labels every
   stop tried (bar extreme, today's open, half the day's move, -35%) lowered
   the return - the edge is the right tail of a few big hours. A new signal
   on the exit bar buys again at the same open (several trades a day).
8. Strike = cheap contract (engine-side, real equity). The engine buys the
   nearest-to-the-money strike from at the money (strike_k 0) to [k_max = 3]
   strikes out of the money whose ask is inside the premium band
   [min_premium = 0.05 .. premium_cap = 2.20] and for which one contract fits
   the bet and the floor room (Strategy.prefer_otm_strikes = (0, k_max),
   prefer_strict = True; backtest.pick_contract / the live bot). At $1,500
   the bet is $225, so $2.20 is about the most one contract may cost. As the
   account grows the cap stays and the bet buys more contracts; as it shrinks
   the engine walks farther out (never past 3 strikes) or skips. Labels
   (rule 6) use the same choice at the label pricing with a $1,500 account.
   Why: cheap contracts a $1,500 account can buy; no deep-OTM lottery
   tickets, no in-the-money premium.
9. Size: size_frac = [max_bet = 0.5], so the owner's bet ramp binds:
   RiskConfig.bet_ramp(equity) = 15% of equity at $1,500 or less, rising with
   each doubling to 25% from $10,000 (bot/config.py; strategies cannot loosen
   it). Why: the owner's rule; bets grow only as profits do.
10. Engine overrides [risk_overrides]: fraction sizing with risk_fraction =
   max_capital_pct = max_bet; premium band [min_premium, premium_cap] (one
   source for the engine and the labels). Everything else is the owner's
   default and is enforced by the engine on top of these rules: equity floor
   max($950, 75% of the account's high) = 25% maximum drawdown (every order
   is sized so that losing all of it keeps equity >= the floor), daily loss
   stop (10% of day-start equity or half the room above the floor), the
   loss-streak brake, settled cash only (sale proceeds settle T+1, so a day's
   purchases never exceed settled cash), at most 50 entries a day, one
   position at a time.
11. Never: sells or spreads options, holds past the flatten (0DTE), adds to a
   position, buys in the money or more than 3 strikes out of the money, pays
   more than premium_cap, trades a mode whose predicted ROI is not positive,
   or fits anything with data from the trade's own session or later.

No look-ahead: features at row i use bars <= i (prior-session ratios are
shifted a full session; VXN is yesterday's close); the forecast (rule 3) and
the edge model (rule 6) for a bar on day D are fitted only on sessions
before D; labels need their own session's later bars and are therefore only
used from the next session on. tests/test_cheap_expected_move.py regenerates
the signals from truncated data.

Live use: generate() learns from every candidate in the data it is given, so
it needs the full 1h history (2024 on) to match the backtest; run with
--apply-strategy-overrides so size_frac and the strike preference are used.

Design choices (made on 2024-01-04 .. 2025-08-29 = "dev" only): the HAR
inputs (R^2 0.38 out of sample on dev; gap, |day move| and VXN change added
nothing), the gamma-share score v (theory; on dev labels ROI rises with v
and is positive only near v >= 0), trend vs fade (dev: trend better at every
level of v), the expensive label pricing (growth_fixed's choice), hold 60
and no stops (dev label tables). Alternatives tried on dev and rejected:
gating on expected log growth (fewer trades), a confidence gate (12 dev
signals on 3 days), calibration by v buckets and a "v > -0.1 only"
fit (stuck at the floor early, or knife-edge sensitive to the cut), labels
at the middle pricing (more signals, lost money on dev), Kelly sizing, hold
120, per-hour cells. Later data were run once, as is.

Results (scripts/eval_cheap.py, results/cheap_expected_move.json), $1,500
cash account, owner's rules, 2024-01-04 .. 2026-12-01:
  scenario #1:  end $7,711.64, 25 trades, 4 days with 2+ trades, win 64.0%
  scenario #10: end $5,234.48, 16 trades, 3 days with 2+ trades, win 56.2%
  scenario #20: end $3,939.72, 14 trades, 3 days with 2+ trades, win 57.1%
  average entry premium $1.86-$2.00 (max $2.19); most trades in one day 3-5.
  Fresh $1,500 accounts (#10): from 2025-01-02 $5,419.56 (16 trades), from
  2025-07-01 $1,860.92 (3 trades), from 2026-01-02 $1,820.28 (2 trades).
THE TRADE TARGET IS NOT MET: 16 trades at #10 (target >= 50; growth made
22). This is a rare-event strategy: options are cheap for the expected move
only in volatility shocks (2024-08-05, 2025-04-07..10). At #10 the top 3
trades made more than the whole profit; 11 of 16 trades fell in April 2025.
After 2025-08-29 the full-period accounts made no trades at #10 and #20: the
account's high was set intraday on 2025-04-10 ($6,921.72 at #10; the eval's
"high" and "max_dd_pct" use daily closes and miss it), the floor rose to
75% of it ($5,191) and the account stayed $43 above the floor - less than
one contract - for the rest of the test. There were only 7 signals after
2025-08-29 in any case, and most found no strike <= $2.20 within 3 strikes of
the money: with QQQ at $620-$710 a morning 0DTE contract that close to the
money costs more than $2.20. Holdout evidence is therefore 2-3 trades per
fresh account (all winners), far too few to confirm the edge.

Known limits: the edge rests on the backtest pricing options at yesterday's
VXN all day. In a real volatility shock 0DTE implied volatility jumps
intraday, so real options would not be as cheap as modeled and the edge
would be smaller. Labels are Black-Scholes prices, not real quotes; 1h bars
make the exit hour coarse.
"""
from __future__ import annotations

import logging
import math

import numpy as np
import pandas as pd

from ..config import BotConfig, ExecutionConfig
from .base import ExitRules, Strategy

log = logging.getLogger(__name__)

YEAR_MIN = 390.0 * 252.0  # trading minutes in a year (annual implied vol -> per-hour s.d.)
BAR_MIN = 60  # hourly bars aligned to 09:30 (rule 1)
OPEN_MIN, CLOSE_MIN = 9 * 60 + 30, 16 * 60
LN2x4 = 4.0 * math.log(2.0)  # Parkinson: E[ln(H/L)^2] = 4 ln2 x variance


def _hm(t) -> int:
    return t.hour * 60 + t.minute


DEFAULTS = dict(
    signal_bars=(0, 60, 120, 180, 240),  # rule 2: signal bar starts, minutes after 09:30
    rv_halflife=5.0,  # rule 3: sessions, EWMA of earlier sessions' realized / implied
    har_ridge=1.0,  # rule 3: ridge on the forecast regression
    har_min_days=20,  # rule 3: sessions of history before a forecast exists
    modes=("trend", "fade"),  # rule 5
    prior_n=10.0,  # rule 6: prior (break even, no slope) worth this many trades
    label_iv_mult=1.0,  # rule 6: labels priced at the expensive end of the test range
    label_slippage=0.03,
    hold_min=60,  # rule 7: time stop
    k_max=3,  # rule 8: farthest strike out of the money
    premium_cap=2.20,  # rule 8: most one contract may cost per share
    min_premium=0.05,  # rule 8: cheapest ask the engine may buy
    max_bet=0.5,  # rule 9: size_frac; the owner's ramp (15% -> 25%) binds below it
)


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


class CheapExpectedMove(Strategy):
    def __init__(self, params: dict | None = None, config: BotConfig | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="cheap_expected_move",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=int(p["hold_min"]),
                use_underlying_levels=False,
                exit_on_opposite=False,
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        if not p["modes"] or not set(p["modes"]) <= {"trend", "fade"}:
            raise ValueError(f'modes must be a non-empty subset of ("trend", "fade") (got {p["modes"]!r})')
        mb = float(p["max_bet"])
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": mb,
            "max_capital_pct": mb,
            "fraction_min_premium": float(p["min_premium"]),
            "fraction_max_premium": float(p["premium_cap"]),
        }
        # rule 8: the engine buys the nearest-to-the-money affordable strike,
        # 0..k_max strikes out of the money, inside the premium band
        self.prefer_otm_strikes = (0, int(p["k_max"]))
        self.prefer_strict = True
        # Engine settings come from the bot's config, never from literals.
        self.config = config or BotConfig()
        rc, ex = self.config.risk, self.config.execution
        self.fee = float(ex.commission_per_contract + ex.fees_per_contract)  # $ per contract per side
        self.inc = float(ex.strike_increment)
        self.flat_min = _hm(rc.flatten_time)
        self.entry_min, self.entry_max = _hm(rc.first_entry_time), _hm(rc.last_entry_time)
        self.band = (float(p["min_premium"]), float(p["premium_cap"]))
        self.table: pd.DataFrame | None = None  # candidates and decisions (for reports)

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60) if len(d) else 60

    @staticmethod
    def _strike(S: float, k: int, call: bool, inc: float) -> float:
        """The engine's strike for strike_k k (backtest.pick_contract)."""
        base = math.floor(S / inc) * inc if call else math.ceil(S / inc) * inc
        return base + k * inc if call else base - k * inc

    def _pricer(self):
        p = self.params
        return _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv_mult"], slippage=p["label_slippage"]))

    # ------------------------------------------------- rule 3: the forecast
    def _features(self, f: pd.DataFrame) -> pd.DataFrame:
        """Per bar: implied hourly s.d. and the realized / implied ratios of
        rule 3 (today so far, last bar, previous session, EWMA of earlier
        sessions) and the sign of the day's move so far (rule 5)."""
        p = self.params
        o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        iv = f["vix_prev"].to_numpy(float)
        sdh = iv * math.sqrt(60.0 / YEAR_MIN)
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        day = np.array(f.index.date)
        hours = np.clip(CLOSE_MIN - mod, 1, BAR_MIN).astype(float) / 60.0  # the 15:30 bar is half an hour
        with np.errstate(divide="ignore", invalid="ignore"):
            pk = np.log(h / l) ** 2 / LN2x4  # Parkinson variance of the bar
        pk = np.where(np.isfinite(pk), pk, 0.0)
        cum_pk = pd.Series(pk).groupby(day).cumsum().to_numpy()
        cum_hr = pd.Series(hours).groupby(day).cumsum().to_numpy()
        day_open = pd.Series(o).groupby(day).transform("first").to_numpy()
        with np.errstate(divide="ignore", invalid="ignore"):
            rho_today = np.sqrt(cum_pk / cum_hr) / sdh
            rho_last = np.sqrt(pk / hours) / sdh
        # whole earlier sessions (known after their close; shifted one session)
        ses = pd.DataFrame({"pk": pk, "hr": hours, "sdh": sdh}).groupby(day).agg(
            pk=("pk", "sum"), hr=("hr", "sum"), sdh=("sdh", "first"))
        with np.errstate(divide="ignore", invalid="ignore"):
            srho = (np.sqrt(ses["pk"] / ses["hr"]) / ses["sdh"]).replace([np.inf, -np.inf], np.nan)
        prev_rho = srho.shift(1).reindex(day).to_numpy(float)
        ewm_rho = srho.ewm(halflife=float(p["rv_halflife"]), ignore_na=True).mean().shift(1).reindex(day).to_numpy(float)
        prev_rho = np.where(np.isfinite(prev_rho), prev_rho, rho_today)
        ewm_rho = np.where(np.isfinite(ewm_rho), ewm_rho, rho_today)
        return pd.DataFrame({"mod": mod, "day": pd.DatetimeIndex(day), "sdh": sdh, "rho_today": rho_today,
                             "rho_last": rho_last, "prev_rho": prev_rho, "ewm_rho": ewm_rho,
                             "move": np.sign(c - day_open)}, index=f.index)

    def _forecast(self, F: pd.DataFrame, rows: np.ndarray) -> np.ndarray:
        """Rule 3: walk-forward forecast x = log(next hour's realized s.d. /
        implied s.d.) at each signal bar in `rows`: ridge regression on the
        logs of the four ratios and the signal-hour dummies, fitted only on
        signal bars of sessions before the bar's own. NaN until
        har_min_days sessions are available."""
        p = self.params
        n = len(F)
        mfo = F["mod"].to_numpy() - OPEN_MIN
        day = F["day"].to_numpy()

        def lg(a):
            return np.log(np.clip(a, 1e-3, None))

        ratios = [lg(F[c].to_numpy(float)) for c in ("rho_today", "rho_last", "prev_rho", "ewm_rho")]
        dummies = [(mfo == m).astype(float) for m in list(p["signal_bars"])[1:]]
        X = np.column_stack([np.ones(n)] + ratios + dummies)
        X = np.where(np.isfinite(X), X, 0.0)
        nxt = np.r_[F["rho_last"].to_numpy(float)[1:], np.nan]  # the next bar's realized ratio
        same_day = np.r_[day[1:] == day[:-1], False]
        y = np.where(same_day, lg(nxt), np.nan)
        days = np.unique(day[rows])
        dof = np.searchsorted(days, day[rows])
        Xr, yr = X[rows], y[rows]
        ok = np.isfinite(yr)
        k = X.shape[1]
        XtX = np.zeros((len(days), k, k))
        Xty = np.zeros((len(days), k))
        np.add.at(XtX, dof[ok], Xr[ok][:, :, None] * Xr[ok][:, None, :])
        np.add.at(Xty, dof[ok], Xr[ok] * yr[ok][:, None])
        XtX, Xty = np.cumsum(XtX, axis=0) - XtX, np.cumsum(Xty, axis=0) - Xty  # sessions strictly before
        has = np.bincount(dof[ok], minlength=len(days)) > 0
        n_before = np.cumsum(has) - has
        lam = float(p["har_ridge"]) * np.eye(k)
        out = np.full(len(rows), np.nan)
        for d in np.flatnonzero(n_before >= int(p["har_min_days"])):
            m = dof == d
            out[m] = Xr[m] @ np.linalg.solve(XtX[d] + lam, Xty[d])
        return out

    # ------------------------------------------------------- candidates
    def _candidates(self, f: pd.DataFrame) -> pd.DataFrame:
        """One row per (signal bar, mode) with a forecast: bar index i,
        direction, forecast x, signal minute, session and score v (rules 2-5)."""
        p = self.params
        F = self._features(f)
        mfo = F["mod"].to_numpy() - OPEN_MIN
        iv = f["vix_prev"].to_numpy(float)
        rows = np.flatnonzero(np.isin(mfo, list(p["signal_bars"])) & np.isfinite(iv) & (iv > 0))
        x = self._forecast(F, rows)
        move = F["move"].to_numpy()[rows]
        keep = np.isfinite(x) & (move != 0)
        rows, x, move = rows[keep], x[keep], move[keep]
        recs = []
        for i, xi, mv in zip(rows, x, move):
            for m, name in enumerate(p["modes"]):
                recs.append((int(i), m, int(mv) if name == "trend" else -int(mv), float(xi), int(mfo[i])))
        C = pd.DataFrame(recs, columns=["i", "mode", "dir", "x", "mfo"])
        C["date"] = pd.DatetimeIndex(F["day"].to_numpy()[C["i"].to_numpy()]) if len(C) else pd.DatetimeIndex([])
        C["v"] = self._score(C)
        return C

    def _score(self, C: pd.DataFrame) -> np.ndarray:
        """Rule 4: v = 0.5 x (h / T) x (e^(2x) - 1)."""
        T = np.maximum(CLOSE_MIN - OPEN_MIN - (C["mfo"].to_numpy(float) + BAR_MIN), 1.0)  # minutes left at entry
        h = np.minimum(T, float(self.params["hold_min"]))
        return 0.5 * (h / T) * (np.exp(2.0 * C["x"].to_numpy(float)) - 1.0)

    # ------------------------------------------------- rule 6: labels
    def _arrays(self, f: pd.DataFrame, interval: int) -> dict:
        bt = _engine()
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        # 13:00 early-close sessions as the engine reads them (labels only: a
        # label needs the rest of its day, so a session in progress is never used)
        day_close = {d: (bt.EARLY_CLOSE_MIN if m < 15 * 60 else bt.CLOSE_MIN) for d, m in last_bar.items()}
        cmin = np.array([day_close[d] for d in dates])
        last_of_day = np.r_[dates[1:] != dates[:-1], True]
        flat = ((mod + interval) > (cmin - (bt.CLOSE_MIN - self.flat_min))) | last_of_day
        return dict(o=f["open"].to_numpy(float), iv=f["vix_prev"].to_numpy(float), mod=mod, dates=dates,
                    cmin=cmin, flat=flat, interval=interval)

    def _pick_k(self, pr, S: float, m_left: float, iv: float, call: bool) -> tuple[int, float]:
        """Rule 8 as backtest.pick_contract applies it for a $1,500 account:
        the strike nearest to S (ties: the lower k) among 0..k_max out of the
        money whose ask is inside the premium band. (-99, nan) if none."""
        lo, hi = self.band
        best = None
        for k in range(0, int(self.params["k_max"]) + 1):
            K = self._strike(S, k, call, self.inc)
            a = pr.ask(S, K, m_left, iv, call)
            if math.isfinite(a) and lo <= a <= hi:
                dist = abs(K - S)
                if best is None or dist < best[2] - 1e-9:
                    best = (k, a, dist)
        return (best[0], best[1]) if best is not None else (-99, float("nan"))

    def _simulate(self, A: dict, pr, e: int, d: int) -> tuple[float, int, float]:
        """(ROI, strike_k, ask) of one contract bought at bar e's open under the
        engine's rules for this strategy: rule-8 strike, sold at the open of the
        bar after the time stop (rule 7) or at the flatten. ROI is NaN if the
        engine would not buy (no strike in the band) or the data end first."""
        o, iv = A["o"], A["iv"]
        call = d > 0
        m_open = float(max(A["cmin"][e] - A["mod"][e], 0))
        k, ask = self._pick_k(pr, o[e], m_open, iv[e], call)
        if k < 0:
            return float("nan"), k, float("nan")
        K = self._strike(o[e], k, call, self.inc)
        hold, step = float(self.params["hold_min"]), A["interval"]
        j = e
        while True:
            if j >= len(o) or A["dates"][j] != A["dates"][e]:
                return float("nan"), k, ask
            if j > e and (A["flat"][j] or (A["mod"][j - 1] + step - A["mod"][e]) >= hold):
                x = pr.bid(o[j], K, float(max(A["cmin"][j] - A["mod"][j], 0)), iv[j], call)
                break
            j += 1
        return ((x - ask) * 100.0 - 2 * self.fee) / (ask * 100.0 + self.fee), k, ask

    def _labels(self, f: pd.DataFrame, C: pd.DataFrame, interval: int):
        A = self._arrays(f, interval)
        pr = self._pricer()
        n = len(A["o"])
        roi = np.full(len(C), np.nan)
        ks = np.full(len(C), -99, dtype=int)
        asks = np.full(len(C), np.nan)
        for r, (i, d) in enumerate(zip(C["i"].to_numpy(), C["dir"].to_numpy())):
            e = int(i) + 1
            if not (e < n and A["dates"][e] == A["dates"][i] and not A["flat"][e]
                    and np.isfinite(A["iv"][e]) and self.entry_min <= A["mod"][e] <= self.entry_max):
                continue
            roi[r], ks[r], asks[r] = self._simulate(A, pr, e, int(d))
        return roi, ks, asks

    # ---------------------------------------------- rule 6: edge model
    def _edge(self, C: pd.DataFrame, roi: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Walk-forward Bayesian linear regression per mode: ROI = w0 + w1 v,
        fitted on the mode's labelled candidates of sessions before the
        candidate's own. Prior w = 0 (break even, no slope) worth prior_n
        trades; noise variance = the mode's residual variance shrunk toward the
        pooled label variance (also worth prior_n trades); the slope prior is
        scaled by the pooled variance of v. Returns the predictive mean and
        variance of each candidate's ROI."""
        n0 = float(self.params["prior_n"])
        days = np.unique(C["date"].to_numpy())
        day_of = np.searchsorted(days, C["date"].to_numpy())
        W = (day_of[None, :] < np.arange(len(days))[:, None]).astype(float)  # (days, candidates): earlier sessions
        mode = C["mode"].to_numpy()
        onehot = np.eye(len(self.params["modes"]))[mode]
        x1 = C["v"].to_numpy(float)
        known = np.isfinite(roi) & np.isfinite(x1)
        use = known.astype(float)
        r0 = np.where(known, roi, 0.0)
        x1 = np.where(np.isfinite(x1), x1, 0.0)
        nk, a1, a2 = W @ use, W @ r0, W @ (r0 * r0)
        b1, b2 = W @ (x1 * use), W @ (x1 * x1 * use)
        with np.errstate(divide="ignore", invalid="ignore"):
            V = np.where(nk >= 2, (a2 - a1 * a1 / nk) / (nk - 1), np.nan)  # pooled ROI variance
            Z = np.where(nk >= 2, (b2 - b1 * b1 / nk) / (nk - 1), np.nan)  # pooled variance of v

        def S(q):
            return (W @ (onehot * (use * q)[:, None]))[day_of, mode]

        s00, s01, s11 = S(np.ones_like(x1)), S(x1), S(x1 * x1)
        sr0, sr1, srr = S(r0), S(r0 * x1), S(r0 * r0)
        v, z2 = V[day_of], Z[day_of]
        p00, p01, p11 = n0 + s00, s01, n0 * z2 + s11  # posterior precision / noise variance
        det = p00 * p11 - p01 * p01
        with np.errstate(divide="ignore", invalid="ignore"):
            i00, i01, i11 = p11 / det, -p01 / det, p00 / det
            w0 = i00 * sr0 + i01 * sr1
            w1 = i01 * sr0 + i11 * sr1
            rss = srr - 2 * (w0 * sr0 + w1 * sr1) + (w0 * w0 * s00 + 2 * w0 * w1 * s01 + w1 * w1 * s11)
            sig2 = (n0 * v + np.maximum(rss, 0.0)) / (n0 + s00)
            mu = w0 + w1 * x1
            pv = sig2 * (1.0 + i00 + 2 * i01 * x1 + i11 * x1 * x1)
        return mu, pv

    # ------------------------------------------------------------ generate
    def _empty(self, f: pd.DataFrame) -> pd.DataFrame:
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["size_frac"] = 0.0
        out["strike_k"] = np.nan  # rule 8: the engine picks the strike (prefer_otm_strikes)
        return out

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = self._empty(f)
        if len(f) < 2:
            return out
        interval = self._interval(f)
        if interval != BAR_MIN:
            log.warning("cheap_expected_move needs %d-minute bars, got %d: no signals", BAR_MIN, interval)
            return out
        C = self._candidates(f)
        if C.empty:
            self.table = C
            return out
        roi, ks, asks = self._labels(f, C, interval)
        mu, pv = self._edge(C, roi)
        C["roi"], C["k_label"], C["ask_label"], C["mu"], C["pv"] = roi, ks, asks, mu, pv
        C["pass"] = np.isfinite(mu) & (mu > 0)
        # rule 6: one trade per bar, the passing mode with the higher predicted ROI
        P = C[C["pass"]].sort_values(["i", "mu"], ascending=[True, False]).drop_duplicates("i")
        C["traded"] = C.index.isin(P.index)
        self.table = C
        rows = P["i"].to_numpy()
        sig = np.zeros(len(f), dtype=int)
        sig[rows] = P["dir"].to_numpy()
        out["signal"] = sig
        frac = np.zeros(len(f))
        frac[rows] = float(self.params["max_bet"])
        out["size_frac"] = frac
        return out
