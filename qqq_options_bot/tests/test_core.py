"""Core checks for the QQQ 0DTE options bot.

Covers premium-tier sizing, the capital cap (fees included), risk rules,
Black-Scholes sanity, no look-ahead in the indicators, backtest fills, and
the metrics.

Tests marked xfail document confirmed bugs; each reason gives the numbers.
They are strict, so once a bug is fixed its test XPASSes and fails until the
marker is removed.

    pytest -q tests/test_core.py
"""
from __future__ import annotations

import math
import sys
from datetime import date, datetime, time
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import apply_overrides, compute_metrics, run_backtest  # noqa: E402
from bot.config import DEFAULT_TIERS, OVERRIDE_LIMITS, BotConfig, ExecutionConfig, RiskConfig  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.options_math import (  # noqa: E402
    bs_delta,
    bs_price,
    implied_vol,
    prob_hit_upper_first,
    prob_itm,
    years_to_expiry,
)
from bot.risk import RiskManager  # noqa: E402
from bot.sizing import size_order, tier_for_premium  # noqa: E402
from bot.strategies.base import ExitRules, Strategy  # noqa: E402

ET = "America/New_York"
DATA = ROOT / "data"
USER_RULE = "user rule: never pay more than $5.50, and only ONE contract at $1.50-$5.50, in every sizing mode"


# =================================================================== sizing
@pytest.mark.parametrize(
    "premium,contracts",
    [
        (0.49, 0), (0.50, 4), (0.75, 4), (0.755, 3), (0.76, 3), (1.00, 3), (1.005, 2), (1.01, 2),
        (1.25, 2), (1.255, 0), (1.26, 0), (1.49, 0), (1.495, 1), (1.50, 1), (5.50, 1), (5.505, 0), (5.51, 0),
    ],
)
def test_tier_boundaries(premium, contracts):
    t = tier_for_premium(premium, DEFAULT_TIERS)
    assert (t.contracts if t else 0) == contracts


def _size(p, equity=1500.0, in_use=0.0, bp=None, **risk):
    return size_order(p, equity, in_use, DEFAULT_TIERS, RiskConfig(**risk), ExecutionConfig(), bp)


def test_cap_counts_entry_fees():
    d = _size(2.99)  # 299 + 0.65 + 0.03 = 299.68 <= 300
    assert d.contracts == 1 and d.cost == pytest.approx(299.68)
    assert _size(3.00).contracts == 0  # 300.68 > 300
    assert _size(0.75).contracts == 3  # 4 x 75.68 = 302.72 > 300 -> reduced to 3
    assert _size(0.75, on_cap_exceeded="skip").contracts == 0
    d = _size(0.74)
    assert d.contracts == 4 and d.cost == pytest.approx(298.72)


def test_cap_counts_capital_in_use_and_settled_cash():
    assert _size(0.74, in_use=100.0).contracts == 2  # $200 free / $74.68
    assert _size(0.74, bp=150.0).contracts == 2
    assert _size(0.74, bp=0.0).contracts == 0


@pytest.mark.parametrize("equity", [800.0, 1500.0, 3000.0, 9000.0])
def test_cost_never_exceeds_cap_and_band_above_150_is_one_lot(equity):
    for cents in range(40, 600):
        p = cents / 100
        d = _size(p, equity=equity)
        assert d.cost <= 0.20 * equity + 1e-9
        if p > 5.50:
            assert d.contracts == 0
        if p >= 1.50:
            assert d.contracts <= 1


@pytest.mark.xfail(strict=True, reason="PENDING OWNER DECISION (rules were relaxed 2026-12-02; keep the $5.50 / one-contract rule?): scale_with_equity multiplies the $1.50-$5.50 tier: ask 2.00 at $3,000 -> 2 contracts; " + USER_RULE)
def test_scale_with_equity_keeps_one_contract_band():
    assert _size(2.00, equity=3000.0, scale_with_equity=True).contracts == 1


_FRACTION = dict(sizing_mode="fraction", risk_fraction=0.35, max_capital_pct=0.35,
                 fraction_min_premium=0.30, fraction_max_premium=12.0)  # q1_quant's overrides


@pytest.mark.xfail(strict=True, reason="PENDING OWNER DECISION: fraction mode (q1_quant/q1_ta) buys 3 x $1.60 on $1,500 and 2 x $7.00 on $5,000; " + USER_RULE)
def test_fraction_mode_obeys_user_rule():
    assert _size(1.60, **_FRACTION).contracts == 1
    assert _size(7.00, equity=5000.0, **_FRACTION).contracts == 0


@pytest.mark.xfail(strict=True, reason="PENDING OWNER DECISION: OVERRIDE_LIMITS lets fraction_max_premium go to $20.00; " + USER_RULE)
def test_override_limits_cap_premium_at_550():
    assert OVERRIDE_LIMITS["fraction_max_premium"][1] <= 5.50
    assert OVERRIDE_LIMITS["fraction_min_premium"][1] <= 5.50


class _Ov(Strategy):
    def __init__(self, ov):
        super().__init__(name="ov")
        self.risk_overrides = ov


def test_overrides_are_clamped_and_copied():
    base = BotConfig()
    c = apply_overrides(base, _Ov({"max_capital_pct": 0.9, "max_trades_per_day": 500, "last_entry_time": time(15, 44)}))
    assert c.risk.max_capital_pct == 0.50
    assert c.risk.max_trades_per_day == 50
    assert c.risk.last_entry_time == time(15, 30)
    assert base.risk.max_capital_pct == 0.20  # caller's config untouched
    with pytest.raises(ValueError):
        apply_overrides(BotConfig(), _Ov({"flatten_time": time(15, 59)}))


def test_override_cannot_switch_off_daily_loss_stop():
    c = apply_overrides(BotConfig(), _Ov({"daily_max_loss_pct": None}))
    assert c.risk.daily_max_loss_pct is not None and c.risk.daily_max_loss_pct <= 0.60


# ============================================================== risk rules
def _rm(**kw) -> RiskManager:
    return RiskManager(RiskConfig(**kw))


def test_entry_window_and_flatten_time():
    rm = _rm(account_type="none")
    rm.start_day(date(2024, 3, 5))

    def ok(h, m):
        return rm.can_open(datetime(2024, 3, 5, h, m))[0]

    assert not ok(9, 44) and ok(9, 45) and ok(15, 15) and not ok(15, 16)
    assert not rm.must_flatten(time(15, 44)) and rm.must_flatten(time(15, 45))


def test_one_position_and_50_entries_a_day():
    rm = _rm(account_type="none", starting_equity=100_000.0)
    d = date(2024, 3, 5)
    now = datetime(2024, 3, 5, 10, 0)
    rm.start_day(d)
    rm.on_open(100.0)
    assert rm.can_open(now) == (False, "max open positions")
    rm.on_close(100.0, 100.0, d)
    for _ in range(49):
        assert rm.can_open(now)[0]
        rm.on_open(10.0)
        rm.on_close(10.0, 10.0, d)
    assert rm.can_open(now) == (False, "daily trade cap 50 reached")
    rm.start_day(date(2024, 3, 6))
    assert rm.can_open(now)[0]


def test_daily_loss_stop():
    # equity_floor=None: this test is about the daily stop alone ($901 would
    # also be under the $950 floor, see tests/test_equity_floor.py).
    rm = _rm(account_type="none", starting_equity=1000.0, equity_floor=None)
    d = date(2024, 3, 5)
    now = datetime(2024, 3, 5, 11, 0)
    rm.start_day(d)
    rm.on_open(200.0)
    rm.on_close(200.0, 101.0, d)  # -99 -> 901
    assert rm.can_open(now)[0]
    rm.on_open(10.0)
    rm.on_close(10.0, 9.0, d)  # -100 total -> 900 = -10%
    assert rm.can_open(now) == (False, "daily loss limit hit")
    rm.start_day(date(2024, 3, 6))
    assert rm.can_open(now)[0]


def test_settled_cash_t_plus_1_weekend_and_exchange_holiday():
    rm = _rm(account_type="cash", starting_equity=1000.0)
    rm.start_day(date(2024, 3, 1))  # Friday
    rm.on_open(1000.0)
    rm.on_close(1000.0, 1100.0, date(2024, 3, 1))
    assert rm.buying_power() == 0 and rm.can_open(datetime(2024, 3, 1, 11, 0)) == (False, "no settled cash")
    rm.start_day(date(2024, 3, 4))  # Monday: Friday's sale has settled
    assert rm.buying_power() == pytest.approx(1100.0)
    rm.start_day(date(2024, 7, 3))
    rm.on_open(1100.0)
    rm.on_close(1100.0, 1000.0, date(2024, 7, 3))  # sold Wed; Thu 07-04 closed
    rm.start_day(date(2024, 7, 5))
    assert rm.buying_power() == pytest.approx(1000.0)


def test_settlement_skips_bank_holidays():
    rm = _rm(account_type="cash", starting_equity=1000.0)
    rm.start_day(date(2024, 10, 11))
    rm.on_open(1000.0)
    rm.on_close(1000.0, 1000.0, date(2024, 10, 11))
    rm.start_day(date(2024, 10, 14))
    assert rm.buying_power() == 0
    rm.start_day(date(2024, 10, 15))
    assert rm.buying_power() == pytest.approx(1000.0)


def _pdt_run(sessions, trade_on):
    rm = _rm(account_type="margin", starting_equity=1500.0)
    allowed = {}
    for d in sessions:
        rm.start_day(d)
        ok = rm.can_open(datetime(d.year, d.month, d.day, 10, 30))[0]
        allowed[d] = ok
        if ok and d in trade_on:
            rm.on_open(100.0)
            rm.on_close(100.0, 100.0, d)
    return allowed


def test_pdt_three_day_trades_per_five_sessions():
    s = [date(2024, 3, 4), date(2024, 3, 5), date(2024, 3, 6), date(2024, 3, 7), date(2024, 3, 8), date(2024, 3, 11)]
    a = _pdt_run(s, set(s))
    assert [a[d] for d in s] == [True, True, True, False, False, True]


def test_pdt_window_skips_exchange_holidays():
    s = [date(2024, 12, 19), date(2024, 12, 20), date(2024, 12, 23), date(2024, 12, 24), date(2024, 12, 26)]
    a = _pdt_run(s, set(s))
    assert a[date(2024, 12, 24)] is False
    assert a[date(2024, 12, 26)] is False


# ========================================================== Black-Scholes
def test_black_scholes_textbook_values_and_parity():
    c, p = bs_price(100, 100, 1.0, 0.2, 0.05, True), bs_price(100, 100, 1.0, 0.2, 0.05, False)
    assert c == pytest.approx(10.4506, abs=1e-4) and p == pytest.approx(5.5735, abs=1e-4)
    for S, K, mins in [(500, 495, 390), (500, 500, 60), (500, 507, 5), (480, 500, 200)]:
        T = years_to_expiry(mins)
        cc, pp = bs_price(S, K, T, 0.25, 0.04, True), bs_price(S, K, T, 0.25, 0.04, False)
        assert cc - pp == pytest.approx(S - K * math.exp(-0.04 * T), abs=1e-9)


def test_black_scholes_bounds_expiry_and_monotonicity():
    assert years_to_expiry(390) == pytest.approx(1 / 252)
    assert years_to_expiry(-5) == 0
    assert bs_price(505, 500, 0, 0.2, 0.04, True) == 5 and bs_price(505, 500, 0, 0.2, 0.04, False) == 0
    T = years_to_expiry(120)
    for K in (490, 500, 510):
        c = bs_price(500, K, T, 0.2, 0.04, True)
        assert max(500 - K, 0) <= c <= 500
        assert bs_price(500, K, T, 0.3, 0.04, True) > c  # vega > 0
        assert 0 <= bs_delta(500, K, T, 0.2, 0.04, True) <= 1
        assert -1 <= bs_delta(500, K, T, 0.2, 0.04, False) <= 0
        assert 0 <= prob_itm(500, K, T, 0.2, 0.04, True) <= 1
    assert bs_price(500, 495, T, 0.2, 0.04, True) > bs_price(500, 505, T, 0.2, 0.04, True)


def test_implied_vol_round_trip_and_barrier_odds():
    T = years_to_expiry(120)
    px = bs_price(500, 503, T, 0.25, 0.04, True)
    assert implied_vol(px, 500, 503, T, 0.04, True) == pytest.approx(0.25, abs=1e-6)
    assert prob_hit_upper_first(100, 101, 98, 0.0, 1.0) == pytest.approx(2 / 3)
    assert prob_hit_upper_first(100, 101, 98, 0.5, 1.0) > 2 / 3


# ============================================================ look-ahead
def _synthetic(n_days=8, interval=5, seed=0, skip=()):
    """Random-walk bars, daily bars built from them (plus warm-up), VXN."""
    rng = np.random.default_rng(seed)
    sessions = [d for d in pd.bdate_range("2024-03-04", periods=n_days + len(skip)) if str(d.date()) not in skip]
    rows, px = [], 500.0
    for d in sessions:
        for t in pd.date_range(f"{d.date()} 09:30", f"{d.date()} 16:00", freq=f"{interval}min", inclusive="left", tz=ET):
            o = px
            c = o + rng.normal(0, 0.4)
            rows.append((t, o, max(o, c) + abs(rng.normal(0, 0.2)), min(o, c) - abs(rng.normal(0, 0.2)), c, int(rng.integers(1000, 5000))))
            px = c
    bars = pd.DataFrame(rows, columns=["ts", "open", "high", "low", "close", "volume"]).set_index("ts")
    g = bars.groupby(bars.index.date)
    daily = pd.DataFrame({"open": g.open.first(), "high": g.high.max(), "low": g.low.min(), "close": g.close.last(), "volume": g.volume.sum()})
    daily.index = pd.DatetimeIndex(daily.index)
    warm = pd.bdate_range(end=daily.index[0] - pd.Timedelta(days=1), periods=60)
    w = pd.DataFrame({"open": 500.0, "high": 503.0, "low": 497.0, "close": 500.0 + np.arange(60) * 0.01, "volume": 1e6}, index=warm)
    daily = pd.concat([w, daily])
    vxn = pd.Series(rng.uniform(15, 30, len(daily)), index=daily.index, name="VXN")
    return bars, daily, vxn


def _assert_causal(bars, daily, vxn, interval, cuts):
    full = build_features(bars, daily, vxn, interval)
    num = full.select_dtypes("number").columns
    for n in cuts:
        day = pd.Timestamp(bars.index[n - 1].date())
        part = build_features(bars.iloc[:n], daily[daily.index <= day], vxn[vxn.index <= day], interval)
        a, b = part[num].to_numpy(float), full[num].iloc[:n].to_numpy(float)
        bad = [c for j, c in enumerate(num) if not np.allclose(a[:, j], b[:, j], equal_nan=True)]
        assert not bad, f"columns change when data after bar {n} is removed: {bad}"


@pytest.mark.parametrize("interval", [5, 60])
def test_features_do_not_change_when_the_future_is_removed(interval):
    bars, daily, vxn = _synthetic(interval=interval)
    per_day = 390 // interval + (1 if 390 % interval else 0)
    cuts = [per_day * 3 + k for k in (1, 2, 3, per_day // 2, per_day - 1)] + [len(bars) - 1]
    _assert_causal(bars, daily, vxn, interval, cuts)


def test_prior_day_levels_and_vxn_across_a_holiday():
    bars, daily, vxn = _synthetic(skip=("2024-03-08",))  # a closed Friday
    f = build_features(bars, daily, vxn, 5)
    mon = f[f.index.date == date(2024, 3, 11)].iloc[0]
    thu = pd.Timestamp("2024-03-07")
    assert mon.pdc == pytest.approx(daily.loc[thu, "close"])
    assert mon.pdh == pytest.approx(daily.loc[thu, "high"])
    assert mon.vix_prev == pytest.approx(vxn.loc[thu] / 100)


def test_opening_range_availability_5m_and_1h():
    bars, daily, vxn = _synthetic(interval=5)
    f = build_features(bars, daily, vxn, 5)
    day = f[f.index.date == date(2024, 3, 6)]
    assert day.loc[day.index.time < time(9, 55), "orh"].isna().all()
    first30 = day[day.index.time < time(10, 0)]
    assert day.loc[day.index.time >= time(9, 55), "orh"].eq(first30.high.max()).all()
    b1, d1, v1 = _synthetic(interval=60)
    f1 = build_features(b1, d1, v1, 60)
    day1 = f1[f1.index.date == date(2024, 3, 6)]
    # On 1h bars the "30-minute" range is the first 60-minute bar, usable at its close (10:30).
    assert day1.orh.iloc[0] == pytest.approx(day1.high.iloc[0])


def test_swing_pivot_known_only_k_bars_later_and_vwap_cumulative():
    bars, daily, vxn = _synthetic(interval=5)
    f = build_features(bars, daily, vxn, 5, swing_k=2)
    h = f.high.to_numpy()
    j = next(i for i in range(10, len(f) - 3) if h[i] == h[i - 2:i + 3].max() and h[i] > max(h[i - 1], h[i + 1]))
    assert f.swing_high.iloc[j + 2] == pytest.approx(h[j])
    assert f.swing_high.iloc[j + 1] != pytest.approx(h[j]) or f.swing_high.iloc[j - 1] == pytest.approx(h[j])
    day = f[f.index.date == date(2024, 3, 5)]
    tp = (day.high + day.low + day.close) / 3
    assert day.vwap.to_numpy() == pytest.approx(((tp * day.volume).cumsum() / day.volume.cumsum()).to_numpy())


@pytest.mark.skipif(not (DATA / "QQQ_1h.csv.gz").exists(), reason="cached data not present")
def test_real_data_features_are_causal():
    from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index

    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    for iv in ("1h", "5m"):
        b = load_intraday("QQQ", iv)
        n = len(b)
        _assert_causal(b, daily, vxn, interval_minutes(b), [n // 3, n // 2 + 1, n - 7])


def test_load_daily_keeps_the_written_date(tmp_path):
    from bot.data import load_daily

    pd.DataFrame({"Date": ["2024-03-04 00:00:00+00:00", "2024-03-05 00:00:00+00:00"], "Open": [1.0, 2.0], "High": [1.0, 2.0],
                  "Low": [1.0, 2.0], "Close": [1.0, 2.0], "Volume": [1, 1]}).to_csv(tmp_path / "X_1d.csv.gz", index=False)
    d = load_daily("X", tmp_path)
    assert list(d.index.strftime("%Y-%m-%d")) == ["2024-03-04", "2024-03-05"]


@pytest.mark.skipif(not (DATA / "QQQ_1h.csv.gz").exists(), reason="cached data not present")
def test_loader_drops_sessions_without_the_open():
    from bot.data import load_intraday

    b = load_intraday("QQQ", "1h")
    first = pd.Series(b.index.time, index=b.index).groupby(b.index.date).first()
    assert (first == time(9, 30)).all()


# ============================================================= backtest
class _Scripted(Strategy):
    def __init__(self, at=(), exits=None, every_bar=0):
        super().__init__(name="scripted", exits=exits or ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None,
                                                                   use_underlying_levels=False, exit_on_opposite=False),
                         tier_order=("atm", "mid", "low", "cheap"))
        self.at = {pd.Timestamp(k, tz=ET): v for k, v in dict(at).items()}
        self.every_bar = every_bar

    def generate(self, f):
        s = pd.Series(self.every_bar, index=f.index)
        for t, v in self.at.items():
            if t in s.index:
                s[t] = v
        return pd.DataFrame({"signal": s})


def _market(days, interval=60, paths=None, early=()):
    parts = []
    for d in days:
        end = "13:00" if d in early else "16:00"
        idx = pd.date_range(f"{d} 09:30", f"{d} {end}", freq=f"{interval}min", inclusive="left", tz=ET)
        p = (paths or {}).get(d) or [(500.0, 500.2, 499.8, 500.0)] * len(idx)
        parts.append(pd.DataFrame(p, index=idx, columns=["open", "high", "low", "close"]).assign(volume=1000))
    bars = pd.concat(parts)
    alld = pd.bdate_range(pd.Timestamp(days[0]) - pd.Timedelta(days=10), pd.Timestamp(days[-1]))
    daily = pd.DataFrame({"open": 500.0, "high": 505.0, "low": 495.0, "close": 500.0, "volume": 1e6}, index=alld)
    return bars, daily, pd.Series(20.0, index=alld)


def _cfg(account="none", equity=1500.0, **risk):
    c = BotConfig()
    c.risk.account_type, c.risk.starting_equity = account, equity
    for k, v in risk.items():
        setattr(c.risk, k, v)
    return c


D = "2024-03-05"
_EX = ExitRules(tp_pct=0.5, sl_pct=0.3, max_hold_min=None, use_underlying_levels=False, exit_on_opposite=False)


def test_entry_fills_at_next_bar_open():
    p = [(500.0, 500.2, 499.8, 500.0)] * 7
    p[2] = (501.0, 501.1, 500.9, 501.0)
    t = run_backtest(*_market([D], 60, {D: p}), _Scripted({f"{D} 10:30": 1}), _cfg()).trades
    assert len(t) == 1
    assert t.entry_time[0] == pd.Timestamp(f"{D} 11:30", tz=ET) and t.S_entry[0] == 501.0


def test_stop_assumed_before_target_and_gaps_fill_at_open():
    p = [(500.0, 500.2, 499.8, 500.0)] * 7
    p[3] = (500.0, 510.0, 490.0, 500.0)  # both touched
    t = run_backtest(*_market([D], 60, {D: p}), _Scripted({f"{D} 10:30": 1}, _EX), _cfg()).trades
    assert t.reason[0] == "stop" and t.exit_px[0] == pytest.approx(round(t.entry_px[0] * 0.7, 2))
    p[3] = (492.0, 492.2, 491.5, 492.0)  # gap through the stop
    t = run_backtest(*_market([D], 60, {D: p}), _Scripted({f"{D} 10:30": 1}, _EX), _cfg()).trades
    assert t.reason[0] == "stop" and t.exit_px[0] < round(t.entry_px[0] * 0.7, 2)
    p[3] = (508.0, 508.2, 507.8, 508.0)  # gap through the target
    t = run_backtest(*_market([D], 60, {D: p}), _Scripted({f"{D} 10:30": 1}, _EX), _cfg()).trades
    assert t.reason[0] == "target" and t.exit_px[0] > round(t.entry_px[0] * 1.5, 2)


def test_trailing_stop_uses_peak_through_previous_bar():
    ex = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=False, exit_on_opposite=False,
                   trail_activate_pct=0.3, trail_giveback_pct=0.2)
    p = [(500.0, 500.2, 499.8, 500.0)] * 7
    p[3] = (500.0, 504.0, 499.9, 500.0)  # new peak and back inside one bar: no exit in that bar
    t = run_backtest(*_market([D], 60, {D: p}), _Scripted({f"{D} 10:30": 1}, ex), _cfg()).trades
    assert t.reason[0] == "trail" and t.exit_time[0] == pd.Timestamp(f"{D} 13:30", tz=ET)


@pytest.mark.parametrize("interval,signal,flat", [(60, "13:30", "15:30"), (5, "15:10", "15:45")])
def test_flatten_before_close(interval, signal, flat):
    t = run_backtest(*_market([D], interval), _Scripted({f"{D} {signal}": 1}), _cfg()).trades
    assert t.reason[0] == "flatten" and t.exit_time[0] == pd.Timestamp(f"{D} {flat}", tz=ET)


def test_flatten_on_early_close():
    E = "2024-11-29"
    t = run_backtest(*_market([E], 5, early=(E,)), _Scripted({f"{E} 12:00": 1}), _cfg()).trades
    assert t.reason[0] == "flatten" and t.exit_time[0] == pd.Timestamp(f"{E} 12:45", tz=ET)


def test_entries_only_inside_0945_1515():
    ex = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=5, use_underlying_levels=False, exit_on_opposite=False)
    sig = {f"{D} 09:35": 1, f"{D} 09:40": 1, f"{D} 15:10": 1, f"{D} 15:15": 1}
    t = run_backtest(*_market([D], 5), _Scripted(sig, ex), _cfg()).trades
    assert [x.time() for x in pd.DatetimeIndex(t.entry_time)] == [time(9, 45), time(15, 15)]


def test_engine_caps_entries_at_50_and_never_overlaps():
    ex = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=5, use_underlying_levels=False, exit_on_opposite=False)
    t = run_backtest(*_market([D], 5), _Scripted(every_bar=1, exits=ex),
                     _cfg("none", 100_000.0, daily_max_loss_pct=None, loss_streak_stop=None)).trades  # cap test: no streak stop
    assert len(t) == 50
    assert (t.entry_time.to_numpy()[1:] >= t.exit_time.to_numpy()[:-1]).all()


def test_engine_cash_account_never_spends_unsettled_cash():
    ex = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=5, use_underlying_levels=False, exit_on_opposite=False)
    days = ["2024-03-01", "2024-03-04"]
    t = run_backtest(*_market(days, 5), _Scripted(every_bar=1, exits=ex), _cfg("cash", 1500.0, daily_max_loss_pct=None)).trades
    t["d"] = pd.DatetimeIndex(t.entry_time).date
    fri, mon = t[t.d == date(2024, 3, 1)], t[t.d == date(2024, 3, 4)]
    assert fri.cost.sum() <= 1500.0
    assert mon.cost.sum() <= 1500.0 - fri.cost.sum() + fri.proceeds.sum() + 1e-9
    assert (t.cost <= 0.20 * (1500.0 + t.pnl.cumsum().shift(1).fillna(0.0)) + 1e-9).all()


# ================================================================ metrics
def _steady(start, end, annual=0.66):
    days = pd.bdate_range(start, end)
    yrs = (days - pd.Timestamp(start) + pd.Timedelta(days=1)).days / 365.25
    return pd.Series(1500.0 * (1 + annual) ** yrs, index=days)


def test_cagr_and_partial_year_flags():
    m = compute_metrics(_steady("2024-01-02", "2026-12-01"), pd.DataFrame(), 1500.0)
    assert m["cagr_pct"] == pytest.approx(66.0, abs=1.0)
    assert set(m["yearly_return_pct"]) == {"2024", "2025", "2026 (partial)"}
    assert m["yearly_return_pct"]["2025"] == pytest.approx(66.0, abs=1.0)


def test_avg_yearly_return_ignores_partial_years():
    m = compute_metrics(_steady("2024-01-02", "2026-06-30"), pd.DataFrame(), 1500.0)
    assert m["avg_yearly_return_pct"] == pytest.approx(66.0, abs=1.5)


def test_drawdown_counts_from_starting_equity():
    eq = pd.Series([1200.0, 1300.0, 1250.0, 1300.0], index=pd.bdate_range("2025-03-03", periods=4))
    assert compute_metrics(eq, pd.DataFrame(), 1500.0)["max_drawdown_pct"] == pytest.approx(-20.0)
