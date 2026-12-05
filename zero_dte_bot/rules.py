"""Risk rules. The backtester and the live bot both read these, so a rule
tested is a rule traded. Change the defaults here, or with flags.

The account is a Schwab MARGIN account, but the bot never borrows:
  * it only buys calls and puts (no selling, no spreads, no stock),
  * it pays for each trade from the account's own cash, never from margin
    buying power (Rules.no_margin is always on),
  * money from a sale can be used again right away (margin account: no
    waiting for trades to settle).

Pattern day trader rule: in a margin account under $25,000, FINRA limits you
to 3 day trades in any 5 business days, and every 0DTE round trip is a day
trade. FINRA has been working on replacing this rule, so ask Schwab whether
it still applies to your account. Until then pdt=True blocks a 4th day trade.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Rules:
    start: float = 1_400.0          # starting account for backtests

    # Size
    bet_pct: float = 0.15           # premium paid per trade, % of the account
    max_bet_pct: float = 0.50       # hard cap per trade, whatever bet_pct says
    max_contracts: int = 200        # liquidity cap per order
    strike_steps_otm: int = 1       # first strike out of the money...
    max_steps_otm: int = 6          # ...moving further out (cheaper) to fit the bet
    min_premium: float = 0.20       # skip options cheaper than this (lottos)

    # Losses
    floor: float = 950.0            # never risk the account below this
    floor_pct_of_high: float = 0.0  # 0.75 = floor also rises to 75% of the high
    no_margin: bool = True          # cash only. Not a setting: always True.

    # Day trading
    pdt: bool = True                # 3 day trades per 5 business days under $25k
    pdt_limit: int = 3
    pdt_window_days: int = 5
    pdt_exempt_equity: float = 25_000.0
    max_trades_per_day: int = 1

    # Exits (option value, per share)
    use_stops: bool = True          # False: only the strategy's exit and 15:45
    stop_pct: float = 0.50          # sell if the option loses 50%
    target_pct: float = 1.00        # sell if it gains 100%
    trail_start_pct: float = 0.50   # once up 50%...
    trail_pct: float = 0.30         # ...sell if it falls 30% from its best
    exit_minutes_before_close: int = 15     # flat by 15:45
    last_entry_minutes_before_close: int = 60   # no new trades after 15:00

    def __post_init__(self) -> None:
        if not self.no_margin:
            raise ValueError("this bot never uses margin")
        if not 0 < self.bet_pct <= self.max_bet_pct <= 1:
            raise ValueError("need 0 < bet_pct <= max_bet_pct <= 1")
        if not 0 <= self.floor < self.start:
            raise ValueError("floor must be below the starting account")
        if self.stop_pct <= 0 or self.target_pct <= 0:
            raise ValueError("stop_pct and target_pct must be above 0")

    def floor_for(self, high: float) -> float:
        return max(self.floor, self.floor_pct_of_high * high)

    def budget(self, equity: float, cash: float, high: float) -> float:
        """Most premium one trade may cost: the bet size, never more than the
        cash on hand (no margin) and never so much that losing all of it would
        take the account under the floor."""
        bet = min(self.bet_pct, self.max_bet_pct) * equity
        return max(0.0, min(bet, cash, equity - self.floor_for(high)))

    def pdt_blocked(self, equity: float, recent_day_trades: int) -> bool:
        """recent_day_trades: day trades in the last pdt_window_days business
        days, today included."""
        return (self.pdt and equity < self.pdt_exempt_equity
                and recent_day_trades >= self.pdt_limit)
