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
                      fraction_min_premium=0.3, fraction_max_premium=20.0, bet_ramp_min=None)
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


# ------------------------------------------------- per-signal size and strike


def _sig_strategy(size_frac=None, strike_k=None):
    import pandas as pd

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
            s.iloc[1, 0] = 1
            if size_frac is not None:
                s["size_frac"] = size_frac
            if strike_k is not None:
                s["strike_k"] = strike_k
            return s

    return Once()


def _one_trade(strategy, equity=100_000.0):
    from bot.backtest import run_backtest
    from bot.config import BotConfig
    from bot.data import load_daily, load_intraday, load_vol_index

    bars = load_intraday("QQQ", "1h")
    day = bars.index[0].date().isoformat()
    cfg = BotConfig()
    cfg.risk.starting_equity = equity
    # these tests are about size_frac / strike_k, not the owner's ramp or 25% floor
    cfg.risk.bet_ramp_min, cfg.risk.floor_peak_fraction = None, 0.5
    r = run_backtest(bars, load_daily("QQQ"), load_vol_index("VXN"), strategy, cfg, day, day)
    return r.trades.iloc[0] if len(r.trades) else None


def test_size_frac_bets_less_never_more():
    full = _one_trade(_sig_strategy())
    half = _one_trade(_sig_strategy(size_frac=0.25))
    more = _one_trade(_sig_strategy(size_frac=0.9))  # capped at risk_fraction 0.5
    assert half.cost <= 0.25 * 100_000 + 1e-6 and half.contracts < full.contracts
    assert more.contracts == full.contracts
    assert _one_trade(_sig_strategy(size_frac=0.0)) is None  # 0 = skip


def test_strike_k_buys_exact_strike():
    import math

    base = _one_trade(_sig_strategy(strike_k=0))
    deep = _one_trade(_sig_strategy(strike_k=-8))
    S = base.S_entry
    assert base.strike == math.floor(S)
    assert deep.strike == math.floor(S) - 8  # 8 strikes deeper than the search's limit of 3
    assert deep.entry_px > base.entry_px


def test_pick_contract_strike_k_and_size_frac_in_live_path():
    from bot.backtest import OptionPricer, pick_contract
    from bot.config import BotConfig
    from bot.risk import RiskManager

    cfg = BotConfig()
    cfg.risk.sizing_mode, cfg.risk.risk_fraction, cfg.risk.max_capital_pct = "fraction", 0.5, 0.5
    cfg.risk.fraction_max_premium = 20.0
    rm = RiskManager(cfg.risk, 50_000.0)
    pr = OptionPricer(cfg.execution)
    K, a, d = pick_contract(-1, 600.4, 120, 0.20, pr, cfg, ("fraction",), rm, None, size_frac=0.1, strike_k=-5)
    assert K == 606.0  # puts: ceil(600.4) = 601, five strikes deeper = 606
    assert d.cost <= 5_000 + 1e-6
