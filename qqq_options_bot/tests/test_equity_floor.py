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
sys.path.insert(0, str(Path(__file__).resolve().parent))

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

    rm = LiveRiskManager(RiskConfig(floor_peak_fraction=None), 2000.0)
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


# --------------------------------------------- the floor rises with the account


def test_floor_rises_to_half_the_high():
    rm = RiskManager(RiskConfig(account_type="none", daily_max_loss_pct=None), 1500.0)
    assert rm.current_floor() == 950.0  # 50% of $1,500 is $750 < $950
    d = date(2024, 3, 5)
    rm.on_open(1000.0, exit_fees=FEE)
    rm.on_close(1000.0, 3500.0, d, exit_fees=FEE)  # +$2,500 -> $4,000
    assert rm.s.peak_equity == pytest.approx(4000.0)
    assert rm.current_floor() == pytest.approx(2000.0)
    assert rm.floor_room() == pytest.approx(2000.0)
    rm.on_open(1000.0, exit_fees=FEE)
    rm.on_close(1000.0, 0.0, d, exit_fees=FEE)  # -$1,000 -> $3,000: the high and floor stay
    assert rm.current_floor() == pytest.approx(2000.0)
    assert rm.floor_room() == pytest.approx(1000.0)
    fixed = RiskManager(RiskConfig(floor_peak_fraction=None), 4000.0)
    assert fixed.current_floor() == 950.0


def test_peak_only_counts_when_flat():
    rm = RiskManager(RiskConfig(account_type="none"), 1500.0)
    rm.on_open(300.0, exit_fees=FEE)
    rm.on_open(300.0, exit_fees=FEE)
    rm.on_close(300.0, 2000.0, date(2024, 3, 5), exit_fees=FEE)  # one still open
    assert rm.s.peak_equity == 1500.0
    rm.on_close(300.0, 300.0, date(2024, 3, 5), exit_fees=FEE)  # now flat
    assert rm.s.peak_equity == pytest.approx(3200.0)


def test_backtest_never_falls_more_than_half_below_its_high():
    """T1Growth bets 50% of the account and fell 77% from its high before the
    rising floor. With it, no trade can take equity below max($950, half the
    high)."""
    from bot.backtest import run_backtest
    from bot.data import load_daily, load_intraday, load_vol_index
    from bot.strategies.t1_growth import T1Growth

    bars = load_intraday("QQQ", "1h")
    for iv, slip in ((1.0, 0.03), (0.7, 0.01)):
        cfg = BotConfig()
        cfg.execution.iv_multiplier, cfg.execution.slippage = iv, slip
        r = run_backtest(bars, load_daily("QQQ"), load_vol_index("VXN"), T1Growth(), cfg, "2024-01-04", "2026-12-01")
        t = r.trades.sort_values("exit_time")
        curve = 1500.0 + t["pnl"].cumsum()
        high = curve.cummax().clip(lower=1500.0)
        assert (curve >= (0.5 * high).clip(lower=950.0) - 1e-6).all()
        assert r.metrics["max_drawdown_trades_pct"] >= -50.0 - 1e-6
        assert curve.max() > 3800.0  # the floor did rise above $950 in these runs


def test_live_remembers_the_high_across_restarts(tmp_path):
    from test_live import FakeClock, FakeSchwab, et, make_bot

    from bot.live import load_peak

    clock = FakeClock(et(10, 0, 30))
    bot = make_bot(tmp_path, FakeSchwab(clock, equity=4000.0, cash_trading=4000.0, cash_withdraw=4000.0), clock)
    assert bot.startup()
    assert load_peak(tmp_path / "logs" / "equity_peak.json") == 4000.0
    assert bot.risk.current_floor() == pytest.approx(2000.0)
    # Next day the account is down to $3,000: the remembered $4,000 high keeps the floor at $2,000.
    bot2 = make_bot(tmp_path, FakeSchwab(clock, equity=3000.0, cash_trading=3000.0, cash_withdraw=3000.0), clock)
    assert bot2.startup()
    assert bot2.risk.current_floor() == pytest.approx(2000.0)
    assert bot2.risk.floor_room() == pytest.approx(1000.0)
    # The owner can reset the high explicitly.
    bot3 = make_bot(tmp_path, FakeSchwab(clock, equity=3000.0, cash_trading=3000.0, cash_withdraw=3000.0), clock,
                    equity_peak=3000.0)
    assert bot3.startup()
    assert bot3.risk.current_floor() == pytest.approx(1500.0)


def test_describe_limits_shows_the_rising_floor():
    from bot.broker_schwab import AccountSnapshot
    from bot.live import describe_limits

    snap = AccountSnapshot("CASH", 3000.0, 3000.0, 3000.0, 3000.0, 0.0, 3000.0, None, 0, False, False, [], "678")
    text = "\n".join(describe_limits(BotConfig(), snap, "cash", peak=4000.0))
    assert "Equity floor $2,000.00" in text and "50% of the $4,000.00 high" in text
    assert "at most $1,000.00" in text
