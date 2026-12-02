"""All tunable settings for the QQQ options bot, in one place.

The defaults encode the account owner's rules:

* Only long calls / long puts on one underlying (QQQ by default).
* Contract count is set by the option's premium (price per share):
    $0.50 - $0.75  -> 4 contracts
    $0.75 - $1.00  -> 3 contracts
    $1.00 - $1.25  -> 2 contracts
    $1.50 - $5.50  -> 1 contract
  Premiums between $1.25 and $1.50, under $0.50 or over $5.50 are not traded.
* Never have more than 15-20% of account equity in open positions.
* At most 40-50 entries per day.
* Every position is closed before the options market closes (no overnight holds).
* 0DTE only: every option bought expires the same day.
"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from datetime import time


@dataclass(frozen=True)
class PremiumTier:
    """A premium band and how many contracts to buy inside it."""

    name: str
    min_premium: float  # inclusive, dollars per share
    max_premium: float  # inclusive, dollars per share
    contracts: int


# Non-overlapping reading of the owner's rules ("4 for 0.50-0.75, 3 for
# 0.50-1.00, 2 for 0.50-1.25, only 1 contract at 1.50-5.50"): the cheaper the
# option, the more contracts, with each band starting where the previous one
# ends. $1.26-$1.49 is not covered by any band, so it is not traded.
DEFAULT_TIERS: tuple[PremiumTier, ...] = (
    PremiumTier("cheap", 0.50, 0.75, 4),
    PremiumTier("low", 0.76, 1.00, 3),
    PremiumTier("mid", 1.01, 1.25, 2),
    PremiumTier("atm", 1.50, 5.50, 1),
)


@dataclass
class RiskConfig:
    starting_equity: float = 1500.0
    # Hard cap on capital in open positions, as a fraction of current equity.
    # The owner's rule is 15-20%; 0.20 is the upper end.
    max_capital_pct: float = 0.20
    # What to do when the tier's contract count would break the capital cap:
    # "reduce" buys fewer contracts (never more than the tier says),
    # "skip" passes on the trade.
    on_cap_exceeded: str = "reduce"
    # Owner's cap is 40-50 entries per day.
    max_trades_per_day: int = 50
    max_open_positions: int = 1
    # Compounding: multiply each tier's contract count by
    # floor(equity / scale_base_equity) once the account grows (the 20% cap
    # still applies). Off = the tiers' fixed 1-4 contracts forever, which caps
    # profit per trade at a few hundred dollars no matter how big the account.
    scale_with_equity: bool = False
    scale_base_equity: float = 1500.0
    # Sizing mode. "tiers" = the owner's premium tiers (4/3/2/1 contracts).
    # "fraction" = spend up to risk_fraction of equity per trade on any
    # option whose ask is between fraction_min_premium and
    # fraction_max_premium (still limited by max_capital_pct and cash).
    sizing_mode: str = "tiers"
    risk_fraction: float = 0.20
    fraction_min_premium: float = 0.30
    fraction_max_premium: float = 8.00
    # Stop opening new trades for the day after losing this fraction of the
    # day's starting equity (None disables it).
    daily_max_loss_pct: float | None = 0.10
    # Owner's rule (2026-12-02): the account must never go below $950, and
    # the floor rises as the account grows so that losses can never take it
    # more than 50% below its highest value:
    #     floor = max(equity_floor, floor_peak_fraction x highest equity)
    # Every order is sized so that even if it AND every open option went to
    # zero (premium lost, selling fees paid), equity would still be at least
    # the floor. Bets shrink automatically as equity nears the floor, and no
    # new trade opens once a single contract no longer fits. Strategies cannot
    # override either setting. equity_floor=None turns the floor off
    # (research only); floor_peak_fraction=None keeps it fixed at $950.
    equity_floor: float | None = 950.0
    floor_peak_fraction: float | None = 0.50
    # Broker rules for a small account:
    #   "cash"   - no pattern-day-trader limit, but each purchase must be paid
    #              with settled cash; option sale proceeds settle next business
    #              day (T+1). This is what really limits trades per day.
    #   "margin" - under $25,000 equity, FINRA's pattern-day-trader rule allows
    #              only 3 day trades in any 5 business days.
    #   "none"   - ignore both (only for research; not a real account).
    account_type: str = "cash"
    pdt_equity_threshold: float = 25_000.0
    pdt_max_day_trades: int = 3
    pdt_window_days: int = 5
    # Time rules (US/Eastern). QQQ options expiring today stop trading at
    # 16:00 ET; everything must be flat before then.
    first_entry_time: time = time(9, 45)
    last_entry_time: time = time(15, 15)
    flatten_time: time = time(15, 45)


# Hard ceilings a strategy may not override (owner relaxed the personal
# rules on 2026-12-02 but these stay): 0DTE, long options only, flat before
# the close, at most 50% of equity in one trade, at most 50 entries a day.
OVERRIDE_LIMITS = {
    "max_capital_pct": (0.01, 0.50),
    "risk_fraction": (0.01, 0.50),
    "max_trades_per_day": (1, 50),
    "max_open_positions": (1, 2),
    "daily_max_loss_pct": (0.02, 0.60),
    "fraction_min_premium": (0.05, 20.0),
    "fraction_max_premium": (0.10, 20.0),
}
OVERRIDABLE = set(OVERRIDE_LIMITS) | {"sizing_mode", "on_cap_exceeded", "scale_with_equity", "first_entry_time", "last_entry_time"}


@dataclass
class ExecutionConfig:
    """Cost model used by the backtester (and the live bot's limit prices)."""

    commission_per_contract: float = 0.65  # Schwab's per-contract option fee
    fees_per_contract: float = 0.03  # regulatory / exchange fees, approx.
    min_spread: float = 0.02  # full bid-ask width floor, dollars per share
    spread_pct: float = 0.03  # full bid-ask width as a fraction of mid
    slippage: float = 0.01  # extra per side on top of half the spread
    risk_free_rate: float = 0.04
    strike_increment: float = 1.0  # QQQ strikes are $1 apart near the money
    # Implied volatility used to price options in the backtest is
    # prior-day VXN close * iv_multiplier (+ skew).
    iv_multiplier: float = 1.0
    # Extra IV per unit of log-moneyness for puts below / calls above spot
    # (simple put-skew model). 0 disables skew.
    put_skew: float = 0.0
    call_skew: float = 0.0
    # Liquidity. A 0DTE strike can't absorb unlimited size at the quoted
    # price: the first `impact_free_contracts` fill at the modeled bid/ask,
    # and each further 100 contracts costs `size_slippage_per_100` more per
    # share, on both the buy and the sell. Orders are capped at
    # `max_contracts_per_order`.
    max_contracts_per_order: int = 500
    impact_free_contracts: int = 100
    size_slippage_per_100: float = 0.01


@dataclass
class BotConfig:
    symbol: str = "QQQ"
    tiers: tuple[PremiumTier, ...] = DEFAULT_TIERS
    risk: RiskConfig = field(default_factory=RiskConfig)
    execution: ExecutionConfig = field(default_factory=ExecutionConfig)
    # 0DTE bot: it only buys options that expire today (QQQ lists an
    # expiration every weekday). This is fixed, not a tuning knob.
    dte: int = 0
    # Live trading is off unless this is explicitly set to False.
    dry_run: bool = True

    def to_dict(self) -> dict:
        return asdict(self)
