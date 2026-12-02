"""Strategy interface.

A strategy turns the feature table (see indicators.build_features) into a
signal table with the same index. Row i may only use information known at
the close of bar i; the backtester acts on it at the open of bar i+1, and
the live bot acts on it right after bar i closes.

Required output columns:
    signal      +1 = buy a call, -1 = buy a put, 0 = nothing
Optional output columns (NaN/False when unused):
    u_target    underlying price at which to take profit
    u_stop      underlying price at which to cut the trade
    exit_signal True = close any open position at the next bar's open
    exit_call   True = close an open CALL at the next bar's open
    exit_put    True = close an open PUT at the next bar's open
"""
from __future__ import annotations

from dataclasses import dataclass, field

import pandas as pd


@dataclass
class ExitRules:
    tp_pct: float | None = 0.50  # take profit at +50% on the option
    sl_pct: float | None = 0.35  # stop out at -35% on the option
    max_hold_min: int | None = 120  # time stop
    use_underlying_levels: bool = True  # honor u_target / u_stop
    exit_on_opposite: bool = True
    # Trailing stop on the option ("let the goldmine run"): once the option's
    # bid is up `trail_activate_pct`, exit if it falls `trail_giveback_pct`
    # from its best bid. None disables it.
    trail_activate_pct: float | None = None
    trail_giveback_pct: float | None = None
    # Owner's dollar ratchet: when open profit first reaches +$step, the stop
    # moves to break-even; every further +$step moves the stop up by $step
    # (stop locks in peak_profit rounded down to a step, minus one step).
    ratchet_step_usd: float | None = None


@dataclass
class Strategy:
    name: str = "base"
    params: dict = field(default_factory=dict)
    exits: ExitRules = field(default_factory=ExitRules)
    # Order in which premium tiers are tried when picking a contract.
    tier_order: tuple[str, ...] = ("cheap", "low", "mid", "atm")
    # Optional contract preference tried before tier_order, e.g. the owner's
    # "1-3 strikes out of the money, $1.50-$2.50": prefer_premium=(1.50, 2.50),
    # prefer_otm_strikes=(1, 3). If nothing matches and prefer_strict is True,
    # no trade; otherwise fall back to tier_order.
    prefer_premium: tuple[float, float] | None = None
    prefer_otm_strikes: tuple[int, int] | None = None
    prefer_strict: bool = False
    # RiskConfig fields this strategy wants changed (e.g. sizing_mode
    # "fraction", risk_fraction 0.35, max_capital_pct 0.35). Only the fields
    # in bot.config.OVERRIDABLE are honored, clamped to OVERRIDE_LIMITS.
    risk_overrides: dict = field(default_factory=dict)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:  # pragma: no cover
        raise NotImplementedError
