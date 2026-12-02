"""Contract sizing: premium tier -> contract count, then the capital cap."""
from __future__ import annotations

import math
from dataclasses import dataclass

from .config import PremiumTier, RiskConfig, ExecutionConfig


def round_price(p: float) -> float:
    """QQQ options trade in $0.01 increments."""
    return round(p + 1e-9, 2)


def tier_for_premium(premium: float, tiers: tuple[PremiumTier, ...]) -> PremiumTier | None:
    p = round_price(premium)
    for t in tiers:
        if t.min_premium <= p <= t.max_premium:
            return t
    return None


@dataclass
class SizeDecision:
    contracts: int
    tier: PremiumTier | None
    cost: float  # premium paid + entry fees, dollars
    reason: str


def size_order(
    premium: float,
    equity: float,
    capital_in_use: float,
    tiers: tuple[PremiumTier, ...],
    risk: RiskConfig,
    execution: ExecutionConfig,
    buying_power: float | None = None,
) -> SizeDecision:
    """How many contracts to buy at `premium` (dollars per share).

    `capital_in_use` is the cost basis of positions already open.
    `buying_power` (optional) is cash that may be spent right now, e.g.
    settled cash in a cash account.
    """
    tier = tier_for_premium(premium, tiers)
    if tier is None:
        return SizeDecision(0, None, 0.0, f"premium {premium:.2f} is outside every tier")

    per_contract = round_price(premium) * 100 + execution.commission_per_contract + execution.fees_per_contract
    cap = risk.max_capital_pct * equity - capital_in_use
    if buying_power is not None:
        cap = min(cap, buying_power)
    max_by_cap = math.floor(cap / per_contract) if cap > 0 else 0

    n = tier.contracts
    if risk.scale_with_equity and equity > risk.scale_base_equity:
        n = tier.contracts * int(equity // risk.scale_base_equity)
    if n > max_by_cap:
        if risk.on_cap_exceeded == "skip" or max_by_cap < 1:
            return SizeDecision(0, tier, 0.0, f"{n}x at {premium:.2f} breaks the capital cap (${cap:.0f} free)")
        n = max_by_cap
    return SizeDecision(n, tier, n * per_contract, "ok")
