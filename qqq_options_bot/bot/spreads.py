"""0DTE multi-leg backtester for QQQ credit spreads, iron condors and iron flies.

The long-option engine (bot/backtest.py) only buys single calls or puts. This
module sells defined-risk structures and reuses that engine's option model
(bot.backtest.OptionPricer) for every leg, so prices, skew, slippage and fees
mean the same thing in both.

How a trade is simulated
------------------------
* Data: QQQ hourly bars (bar start time, US/Eastern) with the `vix_prev`
  column from bot.indicators.build_features (prior day's VXN close as a
  decimal). Every leg is priced with Black-Scholes at
  vix_prev x iv_multiplier (+ put_skew / call_skew), exactly as
  OptionPricer does.
* Time to expiry = minutes to 16:00 ET (13:00 on the NYSE half days listed
  in EARLY_CLOSE_DATES, which are calendar facts known in advance; the
  hourly data stops at the 11:30 bar on those days).
* Decisions use information up to a bar's close; the order fills at the next
  bar's open. A strategy "opened at the 10:30 open" is decided at the close of
  the 09:30 bar and filled at the 10:30 bar's open with the 10:30 open price.
* Strikes sit on QQQ's $1 grid. A short strike "at about 16 delta" is the
  strike whose Black-Scholes |delta| at entry (model IV, entry price, minutes
  left) is closest to 0.16 (ties go to the farther out-of-the-money strike).
  "At the money" is the strike nearest the entry price. Wings are a fixed
  number of dollars farther out.
* Fills, two friction modes:
    "legs"    each leg on its own at the model bid (sells) / ask (buys),
              i.e. mid -/+ half the model spread -/+ slippage, rounded to
              $0.01 per leg, bids floored at $0 (OptionPricer.bid / ask).
    "complex" the whole order at one net price: each leg at mid -/+ half the
              model spread (sells floored at $0), plus ONE slippage for the
              order, net rounded to $0.01. This is how multi-leg orders
              usually fill.
  The model spread is max($0.02, 3% of mid) (ExecutionConfig). It was built
  for single options and overcharges penny-priced legs.
* Fees: (commission + fees) per contract, per leg, per side
  ($0.65 + $0.03 = $0.68). A long leg whose sale price is $0.00 at the exit
  is left to expire worthless (no order, no fee, counted at $0). Short legs
  are ALWAYS bought back (the owner is flat before the close). Optional
  waiver (`waive_btc`, off by default): no commission (regulatory fees still
  paid) on a short leg bought back at $0.05 or less.
* Known artifact: the model spread is 3% of each leg's mid, so buying back a
  deep in-the-money vertical (legs worth $10-$40 each) costs well over its
  width (e.g. $4.23 for a $3 vertical on 2025-04-09), although a real
  vertical that deep trades near its width. `itm_cap=True` (off by default,
  a sensitivity) caps each vertical's buy-back at its width ("complex"; plus
  the order's one slippage) or width + $0.02 + 2 x slippage ("legs").
* Entry is skipped if the net credit is not positive (nobody sells a
  credit spread for a debit).
* Exits: everything still open is closed at the open of the flatten bar (the
  first bar ending after 15:45 ET, i.e. the 15:30 bar on hourly data, 30
  minutes before expiry; or the day's last bar). A strategy stop is checked on
  the bar's CLOSE using the mid mark (cost to close at mid) and fills at the
  next bar's open with full friction.
  `intrabar=True` (pessimistic, for stop strategies): the position is also
  valued at the bar's adverse extreme (high for the call side, low for the
  put side, with the time left at the bar's midpoint); if the stop level is
  reached there, the stop fills inside that bar AT that adverse value (the
  worst price of the bar). This shows how hourly closes can hide stop-outs.
* `clock` (sensitivity, default None = flat): QQQ's realized variance per
  minute is U-shaped (high at the open and the last half hour, low at
  13:30-15:30), while the flat clock spreads it evenly. With clock weights
  per bar the model measures time to expiry in "variance minutes" (rescaled
  so a whole day is still 390), which is how a market that knows the
  intraday pattern would price 0DTE time decay.
* Every trade's P&L is per 1 position contract (1 contract of every leg):
      pnl = (credit - cost to close) x 100 - entry fees - exit fees
  gross_mid_pnl is the same trade at mid prices with no fees: the model's
  edge before any friction.

Sizing (simulate_account)
-------------------------
max loss per contract = (width - credit) x 100 + round-trip fees of every
leg (width = the widest wing). One position at a time, P&L realized at the
exit.
    "owner"        floor = max($950, 75% of the realized high);
                   budget = min(bet_ramp(equity) x equity, equity - floor)
                   (RiskConfig.bet_ramp: 15% at $1,500 or less -> 25% at $10k)
    "floor950"     floor = $950 fixed; budget = min(50% x equity, equity - 950)
    "per_contract" 1 contract every signal, no limits (the raw edge)
contracts = floor(budget / max loss per contract) (capped at
ExecutionConfig.max_contracts_per_order; past 100 contracts each further 100
costs $0.01 a share more per leg per side, as in bot/backtest.py). The trade
is skipped when fewer than 1 contract fits.

Not modelled: early assignment (positions are closed before the close), the
real 0DTE volatility smile (flat vol unless skew is set), intraday IV changes
(the day's IV is fixed at the prior VXN close: shock days are underpriced),
margin / buying-power rules other than the max-loss budget, and the pattern
day trader rule. Real 0DTE quotes differ from this model; treat results as
an estimate, not a record of real fills.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, time

import numpy as np
import pandas as pd

from .backtest import CLOSE_MIN, EARLY_CLOSE_MIN, OptionPricer
from .config import ExecutionConfig, RiskConfig
from .data import interval_minutes
from .sizing import round_price, size_impact

# NYSE 13:00 ET early closes in (and just after) the data range. Calendar
# knowledge, published in advance; tests check it against the bar data.
EARLY_CLOSE_DATES = frozenset(date.fromisoformat(d) for d in (
    "2024-07-03", "2024-11-29", "2024-12-24",
    "2025-07-03", "2025-11-28", "2025-12-24",
    "2026-11-27", "2026-12-24",
))

FRICTIONS = ("legs", "complex")
ACCOUNT_MODES = ("owner", "floor950", "per_contract")
FIXED_FLOOR = 950.0


# --------------------------------------------------------------------- legs
@dataclass(frozen=True)
class Leg:
    is_call: bool
    strike: float
    qty: int  # +1 = long one contract, -1 = short one contract (per position contract)

    @property
    def short(self) -> bool:
        return self.qty < 0

    @property
    def side(self) -> str:
        return "call" if self.is_call else "put"

    def label(self) -> str:
        return f"{'-' if self.short else '+'}{self.strike:g}{'C' if self.is_call else 'P'}"


def legs_label(legs) -> str:
    return " ".join(l.label() for l in sorted(legs, key=lambda x: (x.strike, x.is_call)))


def width_of(legs) -> float:
    """Widest distance between a short and a long strike on the same side."""
    w = 0.0
    for side in (True, False):
        s = [l.strike for l in legs if l.is_call == side and l.short]
        g = [l.strike for l in legs if l.is_call == side and not l.short]
        if s and g:
            w = max(w, max(abs(a - b) for a in s for b in g))
    return w


@dataclass
class Fill:
    price: float  # net per share: credit received (open) or debit paid (close)
    fees: float  # dollars per position contract
    legs_traded: int
    expired: tuple = ()  # long legs left to expire at $0 (close only)


class FillModel:
    """Prices legs with bot.backtest.OptionPricer and fills orders in one of
    the two friction modes (see the module docstring)."""

    def __init__(self, exe: ExecutionConfig | None = None, friction: str = "legs", waive_btc: bool = False,
                 itm_cap: bool = False):
        if friction not in FRICTIONS:
            raise ValueError(f"friction must be one of {FRICTIONS} (got {friction!r})")
        self.exe = exe or ExecutionConfig()
        self.pricer = OptionPricer(self.exe)
        self.friction = friction
        self.waive_btc = waive_btc
        self.itm_cap = itm_cap

    def side_cap(self, width: float) -> float:
        """Most a vertical of this width may cost to buy back when itm_cap is
        on: its width plus the friction the model charges on near-the-money
        $0.02-wide legs ("legs": 2 x ($0.01 + slippage); "complex": nothing
        here, the order's one slippage is added once for the whole order)."""
        if self.friction == "legs":
            return width + self.exe.min_spread + 2 * self.exe.slippage
        return width

    @property
    def fee(self) -> float:
        return self.exe.commission_per_contract + self.exe.fees_per_contract

    def mid(self, leg: Leg, S: float, minutes: float, iv: float) -> float:
        return self.pricer.mid(S, leg.strike, minutes, iv, leg.is_call)

    def mark(self, legs, S: float, minutes: float, iv: float) -> float:
        """Cost to close at mid, per share (shorts bought, longs sold)."""
        return sum(-l.qty * self.mid(l, S, minutes, iv) for l in legs)

    def _sell_px(self, leg, S, m, iv) -> float:
        if self.friction == "legs":
            return self.pricer.bid(S, leg.strike, m, iv, leg.is_call)
        md = self.mid(leg, S, m, iv)
        return max(md - self.pricer.half_spread(md), 0.0)

    def _buy_px(self, leg, S, m, iv) -> float:
        if self.friction == "legs":
            return self.pricer.ask(S, leg.strike, m, iv, leg.is_call)
        md = self.mid(leg, S, m, iv)
        return md + self.pricer.half_spread(md)

    def open(self, legs, S: float, minutes: float, iv: float) -> Fill:
        net = 0.0
        for l in legs:
            net += self._sell_px(l, S, minutes, iv) if l.short else -self._buy_px(l, S, minutes, iv)
        if self.friction == "complex":
            net -= self.exe.slippage
        return Fill(round_price(net), len(legs) * self.fee, len(legs))

    def close(self, legs, S: float, minutes: float, iv: float) -> Fill:
        cost, fees, traded, expired = 0.0, 0.0, 0, []
        for side in (False, True):  # puts, then calls
            side_cost, sold_long = 0.0, False
            sl = [l for l in legs if l.is_call == side]
            for l in sl:
                if l.short:  # always bought back
                    px = self._buy_px(l, S, minutes, iv)
                    waived = self.waive_btc and round_price(px) <= 0.05
                    fees += self.exe.fees_per_contract if waived else self.fee
                    side_cost += px
                    traded += 1
                else:
                    px = self._sell_px(l, S, minutes, iv)
                    if round_price(px) <= 0.0:
                        expired.append(l)  # worthless: left to expire, no fee
                        continue
                    side_cost -= px
                    fees += self.fee
                    traded += 1
                    sold_long = True
            if self.itm_cap and sold_long and width_of(sl) > 0:
                side_cost = min(side_cost, self.side_cap(width_of(sl)))
            cost += side_cost
        if self.friction == "complex" and traded:
            cost += self.exe.slippage
        return Fill(round_price(cost), fees, traded, tuple(expired))


# --------------------------------------------------------------- strikes
def strike_for_delta(pricer: OptionPricer, S: float, minutes: float, iv: float, is_call: bool,
                     target: float, inc: float = 1.0) -> float:
    """Strike on the `inc` grid whose |Black-Scholes delta| is closest to
    `target` (ties -> farther out of the money)."""
    sgn = 1 if is_call else -1
    K0 = (math.floor(S / inc) - 2) * inc if is_call else (math.ceil(S / inc) + 2) * inc
    best_K, best_err = None, math.inf
    for k in range(0, 2000):
        K = K0 + sgn * k * inc
        if K <= 0:
            break
        d = abs(pricer.delta(S, K, minutes, iv, is_call))
        err = abs(d - target)
        if err <= best_err + 1e-12:
            best_K, best_err = K, err
        if d < target:
            break  # |delta| only falls from here on
    return float(best_K)


def build_legs(structure: str, S: float, minutes: float, iv: float, pricer: OptionPricer,
               short_delta: float | None, wing: float, inc: float = 1.0) -> list[Leg]:
    """Legs of one position contract. structure: condor | fly | put_spread | call_spread."""
    legs: list[Leg] = []
    if structure == "fly":
        K = math.floor(S / inc + 0.5) * inc
        return [Leg(False, K - wing, +1), Leg(False, K, -1), Leg(True, K, -1), Leg(True, K + wing, +1)]
    if structure in ("condor", "put_spread"):
        Kp = strike_for_delta(pricer, S, minutes, iv, False, short_delta, inc)
        legs += [Leg(False, Kp - wing, +1), Leg(False, Kp, -1)]
    if structure in ("condor", "call_spread"):
        Kc = strike_for_delta(pricer, S, minutes, iv, True, short_delta, inc)
        legs += [Leg(True, Kc, -1), Leg(True, Kc + wing, +1)]
    if not legs:
        raise ValueError(f"unknown structure {structure!r}")
    return legs


# -------------------------------------------------------------- strategies
@dataclass(frozen=True)
class SpreadStrategy:
    """A fixed, a-priori 0DTE credit rule.

    structure: condor | fly | put_spread | call_spread | trend (trend = put
    spread if the first hour closed above the day's open, else call spread).
    stop: None (hold to the 15:30 exit) | "total" (close everything when the
    mid cost to close >= stop_mult x credit received) | "side_breakeven"
    (close a side when that side's mid cost to close >= the TOTAL credit).
    """

    name: str
    structure: str
    entry_time: time
    short_delta: float | None = None
    wing: float = 1.0
    stop: str | None = None
    stop_mult: float = 2.0
    rule: str = ""

    def decide(self, day_hist: pd.DataFrame) -> str | None:
        """Structure to open at the next bar's open, from this day's bars up
        to and including the decision bar (nothing later is passed in)."""
        if self.structure != "trend":
            return self.structure
        first_hour = day_hist[day_hist.index.time < time(10, 30)]
        if not len(first_hour):
            return None
        up = float(first_hour["close"].iloc[-1]) > float(day_hist["open"].iloc[0])
        return "put_spread" if up else "call_spread"


T1030, T1330, T1430 = time(10, 30), time(13, 30), time(14, 30)

STRATEGIES: dict[str, SpreadStrategy] = {s.name: s for s in (
    SpreadStrategy("ic_16d", "condor", T1030, 0.16, 1.0, None,
                   rule="Iron condor: short call and short put at ~16 delta (about 1 s.d.), $1 wings; "
                        "open at the 10:30 open, hold to the 15:30 exit."),
    SpreadStrategy("ic_10d", "condor", T1030, 0.10, 1.0, None,
                   rule="Iron condor: shorts at ~10 delta, $1 wings; open at the 10:30 open, hold to the 15:30 exit."),
    SpreadStrategy("ic_16d_stop2x", "condor", T1030, 0.16, 1.0, "total", 2.0,
                   rule="ic_16d plus the common stop: close everything when the condor's mid cost to close reaches "
                        "2x the credit received (a loss of about 1x the credit); checked at hourly closes, filled "
                        "at the next open."),
    SpreadStrategy("breakeven_ic", "condor", T1030, 0.16, 1.0, "side_breakeven",
                   rule="ic_16d where each side is closed once that side's mid cost to close reaches the TOTAL "
                        "credit received (the 'breakeven iron condor'); the other side runs to the 15:30 exit."),
    SpreadStrategy("iron_fly", "fly", T1030, None, 3.0, None,
                   rule="Iron butterfly: short the at-the-money call and put, long wings $3 away; open at the "
                        "10:30 open, hold to the 15:30 exit (no stop)."),
    SpreadStrategy("iron_fly_late", "fly", T1330, None, 3.0, None,
                   rule="Same iron butterfly opened at the 13:30 open, held to the 15:30 exit."),
    SpreadStrategy("put_spread_16d", "put_spread", T1030, 0.16, 1.0, None,
                   rule="Put credit spread: short ~16-delta put, long put $1 lower; every day at the 10:30 open, "
                        "held to the 15:30 exit."),
    SpreadStrategy("call_spread_16d", "call_spread", T1030, 0.16, 1.0, None,
                   rule="Call credit spread: short ~16-delta call, long call $1 higher; every day at the 10:30 "
                        "open, held to the 15:30 exit."),
    SpreadStrategy("trend_spread", "trend", T1030, 0.16, 1.0, None,
                   rule="At the 10:30 open: if the first hour (09:30 bar) closed above the day's open, sell the "
                        "16-delta put spread, else the 16-delta call spread ($1 wide); hold to the 15:30 exit."),
    SpreadStrategy("ic_late", "condor", T1430, 0.10, 1.0, None,
                   rule="'Last hour theta' iron condor: ~10-delta shorts, $1 wings, opened at the 14:30 open, "
                        "closed at the 15:30 exit."),
)}


# ------------------------------------------------------------------ engine
@dataclass
class _Pos:
    structure: str
    legs: list  # still open
    all_legs: tuple
    decision_time: pd.Timestamp
    entry_time: pd.Timestamp
    S_entry: float
    iv: float
    vxn_prev: float
    credit: float
    credit_mid: float
    entry_fees: float
    close_cost: float = 0.0
    close_mid: float = 0.0
    exit_fees: float = 0.0
    legs_out: int = 0
    expired: list = field(default_factory=list)
    reasons: list = field(default_factory=list)
    worst_mtm: float = 0.0  # most negative mark-to-market P&L per contract seen (bar extremes, mid)
    stop_pending: set = field(default_factory=set)
    stop_reason: str = ""


def run_spreads(features: pd.DataFrame, strategy: SpreadStrategy, exe: ExecutionConfig | None = None,
                friction: str = "legs", intrabar: bool = False, waive_btc: bool = False,
                start: str | None = None, end: str | None = None,
                early_close=EARLY_CLOSE_DATES, flatten_time: time | None = None,
                itm_cap: bool = False, clock: dict | None = None) -> pd.DataFrame:
    """Simulate one position contract on every signal; returns one row per trade.

    clock: None = time to expiry in clock minutes (default). A dict
    {"HH:MM" bar start: relative variance per minute} prices time by
    "variance minutes" instead (see variance_clock)."""
    exe = exe or ExecutionConfig()
    fm = FillModel(exe, friction, waive_btc, itm_cap)
    f = features
    if start is not None:
        f = f[f.index >= pd.Timestamp(start, tz=f.index.tz)]
    if end is not None:
        f = f[f.index < pd.Timestamp(end, tz=f.index.tz) + pd.Timedelta(days=1)]
    n = len(f)
    if n < 2:
        return _frame([])
    interval = interval_minutes(f)
    ft = flatten_time or RiskConfig().flatten_time
    flat_lead = CLOSE_MIN - (ft.hour * 60 + ft.minute)
    idx = f.index
    o, h, l, c = (f[k].to_numpy(dtype=float) for k in ("open", "high", "low", "close"))
    vxn = f["vix_prev"].to_numpy(dtype=float)
    mod = (idx.hour * 60 + idx.minute).to_numpy()
    dates = np.array(idx.date)
    ent_min = strategy.entry_time.hour * 60 + strategy.entry_time.minute
    segs = variance_clock(clock, interval)

    def left(t_min, cmin):
        return effective_minutes(t_min, cmin, segs)

    trades: list[dict] = []
    pos: _Pos | None = None
    pending: str | None = None
    pending_dec = None
    cur_day, day_start, traded_today = None, 0, False
    skipped_no_credit = 0

    def close_legs(legs, S, minutes, iv, ts, reason):
        nonlocal pos
        fill = fm.close(legs, S, minutes, iv)
        pos.close_cost += fill.price
        pos.close_mid += fm.mark(legs, S, minutes, iv)
        pos.exit_fees += fill.fees
        pos.legs_out += fill.legs_traded
        pos.expired += list(fill.expired)
        pos.reasons.append(reason)
        pos.legs = [x for x in pos.legs if x not in legs]
        if not pos.legs:
            trades.append(_finish(pos, ts, S, exe))
            pos = None

    for i in range(n):
        ts, d = idx[i], dates[i]
        if d != cur_day:
            if pos is not None:  # safety net; the flatten rule should prevent this
                j = i - 1
                cm = EARLY_CLOSE_MIN if dates[j] in early_close else CLOSE_MIN
                close_legs(list(pos.legs), c[j], left(mod[j] + interval, cm), pos.iv, idx[j], "eod_force")
            cur_day, day_start, traded_today, pending = d, i, False, None
        cmin = EARLY_CLOSE_MIN if d in early_close else CLOSE_MIN
        m_open = left(mod[i], cmin)
        m_end = left(mod[i] + interval, cmin)
        m_mid = (m_open + m_end) / 2.0
        last_of_day = i + 1 == n or dates[i + 1] != d
        flatten_bar = (mod[i] + interval) > (cmin - flat_lead) or last_of_day

        # 1) exits at this bar's open
        if pos is not None:
            if flatten_bar:
                if pos.stop_pending and "all" not in pos.stop_pending:  # one side stopped on the last close
                    sl = [x for x in pos.legs if x.side in pos.stop_pending]
                    pos.stop_pending, reason = set(), pos.stop_reason
                    close_legs(sl, o[i], m_open, pos.iv, ts, reason)
                if pos is not None:
                    close_legs(list(pos.legs), o[i], m_open, pos.iv, ts, pos.stop_reason or "flatten")
            elif pos.stop_pending:
                legs = [x for x in pos.legs if "all" in pos.stop_pending or x.side in pos.stop_pending]
                reason = pos.stop_reason
                pos.stop_pending, pos.stop_reason = set(), ""
                close_legs(legs, o[i], m_open, pos.iv, ts, reason)

        # 2) entry at this bar's open
        if pending is not None and pos is None and not flatten_bar and math.isfinite(vxn[i]) and vxn[i] > 0:
            iv = float(vxn[i])
            legs = build_legs(pending, o[i], m_open, iv, fm.pricer, strategy.short_delta, strategy.wing,
                              exe.strike_increment)
            fill = fm.open(legs, o[i], m_open, iv)
            if fill.price > 0:
                pos = _Pos(pending, list(legs), tuple(legs), pending_dec, ts, float(o[i]),
                           iv, iv, fill.price, fm.mark(legs, o[i], m_open, iv), fill.fees)
                traded_today = True
            else:
                skipped_no_credit += 1
        pending = None

        # 3) inside the bar: worst mark-to-market, and the pessimistic stop check
        if pos is not None:
            mk_h = fm.mark(pos.legs, h[i], m_mid, pos.iv)
            mk_l = fm.mark(pos.legs, l[i], m_mid, pos.iv)
            pos.worst_mtm = min(pos.worst_mtm, (pos.credit - pos.close_cost - max(mk_h, mk_l)) * 100.0)
            if intrabar and strategy.stop == "total":
                if max(mk_h, mk_l) >= strategy.stop_mult * pos.credit - 1e-12:
                    S_adv = h[i] if mk_h >= mk_l else l[i]
                    close_legs(list(pos.legs), S_adv, m_mid, pos.iv, ts, "stop_intrabar")
            elif intrabar and strategy.stop == "side_breakeven":
                for side, S_adv in (("call", h[i]), ("put", l[i])):
                    if pos is None:
                        break
                    sl = [x for x in pos.legs if x.side == side]
                    if sl and fm.mark(sl, S_adv, m_mid, pos.iv) >= pos.credit - 1e-12:
                        close_legs(sl, S_adv, m_mid, pos.iv, ts, "stop_intrabar")

        # 4) decisions at this bar's close (acted on at the next bar's open)
        if pos is not None and strategy.stop is not None and not flatten_bar:
            if strategy.stop == "total":
                if fm.mark(pos.legs, c[i], m_end, pos.iv) >= strategy.stop_mult * pos.credit - 1e-12:
                    pos.stop_pending, pos.stop_reason = {"all"}, "stop"
            elif strategy.stop == "side_breakeven":
                for side in ("call", "put"):
                    sl = [x for x in pos.legs if x.side == side]
                    if sl and fm.mark(sl, c[i], m_end, pos.iv) >= pos.credit - 1e-12:
                        pos.stop_pending.add(side)
                        pos.stop_reason = "stop"
        if (pos is None and not traded_today and i + 1 < n and dates[i + 1] == d
                and mod[i + 1] == ent_min):
            pending = strategy.decide(f.iloc[day_start:i + 1])
            pending_dec = ts

    if pos is not None:
        j = n - 1
        cm = EARLY_CLOSE_MIN if dates[j] in early_close else CLOSE_MIN
        close_legs(list(pos.legs), c[j], left(mod[j] + interval, cm), pos.iv, idx[j], "eod_force")
    df = _frame(trades)
    df.attrs.update({"strategy": strategy.name, "friction": friction, "intrabar": intrabar,
                     "waive_btc": waive_btc, "itm_cap": itm_cap, "clock": clock,
                     "skipped_no_credit": skipped_no_credit, "iv_multiplier": exe.iv_multiplier, "slippage": exe.slippage,
                     "put_skew": exe.put_skew, "call_skew": exe.call_skew})
    return df


def variance_clock(weights: dict | None, interval: int = 60) -> list | None:
    """Segments (start_min, end_min, weight) of a regular 09:30-16:00 day,
    weights rescaled so the whole day still counts as 390 minutes (the same
    daily variance as the flat clock; only its spread over the day changes).
    None -> flat clock."""
    if not weights:
        return None
    segs = []
    for k, w in weights.items():
        hh, mm = (int(x) for x in str(k)[:5].split(":"))
        a = hh * 60 + mm
        b = min(a + interval, CLOSE_MIN)
        if b > a:
            segs.append((a, b, float(w)))
    segs.sort()
    total = sum((b - a) * w for a, b, w in segs)
    if not total > 0:
        raise ValueError("clock weights must be positive")
    return [(a, b, w * 390.0 / total) for a, b, w in segs]


def effective_minutes(t_min: float, close_min: float, segs: list | None) -> float:
    """Minutes from t_min to close_min, weighted by the clock (flat if None)."""
    if segs is None:
        return max(close_min - t_min, 0.0)
    m = 0.0
    for a, b, w in segs:
        lo, hi = max(a, t_min), min(b, close_min)
        if hi > lo:
            m += (hi - lo) * w
    return m


TRADE_COLS = ["date", "decision_time", "entry_time", "exit_time", "structure", "legs", "short_put", "long_put",
              "short_call", "long_call", "width", "n_legs", "S_entry", "S_exit", "move_pct", "vxn_prev",
              "credit", "credit_mid", "close_cost", "close_mid", "entry_fees", "exit_fees", "pnl",
              "gross_mid_pnl", "max_loss", "legs_in", "legs_out", "expired_longs", "reason", "worst_mtm"]


def _frame(rows) -> pd.DataFrame:
    return pd.DataFrame(rows, columns=TRADE_COLS)


def _strike(legs, is_call, short):
    ks = [x.strike for x in legs if x.is_call == is_call and x.short == short]
    return ks[0] if ks else float("nan")


def _finish(p: _Pos, ts, S_exit, exe: ExecutionConfig) -> dict:
    n_legs = len(p.all_legs)
    pnl = (p.credit - p.close_cost) * 100.0 - p.entry_fees - p.exit_fees
    reasons = []
    for r in p.reasons:
        if r not in reasons:
            reasons.append(r)
    return {
        "date": p.entry_time.date(), "decision_time": p.decision_time, "entry_time": p.entry_time,
        "exit_time": ts, "structure": p.structure, "legs": legs_label(p.all_legs),
        "short_put": _strike(p.all_legs, False, True), "long_put": _strike(p.all_legs, False, False),
        "short_call": _strike(p.all_legs, True, True), "long_call": _strike(p.all_legs, True, False),
        "width": width_of(p.all_legs), "n_legs": n_legs, "S_entry": p.S_entry, "S_exit": float(S_exit),
        "move_pct": (float(S_exit) / p.S_entry - 1) * 100.0, "vxn_prev": p.vxn_prev,
        "credit": p.credit, "credit_mid": p.credit_mid, "close_cost": round(p.close_cost, 4),
        "close_mid": p.close_mid, "entry_fees": p.entry_fees, "exit_fees": p.exit_fees, "pnl": round(pnl, 4),
        "gross_mid_pnl": (p.credit_mid - p.close_mid) * 100.0,
        "max_loss": max_loss_per_contract(width_of(p.all_legs), p.credit, n_legs, exe),
        "legs_in": n_legs, "legs_out": p.legs_out, "expired_longs": len(p.expired),
        "reason": "+".join(reasons), "worst_mtm": p.worst_mtm,
    }


# ----------------------------------------------------------------- sizing
def max_loss_per_contract(width: float, credit: float, n_legs: int, exe: ExecutionConfig | None = None) -> float:
    """(width - credit) x 100 + round-trip fees of every leg, dollars."""
    exe = exe or ExecutionConfig()
    fee = exe.commission_per_contract + exe.fees_per_contract
    return (width - credit) * 100.0 + 2 * n_legs * fee


def contracts_for(budget: float, max_loss_1: float, n_legs: int, exe: ExecutionConfig | None = None) -> int:
    """Most contracts whose combined max loss (size impact included) fits the budget."""
    exe = exe or ExecutionConfig()
    if not (budget > 0 and max_loss_1 > 0):
        return 0
    k = min(int(math.floor(budget / max_loss_1 + 1e-9)), exe.max_contracts_per_order)
    while k >= 1:
        if k * (max_loss_1 + 100.0 * size_impact(k, exe) * 2 * n_legs) <= budget + 1e-9:
            return k
        k -= 1
    return 0


def account_budget(mode: str, equity: float, high: float, risk: RiskConfig | None = None) -> tuple[float, float]:
    """(budget, floor) for one new position."""
    risk = risk or RiskConfig()
    if mode == "owner":
        floor = max(float(risk.equity_floor or 0.0), float(risk.floor_peak_fraction or 0.0) * high)
        ramp = risk.bet_ramp(equity)
        return min((ramp if ramp is not None else 0.5) * equity, equity - floor), floor
    if mode == "floor950":
        return min(0.5 * equity, equity - FIXED_FLOOR), FIXED_FLOOR
    raise ValueError(f"mode must be one of {ACCOUNT_MODES} (got {mode!r})")


def simulate_account(trades: pd.DataFrame, mode: str = "owner", start_equity: float = 1450.0,
                     risk: RiskConfig | None = None, exe: ExecutionConfig | None = None,
                     start: str | None = None) -> dict:
    """Replay per-contract trades on an account (one position at a time, P&L at the exit)."""
    exe = exe or ExecutionConfig()
    t = trades.sort_values("entry_time") if len(trades) else trades
    if start is not None and len(t):
        t = t[(pd.to_datetime(t["date"].astype(str)) >= pd.Timestamp(start)).to_numpy()]
    eq = high = low = float(start_equity)
    dd = 0.0
    taken, skipped, breaches, worst = 0, 0, 0, 0.0
    first = last = None
    log = []
    for r in t.itertuples(index=False):
        if mode == "per_contract":
            k, floor = 1, -math.inf
        else:
            budget, floor = account_budget(mode, eq, high, risk)
            k = contracts_for(budget, r.max_loss, r.n_legs, exe)
        if k < 1:
            skipped += 1
            continue
        pnl = k * r.pnl - k * 100.0 * size_impact(k, exe) * (r.legs_in + r.legs_out)
        eq += pnl
        taken += 1
        worst = min(worst, pnl)
        if eq < floor - 1e-6:
            breaches += 1
        high = max(high, eq)
        low = min(low, eq)
        dd = min(dd, eq / high - 1.0) if high > 0 else dd
        first = first or r.date
        last = r.date
        log.append({"date": r.date, "contracts": k, "pnl": pnl, "equity": eq})
    return {"mode": mode, "start": start or (str(t["date"].iloc[0]) if len(t) else None),
            "start_equity": float(start_equity), "end": round(eq, 2), "high": round(high, 2),
            "low": round(low, 2), "max_dd_pct": round(dd * 100.0, 1), "trades": taken,
            "skipped_too_small": skipped, "first_trade": str(first) if first else None,
            "last_trade": str(last) if last else None, "worst_trade_usd": round(worst, 2),
            "max_contracts": int(max((x["contracts"] for x in log), default=0)),
            "floor_breaches": breaches, "log": log}


# ------------------------------------------------------------ statistics
def per_contract_stats(trades: pd.DataFrame) -> dict:
    """Raw edge of 1 contract every signal."""
    n = len(trades)
    if n == 0:
        return {"trades": 0}
    p = trades["pnl"].to_numpy(float)
    g = trades["gross_mid_pnl"].to_numpy(float)
    sd = float(p.std(ddof=1)) if n > 1 else float("nan")
    w = int(np.argmin(p))
    worst = trades.iloc[w]
    return {
        "trades": n,
        "win_rate_pct": round(float((p > 0).mean() * 100), 1),
        "avg_credit": round(float(trades["credit"].mean()), 3),
        "avg_credit_mid": round(float(trades["credit_mid"].mean()), 3),
        "avg_max_loss": round(float(trades["max_loss"].mean()), 2),
        "total_pnl": round(float(p.sum()), 2),
        "avg_pnl": round(float(p.mean()), 2),
        "t_stat": round(float(p.mean() / (sd / math.sqrt(n))), 2) if n > 1 and sd > 0 else None,
        "gross_mid_total": round(float(g.sum()), 2),
        "friction_total": round(float(g.sum() - p.sum()), 2),
        "avg_win": round(float(p[p > 0].mean()), 2) if (p > 0).any() else 0.0,
        "avg_loss": round(float(p[p < 0].mean()), 2) if (p < 0).any() else 0.0,
        "worst_trade": {"date": str(worst["date"]), "pnl": round(float(worst["pnl"]), 2),
                        "legs": worst["legs"], "reason": worst["reason"],
                        "S_entry": round(float(worst["S_entry"]), 2), "S_exit": round(float(worst["S_exit"]), 2),
                        "move_pct": round(float(worst["move_pct"]), 2), "vxn_prev": round(float(worst["vxn_prev"]), 4)},
        "best_trade_pnl": round(float(p.max()), 2),
        "losses_beyond_max_loss": int((-p > trades["max_loss"].to_numpy(float) + 1e-6).sum()),
        "exit_reasons": trades["reason"].value_counts().to_dict(),
    }


def split_trades(trades: pd.DataFrame, split: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(dev = entered on or before `split`, holdout = after)."""
    if not len(trades):
        return trades, trades
    d = pd.to_datetime(trades["date"].astype(str))
    dev = d <= pd.Timestamp(split)
    return trades[dev.to_numpy()], trades[~dev.to_numpy()]


def load_features(interval: str = "1h") -> pd.DataFrame:
    """QQQ bars + causal features (vix_prev) from the repo's data cache."""
    from .data import load_daily, load_intraday, load_vol_index
    from .indicators import build_features

    bars = load_intraday("QQQ", interval)
    return build_features(bars, load_daily("QQQ"), load_vol_index("VXN"), interval_minutes(bars))
