"""Loading price history for backtests (CSV cache or yfinance)."""
from __future__ import annotations

from pathlib import Path

import pandas as pd

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
ET = "America/New_York"


def _read(path: Path, daily: bool = False) -> pd.DataFrame:
    df = pd.read_csv(path)
    ts_col = df.columns[0]
    if daily:  # the session date is the date as written, whatever the offset
        idx = pd.to_datetime(df[ts_col].astype(str).str[:10])
    else:
        idx = pd.to_datetime(df[ts_col], utc=True).dt.tz_convert(ET)
    df = df.drop(columns=[ts_col])
    df.index = pd.DatetimeIndex(idx, name="ts")
    keep = [c for c in ["Open", "High", "Low", "Close", "Volume"] if c in df.columns]
    df = df[keep].rename(columns=str.lower)
    return df.sort_index()


def load_intraday(symbol: str = "QQQ", interval: str = "1h", data_dir: Path = DATA_DIR) -> pd.DataFrame:
    """Regular-session intraday bars, index = bar start time in US/Eastern."""
    df = _read(data_dir / f"{symbol}_{interval}.csv.gz")
    t = df.index.time
    from datetime import time
    df = df[(t >= time(9, 30)) & (t < time(16, 0))]
    df = df[df["volume"].fillna(0) >= 0]
    # Early-close days (13:00 ET) in extended-hours files carry zero-volume
    # after-hours bars from 13:00 that look like regular-session bars: drop
    # bars from 13:00 on any day whose bars from 13:00 all have zero volume.
    late = pd.Series(df.index.time >= time(13, 0), index=df.index)
    vol0 = df["volume"].fillna(0) <= 0
    day = pd.Series(df.index.date, index=df.index)
    late_traded = (late & ~vol0).groupby(day).transform("any")
    has_late = late.groupby(day).transform("any")
    df = df[~(late & has_late & ~late_traded)]
    # Drop sessions whose first bar is not the 09:30 open (missing data).
    first = pd.Series(df.index.time, index=df.index).groupby(df.index.date).transform("first")
    df = df[first.to_numpy() == time(9, 30)]
    return df.dropna(subset=["open", "high", "low", "close"])


def load_daily(symbol: str = "QQQ", data_dir: Path = DATA_DIR) -> pd.DataFrame:
    df = _read(data_dir / f"{symbol}_1d.csv.gz", daily=True)
    df.index = pd.DatetimeIndex(df.index, name="date")
    return df


def load_vol_index(name: str = "VXN", data_dir: Path = DATA_DIR) -> pd.Series:
    """Daily close of a volatility index (VXN for QQQ), in percent."""
    df = load_daily(name, data_dir)
    return df["close"].rename(name)


def interval_minutes(bars: pd.DataFrame) -> int:
    d = bars.index.to_series().diff().dropna()
    d = d[d < pd.Timedelta(hours=2)]
    return int(d.mode().iloc[0].total_seconds() // 60)


def fetch_yfinance(symbol: str, interval: str, period: str) -> pd.DataFrame:
    """Download fresh bars with yfinance (needs network access to Yahoo)."""
    import yfinance as yf

    d = yf.Ticker(symbol).history(period=period, interval=interval, auto_adjust=False)
    return d
