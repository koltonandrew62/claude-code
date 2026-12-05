"""Premarket high / low (PMH / PML) levels, shared by backtests and the live bot.

The premarket is 04:00-09:30 ET. A bar counts only if it ends by 09:30
(start + bar length <= 09:30), so the levels are known at the 09:30 open and
using them on any regular-session bar is free of look-ahead.

Backtests read extended-hours bar files (data/QQQ_<interval>_ext.csv.gz,
downloaded with yfinance prepost=True). The live bot asks Schwab for the
same window with extended hours on (see SchwabBroker.premarket_bars).
"""
from __future__ import annotations

from datetime import time
from pathlib import Path

import numpy as np
import pandas as pd

from bot.data import DATA_DIR, _read

PM_START = time(4, 0)
PM_END = time(9, 30)
LEVEL_COLS = ("pmh", "pml", "pm_last", "pm_bars")


def load_extended(symbol: str = "QQQ", interval: str = "15m", data_dir: Path = DATA_DIR) -> pd.DataFrame:
    """All bars (premarket, regular, after-hours), index = bar start in US/Eastern."""
    df = _read(Path(data_dir) / f"{symbol}_{interval}_ext.csv.gz")
    return df.dropna(subset=["open", "high", "low", "close"])


def _bar_minutes(df: pd.DataFrame) -> int:
    d = df.index.to_series().diff().dropna()
    d = d[(d > pd.Timedelta(0)) & (d < pd.Timedelta(hours=2))]
    return int(d.mode().iloc[0].total_seconds() // 60) if len(d) else 1


def premarket_bars(df: pd.DataFrame, bar_minutes: int | None = None, start: time = PM_START) -> pd.DataFrame:
    """Bars that start at or after `start` (04:00 by default) and end by 09:30 ET.

    A bar ends at start + bar length, or earlier if the next bar starts
    sooner (Yahoo's hourly 09:00 bar covers only 09:00-09:30)."""
    if df.empty:
        return df
    df = df.sort_index()
    n = bar_minutes or _bar_minutes(df)
    s = pd.Series(df.index, index=df.index)
    nxt = s.shift(-1)
    end = s + pd.Timedelta(minutes=n)
    cut = nxt.notna() & (nxt.dt.normalize() == s.dt.normalize()) & (nxt < end)
    end = end.where(~cut, nxt)
    day_930 = s.dt.normalize() + pd.Timedelta(hours=PM_END.hour, minutes=PM_END.minute)
    t = s.dt.time
    keep = (t >= start) & (t < PM_END) & (end <= day_930)
    return df[keep.to_numpy()]


def premarket_levels(df: pd.DataFrame, bar_minutes: int | None = None, start: time = PM_START) -> pd.DataFrame:
    """One row per date (naive midnight index): pmh, pml, pm_last (last
    premarket close) and pm_bars (number of premarket bars). `start` can be
    moved to 07:00 to match a broker whose extended hours begin then."""
    pm = premarket_bars(df, bar_minutes, start)
    if pm.empty:
        return pd.DataFrame(columns=list(LEVEL_COLS), index=pd.DatetimeIndex([], name="date"))
    g = pm.groupby(pd.DatetimeIndex(pm.index.date))
    out = pd.DataFrame({
        "pmh": g["high"].max(),
        "pml": g["low"].min(),
        "pm_last": g["close"].last(),
        "pm_bars": g["close"].size().astype(float),
    })
    out.index = pd.DatetimeIndex(out.index, name="date")
    return out


def add_premarket_levels(f: pd.DataFrame, levels: pd.DataFrame) -> pd.DataFrame:
    """Copy of the feature table with pmh / pml / pm_last / pm_bars columns,
    matched by session date (NaN on days without premarket data)."""
    out = f.copy()
    dates = pd.DatetimeIndex(out.index.date)
    lv = levels.reindex(dates) if len(levels) else pd.DataFrame(index=dates, columns=list(LEVEL_COLS))
    for c in LEVEL_COLS:
        out[c] = lv[c].to_numpy(dtype=float) if c in lv else np.nan
    return out
