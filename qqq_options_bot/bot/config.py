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

import math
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
    """Every risk rule the backtester and the live bot enforce.

    Each setting states: the exact rule, its default, and why. RiskManager
    calls validate(), which rejects impossible or dangerous values.
    """

    # Account size the backtest starts with. Rule: must be > 0.
    # Default $1,500 (the owner's Schwab cash account).
    starting_equity: float = 1500.0
    # RULE: cost of all open positions <= max_capital_pct x current equity.
    # Default 0.20 (owner's 15-20% rule). Allowed above 0 up to 0.50: never
    # more than half the account in one trade (owner's hard ceiling).
    max_capital_pct: float = 0.20
    # RULE when a tier's contract count breaks the capital cap:
    # "reduce" (default) buys fewer contracts (never more than the tier says);
    # "skip" passes on the trade.
    on_cap_exceeded: str = "reduce"
    # RULE: at most this many entries per trading day. Default 50 (owner's
    # 40-50). Allowed 1-50.
    max_trades_per_day: int = 50
    # RULE: at most this many positions open at once. Default 1. Allowed 1-2.
    max_open_positions: int = 1
    # Compounding: multiply each tier's contract count by
    # floor(equity / scale_base_equity) once the account grows (the capital
    # cap still applies). Default off = the tiers' fixed 1-4 contracts.
    scale_with_equity: bool = False
    scale_base_equity: float = 1500.0
    # Sizing mode. "tiers" (default) = the owner's premium tiers (4/3/2/1
    # contracts). "fraction" = spend up to risk_fraction x equity per trade
    # on any option whose ask is between fraction_min_premium and
    # fraction_max_premium. The bet is min(risk_fraction, max_capital_pct) x
    # equity (the capital cap always wins), and never more than settled cash.
    # risk_fraction allowed 0.01-0.50; premiums must be > 0 and min <= max.
    sizing_mode: str = "tiers"
    risk_fraction: float = 0.20
    fraction_min_premium: float = 0.30
    fraction_max_premium: float = 8.00
    # BET-SIZE RAMP (owner's rule, 2026-12-02: "bet 15% -> 25% of the account
    # as it grows"). RULE, "fraction" sizing only: a trade may spend at most
    #     ramp(equity) = bet_ramp_min + (bet_ramp_max - bet_ramp_min) x t,
    #     t = clip(log(equity / bet_ramp_from) / log(bet_ramp_to / bet_ramp_from), 0, 1)
    # of current equity, on top of risk_fraction, max_capital_pct, settled
    # cash and the equity floor (the smallest wins). Defaults: 15% at $1,500
    # or less, rising the same step for every doubling, 25% from $10,000 up:
    #     $1,500 -> 15%   $3,000 -> 18.7%   $6,000 -> 22.3%   $10,000+ -> 25%
    # Why: a small account stays small-bet while it proves the edge; bets grow
    # only as profits do. bet_ramp_min=None turns the ramp off (research).
    # Strategies cannot override it. Allowed: 0 < min <= max <= 0.50,
    # 0 < bet_ramp_from < bet_ramp_to.
    bet_ramp_min: float | None = 0.15
    bet_ramp_max: float = 0.25
    bet_ramp_from: float = 1500.0
    bet_ramp_to: float = 10_000.0
    # DAILY LOSS STOP. RULE: no new entries for the rest of the day once
    #     equity <= day-start equity - daily loss limit, where
    #     daily loss limit = min(daily_max_loss_pct x day-start equity,
    #                            daily_loss_room_share x (day-start equity
    #                                - equity floor at the day's start))
    # Defaults: daily_max_loss_pct 0.10 (lose $150 of $1,500 -> done for the
    # day) and daily_loss_room_share 0.50 (one bad day may use at most half
    # of the cushion above the floor, so it takes at least two bad days to
    # reach the floor). Near the floor the room share is the smaller limit:
    # e.g. at $1,150 with the $950 floor the day stops after a $100 loss.
    # Allowed: daily_max_loss_pct None (off) or 0.02-0.60;
    # daily_loss_room_share None (off) or above 0 and at most 1. Positions
    # already open are still managed (exited) normally.
    daily_max_loss_pct: float | None = 0.10
    daily_loss_room_share: float | None = 0.50
    # LOSS-STREAK BRAKE. A losing trade is one whose sale proceeds (after
    # fees) are below its cost; a winning trade has proceeds above its cost;
    # an exact break-even leaves the streak unchanged. The streak carries
    # across days (the live bot remembers it in logs/loss_streak.json, so a
    # restart does not reset it); only a winning trade resets it.
    #   RULE 1: after loss_streak_halve (default 3) losses in a row, every
    #           new order may spend at most loss_streak_size_mult (default
    #           0.5 = half) of what the limits would otherwise allow (the
    #           per-trade size, the strategy's own size, the capital cap
    #           or settled cash, whichever binds), until the next win;
    #           never below one contract (a small account must still be
    #           able to trade, or the streak could never end).
    #   RULE 2: when the streak reaches loss_streak_stop (default 5), and on
    #           every further loss while it lasts, no new entries for the rest
    #           of that day. The next day trading resumes at the reduced size.
    # Why: a run of losses usually means today's market does not suit the
    # strategy; smaller bets keep a $1,500 account away from the floor.
    # None turns a rule off. Allowed: halve >= 1, stop >= halve, mult 0-1.
    loss_streak_halve: int | None = 3
    loss_streak_stop: int | None = 5
    loss_streak_size_mult: float = 0.5
    # EQUITY FLOOR = MAX DRAWDOWN (owner's HARD RULE, 2026-12-02: "max
    # drawdown 15-25%", set to 25%). RULE:
    #     floor = max(equity_floor, floor_peak_fraction x highest equity)
    # where the highest equity is measured only while no position is open.
    # Every order is sized so that even if it AND every open option went to
    # zero (premium lost, selling fees paid), equity would still be at least
    # the floor. Bets shrink automatically as equity nears the floor, and no
    # new trade opens once a single contract no longer fits. Defaults $950
    # and 0.75 (never more than 25% below the account's high): at $1,500 the
    # floor is $1,125 and all open trades together may lose at most $375; at
    # a $4,000 high the floor is $3,000. Strategies
    # cannot override either. equity_floor=None turns the floor off (research
    # only); floor_peak_fraction=None keeps it fixed at $950. Allowed:
    # equity_floor >= 0 and below starting_equity; floor_peak_fraction 0-1.
    equity_floor: float | None = 950.0
    floor_peak_fraction: float | None = 0.75
    # Broker rules for a small account:
    #   "cash"   - (default) no pattern-day-trader limit, but each purchase
    #              must be paid with settled cash; option sale proceeds settle
    #              the next business day (T+1, bank holidays skipped). This is
    #              what really limits trades per day.
    #   "margin" - under pdt_equity_threshold ($25,000) equity, FINRA's
    #              pattern-day-trader rule allows only pdt_max_day_trades (3)
    #              day trades in any pdt_window_days (5) trading sessions.
    #   "none"   - ignore both (only for research; not a real account).
    account_type: str = "cash"
    pdt_equity_threshold: float = 25_000.0
    pdt_max_day_trades: int = 3
    pdt_window_days: int = 5
    # Time rules (US/Eastern). RULE: new entries only from first_entry_time
    # to last_entry_time (inclusive); everything is sold from flatten_time on.
    # QQQ options expiring today stop trading at 16:00 ET. Defaults 09:45,
    # 15:15, 15:45. Allowed: 09:30 <= first <= last < flatten <= 16:00.
    first_entry_time: time = time(9, 45)
    last_entry_time: time = time(15, 15)
    flatten_time: time = time(15, 45)

    def bet_ramp(self, equity: float) -> float | None:
        """Most a "fraction" trade may spend, as a share of equity (the
        bet-size ramp above); None when the ramp is off."""
        if self.bet_ramp_min is None:
            return None
        lo, hi = float(self.bet_ramp_min), float(self.bet_ramp_max)
        a, b = float(self.bet_ramp_from), float(self.bet_ramp_to)
        if not (equity > 0 and 0 < a < b):
            return lo
        t = min(max(math.log(equity / a) / math.log(b / a), 0.0), 1.0)
        return lo + (hi - lo) * t

    def problems(self) -> list[str]:
        """Plain-English list of impossible or dangerous settings ([] = ok)."""
        p: list[str] = []

        def num(name):
            v = getattr(self, name)
            ok = isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
            return v if ok else None

        if num("starting_equity") is None or self.starting_equity <= 0:
            p.append(f"starting_equity must be a positive dollar amount (got {self.starting_equity!r})")
        v = num("max_capital_pct")
        if v is None or not 0 < v <= 0.50:
            p.append("max_capital_pct must be above 0 and at most 0.50 of equity "
                     f"(owner's rule: at most 50% per trade); got {self.max_capital_pct!r}")
        v = num("risk_fraction")
        if v is None or not 0.01 <= v <= 0.50:
            p.append("risk_fraction must be between 0.01 and 0.50 of equity "
                     f"(owner's rule: at most 50% per trade); got {self.risk_fraction!r}")
        if self.bet_ramp_min is not None:
            lo, hi = num("bet_ramp_min"), num("bet_ramp_max")
            if lo is None or hi is None or not 0 < lo <= hi <= 0.50:
                p.append("bet ramp must satisfy 0 < bet_ramp_min <= bet_ramp_max <= 0.50 of equity "
                         f"(got {self.bet_ramp_min!r} -> {self.bet_ramp_max!r})")
            a, b = num("bet_ramp_from"), num("bet_ramp_to")
            if a is None or b is None or not 0 < a < b:
                p.append("bet ramp equities must satisfy 0 < bet_ramp_from < bet_ramp_to "
                         f"(got ${self.bet_ramp_from!r} -> ${self.bet_ramp_to!r})")
        if self.on_cap_exceeded not in ("reduce", "skip"):
            p.append(f"on_cap_exceeded must be 'reduce' or 'skip' (got {self.on_cap_exceeded!r})")
        if self.sizing_mode not in ("tiers", "fraction"):
            p.append(f"sizing_mode must be 'tiers' or 'fraction' (got {self.sizing_mode!r})")
        if self.account_type not in ("cash", "margin", "none"):
            p.append(f"account_type must be 'cash', 'margin' or 'none' (got {self.account_type!r})")
        if not _whole(self.max_trades_per_day) or not 1 <= self.max_trades_per_day <= 50:
            p.append(f"max_trades_per_day must be a whole number from 1 to 50 (got {self.max_trades_per_day!r})")
        if not _whole(self.max_open_positions) or not 1 <= self.max_open_positions <= 2:
            p.append(f"max_open_positions must be 1 or 2 (got {self.max_open_positions!r})")
        lo_p, hi_p = num("fraction_min_premium"), num("fraction_max_premium")
        if lo_p is None or hi_p is None or lo_p <= 0 or lo_p > hi_p:
            p.append("fraction_min_premium must be above $0 and not above fraction_max_premium "
                     f"(got {self.fraction_min_premium!r} - {self.fraction_max_premium!r})")
        if self.scale_with_equity and (num("scale_base_equity") is None or self.scale_base_equity <= 0):
            p.append(f"scale_base_equity must be positive (got {self.scale_base_equity!r})")
        if self.daily_max_loss_pct is not None and (num("daily_max_loss_pct") is None
                                                    or not 0.02 <= self.daily_max_loss_pct <= 0.60):
            p.append(f"daily_max_loss_pct must be None (off) or 0.02-0.60 (got {self.daily_max_loss_pct!r})")
        if self.daily_loss_room_share is not None and (num("daily_loss_room_share") is None
                                                       or not 0 < self.daily_loss_room_share <= 1):
            p.append("daily_loss_room_share must be None (off) or above 0 and at most 1 "
                     f"(got {self.daily_loss_room_share!r})")
        if self.equity_floor is not None and (num("equity_floor") is None or self.equity_floor < 0):
            p.append(f"equity_floor must be None (off) or a dollar amount >= 0 (got {self.equity_floor!r})")
        if self.floor_peak_fraction is not None and (num("floor_peak_fraction") is None
                                                     or not 0 <= self.floor_peak_fraction <= 1):
            p.append(f"floor_peak_fraction must be None or between 0 and 1 (got {self.floor_peak_fraction!r})")
        h, s = self.loss_streak_halve, self.loss_streak_stop
        if h is not None and (not _whole(h) or h < 1):
            p.append(f"loss_streak_halve must be None (off) or a whole number >= 1 (got {h!r})")
        if s is not None and (not _whole(s) or s < 1 or (_whole(h) and s < h)):
            p.append(f"loss_streak_stop must be None (off) or a whole number >= loss_streak_halve (got {s!r})")
        if num("loss_streak_size_mult") is None or not 0 < self.loss_streak_size_mult <= 1:
            p.append(f"loss_streak_size_mult must be above 0 and at most 1 (got {self.loss_streak_size_mult!r})")
        if num("pdt_equity_threshold") is None or self.pdt_equity_threshold < 0:
            p.append("pdt_equity_threshold must be a dollar amount >= 0")
        if not _whole(self.pdt_max_day_trades) or self.pdt_max_day_trades < 0:
            p.append("pdt_max_day_trades must be a whole number >= 0")
        if not _whole(self.pdt_window_days) or self.pdt_window_days < 1:
            p.append("pdt_window_days must be a whole number >= 1")
        try:
            if not (time(9, 30) <= self.first_entry_time <= self.last_entry_time
                    < self.flatten_time <= time(16, 0)):
                p.append(f"times must satisfy 09:30 <= first_entry_time ({self.first_entry_time}) <= "
                         f"last_entry_time ({self.last_entry_time}) < flatten_time ({self.flatten_time}) <= 16:00")
        except TypeError:
            p.append("first_entry_time, last_entry_time and flatten_time must be datetime.time values")
        return p

    def validate(self) -> "RiskConfig":
        """Raise ValueError listing every bad setting; return self if all ok."""
        bad = self.problems()
        if bad:
            raise ValueError("invalid risk settings:\n  - " + "\n  - ".join(bad))
        return self


def _whole(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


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

    def problems(self) -> list[str]:
        """Plain-English list of bad settings across the whole config."""
        p = list(self.risk.problems())
        e = self.execution
        for name in ("commission_per_contract", "fees_per_contract", "min_spread", "spread_pct",
                     "slippage", "size_slippage_per_100"):
            v = getattr(e, name)
            if not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0:
                p.append(f"execution.{name} must be a number >= 0 (got {v!r})")
        if not _whole(e.max_contracts_per_order) or e.max_contracts_per_order < 1:
            p.append(f"execution.max_contracts_per_order must be a whole number >= 1 "
                     f"(got {e.max_contracts_per_order!r})")
        if self.dte != 0:
            p.append(f"dte must be 0: this is a 0DTE-only bot (got {self.dte!r})")
        for t in self.tiers:
            if not (0 < t.min_premium <= t.max_premium) or not _whole(t.contracts) or t.contracts < 1:
                p.append(f"tier {t.name!r} needs 0 < min_premium <= max_premium and contracts >= 1")
        return p

    def validate(self) -> "BotConfig":
        """Raise ValueError listing every bad setting; return self if all ok."""
        bad = self.problems()
        if bad:
            raise ValueError("invalid bot settings:\n  - " + "\n  - ".join(bad))
        return self

    def to_dict(self) -> dict:
        return asdict(self)
