"""Order-size cap and size impact (ExecutionConfig liquidity settings)."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.config import DEFAULT_TIERS, ExecutionConfig, RiskConfig  # noqa: E402
from bot.sizing import size_impact, size_order  # noqa: E402


def _fraction(equity, premium, **exe):
    risk = RiskConfig(sizing_mode="fraction", risk_fraction=0.5, max_capital_pct=0.5,
                      fraction_min_premium=0.3, fraction_max_premium=20.0)
    return size_order(premium, equity, 0.0, DEFAULT_TIERS, risk, ExecutionConfig(**exe))


def test_small_orders_have_no_impact():
    e = ExecutionConfig()
    assert size_impact(1, e) == 0.0
    assert size_impact(100, e) == 0.0
    assert size_impact(300, e) == pytest.approx(0.02)


def test_order_capped_at_max_contracts():
    d = _fraction(10_000_000, 5.00)
    assert d.contracts == 500
    # 400 contracts past the impact-free 100 -> +$0.04 a share
    assert d.premium == pytest.approx(5.04)
    assert d.cost == pytest.approx(500 * (504 + 0.68))


def test_impact_counts_against_budget():
    # $5,000 budget at $1.00: 49 contracts, under 100 so no impact.
    d = _fraction(10_000, 1.00)
    assert d.contracts == 49 and d.premium == pytest.approx(1.00)
    # $30,000 budget: 297 would fit at $1.00, but past 100 contracts the
    # price rises to $1.02, so only 292 fit.
    d = _fraction(60_000, 1.00)
    assert d.contracts == 292 and d.premium == pytest.approx(1.02)
    assert d.cost <= 30_000 + 1e-6


def test_backtest_sells_with_impact():
    import pandas as pd

    from bot.backtest import run_backtest
    from bot.config import BotConfig
    from bot.data import load_daily, load_intraday, load_vol_index
    from bot.strategies.base import ExitRules, Strategy

    class Once(Strategy):
        def __init__(self):
            super().__init__(name="once", params={}, exits=ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None,
                                                                     use_underlying_levels=False,
                                                                     exit_on_opposite=False))
            self.risk_overrides = {"sizing_mode": "fraction", "risk_fraction": 0.5, "max_capital_pct": 0.5,
                                   "fraction_max_premium": 20.0}

        def generate(self, f):
            s = pd.DataFrame(index=f.index)
            s["signal"] = 0
            s.iloc[1, 0] = 1  # one call, signalled at the day's second bar
            return s

    bars = load_intraday("QQQ", "1h")
    day = bars.index[0].date().isoformat()
    cfg = BotConfig()
    cfg.risk.starting_equity = 5_000_000
    r = run_backtest(bars, load_daily("QQQ"), load_vol_index("VXN"), Once(), cfg, day, day)
    t = r.trades.iloc[0]
    assert t.contracts == 500
    # proceeds = (bid - $0.04 impact) * 100 * 500 - fees
    assert t.proceeds == pytest.approx(max(t.exit_px, 0) * 100 * 500 - 500 * 0.68)
