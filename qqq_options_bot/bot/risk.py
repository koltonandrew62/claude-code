"""Risk rules shared by the backtester and the live bot.

Enforces: daily entry cap, capital-in-use cap, one-position limit, daily
loss stop, the owner's equity floor ($950 by default), entry/flatten
times, and the broker's small-account rules
(settled cash for cash accounts, pattern-day-trader limit for margin
accounts under $25k).
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import date, datetime, time

import pandas as pd
from pandas.tseries.holiday import USFederalHolidayCalendar

from .config import RiskConfig

_BDAY = pd.offsets.BDay()
# Settlement days skip bank holidays too (Columbus Day and Veterans Day are
# trading days on which nothing settles).
_SETTLE_DAY = pd.offsets.CustomBusinessDay(calendar=USFederalHolidayCalendar())


def next_business_day(d: date) -> date:
    return (pd.Timestamp(d) + _SETTLE_DAY).date()


@dataclass
class RiskState:
    equity: float
    day: date | None = None
    day_start_equity: float = 0.0
    entries_today: int = 0
    capital_in_use: float = 0.0
    open_positions: int = 0
    # Cash account: purchases need settled cash; sale proceeds settle T+1.
    settled_cash: float = 0.0
    pending_settlement: list[tuple[date, float]] = field(default_factory=list)
    # Margin account: dates of each day trade (for the 5-business-day window).
    day_trade_dates: deque = field(default_factory=deque)
    halted_reason: str | None = None
    # Selling fees still to be paid on the open positions (equity-floor math).
    exit_fee_reserve: float = 0.0


class RiskManager:
    def __init__(self, cfg: RiskConfig, equity: float | None = None):
        self.cfg = cfg
        eq = cfg.starting_equity if equity is None else equity
        self.s = RiskState(equity=eq, settled_cash=eq, day_start_equity=eq)
        # The last pdt_window_days trading sessions (exchange holidays excluded).
        self._sessions: deque = deque(maxlen=cfg.pdt_window_days)

    # ---------------------------------------------------------------- days
    def start_day(self, d: date, equity: float | None = None) -> None:
        s = self.s
        if equity is not None:
            s.equity = equity
        s.day = d
        s.day_start_equity = s.equity
        s.entries_today = 0
        s.halted_reason = None
        still = []
        for settle_day, amt in s.pending_settlement:
            if settle_day <= d:
                s.settled_cash += amt
            else:
                still.append((settle_day, amt))
        s.pending_settlement = still
        # Drop day trades that left the rolling window.
        if not self._sessions or self._sessions[-1] != d:
            self._sessions.append(d)
        window_start = self._sessions[0]
        while s.day_trade_dates and s.day_trade_dates[0] < window_start:
            s.day_trade_dates.popleft()

    # ------------------------------------------------------------- checks
    def in_entry_window(self, t: time) -> bool:
        return self.cfg.first_entry_time <= t <= self.cfg.last_entry_time

    def must_flatten(self, t: time) -> bool:
        return t >= self.cfg.flatten_time

    def floor_room(self) -> float | None:
        """Most a NEW order may lose (premium plus fees both ways) so that
        equity stays at or above cfg.equity_floor even if every open option
        also goes to zero. None when there is no floor."""
        floor = self.cfg.equity_floor
        if floor is None:
            return None
        s = self.s
        return s.equity - self.open_value() - s.exit_fee_reserve - floor

    def open_value(self) -> float:
        """Money in open options that could be lost. Here equity is realized
        (open positions at cost), so it is their cost."""
        return self.s.capital_in_use

    def buying_power(self) -> float | None:
        if self.cfg.account_type == "cash":
            return max(self.s.settled_cash, 0.0)
        return None

    def can_open(self, now: datetime) -> tuple[bool, str]:
        s, c = self.s, self.cfg
        if s.halted_reason:
            return False, s.halted_reason
        if not self.in_entry_window(now.time()):
            return False, "outside entry window"
        if s.entries_today >= c.max_trades_per_day:
            return False, f"daily trade cap {c.max_trades_per_day} reached"
        if s.open_positions >= c.max_open_positions:
            return False, "max open positions"
        if c.daily_max_loss_pct is not None and s.equity <= s.day_start_equity * (1 - c.daily_max_loss_pct):
            s.halted_reason = "daily loss limit hit"
            return False, s.halted_reason
        if c.account_type == "margin" and s.equity < c.pdt_equity_threshold:
            # Every trade here is closed the same day, so each entry becomes a
            # day trade. Opening one more would make it the (n+1)th.
            if len(s.day_trade_dates) >= c.pdt_max_day_trades:
                return False, "PDT limit (3 day trades / 5 business days)"
        if c.account_type == "cash" and s.settled_cash <= 0:
            return False, "no settled cash"
        room = self.floor_room()
        if room is not None and room <= 0:
            return False, f"equity floor ${c.equity_floor:,.0f} reached (equity ${s.equity:,.2f})"
        return True, "ok"

    # ------------------------------------------------------------ updates
    def on_open(self, cost: float, exit_fees: float = 0.0) -> None:
        """`exit_fees`: what selling this position will cost in fees."""
        s = self.s
        s.entries_today += 1
        s.open_positions += 1
        s.capital_in_use += cost
        s.exit_fee_reserve += exit_fees
        if self.cfg.account_type == "cash":
            s.settled_cash -= cost

    def on_close(self, cost: float, proceeds: float, when: date, exit_fees: float = 0.0) -> None:
        s = self.s
        s.open_positions -= 1
        s.capital_in_use -= cost
        s.exit_fee_reserve = max(s.exit_fee_reserve - exit_fees, 0.0)
        s.equity += proceeds - cost
        if self.cfg.account_type == "cash":
            s.pending_settlement.append((next_business_day(when), proceeds))
        # Opened and closed the same day -> one day trade.
        s.day_trade_dates.append(when)
