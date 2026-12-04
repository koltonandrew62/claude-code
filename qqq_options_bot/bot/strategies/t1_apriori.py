"""t1_apriori: T1Growth's trade (a volume-confirmed hourly impulse, an
in-the-money 0DTE QQQ call or put, a stop at the impulse bar's open, held to
the flatten) rebuilt with every setting fixed a priori, sized from the room
above a 15% drawdown floor.

Why this exists. T1Growth turns $1,450 into ~$1.5M on the scorecard (#10,
50% bets, $950 floor) but falls up to -69% from its high, and its settings
were picked by looking at the whole history, the test period after
2025-08-29 included. The owner asked: "fix t1_growth so it isn't overfit and
test it just reduce the -69% part to only -15% but with those returns".

How the rules were set. Every rule below was written down, with its reason,
before this module was run on any data, and none was changed after a run
(no grid, no walk-forward search, no variant tried and dropped). The author
had read T1Growth's and growth_fixed's docstrings, which report in-sample
findings (which clock hours, volume cuts and strikes did well); no rule here
is taken from those findings: where T1Growth made a data-picked choice, this
module uses the plainest choice that needs no data (table at the end of the
rulebook). Data after 2025-08-29 influenced nothing.

Revision history (one revision, disclosed). Version 1, as first written,
let rule 8 step PAST the money until a contract fit the bet. Before any
scorecard run, its paper account (rule 10, default config, Feb-Jun 2024 rows
only were looked at) showed what that means at $1,500 under a 15% floor: a
quarter of the $225 room ($56) buys only contracts 3-11 strikes out of the
money ($0.05-$0.45, bids near zero); 10 of its 11 trades lost almost all
their premium and by mid-March 2024 the room ($24) could not buy any
contract, so it froze at ~$1,305 (-13%). Version 2 (this module) changes
two things and nothing else: rule 8 stops at the first strike at or in the
money (the rule's own reason - time value is the expensive part - already
excludes contracts that are all time value), and a signal no allowed strike
fits is emitted with size_frac = bet / equity at the stop-level strike
instead of size_frac 0 (the engine still buys only what fits the bet; the
scorecard's edge run can then measure every signal). Version 2 was fixed
before any scorecard run of either version; v1's scorecard is reported at
the end for the record (params shallowest_k=None, emit_unaffordable=False).
No data after 2025-08-29 was looked at before either version was fixed.

RULEBOOK (every rule the strategy applies; parameter names in brackets)
=======================================================================
1. Bars. Hourly bars aligned to 09:30 [BAR_MIN = 60]; any other spacing gives
   no signals. Why: the impulse is measured against an hourly implied move.
2. Impulse. A bar's open->close log move is at least [z_min = 1.0] implied
   bar s.d. = yesterday's VXN x sqrt(60 / (390 x 252)). Direction = the
   move's sign: up -> call, down -> put. Why: one standard deviation is the
   natural unit; the bar moved more than the options market priced for an
   hour. One threshold for every hour (T1Growth used 1.5 for 10:30 and 1.0
   for 12:30/13:30, picked in-sample).
3. Signal bars. Every bar whose next bar (the engine's fill) is inside
   RiskConfig.first_entry_time .. last_entry_time and is not the flatten bar
   of a regular session: with the defaults the 09:30, 10:30, 11:30, 12:30 and
   13:30 bars (entries 10:30 .. 14:30). Why: no clock hour is singled out;
   choosing hours was one of T1Growth's in-sample choices.
4. Volume. Relative volume = the bar's volume / the mean volume of the same
   clock bar over the previous [vol_days = 20] sessions (today excluded; all
   20 required, so the first month of data gives no signals) must be at
   least [vol_cut = 1.0]. Why: 20 sessions is the conventional one-month
   volume average; 1.0 means "at least that hour's normal volume", the
   plainest test that the impulse came with real flow. T1Growth chose its cut
   each day from (1.0, 1.25, 1.5) by in-sample growth; there is no grid here.
5. Exits. QQQ stop at the impulse bar's open [u_stop] (a fully retraced
   impulse is a failed thesis); an opposite signal (rules 2-4 the other way)
   closes the trade at the next open and may reverse it [exit_on_opposite];
   otherwise the engine sells at RiskConfig.flatten_time. No profit target,
   option-% stop, trailing stop or time stop. Why: the thesis is "the flow
   behind the impulse carries into the close"; only a full retrace or a
   fresh opposite impulse says otherwise. (T1Growth's extra close-based exit,
   exit_z, was picked in-sample and is dropped.)
6. Drawdown budget. Floor = max(RiskConfig.equity_floor, F x the account's
   high), F = max(RiskConfig.floor_peak_fraction, 1 - [max_drawdown = 0.15]),
   the high measured while flat (the engine's rule). Room = equity - floor
   (the engine's RiskManager.floor_room). Why: the owner's limit, -15% from
   the high; the engine enforces the same floor when run with
   floor_peak_fraction 0.85 (scorecard --owner-floor 0.85).
7. Bet = [room_share = 1/4] x room. Why: drawdown-controlled growth
   (Grossman & Zhou 1993) puts a constant share of the CUSHION above the
   floor at risk, not a share of equity, so bets shrink toward the floor and
   never cross it. The share is fixed without data: with a quarter, even if
   every trade could lose its whole premium, the longest losing run expected
   in ~200 coin flips (log2 200 ~ 8) still leaves (3/4)^8 ~ 10% of the room,
   so a streak of losers shrinks the bets but does not end trading; two total
   losses in a day (44% of the room) stay inside the engine's daily stop
   (half the room). Any share above the trade's unknown Kelly fraction (in
   room terms) would be over-betting; we do not estimate it (that would be
   fitting).
8. Strike. Start at the strike at the impulse bar's open (calls: the highest
   strike at or below it; puts: the lowest at or above it), i.e. the stop
   level, so the option is still at or in the money when the stop fills;
   step one strike at a time toward the money, no further than the first
   strike at or in the money [shallowest_k = 0] (strike_k 0, the engine's
   count), and take the first (deepest) strike whose ask is inside
   [min_premium = 0.05, max_premium = 20] (the engine's widest allowed band)
   and whose worst case for one contract, ask x 100 + 2 x fee, is at most the
   bet. Priced at the signal bar's close with the time left at the next
   open. Why: deep in the money pays the least time value per unit of delta;
   time value is the cost the variance risk premium makes expensive and an
   out-of-the-money 0DTE contract is nothing but time value (plus the
   largest spread and fee share); the budget, not a data-picked depth,
   decides how deep the account can go.
   If no allowed strike fits [emit_unaffordable = True], the signal is still
   emitted with the stop-level strike and size_frac = bet / equity: the
   engine then buys it only if one contract fits that bet at its own prices
   (at $1,450 it never does), an opposite one still closes a trade (rule 5),
   and the scorecard's "edge" run (no account limits) measures every signal.
9. Size. size_frac = bet / equity (capped at [max_bet = 0.5], the owner's
   hard cap; with rule 7 it is at most 0.25 x 15% = 3.75% of equity).
   strike_k = the rule-8 strike counted the engine's way. The engine then
   buys as many contracts as size_frac x its equity pays for, cut by its own
   floor, settled cash, bet ramp and loss-streak brake.
10. Paper account. Rules 6-9 need the account's equity, high and room at
   each signal. A paper account replays the strategy bar by bar exactly as
   bot/backtest.run_backtest does (same order: exits at the open, entries,
   in-bar stop, decisions at the close; the engine's own pick_contract,
   size_order and RiskManager, so the owner's floor, bet ramp, daily loss
   stop, loss-streak brake and T+1 settled cash all apply), with options
   priced at the expensive end of the test range [paper_iv_mult = 1.0 x VXN,
   paper_slippage = $0.03] so a strike that fits on paper fits at every
   cheaper price. The decision for a signal at bar i uses the paper state at
   bar i's close; a position the signal would close is valued at the bid at
   that close. The paper starts at RiskConfig.starting_equity on the first
   day of the data and restarts there (equity = high = start) on the first
   day >= each date in [account_start] (None, one date or a list; the
   scorecard passes its --start). Session closes come from the exchange
   calendar (13:00 on July 3 Mon-Thu, the day after Thanksgiving and Dec 24
   Mon-Thu, else 16:00), never from later bars, so a decision cannot depend
   on data after it (the hourly feed has no 12:30 bar on 13:00 closes, so
   there the 11:30 bar is the last and is the flatten bar, as in the
   engine). Known gap: a day whose bars end early without a calendar early
   close (2026-01-30 in this data) is a regular day to the paper but a
   13:00 close to the engine; their equity can differ by that day's trade.
11. Engine overrides [risk_overrides] (used when run_backtest is called
   directly; the scorecard uses the same values): fraction sizing,
   risk_fraction = max_capital_pct = max_bet, premium band 0.05-20. The
   owner's daily loss stop, streak brake, bet ramp and floor stay as
   configured.
12. Never: sells or spreads options, holds past the flatten, adds to a
   position, bets more than rule 7 allows, or uses a bar after the signal
   bar for any decision.

T1Growth settings and how this module sets them
-----------------------------------------------
  T1Growth setting                 T1Growth (how chosen)              t1_apriori
  z_late 1.0 (12:30, 13:30 bars)   earlier rounds' research            z_min 1.0 for every bar (rule 2)
  z_early 1.5 (10:30 bar)          earlier rounds' research            z_min 1.0 (rule 2)
  late_starts / early_starts;      in-sample (11:30 "lost money")      every bar with an allowed entry,
   09:30 and 11:30 bars dropped                                         09:30..13:30 (rule 3)
  max_entries_per_day 2            hand-set                            none (one position at a time;
                                                                        the engine's daily stop)
  vol_days 20, min_periods 5       "usual 20-day average"              20, all 20 required (rule 4)
  vol_grid (1.0,1.25,1.5) picked   walk-forward on in-sample-built     fixed 1.0 (rule 4), no labels,
   daily, min_hist 15               labels                              no grid
  strike_k -3, strict              in-sample ("deep ITM is robust")    stop-level strike, walked toward
                                                                        (not past) the money until one
                                                                        contract fits the bet (rule 8)
  impulse_stop (u_stop = open)     in-sample check                     kept, a priori (rule 5)
  exit_z 1.0 close-based exit      in-sample (14 cases)                dropped (rule 5)
  exit_on_opposite True            hand-set                            True (rule 5)
  label_iv_mult 1.0, slippage .03  "expensive end, before looking"     same values, used only to price
                                                                        the paper account (rule 10)
  risk_fraction 0.5 of equity      in-sample Kelly ~0.5                1/4 of the room above the
                                                                        85% floor (rules 6-7)
  daily_max_loss_pct 0.60          hand-set override                   not overridden (owner's rule)
  premium band 0.05-20             engine limits                       same (rule 8)

No look-ahead: the impulse and volume at row i use bars <= i (the volume
baseline excludes the current session); the paper account's state at row i
comes only from bars <= i and calendar facts; the engine fills at the next
bar's open. tests/test_t1_apriori.py regenerates the signals from data cut
at 6 points (right after signal bars included) and from data whose bars
after a day D were altered, and checks every row up to the cut / D is
unchanged; it also checks the paper account against the engine.

Live use: generate() replays the paper account from the first bar it is
given, so it needs the full 1h history (2024 on) to reproduce the backtest's
sizes, and the operator should set account_start to the day the real
account starts. Run with --apply-strategy-overrides so size_frac and
strike_k are used.

Scorecard (scripts/eval_famous.py, $1,450 start, 2024-01-04 .. 2026-12-01)
=========================================================================
$ python scripts/eval_famous.py --owner-floor 0.85 --strategy bot.strategies.t1_apriori:T1APriori --json results/t1_apriori.json
t1_apriori                   trades  278  win 43.9%  avg/trade 2.2% (dev 7.6%, holdout -5.4%)  owner $1,450  max $1,450  ceiling x1.17 @ 0.05  [#10]
$ python scripts/eval_famous.py --owner-floor 0.85 --start 2025-09-02 --strategy bot.strategies.t1_apriori:T1APriori --json results/t1_apriori_holdout.json
t1_apriori                   trades  114  win 36.0%  avg/trade -5.5% (dev None%, holdout -5.5%)  owner $1,450  max $1,450  ceiling x0.94 @ 0.01  [#10]

                              #1 (IV 0.70)     #10 (IV 0.84)    #20 (IV 1.00)
  owner, 85% floor            $1,450, 0 trades $1,450, 0 trades $1,450, 0 trades  (drawdown 0.0%)
  max, $950 floor             $1,450, 0 trades $1,450, 0 trades $1,450, 0 trades
  edge: trades, mean ROI      278, +5.4%       278, +2.2%       278, -1.4%
    dev / holdout mean ROI    +10.7% / -2.2%   +7.6% / -5.4%    +4.0% / -9.1%
    t-stat (all)              1.23             0.54             -0.37
    ceiling (best fixed f,    x2.29 @ 12%      x1.17 @ 5%       x0.96 @ 1%
      hindsight); at 50% bets x0.001           x0.000           x0.000
  fresh account from 2025-09-02:
    owner, 85% floor          $1,450, 0 trades $1,450, 0 trades $1,450, 0 trades
    edge mean ROI (114 trades)-2.2%            -5.5%            -9.1%

What the numbers say. At $1,450 the 15% floor leaves $217.50 of room; a
quarter of it ($54.38) buys no contract at or in the money (all 335 signals
of 2024-2026 and all 129 after 2025-09-02 were unaffordable), so the
strategy never trades: it cannot lose more than 15%, and it makes nothing.
At a high, the median signal needs an account of ~$7,400 for one
at-the-money contract (2024 $6.0k, 2025 $7.3k, 2026 $10.5k) and ~$15,600
for one at the stop-level strike. The signal itself, set a priori, has no
reliable edge: +2.2% a trade at #10 (t = 0.54), +7.6% before 2025-08-29 and
-5.4% after; even the best fixed fraction picked with hindsight only turns
$1,450 into $1,694 (#10), and 50% bets (T1Growth's size) would have lost
more than 99.9% in every scenario. T1Growth's $1.53M (#10, 50% bets, -69%)
rests on choices made with the whole history in view; without them there
is no $1.5M to scale down. A 15% drawdown cannot coexist with T1Growth-like
returns here.

For the record (not deliverables; same scorecard code, 85% floor):
  version 1 (shallowest_k=None, emit_unaffordable=False): owner #1 $1,355
    (6 trades, worst -10.6%), #10 $1,364 (8, -8.0%), #20 $1,261 (11, -13.5%),
    last trade 2024-03; fresh account from 2025-09-02: #1 $1,329 (3 trades),
    #10 $1,310 (7, -9.7%), #20 $1,256 (9, -13.4%), last trade 2025-10.
  this version with a $25,000 start (diagnostic only): owner #1 $30,434
    (92 trades, worst -7.7%), #10 $27,826 (-10.0%), #20 $25,091 (-13.0%);
    the paper account (priced like #20) peaked at $28,840 in 2024-Q3, slid
    to $25,091, and from June 2025 a quarter of its $576 room could not buy
    an at-the-money contract, so it stopped trading just above its floor.
"""
from __future__ import annotations

import copy
import logging
import math
from datetime import date

import numpy as np
import pandas as pd

from ..config import BotConfig
from .base import ExitRules, Strategy

log = logging.getLogger(__name__)

YEAR_MIN = 390.0 * 252.0  # trading minutes in a year (annual implied vol -> per-bar s.d.)
BAR_MIN = 60  # rule 1
OPEN_MIN = 9 * 60 + 30
K_MIN, K_MAX = -25, 79  # strike_k range the engine accepts

DEFAULTS = dict(
    z_min=1.0,  # rule 2: impulse size in implied bar s.d.
    vol_days=20,  # rule 4: sessions in the same-hour volume baseline (all required)
    vol_cut=1.0,  # rule 4: relative volume floor (1.0 = that hour's normal)
    max_drawdown=0.15,  # rule 6: the owner's limit, -15% from the high
    room_share=0.25,  # rule 7: share of the room above the floor bet per trade
    max_bet=0.5,  # rule 9: owner's hard cap on size_frac
    min_premium=0.05,  # rule 8: the engine's widest allowed premium band
    max_premium=20.0,
    shallowest_k=0,  # rule 8: no strike further from the money than strike_k 0 (None = v1: no bound)
    emit_unaffordable=True,  # rule 8: emit unaffordable signals at the stop-level strike (v1: False)
    paper_iv_mult=1.0,  # rule 10: paper pricing = expensive end of the test range
    paper_slippage=0.03,
    account_start=None,  # rule 10: None, one date or a list of dates
)


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


def _hm(t) -> int:
    return t.hour * 60 + t.minute


def early_close(d: date) -> bool:
    """NYSE 13:00 early closes (calendar rule): July 3 when it is a Monday to
    Thursday, the Friday after Thanksgiving (4th Thursday of November), and
    December 24 when it is a Monday to Thursday."""
    wd = d.weekday()
    if d.month == 7 and d.day == 3 and wd <= 3:
        return True
    if d.month == 11 and wd == 4 and 23 <= d.day <= 29:
        return True
    if d.month == 12 and d.day == 24 and wd <= 3:
        return True
    return False


class T1APriori(Strategy):
    def __init__(self, params: dict | None = None, config: BotConfig | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="t1_apriori",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=True,  # u_stop: the impulse bar's open
                exit_on_opposite=True,
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        if not 0.0 < float(p["room_share"]) <= 1.0:
            raise ValueError(f"room_share must be in (0, 1] (got {p['room_share']!r})")
        if not 0.0 < float(p["max_drawdown"]) < 1.0:
            raise ValueError(f"max_drawdown must be in (0, 1) (got {p['max_drawdown']!r})")
        mb = float(p["max_bet"])
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": mb,
            "max_capital_pct": mb,
            "fraction_min_premium": float(p["min_premium"]),
            "fraction_max_premium": float(p["max_premium"]),
        }
        # Engine settings come from the bot's config, never from literals.
        self.config = config or BotConfig()
        rc, ex = self.config.risk, self.config.execution
        self.fee = float(ex.commission_per_contract + ex.fees_per_contract)
        self.inc = float(ex.strike_increment)
        self.flat_lead = 16 * 60 - _hm(rc.flatten_time)  # minutes before the close to be flat
        self.entry_min, self.entry_max = _hm(rc.first_entry_time), _hm(rc.last_entry_time)
        self.table: pd.DataFrame | None = None  # one row per signal: paper state and decision
        self.paper_trades: pd.DataFrame | None = None

    # ------------------------------------------------------------ settings
    def paper_config(self) -> BotConfig:
        """The configuration the paper account runs under (rules 6, 10, 11):
        the bot's own risk rules with the 85%-or-tighter floor, the engine
        overrides, and pricing at the expensive end of the test range."""
        p = self.params
        cfg = copy.deepcopy(self.config)
        rc = cfg.risk
        rc.floor_peak_fraction = max(float(rc.floor_peak_fraction or 0.0), 1.0 - float(p["max_drawdown"]))
        rc.equity_floor = float(rc.equity_floor or 0.0)
        for k, v in self.risk_overrides.items():
            setattr(rc, k, v)
        rc.validate()
        cfg.execution.iv_multiplier = float(p["paper_iv_mult"])
        cfg.execution.slippage = float(p["paper_slippage"])
        return cfg

    def signal_bars(self, interval: int = BAR_MIN) -> tuple[int, ...]:
        """Rule 3: bar starts (minutes after 09:30) whose next bar is an allowed,
        non-flatten entry on a regular session."""
        out = []
        for s in range(0, 390, interval):
            entry = OPEN_MIN + s + interval
            if self.entry_min <= entry <= self.entry_max and entry + interval <= 16 * 60 - self.flat_lead:
                out.append(s)
        return tuple(out)

    def _starts(self) -> list:
        s = self.params.get("account_start")
        if s is None:
            return []
        if isinstance(s, (str, pd.Timestamp, date)) or not hasattr(s, "__iter__"):
            s = [s]
        return sorted({pd.Timestamp(x).date() for x in s})

    # ------------------------------------------------------------ features
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60) if len(d) else BAR_MIN

    @staticmethod
    def _z(f: pd.DataFrame, interval: int) -> np.ndarray:
        """Rule 2: each bar's open->close log move in implied bar s.d."""
        o, c = f["open"].to_numpy(float), f["close"].to_numpy(float)
        sd_bar = f["vix_prev"].to_numpy(float) * math.sqrt(interval / YEAR_MIN)
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.log(c / o) / sd_bar
        return np.where(np.isfinite(z), z, 0.0)

    def _relvol(self, f: pd.DataFrame) -> np.ndarray:
        """Rule 4: bar volume / mean volume of the same clock bar over the
        previous vol_days sessions (the current session excluded, all needed)."""
        n = int(self.params["vol_days"])
        v = f["volume"].astype(float)
        base = v.groupby(f["min_from_open"]).transform(lambda s: s.shift(1).rolling(n, min_periods=n).mean())
        with np.errstate(divide="ignore", invalid="ignore"):
            r = (v / base).to_numpy(float)
        return np.where(np.isfinite(r), r, np.nan)

    def raw_signals(self, f: pd.DataFrame, interval: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Rules 2-4: direction (+1 / -1 / 0) per bar, plus z and relative volume."""
        p = self.params
        z = self._z(f, interval)
        rel = self._relvol(f)
        at = np.isin(f["min_from_open"].to_numpy(), self.signal_bars(interval))
        ok = at & (np.abs(z) >= float(p["z_min"])) & (np.nan_to_num(rel, nan=0.0) >= float(p["vol_cut"]))
        ok &= np.isfinite(f["vix_prev"].to_numpy(float))
        return np.where(ok, np.sign(z), 0).astype(int), z, rel

    # ------------------------------------------------------ paper account
    def _strike_for(self, pr, S: float, u: float, call: bool, m_left: float, iv: float, bet: float):
        """Rule 8: the deepest strike from the stop level toward the money (no
        further than shallowest_k) whose ask is in the band and whose
        one-contract worst case fits the bet. Returns (strike_k, ask, k0):
        k0 = the stop-level strike_k; strike_k and ask are None if none fits."""
        inc, fee = self.inc, self.fee
        lo, hi = float(self.params["min_premium"]), float(self.params["max_premium"])
        kmax = self.params.get("shallowest_k")
        kmax = K_MAX if kmax is None else int(min(max(kmax, K_MIN), K_MAX))
        if call:
            base = math.floor(S / inc) * inc
            k0 = int(round((math.floor(u / inc) * inc - base) / inc))
        else:
            base = math.ceil(S / inc) * inc
            k0 = int(round((base - math.ceil(u / inc) * inc) / inc))
        k0 = max(min(k0, 0), K_MIN)
        for k in range(k0, max(kmax, k0) + 1):
            K = base + k * inc if call else base - k * inc
            if K <= 0:
                break
            a = pr.ask(S, K, m_left, iv, call)
            if not math.isfinite(a):
                continue
            if a < lo:
                break  # further out of the money only gets cheaper
            if a > hi:
                continue
            if a * 100.0 + 2.0 * fee <= bet + 1e-9:
                return k, a, k0
        return None, None, k0

    def _paper(self, f: pd.DataFrame, sig: np.ndarray, z: np.ndarray, rel: np.ndarray, interval: int):
        """Rule 10: replay the engine bar by bar and decide size_frac / strike_k
        for each signal from the paper state at the signal bar's close."""
        bt = _engine()
        from ..risk import RiskManager
        from ..sizing import round_price, size_impact

        cfg = self.paper_config()
        rc, exe = cfg.risk, cfg.execution
        pr = bt.OptionPricer(exe)
        fee, share, mb = self.fee, float(self.params["room_share"]), float(self.params["max_bet"])
        idx = f.index
        o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        ivs = f["vix_prev"].to_numpy(float)
        mod = (idx.hour * 60 + idx.minute).to_numpy()
        dates = np.array(idx.date)
        n = len(f)
        early = np.array([early_close(d) for d in dates]) if n else np.zeros(0, bool)
        cmin = np.where(early, bt.EARLY_CLOSE_MIN, bt.CLOSE_MIN)
        # flatten bars by the clock (rule 10); on 13:00 closes the hourly feed has
        # no 12:30 bar, so its 11:30 bar is the session's last and the engine
        # flattens there
        flat = ((mod + interval) > (cmin - self.flat_lead)) | (early & ((mod + 2 * interval) > cmin))
        frac = np.zeros(n)
        kk = np.zeros(n, dtype=int)
        rows, trades = [], []
        starts, nxt = self._starts(), 0
        risk = RiskManager(rc)
        pos = None
        pending_entry, pend = 0, None
        pending_exit = None
        cur_day = None

        def close(j: int, px: float, reason: str) -> None:
            nonlocal pos
            px = max(round_price(px - size_impact(pos["n"], exe)), 0.0)
            proceeds = px * 100 * pos["n"] - pos["n"] * fee
            risk.on_close(pos["cost"], proceeds, dates[j], pos["n"] * fee)
            trades.append({"entry_time": pos["t"], "exit_time": idx[j], "direction": pos["dir"], "strike": pos["K"],
                           "contracts": pos["n"], "entry_px": pos["px"], "exit_px": px, "cost": pos["cost"],
                           "pnl": proceeds - pos["cost"], "reason": reason, "signal_row": pos["row"]})
            pos = None

        for i in range(n):
            d = dates[i]
            if d != cur_day:
                if pos is not None:  # the session ended before a clock flatten bar (data gap)
                    j = i - 1
                    close(j, pr.bid(c[j], pos["K"], max(cmin[j] - mod[j] - interval, 0), ivs[j], pos["call"]), "eod")
                if nxt < len(starts) and d >= starts[nxt]:  # a real account opens (rule 10)
                    risk = RiskManager(rc)
                    while nxt < len(starts) and d >= starts[nxt]:
                        nxt += 1
                risk.start_day(d)
                cur_day = d
                pending_entry, pending_exit = 0, None
            iv = ivs[i]
            m_open = float(max(cmin[i] - mod[i], 0))
            m_end = float(max(cmin[i] - mod[i] - interval, 0))
            m_mid = (m_open + m_end) / 2.0
            # 1) exits at this bar's open
            if pos is not None and (pending_exit or flat[i]):
                close(i, pr.bid(o[i], pos["K"], m_open, iv, pos["call"]), pending_exit or "flatten")
            pending_exit = None
            # 2) entry at this bar's open (the engine's own contract picker)
            if pending_entry and pos is None and not flat[i] and not math.isnan(iv):
                ok, _ = risk.can_open(idx[i].to_pydatetime())
                if ok:
                    pick = bt.pick_contract(pending_entry, o[i], m_open, iv, pr, cfg, ("fraction",), risk, self,
                                            size_frac=pend["frac"], strike_k=pend["k"])
                    if pick is not None:
                        K, a, dsz = pick
                        a = dsz.premium if dsz.premium is not None else a
                        pos = {"dir": pending_entry, "call": pending_entry > 0, "K": K, "n": dsz.contracts,
                               "cost": dsz.cost, "px": a, "stop": pend["stop"], "t": idx[i], "row": pend["row"]}
                        risk.on_open(dsz.cost, dsz.contracts * fee)
            pending_entry = 0
            # 3) the QQQ stop inside the bar
            if pos is not None and math.isfinite(pos["stop"]):
                call, u = pos["call"], pos["stop"]
                adv = l[i] if call else h[i]
                if (call and adv <= u) or (not call and adv >= u):
                    s_hit = min(u, o[i]) if call else max(u, o[i])
                    close(i, max(pr.bid(s_hit, pos["K"], m_mid, iv, call), 0.0), "stop")
            # 4) decision at this bar's close (the engine acts at the next open)
            if sig[i] == 0:
                continue
            dir_ = int(sig[i])
            E, P = risk.s.equity, risk.s.peak_equity
            state = "flat"
            if pos is not None:
                state = "opposite" if pos["dir"] == -dir_ else "same"
                px = max(round_price(pr.bid(c[i], pos["K"], m_end, iv, pos["call"]) - size_impact(pos["n"], exe)), 0.0)
                E = E + px * 100 * pos["n"] - pos["n"] * fee - pos["cost"]
                P = max(P, E)
            floor = max(float(rc.equity_floor or 0.0), float(rc.floor_peak_fraction or 0.0) * P)
            room = E - floor
            bet = share * room if room > 0 else 0.0
            k_fit, ask, k0 = (self._strike_for(pr, c[i], o[i], dir_ > 0, m_end, iv, bet) if bet > 0 and E > 0
                              else (None, None, 0))
            if k_fit is not None:
                frac[i], kk[i] = min(bet / E, mb), k_fit
            elif self.params.get("emit_unaffordable", True) and bet > 0 and E > 0:
                frac[i], kk[i] = min(bet / E, mb), k0  # the engine buys it only if it fits the bet
            rows.append({"i": i, "time": idx[i], "dir": dir_, "z": z[i], "relv": rel[i], "state": state,
                         "paper_equity": E, "paper_high": P, "floor": floor, "room": room, "bet": bet,
                         "k_stop_level": k0, "strike_k": kk[i], "ask_est": ask if ask is not None else np.nan,
                         "size_frac": frac[i], "affordable": k_fit is not None, "loss_streak": risk.s.loss_streak})
            if pos is not None and dir_ == -pos["dir"]:
                pending_exit = "opposite"
            if pos is None or pending_exit:
                pending_entry = dir_
                pend = {"frac": frac[i], "k": int(kk[i]), "stop": o[i], "row": i}
        self.table = pd.DataFrame(rows)
        self.paper_trades = pd.DataFrame(trades)
        return frac, kk

    # ------------------------------------------------------------ generate
    def _empty(self, f: pd.DataFrame) -> pd.DataFrame:
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["size_frac"] = 0.0
        out["strike_k"] = 0
        return out

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = self._empty(f)
        if len(f) < 2:
            return out
        interval = self._interval(f)
        if interval != BAR_MIN:
            log.warning("t1_apriori needs %d-minute bars, got %d: no signals", BAR_MIN, interval)
            return out
        sig, z, rel = self.raw_signals(f, interval)
        frac, k = self._paper(f, sig, z, rel, interval)
        on = sig != 0
        out["signal"] = sig
        out["u_stop"] = np.where(on, f["open"].to_numpy(float), np.nan)
        out["size_frac"] = frac
        out["strike_k"] = k
        return out
