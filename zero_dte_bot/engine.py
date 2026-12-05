"""Backtest engine: runs a strategy through the bars, one day at a time.

How a trade is simulated:
  * Signal at a bar's close -> buy at the next bar's open (never the same bar).
  * Strike: first one out of the money; if one contract costs more than the
    bet allows, move further out (up to rules.max_steps_otm), else skip.
  * Contracts: as many as the budget buys (rules.budget: bet size, cash only,
    never below the floor).
  * During each later bar, the option is priced at the bar's worst and best
    underlying price at the middle of the bar (when inside the bar the
    extreme happened is unknown).
    If the stop and the target could both have hit inside one bar, the stop
    is assumed to have hit first.
  * Stop -50%, target +100%, trailing stop (after +50%, 30% off the best
    close), the strategy's own exit at a bar close, and flat by 15:45.
  * Pattern day trader limit: no 4th day trade in 5 business days while
    the account is under $25,000.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date

from data import Series
from pricing import Costs, bs_price, strike_for
from rules import Rules
from strategies import Signal, Strategy


@dataclass
class TradeRecord:
    strategy: str
    day: date
    entry_time: str
    exit_time: str
    kind: str
    strike: float
    qty: int
    entry_spot: float
    exit_spot: float
    entry: float            # fill per share
    exit: float
    fees: float
    net: float
    equity_after: float
    reason: str             # why it entered
    exit_reason: str

    @property
    def cost(self) -> float:
        return self.entry * 100 * self.qty

    @property
    def ret(self) -> float:
        return self.net / self.cost if self.cost else 0.0


@dataclass
class Result:
    strategy: str
    trades: list[TradeRecord]
    start: float
    end: float
    high: float
    max_drawdown: float
    days: int
    skipped: dict[str, int] = field(default_factory=dict)


@dataclass
class _Position:
    sig: Signal
    kind: str
    strike: float
    qty: int
    entry: float            # fill per share
    entry_mid: float
    entry_time: str
    entry_spot: float
    stop: float             # option mid that triggers the stop
    target: float
    peak: float


def _minutes_left(minute: int, close: int) -> float:
    return max(0.0, close - minute)


def run(series: Series, strategy: Strategy, rules: Rules | None = None,
        costs: Costs | None = None, iv_mult: float = 1.0,
        start: date | None = None, end: date | None = None) -> Result:
    rules = rules or Rules()
    costs = costs or Costs()
    bars = series.bars
    equity = high = rules.start
    worst_dd = 0.0
    trades: list[TradeRecord] = []
    skipped = {"pdt": 0, "too_expensive": 0, "floor": 0}
    day_trade_days: list[int] = []      # series day index of each day trade
    days_run = 0

    for di, d in enumerate(series.days):
        if (start and d.date < start) or (end and d.date > end):
            continue
        if not d.tradable or not d.iv:
            continue
        days_run += 1
        iv = d.iv * iv_mult
        exit_at = d.close_minute - rules.exit_minutes_before_close
        last_signal_end = d.close_minute - rules.last_entry_minutes_before_close
        pos: _Position | None = None
        pending: Signal | None = None
        taken = 0

        def price(kind, strike, spot, minute):
            return bs_price(kind, spot, strike, _minutes_left(minute, d.close_minute), iv)

        def close(p: _Position, mid: float, spot: float, when: str, why: str):
            nonlocal equity, high, worst_dd
            fill = costs.sell_price(mid)
            fees = costs.fee * p.qty * (2 if fill > 0 else 1)
            net = round((fill - p.entry) * 100 * p.qty - fees, 2)
            equity = round(equity + net, 2)
            high = max(high, equity)
            worst_dd = max(worst_dd, (high - equity) / high)
            trades.append(TradeRecord(
                strategy.name, d.date, p.entry_time, when, p.kind, p.strike, p.qty,
                p.entry_spot, spot, p.entry, fill, round(fees, 2), net, equity,
                p.sig.reason, why))

        for i in range(d.first, d.last + 1):
            b = bars[i]
            b_end = min(b.minute + series.minutes, d.close_minute)
            t_open, t_close = b.t.strftime("%H:%M"), f"{b_end // 60:02d}:{b_end % 60:02d}"

            # 1. enter at this bar's open on the previous bar's signal
            if pending is not None and pos is None and b_end <= exit_at:
                sig, pending = pending, None
                pos = _enter(sig, b.o, b.minute, t_open, price, equity, high, rules,
                             costs, skipped, di, day_trade_days)
                if pos:
                    taken += 1
                    day_trade_days.append(di)
            pending = None

            # 2. exits inside this bar
            if pos is not None:
                if b_end > exit_at:                       # flat before the close
                    close(pos, price(pos.kind, pos.strike, b.o, b.minute), b.o,
                          t_open, "time")
                    pos = None
                    continue
                at_open = price(pos.kind, pos.strike, b.o, b.minute)
                lo_spot, hi_spot = (b.l, b.h) if pos.kind == "call" else (b.h, b.l)
                mid_bar = (b.minute + b_end) / 2          # when the extreme hit is unknown
                worst = price(pos.kind, pos.strike, lo_spot, mid_bar)
                best = price(pos.kind, pos.strike, hi_spot, mid_bar)
                if at_open <= pos.stop:
                    close(pos, at_open, b.o, t_open, "stop (gap)")
                    pos = None
                elif worst <= pos.stop:
                    close(pos, pos.stop, lo_spot, t_close, "stop")
                    pos = None
                elif at_open >= pos.target:
                    close(pos, at_open, b.o, t_open, "target (gap)")
                    pos = None
                elif best >= pos.target:
                    close(pos, pos.target, hi_spot, t_close, "target")
                    pos = None

            # 3. at this bar's close
            if pos is not None:
                mid = price(pos.kind, pos.strike, b.c, b_end)
                if pos.sig.invalid(series, i):
                    close(pos, mid, b.c, t_close, "strategy exit")
                    pos = None
                else:
                    pos.peak = max(pos.peak, mid)
                    if rules.use_stops and \
                            pos.peak >= pos.entry_mid * (1 + rules.trail_start_pct):
                        pos.stop = max(pos.stop, pos.peak * (1 - rules.trail_pct))
            if (pos is None and taken < rules.max_trades_per_day
                    and b_end <= last_signal_end and i < d.last):
                pending = strategy.signal(series, i)

        if pos is not None:                               # data ended early
            b = bars[d.last]
            close(pos, price(pos.kind, pos.strike, b.c, d.close_minute), b.c,
                  "close", "time")

    return Result(strategy.name, trades, rules.start, equity, high, worst_dd,
                  days_run, skipped)


def _enter(sig, spot, minute, when, price, equity, high, rules, costs, skipped,
           di, day_trade_days):
    recent = sum(1 for x in day_trade_days if di - x < rules.pdt_window_days)
    if rules.pdt_blocked(equity, recent):
        skipped["pdt"] += 1
        return None
    budget = rules.budget(equity, equity, high)       # flat, so cash = equity
    for steps in range(rules.strike_steps_otm, rules.max_steps_otm + 1):
        strike = strike_for(sig.kind, spot, steps)
        mid = price(sig.kind, strike, spot, minute)
        if mid < rules.min_premium:
            break
        fill = costs.buy_price(mid)
        per_contract = fill * 100 + costs.fee
        qty = min(rules.max_contracts, math.floor(budget / per_contract))
        if qty >= 1:
            stops = rules.use_stops
            return _Position(sig, sig.kind, strike, qty, fill, mid, when, spot,
                             stop=mid * (1 - rules.stop_pct) if stops else -1.0,
                             target=mid * (1 + rules.target_pct) if stops else math.inf,
                             peak=mid)
    if equity - rules.floor_for(high) < min(rules.bet_pct * equity, equity):
        skipped["floor"] += 1
    else:
        skipped["too_expensive"] += 1
    return None
