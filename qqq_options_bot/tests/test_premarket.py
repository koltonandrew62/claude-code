"""bot/premarket.py edge cases: which bars count as premarket (04:00 start,
end by 09:30, Yahoo's hourly 09:00 bar that ends at 09:30, a 07:00 start),
missing days, empty input, the feature-table join, and agreement of the
levels across the 1m / 5m / 15m / 1h files on overlapping days."""
from __future__ import annotations

import sys
from datetime import time
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.premarket import (  # noqa: E402
    LEVEL_COLS,
    add_premarket_levels,
    load_extended,
    premarket_bars,
    premarket_levels,
)

ET = "America/New_York"


def _bars(stamps, highs=None, lows=None, closes=None) -> pd.DataFrame:
    idx = pd.DatetimeIndex([pd.Timestamp(s, tz=ET) for s in stamps])
    n = len(idx)
    h = np.asarray(highs if highs is not None else np.arange(n) + 101.0, float)
    lo = np.asarray(lows if lows is not None else h - 2.0, float)
    c = np.asarray(closes if closes is not None else (h + lo) / 2, float)
    return pd.DataFrame({"open": c, "high": h, "low": lo, "close": c, "volume": 1.0}, index=idx)


def test_15m_window_starts_0400_and_ends_by_0930():
    d = "2026-10-05"
    stamps = [f"{d} 03:45", f"{d} 04:00", f"{d} 06:00", f"{d} 09:15", f"{d} 09:30", f"{d} 09:45"]
    df = _bars(stamps, highs=[500, 101, 105, 103, 600, 700], lows=[1, 99, 97, 98, 2, 3])
    pm = premarket_bars(df, 15)
    assert [t.strftime("%H:%M") for t in pm.index] == ["04:00", "06:00", "09:15"]
    lv = premarket_levels(df, 15)
    assert list(lv.columns) == list(LEVEL_COLS)
    row = lv.loc[pd.Timestamp(d)]
    assert row["pmh"] == 105 and row["pml"] == 97 and row["pm_bars"] == 3
    assert row["pm_last"] == pytest.approx((103 + 98) / 2)


def test_hourly_0900_bar_that_ends_at_0930_counts():
    """Yahoo's hourly extended bars: 04:00, ..., 08:00, 09:00 (09:00-09:30), 09:30, 10:30 ..."""
    d = "2026-10-05"
    stamps = [f"{d} {h:02d}:00" for h in range(4, 10)] + [f"{d} 09:30", f"{d} 10:30"]
    highs = [101, 102, 103, 104, 105, 110, 200, 210]
    df = _bars(stamps, highs=highs, lows=[h - 2 for h in highs])
    pm = premarket_bars(df, 60)
    assert [t.strftime("%H:%M") for t in pm.index] == ["04:00", "05:00", "06:00", "07:00", "08:00", "09:00"]
    lv = premarket_levels(df)  # bar length inferred (60)
    assert lv["pmh"].iloc[0] == 110 and lv["pml"].iloc[0] == 99 and lv["pm_bars"].iloc[0] == 6


def test_hourly_0900_bar_without_a_0930_bar_after_it_is_dropped():
    """With no 09:30 bar to cut it short, a 09:00 hourly bar runs to 10:00:
    it is not known to end by 09:30, so it is left out (conservative)."""
    d = "2026-10-05"
    df = _bars([f"{d} 07:00", f"{d} 08:00", f"{d} 09:00"], highs=[101, 102, 150])
    pm = premarket_bars(df, 60)
    assert [t.strftime("%H:%M") for t in pm.index] == ["07:00", "08:00"]


def test_start_0700_sensitivity():
    d = "2026-10-05"
    stamps = [f"{d} 04:00", f"{d} 05:30", f"{d} 06:45", f"{d} 07:00", f"{d} 08:00", f"{d} 09:15", f"{d} 09:30"]
    highs = [120, 101, 102, 103, 104, 105, 300]
    lows = [80, 99, 98, 97, 96, 100, 50]
    df = _bars(stamps, highs=highs, lows=lows)
    lv4 = premarket_levels(df, 15)
    lv7 = premarket_levels(df, 15, start=time(7, 0))
    assert lv4["pmh"].iloc[0] == 120 and lv4["pml"].iloc[0] == 80 and lv4["pm_bars"].iloc[0] == 6
    assert lv7["pmh"].iloc[0] == 105 and lv7["pml"].iloc[0] == 96 and lv7["pm_bars"].iloc[0] == 3


def test_missing_days_and_feature_join():
    d1, d2, d3 = "2026-10-05", "2026-10-06", "2026-10-07"
    pre = _bars([f"{d1} 08:00", f"{d1} 09:15", f"{d3} 04:00"], highs=[101, 102, 110], lows=[99, 98, 105])
    reg = _bars([f"{d} {t}" for d in (d1, d2, d3) for t in ("09:30", "09:45")])
    lv = premarket_levels(pd.concat([pre, reg]).sort_index(), 15)
    assert list(lv.index) == [pd.Timestamp(d1), pd.Timestamp(d3)]  # d2 had no premarket bars
    assert lv.index.tz is None
    f = add_premarket_levels(reg, lv)
    assert f is not reg and "pmh" not in reg  # a copy
    by_day = f.groupby(f.index.date)
    assert by_day["pmh"].first().tolist()[0] == 102 and np.isnan(by_day["pmh"].first().tolist()[1])
    assert by_day["pml"].first().tolist()[2] == 105
    for c in LEVEL_COLS:
        assert f[c].dtype == float


def test_empty_inputs():
    empty = _bars([])
    assert premarket_bars(empty).empty
    lv = premarket_levels(empty)
    assert lv.empty and list(lv.columns) == list(LEVEL_COLS)
    reg = _bars(["2026-10-05 09:30", "2026-10-05 09:45"])
    f = add_premarket_levels(reg, lv)
    for c in LEVEL_COLS:
        assert f[c].isna().all()
    # only regular-session bars -> no premarket rows at all
    assert premarket_levels(reg, 15).empty


def test_real_files_agree_on_overlapping_days():
    lv = {iv: premarket_levels(load_extended("QQQ", iv)) for iv in ("1m", "5m", "15m", "1h")}
    common = lv["1m"].index
    for iv in ("5m", "15m", "1h"):
        common = common.intersection(lv[iv].index)
    assert len(common) >= 15
    for iv in ("5m", "15m", "1h"):
        for c in ("pmh", "pml"):
            np.testing.assert_allclose(lv[iv].loc[common, c], lv["1m"].loc[common, c], atol=1e-6)
    # levels are premarket only: every regular-session day of the 15m file has 17-22 bars from 04:00
    assert lv["15m"]["pm_bars"].between(1, 22).all()


def test_load_intraday_drops_after_hours_bars_on_early_close_days(tmp_path):
    """Zero-volume bars from 13:00 on a 13:00 early-close day (as in Yahoo's
    extended-hours files) are not regular-session bars; a normal day keeps
    its afternoon bars, even one with a single zero-volume bar."""
    from bot.data import load_intraday

    rows = []
    for day, late_vol in (("2026-11-27", 0), ("2026-11-30", 1000)):
        for hh, mm in ((9, 30), (11, 0), (12, 45), (13, 0), (14, 0), (15, 45)):
            ts = pd.Timestamp(f"{day} {hh:02d}:{mm:02d}", tz=ET)
            vol = 1000 if (hh, mm) < (13, 0) else late_vol
            rows.append((ts.isoformat(), 100.0, 101.0, 99.0, 100.5, vol))
    rows.append((pd.Timestamp("2026-11-30 15:50", tz=ET).isoformat(), 100.0, 100.0, 100.0, 100.0, 0))
    df = pd.DataFrame(rows, columns=["Datetime", "Open", "High", "Low", "Close", "Volume"])
    df.to_csv(tmp_path / "QQQ_15m.csv.gz", index=False)
    out = load_intraday("QQQ", "15m", tmp_path)
    by_day = pd.Series(out.index.time, index=out.index).groupby(out.index.date).agg(["count", "last"])
    assert by_day.loc[pd.Timestamp("2026-11-27").date(), "last"] == time(12, 45)
    assert by_day.loc[pd.Timestamp("2026-11-27").date(), "count"] == 3
    assert by_day.loc[pd.Timestamp("2026-11-30").date(), "count"] == 7
