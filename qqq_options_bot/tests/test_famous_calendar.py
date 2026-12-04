"""bot/strategies/famous_calendar.py: constructors, output columns and values,
the rules recomputed by brute force, the exchange calendar, engine
mechanics (entry/exit times, OTM strike), and no look-ahead (signals
regenerated from bars cut at several points, right after signal bars
included, must leave every earlier row unchanged)."""
from __future__ import annotations

import sys
from datetime import date
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.backtest import run_backtest  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.famous_calendar import (  # noqa: E402
    ALL,
    FOMC_STATEMENT_DATES,
    GapAndGo,
    GapFill,
    PowerHourLotto,
    PreFomcDrift,
    TurnOfTheMonth,
    month_sessions,
    turn_of_month_day,
)

COLS = {
    PreFomcDrift: ["signal", "exit_signal"],
    TurnOfTheMonth: ["signal"],
    PowerHourLotto: ["signal", "strike_k"],
    GapAndGo: ["signal", "u_stop"],
    GapFill: ["signal", "u_stop", "u_target"],
}
SIGNAL_BAR = {PreFomcDrift: 0, TurnOfTheMonth: 0, PowerHourLotto: 240, GapAndGo: 0, GapFill: 0}
MIN_SIGNALS = {PreFomcDrift: 20, TurnOfTheMonth: 100, PowerHourLotto: 500, GapAndGo: 50, GapFill: 50}


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=8)
def _full(cls):
    return cls().generate(_data()[3])


@lru_cache(maxsize=32)
def _cut_features(cut: int):
    bars, daily, vxn, _ = _data()
    b = bars.iloc[:cut]
    return build_features(b, daily, vxn, interval_minutes(b))


# ------------------------------------------------------------------ basic API
@pytest.mark.parametrize("cls", ALL)
def test_constructor_and_name(cls):
    s = cls()
    assert isinstance(s, Strategy)
    assert s.name.startswith("famous_")
    ex = s.exits
    assert ex.tp_pct is None and ex.sl_pct is None and ex.max_hold_min is None
    assert not ex.exit_on_opposite and not s.risk_overrides
    assert ex.use_underlying_levels == (cls in (GapAndGo, GapFill))


@pytest.mark.parametrize("cls", ALL)
def test_output_columns_and_values(cls):
    f = _data()[3]
    sig = _full(cls)
    assert sig.index.equals(f.index)
    assert list(sig.columns) == COLS[cls]
    assert "size_frac" not in sig
    s = sig["signal"].to_numpy()
    assert sig["signal"].dtype.kind == "i" and set(np.unique(s)) <= {-1, 0, 1}
    on = s != 0
    assert on.sum() >= MIN_SIGNALS[cls]
    assert set(np.unique(f["min_from_open"].to_numpy()[on])) == {SIGNAL_BAR[cls]}
    assert pd.Series(on).groupby(f["date"].to_numpy()).sum().max() == 1  # one trade a day at most
    if cls in (PreFomcDrift, TurnOfTheMonth):
        assert (s >= 0).all()  # calls only
    else:
        assert (s == 1).any() and (s == -1).any()
    if "exit_signal" in sig:
        assert sig["exit_signal"].dtype == bool
    if "strike_k" in sig:
        k = sig["strike_k"].to_numpy()
        assert (k[on] == 2).all() and np.isnan(k[~on]).all()
    else:
        assert "strike_k" not in sig
    for col in ("u_stop", "u_target"):
        if col in sig:
            v = sig[col].to_numpy()
            assert np.isfinite(v[on]).all() and np.isnan(v[~on]).all()


# --------------------------------------------------------------- calendar
def test_exchange_calendar_matches_the_daily_data_2022_2026():
    daily = _data()[1]
    have = {d for d in daily.index.date if date(2022, 1, 1) <= d <= date(2026, 12, 1)}
    cal = {d for y in range(2022, 2027) for m in range(1, 13) for d in month_sessions(y, m)
           if d <= date(2026, 12, 1)}
    assert cal == have


def test_turn_of_month_labels():
    assert turn_of_month_day(date(2024, 3, 28)) == -1  # Good Friday 2024-03-29
    assert turn_of_month_day(date(2024, 11, 29)) == -1  # half day after Thanksgiving
    assert [turn_of_month_day(date(2025, 1, d)) for d in (2, 3, 6, 7)] == [1, 2, 3, 0]
    assert turn_of_month_day(date(2025, 1, 31)) == -1
    assert turn_of_month_day(date(2026, 6, 30)) == -1
    assert [turn_of_month_day(date(2026, 7, d)) for d in (1, 2, 3, 6, 7)] == [1, 2, 0, 3, 0]  # 07-03 closed
    assert turn_of_month_day(date(2025, 1, 9)) == 0  # special closure


def test_turn_of_month_signals():
    f = _data()[3]
    sig = _full(TurnOfTheMonth)
    on = sig["signal"].to_numpy() != 0
    days = sorted(set(pd.DatetimeIndex(f["date"][on]).date))
    exp = sorted(d for d in set(pd.DatetimeIndex(f["date"]).date) if turn_of_month_day(d) != 0)
    assert days == exp


def test_pre_fomc_days_and_exit_bar():
    f = _data()[3]
    sig = _full(PreFomcDrift)
    in_data = set(pd.DatetimeIndex(f["date"]).date)
    exp = sorted(d for d in FOMC_STATEMENT_DATES if d in in_data)
    assert len(exp) == 23  # 8 + 8 + 7 (2026-12-09 is after the data)
    on = sig["signal"].to_numpy() != 0
    assert sorted(pd.DatetimeIndex(f["date"][on]).date) == exp
    ex = sig["exit_signal"].to_numpy()
    assert sorted(pd.DatetimeIndex(f["date"][ex]).date) == exp
    assert set(f["min_from_open"][ex]) == {180}  # 12:30 bar -> exit at the 13:30 open
    assert all(d.weekday() in (1, 2, 3) for d in FOMC_STATEMENT_DATES)


# ----------------------------------------------------------- rules (brute force)
def test_power_hour_lotto_rule():
    f = _data()[3]
    sig = _full(PowerHourLotto)
    for d0, day in f.groupby("date"):
        row = day[day["min_from_open"] == 240]
        s = sig.loc[day.index, "signal"]
        if not len(row):
            assert (s == 0).all()
            continue
        exp = int(np.sign(row["close"].iat[0] - day["open"].iat[0]))
        assert s.loc[row.index[0]] == exp and (s.drop(row.index[0]) == 0).all()


def _gap_cases():
    f = _data()[3]
    for d0, day in f.groupby("date"):
        first = day.iloc[0]
        gap = first["open"] / first["pdc"] - 1
        yield day, first, gap


def test_gap_and_go_rule():
    sig = _full(GapAndGo)
    n = 0
    for day, b, gap in _gap_cases():
        exp, stop = 0, np.nan
        if gap > 0.005 and b["close"] > b["open"]:
            exp, stop = 1, b["low"]
        elif gap < -0.005 and b["close"] < b["open"]:
            exp, stop = -1, b["high"]
        assert sig.loc[day.index[0], "signal"] == exp
        if exp:
            assert sig.loc[day.index[0], "u_stop"] == pytest.approx(stop)
            n += 1
        assert (sig.loc[day.index[1:], "signal"] == 0).all()
    assert n >= 50


def test_gap_fill_rule():
    sig = _full(GapFill)
    n = 0
    for day, b, gap in _gap_cases():
        exp = 0
        if gap > 0.005 and b["close"] < b["open"] and b["low"] > b["pdc"]:
            exp, stop = -1, b["high"]
        elif gap < -0.005 and b["close"] > b["open"] and b["high"] < b["pdc"]:
            exp, stop = 1, b["low"]
        assert sig.loc[day.index[0], "signal"] == exp
        if exp:
            assert sig.loc[day.index[0], "u_stop"] == pytest.approx(stop)
            assert sig.loc[day.index[0], "u_target"] == pytest.approx(b["pdc"])
            n += 1
        assert (sig.loc[day.index[1:], "signal"] == 0).all()
    assert n >= 50


# ------------------------------------------------------------ engine mechanics
def _cfg():
    from scripts.eval_famous import cfg_edge

    return cfg_edge(10)


def test_pre_fomc_trades_1030_to_1330_in_the_engine():
    bars, daily, vxn, f = _data()
    tr = run_backtest(bars, daily, vxn, PreFomcDrift(), _cfg(), "2024-01-04", "2026-12-01", features=f).trades
    assert len(tr) == 23
    assert set(pd.DatetimeIndex(tr["entry_time"]).strftime("%H:%M")) == {"10:30"}
    assert set(pd.DatetimeIndex(tr["exit_time"]).strftime("%H:%M")) == {"13:30"}
    assert set(tr["reason"]) == {"exit_signal"} and (tr["direction"] == 1).all()


def test_power_hour_lotto_buys_two_strikes_out_of_the_money():
    bars, daily, vxn, f = _data()
    tr = run_backtest(bars, daily, vxn, PowerHourLotto(), _cfg(), "2025-01-01", "2025-03-31", features=f).trades
    assert len(tr) >= 40
    assert set(pd.DatetimeIndex(tr["entry_time"]).strftime("%H:%M")) == {"14:30"}
    assert set(pd.DatetimeIndex(tr["exit_time"]).strftime("%H:%M")) == {"15:30"}
    S = tr["S_entry"].to_numpy()
    call = tr["direction"].to_numpy() > 0
    exp = np.where(call, np.floor(S) + 2, np.ceil(S) - 2)
    np.testing.assert_allclose(tr["strike"].to_numpy(), exp)


# --------------------------------------------------------------- no look-ahead
@pytest.mark.parametrize("cls", ALL)
def test_no_look_ahead_truncation(cls):
    f = _data()[3]
    full = _full(cls)
    n = len(f)
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    cuts = {int(on[len(on) // 4]) + 1, int(on[len(on) // 2]) + 1, int(on[-2]) + 1}  # right after signal bars
    cuts |= {n // 3 + 3, (2 * n) // 3 + 1, n - 4}  # mid-day cuts, shared by every class
    cuts = sorted(c for c in cuts if 20 < c < n)
    assert len(cuts) >= 4
    for cut in cuts:
        got = cls().generate(_cut_features(cut))
        exp = full.iloc[:cut]
        assert got.index.equals(exp.index)
        assert list(got.columns) == list(exp.columns)
        for col in exp.columns:
            g, e = got[col].to_numpy(), exp[col].to_numpy()
            if e.dtype.kind == "f":
                np.testing.assert_allclose(g, e, rtol=1e-12, equal_nan=True, err_msg=f"{col} @ cut {cut}")
            else:
                np.testing.assert_array_equal(g, e, err_msg=f"{col} @ cut {cut}")
