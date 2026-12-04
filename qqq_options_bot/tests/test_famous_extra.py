"""bot/strategies/famous_extra.py: constructors, output columns and values,
the rules recomputed by brute force, the pre-holiday calendar against the
daily data, engine mechanics (VWAP reversal), and no look-ahead (signals
regenerated from bars cut at several points, right after signal / flip bars
included, with daily and VXN rows from the cut day on replaced by junk, must
leave every earlier row unchanged)."""
from __future__ import annotations

import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.famous_extra import ALL, PreHoliday, VwapTrend, pre_holiday_sessions  # noqa: E402


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=8)
def _full(cls):
    return cls().generate(_data()[3])


def _cut_features(cut: int, seed: int):
    """Features from bars cut at `cut`, with every daily / VXN row dated on or
    after the cut bar's day replaced by random junk (same index)."""
    bars, daily, vxn, _ = _data()
    b = bars.iloc[:cut]
    day = pd.Timestamp(b.index[-1].date())
    rng = np.random.default_rng(seed)
    d = daily.copy()
    late = pd.DatetimeIndex(d.index) >= day
    for col in d.columns:
        if np.issubdtype(d[col].dtype, np.number):
            d[col] = d[col].astype(float)
            d.loc[late, col] = rng.uniform(1, 1000, late.sum())
    v = vxn.astype(float).copy()
    vl = pd.DatetimeIndex(v.index) >= day
    v[vl] = rng.uniform(5, 90, vl.sum())
    return build_features(b, d, v, interval_minutes(b))


# ------------------------------------------------------------------ basic API
@pytest.mark.parametrize("cls", ALL)
def test_constructor_and_name(cls):
    s = cls()
    assert isinstance(s, Strategy)
    assert s.name.startswith("famous_")
    ex = s.exits
    assert ex.tp_pct is None and ex.sl_pct is None and ex.max_hold_min is None and not ex.use_underlying_levels
    assert ex.exit_on_opposite == (cls is VwapTrend)
    assert not s.risk_overrides


@pytest.mark.parametrize("cls", ALL)
def test_output_columns_and_values(cls):
    f = _data()[3]
    sig = _full(cls)
    assert sig.index.equals(f.index)
    assert list(sig.columns) == ["signal"]  # no strike_k / size_frac: uniform contract rule
    assert set(np.unique(sig["signal"].to_numpy())) <= {-1, 0, 1}
    assert sig["signal"].dtype.kind == "i"


# ------------------------------------------------------------------ the rules
def test_vwap_trend_rule():
    f = _data()[3]
    s = _full(VwapTrend)["signal"].to_numpy()
    diff = f["close"].to_numpy() - f["vwap"].to_numpy()
    nz = diff != 0
    np.testing.assert_array_equal(s[nz], np.sign(diff[nz]).astype(int))
    assert (s != 0).mean() > 0.99  # always in the market (ties are rare)
    # state is carried only inside a session: the first bar of a day never inherits yesterday's state
    first = f["bar_in_day"].to_numpy() == 0
    np.testing.assert_array_equal(s[first & ~nz], 0)


def test_pre_holiday_rule_and_calendar():
    f = _data()[3]
    s = _full(PreHoliday)["signal"].to_numpy()
    assert set(np.unique(s)) == {0, 1}
    on = f.index[s != 0]
    assert all(t.hour == 9 and t.minute == 30 for t in on)  # signal on the 09:30 bar -> 10:30 entry
    days = sorted({t.date() for t in on})
    assert len(days) == 29
    # Calendar vs the daily data 2022-2026: a session is pre-holiday iff the next weekday is not a session.
    daily = _data()[1]
    sess = sorted(d.date() for d in pd.DatetimeIndex(daily.index) if 2022 <= d.year <= 2026)
    ss = set(sess)
    for d in sess[:-1]:
        nxt = (pd.Timestamp(d) + pd.offsets.BDay()).date()
        expected = nxt not in ss
        got = d in pre_holiday_sessions(d.year) or d in pre_holiday_sessions(d.year + 1)
        assert got == expected, d


def test_vwap_trend_reverses_in_the_engine():
    bars, daily, vxn, f = _data()
    c = BotConfig()
    c.risk.starting_equity = 1e6
    c.risk.equity_floor = None
    c.risk.floor_peak_fraction = None
    c.risk.bet_ramp_min = None
    c.risk.daily_max_loss_pct = c.risk.daily_loss_room_share = None
    c.risk.loss_streak_halve = c.risk.loss_streak_stop = None
    c.risk.sizing_mode = "fraction"
    c.risk.risk_fraction = c.risk.max_capital_pct = 0.01
    tr = run_backtest(bars, daily, vxn, VwapTrend(), c, "2024-03-01", "2024-04-30", features=f).trades
    assert len(tr) > 30
    opp = tr[tr["reason"] == "opposite"]
    assert len(opp) > 0
    for _, t in opp[pd.DatetimeIndex(opp["exit_time"]).hour < 15].iterrows():
        # every reversal before the flatten bar re-enters the other side at the same open
        nxt = tr[tr["entry_time"] == t["exit_time"]]
        assert len(nxt) == 1 and int(nxt["direction"].iloc[0]) == -int(t["direction"])
    assert set(tr["reason"]) <= {"opposite", "flatten"}
    assert all(pd.Timestamp(t).hour >= 10 for t in tr["entry_time"])


# --------------------------------------------------------------- no look-ahead
@pytest.mark.parametrize("cls", ALL)
def test_no_look_ahead_truncation(cls):
    f = _data()[3]
    full = _full(cls)
    n = len(f)
    s = full["signal"].to_numpy()
    on = np.flatnonzero(s != 0)
    flips = np.flatnonzero((s[1:] != s[:-1]) & (s[1:] != 0)) + 1
    cuts = {int(on[len(on) // 4]) + 1, int(on[len(on) // 2]) + 1, int(on[-2]) + 1}  # right after signal bars
    if len(flips):
        cuts |= {int(flips[len(flips) // 3]) + 1, int(flips[(2 * len(flips)) // 3]) + 1}  # right after a flip
    cuts |= {n // 3 + 3, (2 * n) // 3 + 1, n - 4}  # mid-day cuts
    cuts = sorted(c for c in cuts if 20 < c < n)
    assert len(cuts) >= 4
    for k, cut in enumerate(cuts):
        got = cls().generate(_cut_features(cut, seed=k))
        exp = full.iloc[:cut]
        assert got.index.equals(exp.index)
        assert list(got.columns) == list(exp.columns)
        for col in exp.columns:
            np.testing.assert_array_equal(got[col].to_numpy(), exp[col].to_numpy(), err_msg=f"{col} @ cut {cut}")
