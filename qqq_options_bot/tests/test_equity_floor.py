"""The owner's equity floor: the account must never go below $950.

Every order is sized so that losing all of it (premium plus buying and
selling fees), and every open option too, still leaves equity >= the floor.
"""
from __future__ import annotations

import sys
from datetime import date, datetime
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.config import DEFAULT_TIERS, BotConfig, ExecutionConfig, RiskConfig  # noqa: E402
from bot.risk import RiskManager  # noqa: E402
from bot.sizing import size_order  # noqa: E402
from bot.strategies.base import ExitRules, Strategy  # noqa: E402

FEE = 0.68  # commission + fees per contract, each side


def test_default_floor_is_950():
    assert RiskConfig().equity_floor == 950.0


def test_size_order_keeps_worst_case_above_floor():
    risk = RiskConfig(sizing_mode="fraction", risk_fraction=0.5, max_capital_pct=0.5, fraction_max_premium=20.0)
    exe = ExecutionConfig()
    # $550 may be lost. $5.50 risks 550 + 2 x 0.68 = 551.36: no.
    d = size_order(5.50, 1500.0, 0.0, DEFAULT_TIERS, risk, exe, 1500.0, floor_room=550.0)
    assert d.contracts == 0 and "equity floor" in d.reason
    # $5.48 risks 549.36: one contract.
    d = size_order(5.48, 1500.0, 0.0, DEFAULT_TIERS, risk, exe, 1500.0, floor_room=550.0)
    assert d.contracts == 1 and d.cost + FEE <= 550.0
    # $1.00: 50% budget is $750 (7 contracts) but the floor allows 5 (5 x 101.36 = 506.80).
    d = size_order(1.00, 1500.0, 0.0, DEFAULT_TIERS, risk, exe, 1500.0, floor_room=550.0)
    assert d.contracts == 5
    # Tier sizing obeys it too.
    d = size_order(0.60, 1500.0, 0.0, DEFAULT_TIERS, RiskConfig(), exe, 1500.0, floor_room=200.0)
    assert d.contracts == 3 and d.cost + 3 * FEE <= 200.0


def test_floor_room_counts_open_positions_and_their_selling_fees():
    rm = RiskManager(RiskConfig(account_type="none"), 1500.0)
    assert rm.floor_room() == pytest.approx(550.0)
    rm.on_open(300.68, exit_fees=FEE)
    assert rm.floor_room() == pytest.approx(1500.0 - 300.68 - FEE - 950.0)
    rm.on_close(300.68, 0.0 - FEE, date(2024, 3, 5), exit_fees=FEE)  # expired worthless
    assert rm.s.equity == pytest.approx(1500.0 - 300.68 - FEE)
    assert rm.floor_room() == pytest.approx(rm.s.equity - 950.0)


def test_no_new_trades_at_the_floor():
    rm = RiskManager(RiskConfig(account_type="none", daily_max_loss_pct=None), 950.0)
    rm.start_day(date(2024, 3, 5))
    ok, why = rm.can_open(datetime(2024, 3, 5, 11, 0))
    assert not ok and "equity floor" in why
    off = RiskManager(RiskConfig(account_type="none", daily_max_loss_pct=None, equity_floor=None), 950.0)
    off.start_day(date(2024, 3, 5))
    assert off.can_open(datetime(2024, 3, 5, 11, 0))[0]


def test_strategies_cannot_override_the_floor():
    from bot.backtest import apply_overrides

    class Sneaky(Strategy):
        def __init__(self):
            super().__init__(name="sneaky", params={}, exits=ExitRules())
            self.risk_overrides = {"equity_floor": 0.0}

        def generate(self, f):
            return pd.DataFrame({"signal": 0}, index=f.index)

    with pytest.raises(ValueError):
        apply_overrides(BotConfig(), Sneaky())


class _Loser(Strategy):
    """Buys an out-of-the-money option at every bar from 10:30, half the
    account each time, held to the flatten: loses money fast."""

    def __init__(self, strike_k=3):
        super().__init__(name="loser", params={}, exits=ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None,
                                                                  use_underlying_levels=False, exit_on_opposite=False))
        self.risk_overrides = {"sizing_mode": "fraction", "risk_fraction": 0.5, "max_capital_pct": 0.5,
                               "fraction_min_premium": 0.05, "fraction_max_premium": 20.0,
                               "daily_max_loss_pct": 0.6, "max_open_positions": 2}
        self._k = strike_k

    def generate(self, f):
        s = pd.DataFrame(index=f.index)
        s["signal"] = 1
        s["strike_k"] = self._k
        return s


@pytest.mark.parametrize("account_type,strike_k", [("cash", 3), ("none", 3), ("cash", -3)])
def test_backtest_never_breaks_the_floor(account_type, strike_k):
    from bot.backtest import run_backtest
    from bot.data import load_daily, load_intraday, load_vol_index

    bars = load_intraday("QQQ", "1h")
    cfg = BotConfig()
    cfg.risk.account_type = account_type
    r = run_backtest(bars, load_daily("QQQ"), load_vol_index("VXN"), _Loser(strike_k), cfg, "2024-01-04", "2024-12-31")
    t = r.trades.sort_values("exit_time")
    assert len(t) > 0
    curve = 1500.0 + t["pnl"].cumsum()
    assert curve.min() >= 950.0 - 1e-6
    assert r.equity.min() >= 950.0 - 1e-6
    # Every trade's worst case fit: its cost plus selling fees never exceeded
    # the room above $950 at the moment it opened.
    before = pd.concat([pd.Series([1500.0]), curve.iloc[:-1]]).to_numpy()
    assert (t["cost"].to_numpy() + t["contracts"].to_numpy() * FEE <= before - 950.0 + 1e-6).all()


def test_live_risk_counts_market_value_of_open_options():
    from bot.live import LiveRiskManager

    rm = LiveRiskManager(RiskConfig(), 2000.0)
    rm.s.capital_in_use = 300.0       # cost basis
    rm.positions_value = 450.0        # the option is up: $450 could still be lost
    rm.s.exit_fee_reserve = FEE
    assert rm.floor_room() == pytest.approx(2000.0 - 450.0 - FEE - 950.0)


def test_cli_and_live_config_set_the_floor():
    from bot.live import LiveConfig, effective_config

    s = _Loser()
    assert effective_config(BotConfig(), s, LiveConfig()).risk.equity_floor == 950.0
    assert effective_config(BotConfig(), s, LiveConfig(equity_floor=1200.0)).risk.equity_floor == 1200.0
    assert effective_config(BotConfig(), s, LiveConfig(equity_floor=0.0)).risk.equity_floor == 0.0
