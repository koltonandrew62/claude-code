"""bot/spreads.py: the 0DTE multi-leg (credit spread / iron condor / iron fly)
backtester.

Covers: one iron condor priced by hand (independent Black-Scholes, both
friction modes), fees (entry, exit, worthless longs left to expire, the
buy-to-close waiver), strike selection by delta, max loss and sizing against
the $950 / 75%-of-high floors, exits (15:30 flatten, 2x-credit stop at the
close filled at the next open, breakeven per-side stop, pessimistic intrabar
stop, half days, the late entries), the deep-ITM cap, the half-day calendar
against the data, and no look-ahead (runs on data cut right after a decision
bar, and with every later bar replaced by junk, leave earlier trades and the
cut day's entry unchanged).

    python -m pytest -q tests/test_spreads.py -p no:cacheprovider
"""
from __future__ import annotations

import math
import sys
from datetime import date, time, timedelta
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import OptionPricer  # noqa: E402
from bot.config import ExecutionConfig, RiskConfig  # noqa: E402
from bot.spreads import (  # noqa: E402
    EARLY_CLOSE_DATES,
    STRATEGIES,
    FillModel,
    Leg,
    account_budget,
    build_legs,
    contracts_for,
    load_features,
    max_loss_per_contract,
    per_contract_stats,
    run_spreads,
    simulate_account,
    split_trades,
    strike_for_delta,
)

ET = "America/New_York"
FEE = 0.65 + 0.03
CONDOR = [Leg(False, 496.0, +1), Leg(False, 497.0, -1), Leg(True, 503.0, -1), Leg(True, 504.0, +1)]


# ------------------------------------------------- independent Black-Scholes
def _N(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def _bs(S, K, minutes, sigma, call, r=0.04):
    T = minutes / (390 * 252)
    d1 = (math.log(S / K) + (r + sigma * sigma / 2) * T) / (sigma * math.sqrt(T))
    d2 = d1 - sigma * math.sqrt(T)
    return S * _N(d1) - K * math.exp(-r * T) * _N(d2) if call else K * math.exp(-r * T) * _N(-d2) - S * _N(-d1)


def _delta(S, K, minutes, sigma, call, r=0.04):
    T = minutes / (390 * 252)
    d1 = (math.log(S / K) + (r + sigma * sigma / 2) * T) / (sigma * math.sqrt(T))
    return _N(d1) if call else _N(d1) - 1


def _exe(iv=1.0, slip=0.01):
    e = ExecutionConfig()
    e.iv_multiplier, e.slippage = iv, slip
    return e


# ============================================================ pricing by hand
def test_iron_condor_priced_by_hand_legs_mode():
    """S=500, VXN 20%, 330 minutes left (the 10:30 open), +496P -497P -503C +504C.
    Mids (independent BS): 496P 0.818059, 497P 1.088565, 503C 1.141299, 504C 0.865537.
    Half spread = max(0.02, 3% of mid)/2, slippage 0.01:
      sell 497P at bid 1.06, sell 503C at 1.11, buy 496P at ask 0.84, buy 504C at 0.89
      credit = 1.06 + 1.11 - 0.84 - 0.89 = 0.44."""
    fm = FillModel(_exe(), "legs")
    mids = {(l.strike, l.is_call): _bs(500, l.strike, 330, 0.20, l.is_call) for l in CONDOR}
    assert mids[(496.0, False)] == pytest.approx(0.818059, abs=1e-6)
    assert mids[(503.0, True)] == pytest.approx(1.141299, abs=1e-6)
    for l in CONDOR:
        assert fm.mid(l, 500, 330, 0.20) == pytest.approx(mids[(l.strike, l.is_call)], abs=1e-9)
    f = fm.open(CONDOR, 500.0, 330, 0.20)
    assert f.price == pytest.approx(0.44)
    assert f.fees == pytest.approx(4 * FEE) and f.legs_traded == 4
    assert fm.mark(CONDOR, 500.0, 330, 0.20) == pytest.approx(0.546268, abs=1e-6)


def test_iron_condor_priced_by_hand_complex_mode():
    """Each leg at mid -/+ half the model spread, ONE slippage for the order:
    1.072237 + 1.124179 - 0.830330 - 0.878520 - 0.01 = 0.477566 -> 0.48."""
    f = FillModel(_exe(), "complex").open(CONDOR, 500.0, 330, 0.20)
    assert f.price == pytest.approx(0.48)
    # one slippage per order, not per leg: +0.04 slippage moves the net by 0.04
    f5 = FillModel(_exe(slip=0.05), "complex").open(CONDOR, 500.0, 330, 0.20)
    assert f5.price == pytest.approx(0.44)
    f5_legs = FillModel(_exe(slip=0.05), "legs").open(CONDOR, 500.0, 330, 0.20)
    assert f5_legs.price == pytest.approx(0.44 - 4 * 0.04)


def test_close_at_exit_by_hand_and_fees():
    """30 minutes left, S still 500: shorts asks 0.05 + 0.05 = 0.10 (legs); longs
    bid $0 -> left to expire, no fee. Exit fees = 2 x 0.68. P&L per contract =
    (0.44 - 0.10) x 100 - 4 x 0.68 - 2 x 0.68 = 29.92."""
    fm = FillModel(_exe(), "legs")
    c = fm.close(CONDOR, 500.0, 30, 0.20)
    assert c.price == pytest.approx(0.10)
    assert c.fees == pytest.approx(2 * FEE)
    assert c.legs_traded == 2 and len(c.expired) == 2 and all(not l.short for l in c.expired)
    assert (0.44 - c.price) * 100 - 4 * FEE - c.fees == pytest.approx(29.92)
    # complex: 0.039909 + 0.041392 + one slippage 0.01 = 0.0913 -> 0.09
    cc = FillModel(_exe(), "complex").close(CONDOR, 500.0, 30, 0.20)
    assert cc.price == pytest.approx(0.09) and cc.fees == pytest.approx(2 * FEE) and len(cc.expired) == 2
    # buy-to-close waiver: both shorts cost <= $0.05 -> only the $0.03 regulatory fee each
    w = FillModel(_exe(), "legs", waive_btc=True).close(CONDOR, 500.0, 30, 0.20)
    assert w.fees == pytest.approx(2 * 0.03) and w.price == pytest.approx(0.10)
    # with time left the longs have a bid: all four legs trade and pay fees
    early = fm.close(CONDOR, 500.0, 330, 0.20)
    assert early.legs_traded == 4 and early.fees == pytest.approx(4 * FEE) and not early.expired
    assert early.price == pytest.approx(1.11 + 1.17 - 0.80 - 0.84)
    # waiver does not apply to shorts priced above $0.05
    assert FillModel(_exe(), "legs", waive_btc=True).close(CONDOR, 500.0, 330, 0.20).fees == pytest.approx(4 * FEE)


def test_deep_itm_cap():
    """A $1 call vertical 30 points in the money: per-leg 3% spreads make it cost
    well over $1 to buy back; itm_cap holds it at width (+ order friction)."""
    v = [Leg(True, 470.0, -1), Leg(True, 471.0, +1)]
    raw = FillModel(_exe(), "legs").close(v, 500.0, 30, 0.20)
    assert raw.price > 1.80
    assert FillModel(_exe(), "legs", itm_cap=True).close(v, 500.0, 30, 0.20).price == pytest.approx(1.04)
    assert FillModel(_exe(), "complex", itm_cap=True).close(v, 500.0, 30, 0.20).price == pytest.approx(1.01)
    # out of the money it changes nothing
    assert (FillModel(_exe(), "legs", itm_cap=True).close(CONDOR, 500.0, 30, 0.20).price
            == FillModel(_exe(), "legs").close(CONDOR, 500.0, 30, 0.20).price)


def test_variance_clock():
    from bot.spreads import effective_minutes, variance_clock
    assert effective_minutes(13 * 60 + 30, 960, None) == 150
    flat = variance_clock({k: 1.0 for k in TIMES})
    assert effective_minutes(13 * 60 + 30, 960, flat) == pytest.approx(150)
    assert effective_minutes(9 * 60 + 30, 960, flat) == pytest.approx(390)
    # U-shape: the whole day still counts 390 minutes; a quiet afternoon counts less
    w = {"09:30": 2.8, "10:30": 1.3, "11:30": 0.99, "12:30": 1.17, "13:30": 0.87, "14:30": 0.66, "15:30": 1.25}
    u = variance_clock(w)
    scale = 390 / (60 * (2.8 + 1.3 + 0.99 + 1.17 + 0.87 + 0.66) + 30 * 1.25)
    assert effective_minutes(570, 960, u) == pytest.approx(390)
    assert effective_minutes(810, 960, u) == pytest.approx((60 * 0.87 + 60 * 0.66 + 30 * 1.25) * scale)
    assert effective_minutes(930, 960, u) == pytest.approx(30 * 1.25 * scale)
    assert effective_minutes(870, 900, u) == pytest.approx(30 * 0.66 * scale)  # mid-bar
    f = _bars("2024-03-05", _flat())
    a = run_spreads(f, STRATEGIES["iron_fly_late"], _exe(), "complex").iloc[0]
    b = run_spreads(f, STRATEGIES["iron_fly_late"], _exe(), "complex", clock=w).iloc[0]
    fm = FillModel(_exe(), "complex")
    legs = build_legs("fly", 500.0, 150, 0.20, fm.pricer, None, 3.0)
    m_in, m_out = effective_minutes(810, 960, u), effective_minutes(930, 960, u)
    assert b.credit == pytest.approx(fm.open(legs, 500.0, m_in, 0.20).price) and b.credit < a.credit
    assert b.close_cost == pytest.approx(fm.close(legs, 500.0, m_out, 0.20).price)


# ============================================================ strikes
@pytest.mark.parametrize("S,minutes,iv,target", [(500.0, 330, 0.14, 0.16), (457.6, 330, 0.116, 0.16),
                                                 (612.3, 90, 0.13, 0.10), (430.0, 330, 0.28, 0.10)])
def test_strike_for_delta_is_closest(S, minutes, iv, target):
    p = OptionPricer(_exe())
    for call in (True, False):
        K = strike_for_delta(p, S, minutes, iv, call, target)
        assert K == int(K)
        err = abs(abs(_delta(S, K, minutes, iv, call)) - target)
        for k2 in range(int(S) - 40, int(S) + 41):
            assert err <= abs(abs(_delta(S, k2, minutes, iv, call)) - target) + 1e-9
        assert (K > S) if call else (K < S)


def test_build_legs_shapes():
    p = OptionPricer(_exe())
    fly = build_legs("fly", 500.4, 330, 0.2, p, None, 3.0)
    assert sorted((l.strike, l.is_call, l.qty) for l in fly) == [
        (497.0, False, 1), (500.0, False, -1), (500.0, True, -1), (503.0, True, 1)]
    ic = build_legs("condor", 500.0, 330, 0.2, p, 0.16, 1.0)
    sc = [l for l in ic if l.is_call and l.short][0].strike
    sp = [l for l in ic if not l.is_call and l.short][0].strike
    assert [l for l in ic if l.is_call and not l.short][0].strike == sc + 1
    assert [l for l in ic if not l.is_call and not l.short][0].strike == sp - 1
    assert len(build_legs("put_spread", 500.0, 330, 0.2, p, 0.16, 1.0)) == 2


def test_strategies_fixed_as_specified():
    s = STRATEGIES
    assert set(s) == {"ic_16d", "ic_10d", "ic_16d_stop2x", "breakeven_ic", "iron_fly", "iron_fly_late",
                      "put_spread_16d", "call_spread_16d", "trend_spread", "ic_late"}
    assert (s["ic_16d"].short_delta, s["ic_16d"].wing, s["ic_16d"].entry_time, s["ic_16d"].stop) == (0.16, 1.0, time(10, 30), None)
    assert (s["ic_10d"].short_delta, s["ic_late"].short_delta, s["ic_late"].entry_time) == (0.10, 0.10, time(14, 30))
    assert (s["ic_16d_stop2x"].stop, s["ic_16d_stop2x"].stop_mult) == ("total", 2.0)
    assert s["breakeven_ic"].stop == "side_breakeven"
    assert (s["iron_fly"].wing, s["iron_fly"].stop, s["iron_fly_late"].entry_time) == (3.0, None, time(13, 30))
    assert all(v.wing == 1.0 for k, v in s.items() if not k.startswith("iron_fly"))


# ============================================================ sizing
def test_max_loss_formula():
    assert max_loss_per_contract(1.0, 0.44, 4) == pytest.approx(56 + 8 * FEE)  # 61.44
    assert max_loss_per_contract(1.0, 0.19, 4) == pytest.approx(86.44)
    assert max_loss_per_contract(3.0, 2.0, 4) == pytest.approx(105.44)
    assert max_loss_per_contract(1.0, 0.10, 2) == pytest.approx(90 + 4 * FEE)


def test_budget_owner_and_floor950():
    r = RiskConfig()
    b, fl = account_budget("owner", 1450.0, 1450.0, r)  # floor max(950, 1087.5); 15% of 1450 = 217.5
    assert fl == pytest.approx(1087.5) and b == pytest.approx(217.5)
    assert contracts_for(b, 86.44, 4) == 2
    b, fl = account_budget("owner", 1160.0, 1450.0, r)  # room 72.5 < one contract
    assert b == pytest.approx(72.5) and contracts_for(b, 86.44, 4) == 0
    b, fl = account_budget("owner", 1000.0, 1100.0, r)  # floor $950 binds: room 50
    assert fl == 950.0 and b == pytest.approx(50.0)
    b, fl = account_budget("floor950", 1450.0, 5000.0, r)  # min(725, 500)
    assert fl == 950.0 and b == pytest.approx(500.0) and contracts_for(b, 86.44, 4) == 5
    b, _ = account_budget("floor950", 4000.0, 4000.0, r)  # 50% binds
    assert b == pytest.approx(2000.0)
    b, fl = account_budget("owner", 10_000.0, 10_000.0, r)  # 25% ramp, floor 7,500
    assert fl == 7500.0 and b == pytest.approx(2500.0)
    assert contracts_for(1e9, 50.0, 4) == ExecutionConfig().max_contracts_per_order
    assert contracts_for(-5.0, 50.0, 4) == 0


def _synthetic_trades(pnls, ml=86.44, start=date(2024, 1, 2)):
    rows = []
    for i, p in enumerate(pnls):
        d = start + timedelta(days=i)
        rows.append({"date": d, "entry_time": pd.Timestamp(f"{d} 10:30", tz=ET), "pnl": p, "max_loss": ml,
                     "n_legs": 4, "legs_in": 4, "legs_out": 2})
    return pd.DataFrame(rows)


def test_account_owner_stops_at_the_floor_by_hand():
    """$1,450: 2 contracts lose 2 x 86.44 -> 1,277.12; budget min(191.57, 189.62)
    -> 2 more contracts -> 1,104.24; room 16.74 < 86.44: no more trades."""
    tr = _synthetic_trades([-86.44] * 6)
    a = simulate_account(tr, "owner", 1450.0)
    assert a["trades"] == 2 and a["skipped_too_small"] == 4
    assert a["end"] == pytest.approx(1104.24) and a["high"] == 1450.0
    assert a["max_dd_pct"] == pytest.approx(round((1104.24 / 1450 - 1) * 100, 1))
    assert a["last_trade"] == "2024-01-03" and a["floor_breaches"] == 0
    f = simulate_account(tr, "floor950", 1450.0)  # 5 contracts -> 1,017.80, then room 67.8
    assert f["trades"] == 1 and f["end"] == pytest.approx(1017.8) and f["floor_breaches"] == 0
    p = simulate_account(tr, "per_contract", 1450.0)
    assert p["trades"] == 6 and p["end"] == pytest.approx(1450 - 6 * 86.44)


def test_account_high_raises_the_owner_floor_and_fresh_start():
    tr = _synthetic_trades([+50.0] * 4 + [-86.44] * 4)
    a = simulate_account(tr, "owner", 1450.0)
    # wins: 2 contracts at 1,450 / 1,550 / 1,650 (ramp 15.0-15.5%), then 3 at 1,750
    # (ramp 15.81% x 1,750 = 276.7 >= 3 x 86.44) -> high 1,900, floor 1,425
    assert [x for x in (1450 * 0.15, 1750 * RiskConfig().bet_ramp(1750))] == pytest.approx([217.5, 276.7], abs=0.1)
    assert a["high"] == pytest.approx(1900.0)
    assert a["end"] >= 0.75 * 1900.0 and a["floor_breaches"] == 0
    fresh = simulate_account(tr, "owner", 1450.0, start="2024-01-06")
    assert fresh["first_trade"] == "2024-01-06" and fresh["high"] == 1450.0


@pytest.mark.parametrize("seed", range(5))
def test_account_never_breaches_floor_when_losses_are_capped(seed):
    rng = np.random.default_rng(seed)
    ml = rng.uniform(40, 150, 300)
    pnl = np.where(rng.random(300) < 0.3, -ml, rng.uniform(0, 30, 300))
    tr = _synthetic_trades(list(pnl))
    tr["max_loss"] = ml
    for mode in ("owner", "floor950"):
        a = simulate_account(tr, mode, 1450.0)
        assert a["floor_breaches"] == 0 and a["low"] >= 950.0 - 1e-6


# ============================================================ synthetic exits
TIMES = ["09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "15:30"]


def _bars(day, ohlc, vxn=0.20, times=TIMES):
    idx = pd.DatetimeIndex([pd.Timestamp(f"{day} {t}", tz=ET) for t in times[:len(ohlc)]])
    df = pd.DataFrame(ohlc, columns=["open", "high", "low", "close"], index=idx, dtype=float)
    df["vix_prev"] = vxn
    return df


def _flat(n=7, S=500.0):
    return [(S, S + 0.2, S - 0.2, S)] * n


def test_flat_day_held_to_the_1530_open():
    f = _bars("2024-03-05", _flat())
    tr = run_spreads(f, STRATEGIES["ic_16d"], _exe(), "legs")
    assert len(tr) == 1
    t = tr.iloc[0]
    assert t.decision_time == pd.Timestamp("2024-03-05 09:30", tz=ET)
    assert t.entry_time == pd.Timestamp("2024-03-05 10:30", tz=ET)
    assert t.exit_time == pd.Timestamp("2024-03-05 15:30", tz=ET) and t.reason == "flatten"
    fm = FillModel(_exe(), "legs")
    legs = build_legs("condor", 500.0, 330, 0.20, fm.pricer, 0.16, 1.0)
    o, c = fm.open(legs, 500.0, 330, 0.20), fm.close(legs, 500.0, 30, 0.20)
    assert t.credit == pytest.approx(o.price) and t.close_cost == pytest.approx(c.price)
    assert t.pnl == pytest.approx((o.price - c.price) * 100 - o.fees - c.fees)
    assert t.max_loss == pytest.approx(max_loss_per_contract(1.0, o.price, 4))


def _rally(spike_only=False):
    """11:30 bar rallies to 506; spike_only = it closes back at 500."""
    b = _flat(2)
    b.append((500.0, 506.0, 499.9, 500.0 if spike_only else 506.0))
    S = 500.0 if spike_only else 506.0
    b += [(S, S + 0.2, S - 0.2, S)] * 4
    return b


def test_stop2x_checked_at_close_filled_next_open():
    f = _bars("2024-03-05", _rally())
    tr = run_spreads(f, STRATEGIES["ic_16d_stop2x"], _exe(), "legs")
    t = tr.iloc[0]
    assert t.reason == "stop" and t.exit_time == pd.Timestamp("2024-03-05 12:30", tz=ET)
    fm = FillModel(_exe(), "legs")
    legs = build_legs("condor", 500.0, 330, 0.20, fm.pricer, 0.16, 1.0)
    assert t.close_cost == pytest.approx(fm.close(legs, 506.0, 210, 0.20).price)
    # the same day without the stop rides to the 15:30 open
    t2 = run_spreads(f, STRATEGIES["ic_16d"], _exe(), "legs").iloc[0]
    assert t2.reason == "flatten" and t2.exit_time.time() == time(15, 30)
    assert t2.close_cost == pytest.approx(fm.close(legs, 506.0, 30, 0.20).price)


def test_breakeven_ic_closes_only_the_tested_side():
    f = _bars("2024-03-05", _rally())
    t = run_spreads(f, STRATEGIES["breakeven_ic"], _exe(), "legs").iloc[0]
    assert t.reason == "stop+flatten" and t.exit_time.time() == time(15, 30)
    fm = FillModel(_exe(), "legs")
    legs = build_legs("condor", 500.0, 330, 0.20, fm.pricer, 0.16, 1.0)
    calls = [l for l in legs if l.is_call]
    puts = [l for l in legs if not l.is_call]
    exp = fm.close(calls, 506.0, 210, 0.20).price + fm.close(puts, 506.0, 30, 0.20).price
    assert t.close_cost == pytest.approx(exp)


def test_intrabar_flag_catches_a_spike_the_close_hides():
    f = _bars("2024-03-05", _rally(spike_only=True))
    plain = run_spreads(f, STRATEGIES["ic_16d_stop2x"], _exe(), "legs").iloc[0]
    assert plain.reason == "flatten"
    t = run_spreads(f, STRATEGIES["ic_16d_stop2x"], _exe(), "legs", intrabar=True).iloc[0]
    assert t.reason == "stop_intrabar" and t.exit_time == pd.Timestamp("2024-03-05 11:30", tz=ET)
    fm = FillModel(_exe(), "legs")
    legs = build_legs("condor", 500.0, 330, 0.20, fm.pricer, 0.16, 1.0)
    assert t.close_cost == pytest.approx(fm.close(legs, 506.0, 240, 0.20).price)  # adverse high, mid-bar time
    assert t.pnl < plain.pnl and plain.worst_mtm < 0


def test_half_day_and_late_entries():
    # 2024-11-29 closes at 13:00: the 10:30 open has 150 minutes left; exit at the 11:30 open (last bar)
    f = _bars("2024-11-29", _flat(3))
    t = run_spreads(f, STRATEGIES["ic_16d"], _exe(), "legs").iloc[0]
    fm = FillModel(_exe(), "legs")
    legs = build_legs("condor", 500.0, 150, 0.20, fm.pricer, 0.16, 1.0)
    assert t.credit == pytest.approx(fm.open(legs, 500.0, 150, 0.20).price)
    assert t.exit_time.time() == time(11, 30)
    assert t.close_cost == pytest.approx(fm.close(legs, 500.0, 90, 0.20).price)
    assert len(run_spreads(f, STRATEGIES["ic_late"], _exe(), "legs")) == 0  # no 14:30 bar
    # a normal day with missing data is not a half day: 330 minutes at 10:30, no exit bar -> no entry
    g = _bars("2026-01-30", _flat(2))
    assert len(run_spreads(g, STRATEGIES["ic_16d"], _exe(), "legs")) == 0
    # ic_late: 14:30 open (90 min) -> 15:30 open (30 min); iron_fly_late: 13:30 open
    f7 = _bars("2024-03-05", _flat())
    t = run_spreads(f7, STRATEGIES["ic_late"], _exe(), "complex").iloc[0]
    assert (t.entry_time.time(), t.exit_time.time(), t.decision_time.time()) == (time(14, 30), time(15, 30), time(13, 30))
    legs = build_legs("condor", 500.0, 90, 0.20, fm.pricer, 0.10, 1.0)
    assert t.credit == pytest.approx(FillModel(_exe(), "complex").open(legs, 500.0, 90, 0.20).price)
    t = run_spreads(f7, STRATEGIES["iron_fly_late"], _exe(), "legs").iloc[0]
    assert t.entry_time.time() == time(13, 30) and t.legs == "+497P -500P -500C +503C"


def test_trend_spread_direction_and_skip_on_no_credit():
    up = [(500.0, 501.2, 499.9, 501.0)] + _flat(6, 501.0)
    down = [(500.0, 500.1, 498.9, 499.0)] + _flat(6, 499.0)
    tie = [(500.0, 500.5, 499.5, 500.0)] + _flat(6, 500.0)
    s = STRATEGIES["trend_spread"]
    assert run_spreads(_bars("2024-03-05", up), s, _exe()).iloc[0].structure == "put_spread"
    assert run_spreads(_bars("2024-03-05", down), s, _exe()).iloc[0].structure == "call_spread"
    assert run_spreads(_bars("2024-03-05", tie), s, _exe()).iloc[0].structure == "call_spread"
    # VXN 2%: the 10-delta condor at 14:30 pays nothing after friction -> no trade
    f = _bars("2024-03-05", _flat(), vxn=0.02)
    fm = FillModel(_exe(), "legs")
    legs = build_legs("condor", 500.0, 90, 0.02, fm.pricer, 0.10, 1.0)
    assert fm.open(legs, 500.0, 90, 0.02).price <= 0
    assert len(run_spreads(f, STRATEGIES["ic_late"], _exe(), "legs")) == 0


def test_two_days_one_trade_each_and_stats():
    f = pd.concat([_bars("2024-03-05", _flat()), _bars("2024-03-06", _rally())])
    tr = run_spreads(f, STRATEGIES["ic_16d"], _exe(), "complex")
    assert list(tr["date"]) == [date(2024, 3, 5), date(2024, 3, 6)]
    st = per_contract_stats(tr)
    assert st["trades"] == 2 and st["total_pnl"] == pytest.approx(round(tr["pnl"].sum(), 2))
    assert st["worst_trade"]["date"] == "2024-03-06"
    dev, hold = split_trades(tr, "2024-03-05")
    assert len(dev) == 1 and len(hold) == 1


# ============================================================ real data
@lru_cache(maxsize=1)
def _real():
    return load_features()


def test_early_close_calendar_matches_the_data():
    f = _real()
    last = pd.Series(f.index.time, index=f.index).groupby(f.index.date).max()
    short_days = {d for d, t in last.items() if t < time(15, 0)}
    data_gaps = {date(2026, 1, 30)}  # a normal session with only two bars in the file
    in_range = {d for d in EARLY_CLOSE_DATES if f.index[0].date() <= d <= f.index[-1].date()}
    assert short_days - data_gaps == in_range


CUT_DAYS = ("2024-08-05", "2025-04-09", "2026-06-15")


@lru_cache(maxsize=None)
def _full_run(name, intrabar, day):
    f = _real()
    lo = pd.Timestamp(day, tz=ET) - pd.Timedelta(days=60)
    hi = pd.Timestamp(day, tz=ET) + pd.Timedelta(days=10)
    f = f[(f.index >= lo) & (f.index < hi)]
    return f, run_spreads(f, STRATEGIES[name], _exe(0.7), "legs", intrabar=intrabar)


def _entry(row):
    return (row.entry_time, row.legs, row.credit, round(row.credit_mid, 9), row.entry_fees, row.structure)


@pytest.mark.parametrize("name,intrabar", [("trend_spread", False), ("ic_16d_stop2x", True), ("breakeven_ic", False)])
@pytest.mark.parametrize("day", CUT_DAYS)
def test_no_look_ahead_truncation(name, intrabar, day):
    f, full = _full_run(name, intrabar, day)
    d = pd.Timestamp(day).date()
    before = full[full["date"] < d].reset_index(drop=True)
    on_day = full[full["date"] == d]
    assert len(on_day) == 1 and len(before) > 10
    pos = np.flatnonzero(np.array(f.index.date) == d)
    t = pd.Series(f.index.time[pos])
    i1130 = pos[int(np.flatnonzero(t == time(11, 30))[0])]
    i0930 = pos[0]
    # (a) data ends at the 11:30 bar: earlier trades identical, the day's entry identical
    cut = run_spreads(f.iloc[:i1130 + 1], STRATEGIES[name], _exe(0.7), "legs", intrabar=intrabar)
    pd.testing.assert_frame_equal(cut[cut["date"] < d].reset_index(drop=True), before)
    assert _entry(cut[cut["date"] == d].iloc[0]) == _entry(on_day.iloc[0])
    # (b) data ends at the 09:30 bar: no entry (its fill bar is unknown), earlier trades identical
    cut0 = run_spreads(f.iloc[:i0930 + 1], STRATEGIES[name], _exe(0.7), "legs", intrabar=intrabar)
    pd.testing.assert_frame_equal(cut0.reset_index(drop=True), before)
    # (c) every price after the 10:30 open replaced by junk: same earlier trades, same entry
    g = f.copy()
    i1030 = i0930 + 1
    rng = np.random.default_rng(7)
    junk = rng.uniform(0.5, 1.5, (len(g) - i1030, 4)) * g["open"].iloc[i1030]
    cols = [g.columns.get_loc(c) for c in ("open", "high", "low", "close")]
    g.iloc[i1030:, cols] = junk
    g.iloc[i1030, g.columns.get_loc("open")] = f["open"].iloc[i1030]
    hi = g[["open", "high", "low", "close"]].max(axis=1)
    lo = g[["open", "high", "low", "close"]].min(axis=1)
    g["high"], g["low"] = hi, lo
    junk_run = run_spreads(g, STRATEGIES[name], _exe(0.7), "legs", intrabar=intrabar)
    pd.testing.assert_frame_equal(junk_run[junk_run["date"] < d].reset_index(drop=True), before)
    assert _entry(junk_run[junk_run["date"] == d].iloc[0]) == _entry(on_day.iloc[0])


def test_real_data_trades_reconcile():
    """Every real trade's P&L equals its own credit, close cost and fees; one
    trade a day; entries at the strategy's bar; exits by 15:30."""
    f = _real()
    f = f[(f.index >= pd.Timestamp("2025-03-01", tz=ET)) & (f.index < pd.Timestamp("2025-06-01", tz=ET))]
    for name in ("ic_16d", "iron_fly", "breakeven_ic"):
        tr = run_spreads(f, STRATEGIES[name], _exe(0.7), "legs")
        assert tr["date"].is_unique and len(tr) > 50
        assert (tr["entry_time"].dt.time == time(10, 30)).all()
        assert (tr["exit_time"].dt.time <= time(15, 30)).all()
        exp = (tr["credit"] - tr["close_cost"]) * 100 - tr["entry_fees"] - tr["exit_fees"]
        assert np.allclose(tr["pnl"], exp, atol=1e-6)
        assert (tr["credit"] > 0).all() and (tr["worst_mtm"] <= 1e-9).all()
