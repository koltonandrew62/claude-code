"""Strategy registry. The live bot and scripts look strategies up by name.

Each entry is imported on its own, so one broken or unfinished strategy file
can't stop the others from loading.
"""
from __future__ import annotations

import importlib
import logging

from .base import ExitRules, Strategy
from .sr_trend import SRTrend

_ENTRIES = {
    "goldmine_trend": ("goldmine_trend", "GoldmineTrend"),
    "sr_probability": ("sr_probability", "SRProbability"),
    "orb_breakout": ("orb_breakout", "ORBBreakout"),
    "vwap_reversion": ("vwap_reversion", "VWAPReversion"),
    "intraday_momentum": ("intraday_momentum", "IntradayMomentum"),
    "owner_style": ("owner_style", "OwnerStyle"),
    "owner_style_plus": ("owner_style_plus", "OwnerStylePlus"),
    # volume-confirmed late-day momentum; needs 1h bars (--interval 60)
    "growth": ("growth_fixed", "GrowthFixed"),
    "growth_fixed": ("growth_fixed", "GrowthFixed"),
    # round 5, cheap contracts and more trades (RESULTS.md): research only,
    # no edge after April 2025; need 1h bars (--interval 60)
    "cheap_momentum": ("cheap_momentum", "CheapMomentum"),
    "cheap_levels": ("cheap_levels", "CheapLevels"),
    "cheap_expected_move": ("cheap_expected_move", "CheapExpectedMove"),
    # owner's PMH/PML poke on 15m candles; needs pmh/pml in the features
    # (bot.premarket) and 15m bars. Research only: loses in every test
    # (scripts/eval_qqq15.py, results/qqq15_*.json)
    "qqq_15min_0dte": ("qqq_15min_0dte", "QQQ15Min0DTE"),
}

REGISTRY: dict[str, type[Strategy]] = {"sr_trend": SRTrend}
for _name, (_mod, _cls) in _ENTRIES.items():
    try:
        REGISTRY[_name] = getattr(importlib.import_module(f"{__name__}.{_mod}"), _cls)
    except Exception as _e:  # pragma: no cover - keep the others usable
        logging.getLogger(__name__).warning("strategy %s not loaded: %s", _name, _e)
