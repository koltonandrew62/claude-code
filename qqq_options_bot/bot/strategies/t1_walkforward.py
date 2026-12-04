"""t1_walkforward: T1Growth's trade (volume-confirmed hourly impulse, QQQ stop
at the impulse bar's open, opposite-impulse exit, hold to the flatten) with
every hand-picked setting chosen walk-forward, sized as a share of the room
above an 85%-of-the-high equity floor (15% maximum drawdown).

RULEBOOK (every rule the strategy applies; parameter names in brackets)
=======================================================================
1. Bars. Hourly bars aligned to 09:30 only [BAR_MIN = 60]; any other spacing
   gives no signals. Half-day sessions (day after Thanksgiving, July 3 and
   Dec 24 when they fall Mon-Thu; known from the calendar in advance) are
   not traded: their close and flatten differ and liquidity is thin.
2. Impulse (T1Growth's trade). z = log(close / open) of the bar / (prior-day
   VXN x sqrt(60 / 98,280 minutes per year)): the bar's move in implied
   one-hour s.d. A bar with |z| >= its slot's threshold (rule 8) is a
   candidate; up -> call, down -> put.
3. Slots. Signal bars 09:30, 10:30, 11:30, 12:30 and 13:30 [slots]: the five
   whose next-bar entry (10:30 .. 14:30) is inside the engine's entry window
   and before the flatten. Each slot gets its own walk-forward settings, so a
   slot without an edge switches itself off (this replaces T1Growth's
   hand-picked 10:30 / 12:30 / 13:30 bars and its dropped 11:30 bar).
4. Volume. relv = bar volume / mean volume of the same clock bar over the
   previous [vol_days = 20] sessions (today excluded, >= 5 sessions). The
   candidate must have relv >= its slot's cut (rule 8; cut 0 = no filter).
5. Trade. Signal at the impulse bar's close; the engine buys at the next
   bar's open. QQQ stop at the impulse bar's open [u_stop] (a fully
   retraced impulse is a failed thesis); a bar that closes >= [exit_z = 1.0]
   implied s.d. against the position ends the trade at the next open
   [exit_call / exit_put]; otherwise sold at the engine's flatten (15:30
   open). No profit target, trailing stop or time stop. A volume-confirmed
   opposite impulse that triggers that exit may open the reverse trade at
   the same open (as T1Growth). One position at a time.
6. Labels. Every candidate is labelled, for every strike depth in the grid,
   with the ROI of one contract of the exact rule-5 trade (ask at the next
   open, the stop valued at the bar's mid-time like the engine, the exit
   flag, the flatten bid, ExecutionConfig fees on both sides), priced at the
   expensive end of the test range [label_iv_mult = 1.0 x VXN,
   label_slippage = $0.03] so no choice leans on cheap prices. A label needs
   its trade to finish, so it only informs later days.
7. Score (declared before any result was computed). For a setting c (slot,
   threshold t, volume cut v, strike depth d) and a bet phi (share of the
   room above the floor), on day D, over the n candidates of c dated before
   D with a finished label r_j:
       g_j = log(1 + phi x r_j)                (growth of the cushion)
       score = sum(g_j) - [kappa = 1.0] x sqrt(n) x sd(g_j)
   i.e. n x (the one-standard-error lower bound of the mean cushion
   log-growth). A setting is usable only with n >= [n_min = 20] and no
   label that would wipe out the cushion (1 + phi x r <= 0). The score of
   (c) is its best score over the bet grid; that phi is its bet. "No trade"
   scores 0, so a setting must beat doing nothing by one standard error
   (shrinkage toward no trade). Why the cushion: under a floor at 85% of
   the high only the room above the floor can be lost, and growth-optimal
   betting under a drawdown floor is Kelly on that cushion (Grossman & Zhou
   1993); the error bar shrinks the bet below the in-sample Kelly.
8. Walk-forward settings, per slot and per day D, from labels dated before D:
   * threshold t in [z_grid = 0.75, 1.0, 1.25, 1.5, 2.0] and volume cut v in
     [vol_grid = 0 (none), 1.0, 1.25, 1.5]: the pair whose rule-7 score,
     averaged over the strike grid, is highest (first in grid order on
     ties); none usable -> slot off for D;
   * strike depth d in [depth_grid = 1.5, 1.0, 0.5, 0, -0.5, -1.0] hourly
     implied s.d. in the money (negative = out of the money) and bet phi in
     [bet_grid = 0.25, 0.5, 0.75, 1.0] of the room: every (d, phi) pair whose
     own score at (t, v) is > 0 is eligible, ranked by score (ties: the
     deeper strike, then the smaller bet).
   strike_k = -round(d x close x VXN x sqrt(60 / 98,280) / strike increment):
   a constant depth in s.d. keeps the same moneyness as price and
   volatility change.
9. Paper account. A paper account replays the strategy's own trades with the
   engine's rules (one position at a time, label pricing, contracts =
   the engine's sizing with the bet ramp and loss-streak brake, the daily
   loss stop) and floor = max(RiskConfig.equity_floor, max(RiskConfig
   floor_peak_fraction, 1 - [dd_cap = 0.15]) x the paper high). It starts
   at RiskConfig.starting_equity at the data start and restarts there on
   the first day >= each date in [account_start] (callers set it to the
   engine's start). A result counts only once the trade has finished (an
   open position is marked at the bid at the signal bar's close when a
   reversal is sized).
10. Strike and size. For a candidate that passes its slot's t and v, with the
   paper account flat (or reversing), room R = paper equity - floor: walk
   the eligible (depth, bet) pairs best score first and take the first
   whose one contract, priced at the signal bar's close with the label
   pricer, fits both the bet B = min(phi x R, ramp x equity, 0.5 x equity)
   (ask x 100 + fee) and the room (ask x 100 + 2 x fee). Emit signal,
   strike_k, u_stop and size_frac = B / paper equity. If no pair fits, no
   signal: a small account buys a cheaper strike, or bets a larger share of
   its room, only if that strike at that bet has its own edge; otherwise
   it waits.
11. Engine overrides [risk_overrides]: fraction sizing, risk_fraction =
   max_capital_pct = 0.5 (size_frac bets less), premiums $0.05 .. $20
   [min_premium, max_premium]. The engine enforces the owner's floor on
   every order; with floor_peak_fraction 0.85 a drop of more than ~15% from
   the high cannot happen.
12. Never: sells or spreads options, holds past the flatten, adds to a
   position, trades a half-day session, trades a setting without a
   positive one-standard-error edge, emits a signal the paper account
   cannot afford, or fits anything with data from the trade's own day or
   later.

Design discipline. The grids, rule 7's criterion, kappa, n_min and every
a-priori value were written down before any result of this strategy was
computed. The design was then checked on the development period only
(signals generated from data cut at 2025-08-29 and backtested to that date);
the data after 2025-08-29 did not influence any choice, threshold, grid or
design decision. The holdout and fresh-account runs below were run once, at
the end, and nothing was changed after them. One rule changed after the
first dev run: rule 10 first tried only each depth's best bet; at $1,450
no depth's best bet could buy one contract, so it now tries every (depth,
bet) pair whose own score is positive (rule 7 already asks for a positive
score at the bet placed). On dev it changed nothing at $1,450 (still no
trade).

T1Growth setting -> how this version sets it
---------------------------------------------
* z_late 1.0, z_early 1.5 (hand-picked)  -> per slot, walk-forward (rule 8)
* late_starts (12:30, 13:30), early_starts (10:30), 11:30 dropped
                                        -> all five slots, each switched on
                                           or off walk-forward (rules 3, 8)
* vol_grid (1.0, 1.25, 1.5) and its "at least normal volume" floor (picked
  from full-history research)           -> grid (0, 1.0, 1.25, 1.5) with 0 =
                                           no filter, walk-forward per slot
* vol_days 20                           -> a priori 20 (the conventional
                                           20-session average)
* min_hist 15                           -> n_min 20 per setting (rule 7)
* strike_k -3 (3 strikes ITM, strict)   -> depth in s.d., walk-forward and
                                           limited to what the paper room
                                           affords (rules 8, 10)
* risk_fraction 0.5 of equity           -> phi x room above the 85% floor,
                                           phi walk-forward with the depth
                                           (rules 7, 8, 10)
* max_entries_per_day 2                 -> dropped: one position at a time,
                                           each bet a share of the remaining
                                           room, the engine's daily loss stop
* impulse_stop (impulse bar's open)     -> kept, a priori (failed thesis)
* exit_z 1.0                            -> a priori 1.0: one implied s.d. is
                                           the move the options market priced
                                           for the hour, the same unit that
                                           opens a trade (coincides with
                                           T1Growth's value)
* exit_on_opposite (reverse)            -> the exit flag at 1 s.d.; a passing
                                           opposite candidate at that bar
                                           reverses (rule 5)
* label pricing 1.0 x VXN, $0.03        -> a priori, the expensive end
* daily_max_loss_pct 0.60 override      -> not overridden (owner's default)
* the logistic gate / walk-forward cut criterion "sum log(1 + 0.5 x ROI)"
                                        -> rule 7 (cushion growth minus one
                                           standard error, n >= 20)

No look-ahead: every feature at row i uses bars <= i (VXN is the prior
day's, the volume baseline excludes the current session); settings for day
D use labels of candidates dated before D only; the paper account books a
trade only after it has finished; the engine fills at the next bar's open.
tests/test_t1_walkforward.py regenerates the signals from truncated data and
from data altered after a day D.

What the walk-forward found (no setting was given to it)
--------------------------------------------------------
Only the 12:30 and 13:30 signal bars ever showed an edge (first on
2024-07-10 and 2025-02-28); the 09:30, 10:30 and 11:30 bars never did.
In-the-money strikes (0.5 - 1.5 s.d.) scored positive at bets up to 75-100%
of the room; at-the-money and 0.5 s.d. out-of-the-money strikes only at
25-50% of it; 1 s.d. out of the money never. At $1,450 the room above the
85% floor is $217.50 (a 25% bet is $54, 50% is $109), and the in-the-money
contracts cost $218 - $923 each (asks of the trades a $100,000 account
made), so no (depth, bet) pair with an edge could buy one contract when a
candidate came: the strategy never trades from $1,450. 46 candidates had an
edge but no affordable contract (34 before 2025-08-29, 12 after).

Honest assessment
-----------------
A 15% drawdown cap cannot coexist with T1Growth-like returns:
* T1Growth (in-sample settings): $1,450 -> $1,534,994 at #10 with 50% bets
  and a -68.7% drawdown. Its own trades at a fixed 8% of equity (hindsight,
  fractional contracts) end at $8,860 with a -14.7% worst drop, 173x less,
  and even that is not executable: one of its contracts (~$400) costs more
  than the $217.50 room, so under the 85% engine floor T1Growth makes 0
  trades.
* This version at $1,450 under the 85% floor: 0 trades, $1,450 at the end,
  0% drawdown, in every scenario, and 0 trades for a fresh account started
  on 2025-09-02.
* The same strategy (frozen; diagnostic only) with an account large enough
  that affordability never binds ($100,000, 85% floor) trades 44 times: before
  2025-08-29 32 trades, +15.0% per trade, 66% winners (t 1.57); after it 12
  trades, -15.1% per trade, 42% winners (t -1.31). Owner runs end x1.079 /
  x1.041 / x0.988 (#1 / #10 / #20) with a -11.3 / -11.5 / -11.6% worst drop;
  a fresh $100,000 account from 2025-09-02 ends x0.893 (#10, -11.3%). The 12
  holdout trades are exactly the ones the $1,450 account could not afford.
  With $25,000: x0.992 at #10, -14.0%; with $10,000: x0.950, -9.9%; with
  $5,000: x0.960, -7.1%.
So the edge T1Growth showed is mostly in-sample: chosen honestly, day by day,
it is weak before 2025-08-29 and negative after. Under a hard 15% floor the
growth-optimal bet is a share of the 15% cushion, not of the account
(Grossman & Zhou), so even a real edge compounds slowly; and at $1,450 the
smallest contract with an edge is too big a share of that cushion to bet.

Scorecard (python scripts/eval_famous.py --owner-floor 0.85 --strategy
bot.strategies.t1_walkforward:T1WalkForward --json results/t1_walkforward.json;
then with --start 2025-09-02 --json results/t1_walkforward_holdout.json)
-----------------------------------------------------------------------------
t1_walkforward               trades    0  win None%  avg/trade None% (dev None%, holdout None%)  owner $1,450  max $1,450  ceiling x1.00 @ None  [#10]
t1_walkforward               trades    0  win None%  avg/trade None% (dev None%, holdout None%)  owner $1,450  max $1,450  ceiling x1.00 @ None  [#10]
owner (85% floor) #1 / #10 / #20: end $1,450 / $1,450 / $1,450, high $1,450,
max_dd_trades_pct None (no trades), max_dd_daily_pct 0.0, 0 trades.
max ($950 floor, 50% cap): the same signals, 0 trades, $1,450.
fresh account from 2025-09-02: 0 trades, $1,450, 0.0% drawdown.
"""
from __future__ import annotations

import logging
import math
from datetime import date

import numpy as np
import pandas as pd

from ..config import BotConfig, ExecutionConfig
from .base import ExitRules, Strategy

log = logging.getLogger(__name__)

YEAR_MIN = 390.0 * 252.0  # trading minutes in a year (annual implied vol -> per-bar s.d.)
BAR_MIN = 60  # hourly bars aligned to 09:30 (rule 1)
CLOSE_MIN = 16 * 60
K_MIN, K_MAX = -25, 79  # strike_k range the engine accepts

DEFAULTS = dict(
    # --- rule 3: signal bars, minutes after 09:30 (entries 10:30 .. 14:30)
    slots=(0, 60, 120, 180, 240),
    # --- rule 8: walk-forward grids (declared before any result)
    z_grid=(0.75, 1.0, 1.25, 1.5, 2.0),  # impulse threshold, implied hourly s.d.
    vol_grid=(0.0, 1.0, 1.25, 1.5),  # relative-volume cut; 0 = no filter
    depth_grid=(1.5, 1.0, 0.5, 0.0, -0.5, -1.0),  # strike depth, hourly s.d. ITM (negative = OTM)
    bet_grid=(0.25, 0.5, 0.75, 1.0),  # share of the room above the floor
    # --- rule 7: score
    kappa=1.0,  # standard errors a setting must beat "no trade" by
    n_min=20,  # labelled candidates a setting needs before it can trade
    # --- a priori
    vol_days=20,  # sessions in the same-hour volume baseline (rule 4)
    exit_z=1.0,  # opposite-bar exit, implied hourly s.d. (rule 5)
    dd_cap=0.15,  # paper floor = max(config fraction, 1 - dd_cap) x high (rule 9)
    min_premium=0.05,  # premium band (engine override and labels)
    max_premium=20.0,
    label_iv_mult=1.0,  # labels at the expensive end of the test range (rule 6)
    label_slippage=0.03,
    # --- rule 9: None, one date or a list of dates; the paper account restarts
    # at RiskConfig.starting_equity on the first day >= each one
    account_start=None,
)


def _hm(t) -> int:
    return t.hour * 60 + t.minute


def half_day(d: date) -> bool:
    """US exchange 13:00 closes, from the calendar (rule 1): the day after
    Thanksgiving, and July 3 / Dec 24 when they fall Monday-Thursday."""
    if d.month == 11 and d.weekday() == 4 and 23 <= d.day <= 29:
        return True
    if (d.month, d.day) in ((7, 3), (12, 24)) and d.weekday() <= 3:
        return True
    return False


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


class T1WalkForward(Strategy):
    def __init__(self, params: dict | None = None, config: BotConfig | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="t1_walkforward",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=True,  # u_stop: the impulse bar's open
                exit_on_opposite=False,  # the 1 s.d. exit flag closes; see rule 5
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": 0.5,
            "max_capital_pct": 0.5,
            "fraction_min_premium": float(p["min_premium"]),
            "fraction_max_premium": float(p["max_premium"]),
        }
        self.config = config or BotConfig()
        rc, ex = self.config.risk, self.config.execution
        self.fee = float(ex.commission_per_contract + ex.fees_per_contract)
        self.inc = float(ex.strike_increment)
        self.max_n = int(ex.max_contracts_per_order)
        self.flat_lead = CLOSE_MIN - _hm(rc.flatten_time)
        self.entry_min, self.entry_max = _hm(rc.first_entry_time), _hm(rc.last_entry_time)
        self.band = (float(p["min_premium"]), float(p["max_premium"]))
        self.floor_frac = max(float(rc.floor_peak_fraction or 0.0), 1.0 - float(p["dd_cap"]))
        self.table: pd.DataFrame | None = None  # candidates and decisions (reports, tests)
        self.choices: dict | None = None  # walk-forward settings per slot and day (tests)

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60) if len(d) else BAR_MIN

    def _empty(self, f: pd.DataFrame) -> pd.DataFrame:
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["exit_call"] = False
        out["exit_put"] = False
        out["size_frac"] = 0.0
        out["strike_k"] = 0
        return out

    def _pricer(self):
        p = self.params
        return _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv_mult"], slippage=p["label_slippage"]))

    def _strike(self, S: float, k: int, call: bool) -> float:
        """The engine's strike for strike_k k (backtest.pick_contract)."""
        inc = self.inc
        base = math.floor(S / inc) * inc if call else math.ceil(S / inc) * inc
        return base + k * inc if call else base - k * inc

    def _floor(self, peak: float) -> float:
        return max(float(self.config.risk.equity_floor or 0.0), self.floor_frac * peak)

    # ------------------------------------------------------------ features
    def _arrays(self, f: pd.DataFrame) -> dict:
        o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        iv = f["vix_prev"].to_numpy(float)
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        half = np.array([half_day(d) for d in dates], bool)
        # rule 5 flatten bar by the clock (regular sessions only: half days are not traded)
        flat = (mod + BAR_MIN) > (CLOSE_MIN - self.flat_lead)
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.log(c / o) / (iv * math.sqrt(BAR_MIN / YEAR_MIN))
        z = np.where(np.isfinite(z), z, 0.0)
        v = f["volume"].astype(float)
        n = int(self.params["vol_days"])
        base = v.groupby(f["min_from_open"]).transform(lambda s: s.shift(1).rolling(n, min_periods=5).mean())
        with np.errstate(divide="ignore", invalid="ignore"):
            relv = (v / base).to_numpy(float)
        relv = np.where(np.isfinite(relv), relv, np.nan)
        sdh = c * iv * math.sqrt(60.0 / YEAR_MIN)  # hourly implied s.d. in dollars at the bar's close
        days = np.array(sorted(set(dates)))
        dq = np.searchsorted(days, dates)
        return dict(o=o, h=h, l=l, c=c, iv=iv, mod=mod, dates=dates, half=half, flat=flat, z=z, relv=relv,
                    sdh=sdh, days=days, dq=dq, slot=f["min_from_open"].to_numpy(), n=len(f))

    def _candidates(self, A: dict) -> pd.DataFrame:
        p = self.params
        zmin = float(min(p["z_grid"]))
        ent = A["mod"] + BAR_MIN  # the entry bar's start, by the clock
        ok = (np.isin(A["slot"], p["slots"]) & (np.abs(A["z"]) >= zmin) & (A["z"] != 0) & np.isfinite(A["iv"])
              & ~A["half"] & (ent >= self.entry_min) & (ent <= self.entry_max)
              & ~((ent + BAR_MIN) > (CLOSE_MIN - self.flat_lead)))  # the entry bar must not be the flatten bar
        idx = np.flatnonzero(ok)
        return pd.DataFrame({
            "i": idx,
            "date": pd.DatetimeIndex(A["dates"][idx]),
            "dq": A["dq"][idx],
            "slot": A["slot"][idx],
            "dir": np.sign(A["z"][idx]).astype(int),
            "z": A["z"][idx],
            "relv": A["relv"][idx],
            "sdh": A["sdh"][idx],
            "ref": A["o"][idx],  # stop: the impulse bar's open
        })

    # ------------------------------------------------------------ trade paths and labels
    def _paths(self, A: dict, C: pd.DataFrame) -> dict:
        """The QQQ path of each candidate's trade (strike-independent): exit
        bar, how it exits, the QQQ price and minutes left used to value the
        exit, and the bar whose close set a pending exit (known at that close
        even if the data end before the exit fills).
        status: 1 = finished, 0 = the data end before it finishes (unknown),
        -1 = void (gap in the data: no valid entry bar, or the session's data
        stop before its flatten bar). entered: the entry bar is in the data."""
        o, h, l, iv, mod, dates, flat, z = (A[k] for k in ("o", "h", "l", "iv", "mod", "dates", "flat", "z"))
        n = A["n"]
        ex_z = float(self.params["exit_z"])
        m = len(C)
        status = np.full(m, -1)
        entered = np.zeros(m, bool)
        xbar = np.full(m, -1)
        pbar = np.full(m, -1)  # bar whose close set the pending exit (-1: none)
        xS = np.full(m, np.nan)
        xmin = np.full(m, np.nan)
        for r, (i, d, u) in enumerate(zip(C["i"].to_numpy(), C["dir"].to_numpy(), C["ref"].to_numpy())):
            e = i + 1
            if e >= n:
                status[r] = 0
                continue
            if dates[e] != dates[i] or mod[e] != mod[i] + BAR_MIN or flat[e] or not np.isfinite(iv[e]):
                continue  # void
            entered[r] = True
            call = d > 0
            j, pend = e, False
            while True:
                if j >= n:
                    status[r] = 0
                    break
                if dates[j] != dates[e]:
                    break  # void: the session's data stop before its flatten bar
                if j > e and (flat[j] or pend):
                    status[r], xbar[r], xS[r], xmin[r] = 1, j, o[j], max(CLOSE_MIN - mod[j], 0)
                    break
                adv = l[j] if call else h[j]
                if (call and adv <= u) or (not call and adv >= u):
                    m_open = max(CLOSE_MIN - mod[j], 0)
                    m_end = max(CLOSE_MIN - mod[j] - BAR_MIN, 0)
                    status[r], xbar[r] = 1, j
                    xS[r] = min(u, o[j]) if call else max(u, o[j])
                    xmin[r] = (m_open + m_end) / 2.0
                    break
                if d * z[j] <= -ex_z and not flat[j]:
                    pend, pbar[r] = True, j  # decided at bar j's close, filled at the next open
                j += 1
        return dict(status=status, entered=entered, xbar=xbar, pbar=pbar, xS=xS, xmin=xmin)

    def _depth_k(self, C: pd.DataFrame) -> np.ndarray:
        """strike_k per depth and candidate (rule 8)."""
        d = np.asarray(self.params["depth_grid"], float)[:, None]
        k = -np.round(d * C["sdh"].to_numpy(float)[None, :] / self.inc)
        return np.clip(k, K_MIN, K_MAX).astype(int)

    def _labels(self, A: dict, C: pd.DataFrame, P: dict, ks: np.ndarray):
        """ROI of one contract per depth and candidate (rule 6), and the
        entry ask. NaN where the trade is not finished, void or outside the
        premium band."""
        pr = self._pricer()
        o, iv, mod = A["o"], A["iv"], A["mod"]
        fee, (lo, hi) = self.fee, self.band
        R = np.full(ks.shape, np.nan)
        ASK = np.full(ks.shape, np.nan)  # entry ask (NaN: no entry bar yet, or outside the band)
        KK = np.full(ks.shape, np.nan)
        for r in np.flatnonzero(P["entered"]):
            i = int(C["i"].iat[r])
            e = i + 1
            call = C["dir"].iat[r] > 0
            m_e = max(CLOSE_MIN - mod[e], 0)
            for di in range(ks.shape[0]):
                K = self._strike(o[e], int(ks[di, r]), call)
                a = pr.ask(o[e], K, m_e, iv[e], call)
                if not (math.isfinite(a) and lo <= a <= hi):
                    continue
                ASK[di, r] = a
                KK[di, r] = K
                if P["status"][r] == 1:
                    x = max(pr.bid(P["xS"][r], K, P["xmin"][r], iv[e], call), 0.0)
                    R[di, r] = ((x - a) * 100.0 - 2 * fee) / (a * 100.0 + fee)
        return R, ASK, KK

    # ------------------------------------------------------------ walk-forward selection
    def _select(self, A: dict, C: pd.DataFrame, R: np.ndarray) -> dict:
        """Rule 8 for every slot and every day in the data, from labels of
        candidates dated before that day (rule 7's score)."""
        p = self.params
        Zg, Vg, Pg = (np.asarray(p[k], float) for k in ("z_grid", "vol_grid", "bet_grid"))
        nz, nv, nph, ndp = len(Zg), len(Vg), len(Pg), R.shape[0]
        ndays = len(A["days"])
        ns = len(p["slots"])
        kappa, n_min = float(p["kappa"]), int(p["n_min"])
        t_sel = np.full((ns, ndays), -1)
        v_sel = np.full((ns, ndays), -1)
        score = np.full((ns, ndays, ndp), -np.inf)  # best score over the bet grid, per depth
        phi = np.zeros((ns, ndays, ndp))  # the bet that gave it
        pair = np.full((ns, ndays, nph, ndp), -np.inf)  # score of every (bet, depth) at the chosen (t, v)
        q = np.arange(ndays)
        dq = C["dq"].to_numpy()
        slot = C["slot"].to_numpy()
        az = np.abs(C["z"].to_numpy(float))
        rv = np.nan_to_num(C["relv"].to_numpy(float), nan=-1.0)
        for si, s in enumerate(p["slots"]):
            idx = np.flatnonzero(slot == s)
            if not len(idx):
                continue
            cnt = np.searchsorted(dq[idx], q, side="left")  # candidates of this slot dated before day q
            r = R[:, idx]  # (depth, m)
            known = np.isfinite(r)
            onep = 1.0 + Pg[:, None, None] * np.where(known, r, 0.0)[None]  # (phi, depth, m)
            ruin = (known[None] & (onep <= 0)).astype(float)
            g = np.where(known[None] & (onep > 0), np.log(np.where(onep > 0, onep, 1.0)), 0.0)
            mt = az[idx][None, :] >= Zg[:, None]  # (t, m)
            mv = (Vg[:, None] <= 0) | (rv[idx][None, :] >= Vg[:, None])  # (v, m)
            M = (mt[:, None, None, None, :] & mv[None, :, None, None, :] & known[None, None, None, :, :]).astype(float)
            # M: (t, v, 1, depth, m); g, ruin: (phi, depth, m)

            def cum(x):
                x = np.cumsum(x, axis=-1)
                x = np.concatenate([np.zeros(x.shape[:-1] + (1,)), x], axis=-1)
                return x[..., cnt]  # (..., days)

            N = cum(np.broadcast_to(M, (nz, nv, 1, ndp, len(idx))))  # (t, v, 1, depth, days)
            S1 = cum(M * g[None, None])  # (t, v, phi, depth, days)
            S2 = cum(M * (g * g)[None, None])
            RU = cum(M * ruin[None, None])
            with np.errstate(divide="ignore", invalid="ignore"):
                ss = np.maximum(S2 - S1 * S1 / N, 0.0)
                sd_sum = np.sqrt(N / (N - 1) * ss)
                sc = S1 - kappa * sd_sum
            sc = np.where((N >= n_min) & (RU == 0) & np.isfinite(sc), sc, -np.inf)
            best = sc.max(axis=2)  # (t, v, depth, days): best over the bet grid
            arg = sc.argmax(axis=2)  # first (smallest) bet wins ties
            fin = np.isfinite(best)
            with np.errstate(invalid="ignore"):
                avg = np.where(fin.any(axis=2), np.where(fin, best, 0.0).sum(axis=2) / np.maximum(fin.sum(axis=2), 1),
                               -np.inf)  # (t, v, days)
            flat_avg = avg.reshape(nz * nv, ndays)
            pick = flat_avg.argmax(axis=0)  # grid order: the first wins ties
            on = np.isfinite(flat_avg[pick, q])
            ti, vi = pick // nv, pick % nv
            t_sel[si] = np.where(on, ti, -1)
            v_sel[si] = np.where(on, vi, -1)
            b = best[ti, vi, :, q]  # (days, depth)
            a = arg[ti, vi, :, q]
            score[si] = np.where(on[:, None], b, -np.inf)
            phi[si] = np.where(on[:, None] & np.isfinite(b), Pg[a], 0.0)
            pair[si] = np.where(on[:, None, None], sc[ti, vi, :, :, q], -np.inf)  # (days, bet, depth)
        return dict(t_sel=t_sel, v_sel=v_sel, score=score, phi=phi, pair=pair, bets=Pg, days=A["days"])

    # ------------------------------------------------------------ paper account
    def _starts(self) -> list:
        s = self.params.get("account_start")
        if s is None:
            return []
        if isinstance(s, (str, pd.Timestamp, date)) or not hasattr(s, "__iter__"):
            s = [s]
        return sorted({pd.Timestamp(x).date() for x in s})

    def _paper(self, A: dict, C: pd.DataFrame, P: dict, ks: np.ndarray, R: np.ndarray, ASK: np.ndarray,
               KK: np.ndarray, S: dict) -> pd.DataFrame:
        """Rules 9-10: walk the candidates in time order with a paper account
        and decide which ones become signals, at which strike and size."""
        p = self.params
        rc = self.config.risk
        pr = self._pricer()
        fee, (lo, hi) = self.fee, self.band
        Zg, Vg, Dg = (np.asarray(p[k], float) for k in ("z_grid", "vol_grid", "depth_grid"))
        slots = list(p["slots"])
        c, iv, mod, dates = A["c"], A["iv"], A["mod"], A["dates"]
        m = len(C)
        cols = {k: np.full(m, np.nan) for k in ("t", "v", "depth", "phi", "score", "ask_est", "size_frac",
                                                  "paper_equity", "paper_peak", "room", "bet", "roi", "contracts", "pnl")}
        k_out = np.zeros(m, int)
        emit = np.zeros(m, bool)
        why = np.array([""] * m, dtype=object)
        starts, nxt = self._starts(), 0
        eq = peak = float(rc.starting_equity)
        day = None
        day_eq = day_floor = eq
        halted = False
        streak = 0
        pos = None  # open paper trade: dict(dir, xbar, pbar, status, pnl, K, call)

        def settle(upto_bar):
            """Book the open trade if it has finished by `upto_bar`'s close."""
            nonlocal pos, eq, peak, streak, halted
            if pos is None:
                return
            if pos["status"] == 1 and pos["xbar"] <= upto_bar:
                pnl = pos["pnl"]
                eq += pnl
                if pnl < -1e-9:
                    streak += 1
                    if rc.loss_streak_stop is not None and streak >= rc.loss_streak_stop:
                        halted = True
                elif pnl > 1e-9:
                    streak = 0
                peak = max(peak, eq)  # the high only counts when flat
                pos = None
            elif pos["status"] == -1 and pos["day"] != dates[upto_bar]:
                pos = None  # void trade: no fill, no result

        for r in range(m):
            i = int(C["i"].iat[r])
            d_now = dates[i]
            if d_now != day:
                if pos is not None:
                    settle(i)
                if nxt < len(starts) and d_now >= starts[nxt]:  # a real account opens here
                    eq = peak = float(rc.starting_equity)
                    streak, pos = 0, None
                    while nxt < len(starts) and d_now >= starts[nxt]:
                        nxt += 1
                day, halted = d_now, False
                day_eq, day_floor = eq, self._floor(peak)
            settle(i)
            cols["paper_equity"][r], cols["paper_peak"][r] = eq, peak
            q = int(C["dq"].iat[r])
            si = slots.index(int(C["slot"].iat[r]))
            ti, vi = S["t_sel"][si, q], S["v_sel"][si, q]
            if ti < 0:
                why[r] = "slot off"
                continue
            cols["t"][r], cols["v"][r] = Zg[ti], Vg[vi]
            rel = C["relv"].iat[r]
            if abs(C["z"].iat[r]) < Zg[ti] or (Vg[vi] > 0 and not (np.isfinite(rel) and rel >= Vg[vi])):
                why[r] = "below threshold or volume cut"
                continue
            sc = S["pair"][si, q]  # (bet, depth)
            flat_sc = sc.T.ravel()  # depth-major: ties go to the deeper strike, then the smaller bet
            order = [(int(x) // len(S["bets"]), int(x) % len(S["bets"]))
                     for x in np.argsort(-flat_sc, kind="stable") if flat_sc[x] > 0]
            if not order:
                why[r] = "no depth with an edge"
                continue
            d = int(C["dir"].iat[r])
            call = d > 0
            # paper equity at this bar's close (a reversal marks the open trade at the bid)
            e_now, pk_now = eq, peak
            if pos is not None:
                if pos.get("n") and pos["pbar"] == i and d == -pos["dir"]:
                    mark = pr.bid(c[i], pos["K"], max(CLOSE_MIN - mod[i] - BAR_MIN, 0), iv[i], pos["call"])
                    e_now = eq + pos["n"] * (mark * 100.0 - fee) - pos["cost"]
                    pk_now = max(peak, e_now)
                else:
                    why[r] = "position open"
                    continue
            if halted:
                why[r] = "loss-streak stop"
                continue
            lim = []
            if rc.daily_max_loss_pct is not None:
                lim.append(rc.daily_max_loss_pct * day_eq)
            if rc.daily_loss_room_share is not None:
                lim.append(rc.daily_loss_room_share * max(day_eq - day_floor, 0.0))
            loss = day_eq - e_now
            if lim and loss > 1e-9 and loss >= min(lim) - 1e-9:
                why[r] = "daily loss stop"
                continue
            room = e_now - self._floor(pk_now)
            cols["room"][r] = room
            if room <= 0:
                why[r] = "at the floor"
                continue
            ramp = rc.bet_ramp(e_now)
            cap = min(0.5, float(rc.max_capital_pct)) if ramp is None else min(0.5, float(rc.max_capital_pct), ramp)
            m_left = max(CLOSE_MIN - mod[i] - BAR_MIN, 0)
            chosen = None
            for di, pj in order:
                B = min(S["bets"][pj] * room, cap * e_now)
                k = int(ks[di, r])
                a = pr.ask(c[i], self._strike(c[i], k, call), m_left, iv[i], call)
                if not (math.isfinite(a) and lo <= a <= hi):
                    continue
                if a * 100.0 + fee <= B + 1e-9 and a * 100.0 + 2 * fee <= room + 1e-9:
                    chosen = (di, pj, k, a, B)
                    break
            if chosen is None:
                why[r] = "no eligible depth affordable"
                continue
            di, pj, k, a, B = chosen
            emit[r] = True
            why[r] = "signal"
            k_out[r] = k
            frac = B / e_now
            cols["depth"][r], cols["phi"][r], cols["score"][r] = Dg[di], S["bets"][pj], sc[pj, di]
            cols["ask_est"][r], cols["size_frac"][r], cols["bet"][r] = a, frac, B
            cols["roi"][r] = R[di, r]  # label of the chosen depth (NaN until the trade finishes)
            # --- book the paper trade (known only once it has finished)
            if pos is not None:  # reversal: the old trade closes at the same open
                settle(i + 1)
                pos = None  # (still open only if the data end before that open)
                loss = day_eq - eq
                if halted or (lim and loss > 1e-9 and loss >= min(lim) - 1e-9):
                    continue  # the engine's stops refuse the new entry after that close
            st = int(P["status"][r])
            if st == -1:
                pos = dict(status=-1, day=d_now, dir=d)
                continue
            if not P["entered"][r]:  # the entry bar is not in the data yet
                pos = dict(status=0, dir=d, xbar=10 ** 12, pbar=-1)
                continue
            if not np.isfinite(ASK[di, r]):  # outside the premium band at the fill: no fill
                continue
            a_e = float(ASK[di, r])
            per = a_e * 100.0 + fee
            e_in = eq  # equity at the entry (after a reversal's close)
            room_in = e_in - self._floor(peak)
            ramp_in = rc.bet_ramp(e_in)
            cap_in = float(rc.max_capital_pct) if ramp_in is None else min(float(rc.max_capital_pct), ramp_in)
            f_in = min(frac, 0.5, cap_in)
            mult = rc.loss_streak_size_mult if (rc.loss_streak_halve is not None and streak >= rc.loss_streak_halve) else 1.0
            n = int(math.floor(mult * f_in * e_in / per)) if per > 0 else 0
            n = min(n, self.max_n, int(math.floor(max(room_in, 0.0) / (a_e * 100.0 + 2 * fee))))
            if n < 1 and mult < 1.0 and per <= f_in * e_in and a_e * 100.0 + 2 * fee <= room_in:
                n = 1
            if n < 1:  # the engine would not fill it
                continue
            cost = n * per
            pnl = cost * float(R[di, r]) if st == 1 else float("nan")
            cols["contracts"][r], cols["pnl"][r] = n, pnl
            pos = dict(status=st, dir=d, xbar=int(P["xbar"][r]) if st == 1 else 10 ** 12, pbar=int(P["pbar"][r]),
                       pnl=pnl, n=n, cost=cost, K=float(KK[di, r]), call=call)
        T = C.copy()
        for k, v in cols.items():
            T[k] = v
        T["strike_k"] = k_out
        T["traded"] = emit
        T["why"] = why
        T["status"] = P["status"]
        return T

    # ------------------------------------------------------------ generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = self._empty(f)
        self.table, self.choices = None, None
        if len(f) < 2:
            return out
        if self._interval(f) != BAR_MIN:
            log.warning("t1_walkforward needs %d-minute bars: no signals", BAR_MIN)
            return out
        A = self._arrays(f)
        ex_z = float(self.params["exit_z"])
        out["exit_call"] = A["z"] <= -ex_z
        out["exit_put"] = A["z"] >= ex_z
        C = self._candidates(A)
        if C.empty:
            self.table = C
            return out
        P = self._paths(A, C)
        ks = self._depth_k(C)
        R, ASK, KK = self._labels(A, C, P, ks)
        S = self._select(A, C, R)
        self.choices = S
        T = self._paper(A, C, P, ks, R, ASK, KK, S)
        self.table = T
        E = T[T["traded"]]
        rows = E["i"].to_numpy()
        sig = np.zeros(len(f), dtype=int)
        sig[rows] = E["dir"].to_numpy()
        out["signal"] = sig
        ust = np.full(len(f), np.nan)
        ust[rows] = E["ref"].to_numpy()
        out["u_stop"] = ust
        frac = np.zeros(len(f))
        frac[rows] = E["size_frac"].to_numpy()
        out["size_frac"] = frac
        sk = np.zeros(len(f), dtype=int)
        sk[rows] = E["strike_k"].to_numpy()
        out["strike_k"] = sk
        return out
