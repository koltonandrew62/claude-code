"""Risk rules shared by the backtester and the live bot.

Enforces: daily entry cap, capital-in-use cap, open-position limit, daily
loss stop (the smaller of a % of day-start equity and a share of the room
above the floor), the loss-streak brake (half-size bets after 3 losses in a
row, no new entries that day at 5), the owner's equity floor (max of $950
and 75% of the account's highest value by default), entry/flatten times, and the
broker's small-account rules (settled cash for cash accounts,
pattern-day-trader limit for margin accounts under $25k). Every rule and
its default is described in bot/config.py (RiskConfig); explain() lists
them with their current values in plain English.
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
    # Highest equity reached while flat (no open positions); the equity floor
    # rises with it (RiskConfig.floor_peak_fraction).
    peak_equity: float = 0.0
    # The equity floor when the day started (daily loss stop in dollars).
    day_start_floor: float | None = None
    # Losing trades in a row (proceeds below cost); a win resets it.
    loss_streak: int = 0


class RiskManager:
    def __init__(self, cfg: RiskConfig, equity: float | None = None):
        cfg.validate()  # plain-English ValueError on impossible/dangerous settings
        self.cfg = cfg
        eq = cfg.starting_equity if equity is None else equity
        self.s = RiskState(equity=eq, settled_cash=eq, day_start_equity=eq, peak_equity=eq)
        self.s.day_start_floor = self.current_floor()
        # The last pdt_window_days trading sessions (exchange holidays excluded).
        self._sessions: deque = deque(maxlen=cfg.pdt_window_days)

    # ---------------------------------------------------------------- days
    def start_day(self, d: date, equity: float | None = None) -> None:
        s = self.s
        if equity is not None:
            s.equity = equity
        s.day = d
        s.day_start_equity = s.equity
        s.day_start_floor = self.current_floor()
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

    def current_floor(self) -> float | None:
        """The equity floor now: max($950, floor_peak_fraction (0.75 by default)
        x the highest equity), with the RiskConfig values. None when there is no floor."""
        c = self.cfg
        if c.equity_floor is None:
            return None
        frac = c.floor_peak_fraction or 0.0
        return max(c.equity_floor, frac * self.s.peak_equity)

    def note_flat_equity(self, equity: float) -> bool:
        """Record equity measured with no positions open; raises the peak
        (and so the floor) if it is a new high. Returns True if it did."""
        if equity > self.s.peak_equity:
            self.s.peak_equity = equity
            return True
        return False

    def floor_room(self) -> float | None:
        """Most a NEW order may lose (premium plus fees both ways) so that
        equity stays at or above the floor even if every open option also
        goes to zero. None when there is no floor."""
        floor = self.current_floor()
        if floor is None:
            return None
        s = self.s
        return s.equity - self.open_value() - s.exit_fee_reserve - floor

    def open_value(self) -> float:
        """Money in open options that could be lost. Here equity is realized
        (open positions at cost), so it is their cost."""
        return self.s.capital_in_use

    def buying_power(self) -> float | None:
        """Cash a new order may spend now: settled cash in a cash account.
        None = no limit beyond the capital cap. (The loss-streak brake is
        applied by size_mult().)"""
        return max(self.s.settled_cash, 0.0) if self.cfg.account_type == "cash" else None

    def size_mult(self) -> float:
        """Multiplier on every new order's budget: loss_streak_size_mult while
        the loss-streak brake is on, else 1. size_order applies it after all
        other limits, so the brake halves whichever limit binds (per-trade
        size, the strategy's size_frac, the capital cap or settled cash)."""
        return self.cfg.loss_streak_size_mult if self.streak_braked() else 1.0

    # ------------------------------------------------- loss-streak brake
    def streak_braked(self) -> bool:
        """True while the losing streak is at least RiskConfig.loss_streak_halve."""
        n = self.cfg.loss_streak_halve
        return n is not None and self.s.loss_streak >= n

    def streak_budget(self) -> float | None:
        """Most a new order may spend while the brake is on, before the
        strategy's own size and settled cash cut it further (for explain()):
        loss_streak_size_mult x min(per-trade fraction, max_capital_pct) x
        equity. None when the brake is off."""
        if not self.streak_braked():
            return None
        return max(self.cfg.loss_streak_size_mult * self.bet_fraction() * self.s.equity, 0.0)

    def bet_fraction(self) -> float:
        """Largest share of equity one new trade may spend before cash, the
        floor and the loss-streak brake: min(risk_fraction, max_capital_pct,
        the bet-size ramp) in "fraction" sizing, else max_capital_pct."""
        c = self.cfg
        if c.sizing_mode != "fraction":
            return c.max_capital_pct
        frac = min(c.risk_fraction, c.max_capital_pct)
        ramp = c.bet_ramp(self.s.equity)
        return frac if ramp is None else min(frac, ramp)

    # ------------------------------------------------- daily loss stop
    def daily_loss_limit(self) -> float | None:
        """Dollar loss (from the day's starting equity) that ends new entries
        for the day: min(daily_max_loss_pct x day-start equity,
        daily_loss_room_share x (day-start equity - floor at the day's start)).
        None when both parts are off."""
        c, s = self.cfg, self.s
        limits = []
        if c.daily_max_loss_pct is not None:
            limits.append(c.daily_max_loss_pct * s.day_start_equity)
        if c.daily_loss_room_share is not None and s.day_start_floor is not None:
            limits.append(c.daily_loss_room_share * max(s.day_start_equity - s.day_start_floor, 0.0))
        return min(limits) if limits else None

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
        lim = self.daily_loss_limit()
        loss = s.day_start_equity - s.equity
        if lim is not None and loss > 1e-9 and loss >= lim - 1e-9:
            s.halted_reason = "daily loss limit hit"  # exact text kept: callers match it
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
            return False, f"equity floor ${self.current_floor():,.2f} reached (equity ${s.equity:,.2f})"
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
        # Clamped at zero: a duplicate close must never make the money at
        # risk negative (that would inflate floor_room and the capital cap).
        s.open_positions = max(s.open_positions - 1, 0)
        s.capital_in_use = max(s.capital_in_use - cost, 0.0)
        s.exit_fee_reserve = max(s.exit_fee_reserve - exit_fees, 0.0)
        s.equity += proceeds - cost
        if self.cfg.account_type == "cash":
            s.pending_settlement.append((next_business_day(when), proceeds))
        # Opened and closed the same day -> one day trade.
        s.day_trade_dates.append(when)
        if s.open_positions <= 0:  # the account high only counts when flat
            self.note_flat_equity(s.equity)
        # Loss-streak brake (RiskConfig.loss_streak_halve / loss_streak_stop).
        if proceeds < cost - 1e-9:
            s.loss_streak += 1
        elif proceeds > cost + 1e-9:
            s.loss_streak = 0
        stop = self.cfg.loss_streak_stop
        if stop is not None and s.loss_streak >= stop and proceeds < cost - 1e-9:
            s.halted_reason = f"{s.loss_streak} losing trades in a row (stop at {stop}): no new entries today"

    # ------------------------------------------------------------ report
    def explain(self) -> list[str]:
        """Plain-English lines: every active limit and its current value."""
        c, s = self.cfg, self.s
        out = [f"Equity ${s.equity:,.2f} (day start ${s.day_start_equity:,.2f}, "
               f"highest while flat ${s.peak_equity:,.2f})."]
        floor = self.current_floor()
        if floor is None:
            out.append("Equity floor: OFF (research only).")
        else:
            room = self.floor_room()
            frac = c.floor_peak_fraction or 0.0
            out.append(f"Equity floor ${floor:,.2f} = max(${c.equity_floor:,.2f}, {frac:.0%} of the high "
                       f"${s.peak_equity:,.2f}); a new order may lose at most ${max(room, 0.0):,.2f}.")
        if c.sizing_mode == "fraction":
            f = self.bet_fraction()
            out.append(f"Sizing: up to {f:.1%} of equity per trade (${f * s.equity:,.2f}) on premiums "
                       f"${c.fraction_min_premium:.2f}-${c.fraction_max_premium:.2f}.")
            if c.bet_ramp_min is not None:
                out.append(f"Bet ramp: {c.bet_ramp_min:.0%} of equity at ${c.bet_ramp_from:,.0f} or less, rising "
                           f"with each doubling to {c.bet_ramp_max:.0%} from ${c.bet_ramp_to:,.0f}; "
                           f"now {c.bet_ramp(s.equity):.1%}.")
        else:
            out.append("Sizing: premium tiers (contracts by option price).")
        out.append(f"Capital cap: open positions <= {c.max_capital_pct:.0%} of equity "
                   f"(${c.max_capital_pct * s.equity:,.2f}); ${s.capital_in_use:,.2f} in use, "
                   f"{s.open_positions}/{c.max_open_positions} positions open.")
        out.append(f"Entries today: {s.entries_today}/{c.max_trades_per_day}; entries allowed "
                   f"{c.first_entry_time:%H:%M}-{c.last_entry_time:%H:%M} ET, flat from {c.flatten_time:%H:%M} ET.")
        lim = self.daily_loss_limit()
        if lim is None:
            out.append("Daily loss stop: OFF.")
        else:
            out.append(f"Daily loss stop: no new entries after losing ${lim:,.2f} today "
                       f"(lost ${max(s.day_start_equity - s.equity, 0.0):,.2f} so far).")
        if c.loss_streak_halve is None and c.loss_streak_stop is None:
            out.append("Loss-streak brake: OFF.")
        else:
            state = (f"ON - bets cut to {c.loss_streak_size_mult:.0%} (at most ${self.streak_budget():,.2f})"
                     if self.streak_braked() else "off")
            halve = "never" if c.loss_streak_halve is None else f"from {c.loss_streak_halve} losses"
            stop = "never" if c.loss_streak_stop is None else f"from {c.loss_streak_stop}"
            out.append(f"Loss-streak brake: {s.loss_streak} losses in a row; bets cut to "
                       f"{c.loss_streak_size_mult:.0%} {halve}, no new entries that day {stop}; now {state}.")
        if c.account_type == "cash":
            pend = sum(a for _, a in s.pending_settlement)
            out.append(f"Cash account: settled cash ${s.settled_cash:,.2f} may be spent; "
                       f"${pend:,.2f} settles next business day (T+1).")
        elif c.account_type == "margin":
            out.append(f"Margin account: {len(s.day_trade_dates)}/{c.pdt_max_day_trades} day trades in the last "
                       f"{c.pdt_window_days} sessions (limit applies under ${c.pdt_equity_threshold:,.0f}).")
        if s.halted_reason:
            out.append(f"HALTED for today: {s.halted_reason}.")
        return out
