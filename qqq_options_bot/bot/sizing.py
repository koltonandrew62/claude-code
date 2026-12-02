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
    premium: float | None = None  # fill price per share, size impact included


def size_impact(n: int, execution: ExecutionConfig) -> float:
    """Extra price per share, per side, for an order of n contracts."""
    extra = max(n - execution.impact_free_contracts, 0)
    return execution.size_slippage_per_100 * extra / 100.0


def _fit(n: int, premium: float, budget: float, execution: ExecutionConfig,
         floor_room: float | None = None) -> tuple[int, float, float]:
    """Largest count <= n (and <= the order cap) whose cost, size impact
    included, fits the budget, and whose worst case (premium lost plus the
    selling fees) fits floor_room. Returns (n, fill premium, cost)."""
    n = min(n, execution.max_contracts_per_order)
    fee = execution.commission_per_contract + execution.fees_per_contract
    if floor_room is not None:
        n = min(n, math.floor(max(floor_room, 0.0) / (round_price(premium) * 100 + 2 * fee)))
    while n >= 1:
        px = round_price(premium + size_impact(n, execution))
        cost = n * (px * 100 + fee)
        if cost <= budget + 1e-9 and (floor_room is None or cost + n * fee <= floor_room + 1e-9):
            return n, px, cost
        n -= 1
    return 0, round_price(premium), 0.0


def _floor_reason(premium: float, floor_room: float | None, execution: ExecutionConfig) -> str | None:
    fee = execution.commission_per_contract + execution.fees_per_contract
    if floor_room is not None and round_price(premium) * 100 + 2 * fee > floor_room + 1e-9:
        return (f"equity floor: only ${max(floor_room, 0.0):,.2f} may be lost, one contract at "
                f"{premium:.2f} risks ${round_price(premium) * 100 + 2 * fee:,.2f}")
    return None


def size_order(
    premium: float,
    equity: float,
    capital_in_use: float,
    tiers: tuple[PremiumTier, ...],
    risk: RiskConfig,
    execution: ExecutionConfig,
    buying_power: float | None = None,
    floor_room: float | None = None,
    size_mult: float = 1.0,
) -> SizeDecision:
    """How many contracts to buy at `premium` (dollars per share).

    `capital_in_use` is the cost basis of positions already open.
    `buying_power` (optional) is cash that may be spent right now, e.g.
    settled cash in a cash account.
    `floor_room` (optional) is the most this order may lose, premium plus
    buying and selling fees, without equity falling below the equity floor
    (RiskManager.floor_room()).
    `size_mult` (RiskManager.size_mult(), the loss-streak brake) scales the
    budget after every other limit, so it cuts whichever limit binds.
    """
    per_contract = round_price(premium) * 100 + execution.commission_per_contract + execution.fees_per_contract
    cap = risk.max_capital_pct * equity - capital_in_use
    if buying_power is not None:
        cap = min(cap, buying_power)
    size_mult = min(max(size_mult, 0.0), 1.0)  # can only shrink an order
    full_cap = cap
    cap *= size_mult
    max_by_cap = math.floor(cap / per_contract) if cap > 0 else 0

    if risk.sizing_mode == "fraction":
        lo, hi = risk.fraction_min_premium, risk.fraction_max_premium
        if not (lo <= round_price(premium) <= hi):
            return SizeDecision(0, None, 0.0, f"premium {premium:.2f} outside {lo:.2f}-{hi:.2f}")
        frac = risk.risk_fraction
        ramp = risk.bet_ramp(equity)  # owner's 15% -> 25% bet-size ramp
        if ramp is not None:
            frac = min(frac, ramp)
        budget = min(size_mult * frac * equity, cap)
        n = math.floor(budget / per_contract) if budget > 0 else 0
        n, px, cost = _fit(n, premium, budget, execution, floor_room)
        if n < 1 and size_mult < 1.0:
            # The loss-streak brake never takes an order below one contract
            # (else a small account could never trade again, and so never win
            # to end the streak). One contract must still fit the unbraked
            # budget, settled cash and the floor.
            n, px, cost = _fit(1, premium, min(frac * equity, full_cap), execution, floor_room)
        t = PremiumTier("fraction", lo, hi, max(n, 0))
        if n < 1:
            why = _floor_reason(premium, floor_room, execution)
            return SizeDecision(0, t, 0.0, why or f"one contract at {premium:.2f} exceeds the ${budget:.0f} budget")
        return SizeDecision(n, t, cost, "ok", px)

    tier = tier_for_premium(premium, tiers)
    if tier is None:
        return SizeDecision(0, None, 0.0, f"premium {premium:.2f} is outside every tier")
    n = tier.contracts
    if risk.scale_with_equity and equity > risk.scale_base_equity:
        n = tier.contracts * int(equity // risk.scale_base_equity)
    if size_mult < 1.0:  # loss-streak brake: fewer contracts, never below one
        n = max(int(n * size_mult), 1)
        if max_by_cap < 1:
            cap = full_cap
            max_by_cap = math.floor(cap / per_contract) if cap > 0 else 0
            n = min(n, 1)
    if n > max_by_cap:
        if risk.on_cap_exceeded == "skip" or max_by_cap < 1:
            return SizeDecision(0, tier, 0.0, f"{n}x at {premium:.2f} breaks the capital cap (${cap:.0f} free)")
        n = max_by_cap
    n, px, cost = _fit(n, premium, max(cap, 0.0), execution, floor_room)
    if n < 1:
        why = _floor_reason(premium, floor_room, execution)
        return SizeDecision(0, tier, 0.0, why or f"{premium:.2f} with size impact breaks the capital cap")
    return SizeDecision(n, tier, cost, "ok", px)
