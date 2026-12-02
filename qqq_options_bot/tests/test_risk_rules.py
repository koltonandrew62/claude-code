"""Risk rules added in the risk-management review: config validation, the
loss-streak brake, the dollar daily loss stop, explain(), and the
duplicate-close guard."""
from __future__ import annotations

import math
from dataclasses import replace

import sys
from datetime import date, datetime, time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.config import BotConfig, ExecutionConfig, RiskConfig  # noqa: E402
from bot.risk import RiskManager  # noqa: E402
from bot.sizing import size_order  # noqa: E402

D = date(2024, 3, 5)
NOW = datetime(2024, 3, 5, 11, 0)


# ------------------------------------------------------------ validation
def test_defaults_are_valid():
    assert RiskConfig().problems() == []
    assert BotConfig().problems() == []
    BotConfig().validate()


@pytest.mark.parametrize("kw, words", [
    (dict(floor_peak_fraction=1.5), "floor_peak_fraction"),
    (dict(floor_peak_fraction=-0.1), "floor_peak_fraction"),
    (dict(max_capital_pct=0.8), "max_capital_pct"),
    (dict(risk_fraction=0.0), "risk_fraction"),
    (dict(last_entry_time=time(15, 45)), "last_entry_time"),
    (dict(first_entry_time=time(15, 30)), "first_entry_time"),
    (dict(flatten_time=time(16, 30), last_entry_time=time(15, 0)), "flatten_time"),
    (dict(max_open_positions=3), "max_open_positions"),
    (dict(max_open_positions=0), "max_open_positions"),
    (dict(max_trades_per_day=0), "max_trades_per_day"),
    (dict(daily_max_loss_pct=0.9), "daily_max_loss_pct"),
    (dict(daily_loss_room_share=0.0), "daily_loss_room_share"),
    (dict(equity_floor=-1.0), "equity_floor"),
    (dict(starting_equity=0.0), "starting_equity"),
    (dict(sizing_mode="kelly"), "sizing_mode"),
    (dict(account_type="cash "), "account_type"),
    (dict(loss_streak_halve=3, loss_streak_stop=2), "loss_streak_stop"),
    (dict(loss_streak_size_mult=0.0), "loss_streak_size_mult"),
    (dict(fraction_min_premium=2.0, fraction_max_premium=1.0), "fraction_min_premium"),
    (dict(risk_fraction=float("nan")), "risk_fraction"),
])
def test_bad_settings_are_rejected_in_plain_english(kw, words):
    rc = RiskConfig(**kw)
    with pytest.raises(ValueError, match=words):
        rc.validate()
    with pytest.raises(ValueError, match="invalid risk settings"):
        RiskManager(rc)


def test_negative_fees_rejected_by_botconfig():
    c = BotConfig(execution=ExecutionConfig(commission_per_contract=-0.65))
    with pytest.raises(ValueError, match="commission_per_contract"):
        c.validate()
    with pytest.raises(ValueError, match="dte must be 0"):
        BotConfig(dte=1).validate()


def test_rules_can_be_switched_off():
    rc = RiskConfig(daily_max_loss_pct=None, daily_loss_room_share=None, loss_streak_halve=None,
                    loss_streak_stop=None, equity_floor=None, floor_peak_fraction=None)
    rm = RiskManager(rc)
    assert rm.daily_loss_limit() is None and rm.streak_budget() is None
    assert any("OFF" in line for line in rm.explain())


# ------------------------------------------------------ loss-streak brake
def _lose(rm, cost=100.0, proceeds=60.0):
    rm.on_open(cost)
    rm.on_close(cost, proceeds, D)


def test_streak_halves_bets_after_three_losses_until_a_win():
    rc = RiskConfig(account_type="none", sizing_mode="fraction", risk_fraction=0.5, max_capital_pct=0.5,
                    daily_max_loss_pct=None, daily_loss_room_share=None, equity_floor=None,
                    fraction_max_premium=20.0, bet_ramp_min=None)
    rm = RiskManager(rc, 10_000.0)
    rm.start_day(D)
    for _ in range(2):
        _lose(rm, 10.0, 9.0)
    assert not rm.streak_braked() and rm.size_mult() == 1.0
    _lose(rm, 10.0, 9.0)
    assert rm.s.loss_streak == 3 and rm.streak_braked() and rm.size_mult() == 0.5
    budget = rm.streak_budget()
    assert budget == pytest.approx(0.5 * 0.5 * rm.s.equity)
    full = size_order(2.0, rm.s.equity, 0.0, (), rc, ExecutionConfig(), None, None)
    half = size_order(2.0, rm.s.equity, 0.0, (), rc, ExecutionConfig(), rm.buying_power(), None,
                      size_mult=rm.size_mult())
    assert half.cost <= budget + 1e-9 and half.contracts <= full.contracts // 2 + 1
    # a break-even trade leaves the streak alone, a win resets it
    rm.on_open(10.0)
    rm.on_close(10.0, 10.0, D)
    assert rm.s.loss_streak == 3
    rm.on_open(10.0)
    rm.on_close(10.0, 12.0, D)
    assert rm.s.loss_streak == 0 and not rm.streak_braked() and rm.size_mult() == 1.0


def test_brake_never_raises_cash_buying_power():
    rm = RiskManager(RiskConfig(account_type="cash", daily_max_loss_pct=None, daily_loss_room_share=None), 1500.0)
    rm.start_day(D)
    for _ in range(3):
        _lose(rm, 10.0, 9.0)
    assert rm.buying_power() == pytest.approx(rm.s.settled_cash)
    assert size_order(2.0, 1500.0, 0.0, (), rm.cfg, ExecutionConfig(), 0.0, None, size_mult=2.0).contracts == 0


def test_brake_halves_the_binding_limit():
    """When the strategy's own size (or settled cash) binds, the brake still
    halves the order, not just a looser per-trade cap."""
    rc = RiskConfig(account_type="cash", sizing_mode="fraction", risk_fraction=0.5, max_capital_pct=0.5,
                    daily_max_loss_pct=None, daily_loss_room_share=None, equity_floor=None,
                    fraction_max_premium=20.0)
    small = replace(rc, risk_fraction=0.10)  # a signal's size_frac of 10%
    full = size_order(1.0, 10_000.0, 0.0, (), small, ExecutionConfig(), None, None)
    half = size_order(1.0, 10_000.0, 0.0, (), small, ExecutionConfig(), None, None, size_mult=0.5)
    assert full.contracts == 9 and half.contracts == 4
    # settled cash binding: $600 of cash -> at most $300 while braked
    cash = size_order(1.0, 10_000.0, 0.0, (), rc, ExecutionConfig(), 600.0, None, size_mult=0.5)
    assert cash.cost <= 300.0 + 1e-9 and cash.contracts == 2


def test_streak_of_five_stops_entries_for_the_day_only():
    rc = RiskConfig(account_type="none", daily_max_loss_pct=None, daily_loss_room_share=None)
    rm = RiskManager(rc, 1500.0)
    rm.start_day(D)
    for i in range(4):
        _lose(rm, 10.0, 9.0)
        assert rm.can_open(NOW)[0], i
    _lose(rm, 10.0, 9.0)
    ok, why = rm.can_open(NOW)
    assert not ok and "5 losing trades in a row" in why
    rm.start_day(date(2024, 3, 6))  # next day: allowed again, still braked
    assert rm.can_open(datetime(2024, 3, 6, 10, 0))[0] and rm.streak_braked()
    _lose(rm, 10.0, 9.0)  # one more loss while the streak lasts -> stop again
    assert not rm.can_open(datetime(2024, 3, 6, 10, 5))[0]


# ------------------------------------------------- dollar daily loss stop
def test_daily_loss_limit_is_the_smaller_of_pct_and_floor_room_share():
    rc = RiskConfig(account_type="none", loss_streak_stop=None)
    rm = RiskManager(rc, 1500.0)
    rm.start_day(D)
    # 10% of 1500 = 150; half of (1500 - 950) = 275 -> 150
    assert rm.daily_loss_limit() == pytest.approx(150.0)
    near = RiskManager(rc, 1150.0)
    near.start_day(D)
    # 10% of 1150 = 115; half of (1150 - 950) = 100 -> 100
    assert near.daily_loss_limit() == pytest.approx(100.0)
    near.on_open(100.0)
    near.on_close(100.0, 1.0, D)  # -99
    assert near.can_open(NOW)[0]
    near.on_open(10.0)
    near.on_close(10.0, 9.0, D)  # -100 total
    assert near.can_open(NOW) == (False, "daily loss limit hit")


def test_daily_loss_limit_uses_the_floor_at_the_day_start():
    rc = RiskConfig(account_type="none", loss_streak_stop=None, daily_max_loss_pct=0.60)
    rm = RiskManager(rc, 4000.0)  # floor = 75% of 4000 = 3000
    rm.start_day(D)
    assert rm.daily_loss_limit() == pytest.approx(0.5 * (4000.0 - 3000.0))


# ---------------------------------------------------------- explain()
def test_explain_states_every_active_limit():
    rm = RiskManager(RiskConfig(), 1500.0)
    rm.start_day(D)
    text = "\n".join(rm.explain())
    for words in ("Equity floor $1,125.00", "75% of the high", "may lose at most $375.00", "Capital cap", "20%",
                  "Entries today: 0/50", "Daily loss stop", "$150.00", "Loss-streak brake",
                  "settled cash $1,500.00", "15:45"):
        assert words in text, words


# ------------------------------------------------------ duplicate close
def test_duplicate_close_cannot_inflate_floor_room():
    rm = RiskManager(RiskConfig(account_type="none"), 1500.0)
    rm.start_day(D)
    rm.on_open(300.0, exit_fees=0.68)
    rm.on_close(300.0, 300.0, D, exit_fees=0.68)
    room = rm.floor_room()
    rm.on_close(300.0, 300.0, D, exit_fees=0.68)  # a bug elsewhere closes twice
    assert rm.s.capital_in_use == 0.0 and rm.s.open_positions == 0
    assert rm.floor_room() <= room + 1e-9


# ------------------------------------- floor still holds with the new rules
def test_floor_holds_with_brake_and_dollar_stop_fuzz():
    import random
    rng = random.Random(7)
    exe = ExecutionConfig()
    fee = exe.commission_per_contract + exe.fees_per_contract
    for case in range(400):
        rc = RiskConfig(account_type=rng.choice(["cash", "none"]), sizing_mode="fraction",
                        risk_fraction=0.5, max_capital_pct=0.5, fraction_min_premium=0.05,
                        fraction_max_premium=20.0, daily_max_loss_pct=0.6)
        rm = RiskManager(rc, rng.uniform(960.0, 5000.0))
        for day in range(6):
            d = date(2024, 3, 4 + day)
            rm.start_day(d)
            for _ in range(rng.randint(1, 6)):
                if not rm.can_open(datetime(d.year, d.month, d.day, 11, 0))[0]:
                    break
                prem = rng.uniform(0.05, 12.0)
                dz = size_order(prem, rm.s.equity, rm.s.capital_in_use, (), rc, exe,
                                rm.buying_power(), rm.floor_room())
                if dz.contracts < 1:
                    continue
                floor = rm.current_floor()
                rm.on_open(dz.cost, dz.contracts * fee)
                exit_px = rng.choice([0.0, dz.premium * rng.uniform(0, 3)])
                rm.on_close(dz.cost, exit_px * 100 * dz.contracts - dz.contracts * fee, d, dz.contracts * fee)
                assert rm.s.equity >= floor - 1e-6, case


def test_brake_never_freezes_a_small_account():
    """If half the bet cannot buy one contract, the brake still allows one
    (within the full bet, cash and the floor) so a win can end the streak."""
    rc = RiskConfig(account_type="cash", sizing_mode="fraction", risk_fraction=0.5, max_capital_pct=0.5,
                    daily_max_loss_pct=None, daily_loss_room_share=None, fraction_max_premium=20.0,
                    bet_ramp_min=None)
    d = size_order(5.00, 1500.0, 0.0, (), rc, ExecutionConfig(), 1500.0, 550.0, size_mult=0.5)
    assert d.contracts == 1 and d.cost <= 750.0
    # but never beyond the full bet or the floor room
    assert size_order(8.00, 1500.0, 0.0, (), rc, ExecutionConfig(), 1500.0, 550.0, size_mult=0.5).contracts == 0
    # tiers mode: 4 contracts -> 2, 1 contract stays 1
    t = RiskConfig(account_type="cash", daily_max_loss_pct=None, daily_loss_room_share=None, equity_floor=None,
                   max_capital_pct=0.5)
    from bot.config import DEFAULT_TIERS
    assert size_order(0.60, 1500.0, 0.0, DEFAULT_TIERS, t, ExecutionConfig(), 1500.0, None, size_mult=0.5).contracts == 2
    assert size_order(3.00, 1500.0, 0.0, DEFAULT_TIERS, t, ExecutionConfig(), 1500.0, None, size_mult=0.5).contracts == 1


# ------------------------------------------- owner's bet ramp and 25% floor
def test_bet_ramp_goes_from_15_to_25_percent_as_the_account_grows():
    rc = RiskConfig()
    assert rc.bet_ramp(500.0) == pytest.approx(0.15)
    assert rc.bet_ramp(1500.0) == pytest.approx(0.15)
    assert rc.bet_ramp(3000.0) == pytest.approx(0.15 + 0.10 * math.log(2) / math.log(10_000 / 1500))
    assert 0.18 < rc.bet_ramp(3000.0) < 0.19 and 0.22 < rc.bet_ramp(6000.0) < 0.23
    assert rc.bet_ramp(10_000.0) == pytest.approx(0.25)
    assert rc.bet_ramp(5_000_000.0) == pytest.approx(0.25)
    eqs = [1500.0 * 1.1 ** i for i in range(30)]
    vals = [rc.bet_ramp(e) for e in eqs]
    assert all(b >= a - 1e-12 for a, b in zip(vals, vals[1:]))  # never shrinks as equity grows
    assert RiskConfig(bet_ramp_min=None).bet_ramp(1500.0) is None


def test_bet_ramp_caps_fraction_orders():
    rc = RiskConfig(account_type="cash", sizing_mode="fraction", risk_fraction=0.5, max_capital_pct=0.5,
                    fraction_max_premium=20.0, daily_max_loss_pct=None, daily_loss_room_share=None,
                    equity_floor=None)
    d = size_order(1.00, 1500.0, 0.0, (), rc, ExecutionConfig(), 1500.0, None)
    assert d.cost <= 0.15 * 1500.0 + 1e-9 and d.contracts == 2  # $225 budget
    d = size_order(1.00, 20_000.0, 0.0, (), rc, ExecutionConfig(), 20_000.0, None)
    assert d.cost <= 0.25 * 20_000.0 + 1e-9 and d.contracts == 49  # $5,000 budget
    # the ramp never raises a smaller strategy bet
    small = replace(rc, risk_fraction=0.05)
    assert size_order(1.00, 20_000.0, 0.0, (), small, ExecutionConfig(), 20_000.0, None).cost <= 1000.0 + 1e-9
    rm = RiskManager(rc, 1500.0)
    assert rm.bet_fraction() == pytest.approx(0.15)
    assert any("Bet ramp: 15%" in ln for ln in rm.explain())


@pytest.mark.parametrize("kw", [dict(bet_ramp_min=0.0), dict(bet_ramp_min=0.3, bet_ramp_max=0.2),
                                dict(bet_ramp_max=0.6), dict(bet_ramp_from=10_000.0, bet_ramp_to=1500.0)])
def test_bad_bet_ramp_is_rejected(kw):
    with pytest.raises(ValueError, match="bet ramp"):
        RiskConfig(**kw).validate()


def test_default_max_drawdown_is_25_percent():
    rc = RiskConfig()
    assert rc.equity_floor == 950.0 and rc.floor_peak_fraction == 0.75
    rm = RiskManager(rc, 1500.0)
    assert rm.current_floor() == pytest.approx(1125.0) and rm.floor_room() == pytest.approx(375.0)
