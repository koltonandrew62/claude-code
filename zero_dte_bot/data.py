"""Market data for the backtester: QQQ intraday bars and daily VXN.

    python data.py            download / update the cache in data/

Free data from Yahoo Finance: 5-minute bars for the last 60 days, hourly bars
for the last ~730 days, daily VXN (Nasdaq-100 volatility index) for 5 years.
Each run merges new bars into the cached CSVs, so running it every week or so
keeps growing the 5-minute history past 60 days.

You can also drop in your own bars (e.g. exported from thinkorswim) as a CSV
with columns time,open,high,low,close,volume and time in US/Eastern
("2026-12-01 09:35"). Bars are labeled by their START time.
"""
from __future__ import annotations

import csv
import json
import os
import sys
import urllib.request
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(HERE, "data")
SESSION_OPEN = 9 * 60 + 30      # minutes after midnight, US/Eastern
SESSION_CLOSE = 16 * 60


# ---------------------------------------------------------------- time zone --
def _nth_sunday(year: int, month: int, n: int) -> date:
    d = date(year, month, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)        # first Sunday
    return d + timedelta(weeks=n - 1)


def utc_to_eastern(ts: float) -> datetime:
    """Epoch seconds -> naive US/Eastern time (US daylight-saving rules since
    2007), without needing a time-zone database (Windows has none)."""
    utc = datetime.fromtimestamp(ts, timezone.utc).replace(tzinfo=None)
    y = utc.year
    dst_start = datetime.combine(_nth_sunday(y, 3, 2), datetime.min.time()) \
        + timedelta(hours=7)                           # 2:00 EST = 7:00 UTC
    dst_end = datetime.combine(_nth_sunday(y, 11, 1), datetime.min.time()) \
        + timedelta(hours=6)                           # 2:00 EDT = 6:00 UTC
    offset = 4 if dst_start <= utc < dst_end else 5
    return utc - timedelta(hours=offset)


# --------------------------------------------------------------------- bars --
@dataclass
class Bar:
    t: datetime          # bar START, US/Eastern
    o: float
    h: float
    l: float
    c: float
    v: float

    @property
    def minute(self) -> int:
        return self.t.hour * 60 + self.t.minute


@dataclass
class Day:
    """One regular session inside a Series."""
    date: date
    first: int           # index of the first bar in Series.bars
    last: int            # index of the last bar
    close_minute: int    # 16:00, or 13:00 on half days
    open: float
    prev_close: float | None = None
    prev_high: float | None = None
    prev_low: float | None = None
    iv: float | None = None          # VXN close of the prior day, as 0.30
    tradable: bool = True            # False on half days and days missing bars


@dataclass
class Series:
    symbol: str
    minutes: int                     # bar length
    bars: list[Bar]
    days: list[Day] = field(default_factory=list)

    def day_of(self, i: int) -> Day:
        return self.days[self._day_index[i]]

    def build_days(self, vxn: dict[date, float] | None = None) -> "Series":
        self.days = []
        self._day_index: list[int] = []
        start = 0
        for i in range(1, len(self.bars) + 1):
            if i == len(self.bars) or self.bars[i].t.date() != self.bars[start].t.date():
                day_bars = self.bars[start:i]
                half = day_bars[-1].minute <= 13 * 60      # 13:00 early close
                close = 13 * 60 if half else SESSION_CLOSE
                expected = -(-(close - SESSION_OPEN) // self.minutes)
                d = Day(day_bars[0].t.date(), start, i - 1, close, day_bars[0].o)
                d.tradable = not half and len(day_bars) >= expected \
                    and day_bars[0].minute == SESSION_OPEN
                if self.days and self.days[-1].tradable:
                    p = self.days[-1]
                    pb = self.bars[p.first:p.last + 1]
                    d.prev_close = pb[-1].c
                    d.prev_high = max(b.h for b in pb)
                    d.prev_low = min(b.l for b in pb)
                if vxn:
                    d.iv = _prior_value(vxn, d.date)
                self._day_index += [len(self.days)] * (i - start)
                self.days.append(d)
                start = i
        return self


def _prior_value(daily: dict[date, float], d: date) -> float | None:
    for k in range(1, 8):
        v = daily.get(d - timedelta(days=k))
        if v is not None:
            return v / 100
    return None


# ----------------------------------------------------------------- download --
def _yahoo(symbol: str, interval: str, rng: str) -> list[tuple[float, ...]]:
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
           f"?interval={interval}&range={rng}&includePrePost=false")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        r = json.load(resp)["chart"]["result"][0]
    q = r["indicators"]["quote"][0]
    rows = []
    for k, ts in enumerate(r.get("timestamp") or []):
        vals = (q["open"][k], q["high"][k], q["low"][k], q["close"][k])
        if None in vals:
            continue
        rows.append((ts, *vals, q["volume"][k] or 0))
    return rows


def _cache_path(name: str) -> str:
    return os.path.join(DATA_DIR, f"{name}.csv")


def _merge_save(name: str, rows: dict[str, list[str]]) -> int:
    path = _cache_path(name)
    merged = {}
    if os.path.exists(path):
        with open(path, newline="") as fh:
            for row in csv.reader(fh):
                if row and row[0] != "time":
                    merged[row[0]] = row
    merged.update(rows)
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(path, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["time", "open", "high", "low", "close", "volume"])
        for k in sorted(merged):
            w.writerow(merged[k])
    return len(merged)


def update(symbol: str = "QQQ") -> None:
    for interval, rng, minutes in (("5m", "60d", 5), ("1h", "730d", 60)):
        rows = {}
        for ts, o, h, l, c, v in _yahoo(symbol, interval, rng):
            t = utc_to_eastern(ts)
            m = t.hour * 60 + t.minute
            if SESSION_OPEN <= m < SESSION_CLOSE and t.weekday() < 5:
                key = t.strftime("%Y-%m-%d %H:%M")
                rows[key] = [key, f"{o:.4f}", f"{h:.4f}", f"{l:.4f}",
                             f"{c:.4f}", f"{v:.0f}"]
        n = _merge_save(f"{symbol}_{interval}", rows)
        print(f"{symbol} {interval}: {n:,} bars cached")
    rows = {}
    for ts, o, h, l, c, v in _yahoo("%5EVXN", "1d", "5y"):
        key = utc_to_eastern(ts).strftime("%Y-%m-%d")
        rows[key] = [key, f"{o:.2f}", f"{h:.2f}", f"{l:.2f}", f"{c:.2f}", "0"]
    print(f"VXN 1d: {_merge_save('VXN_1d', rows):,} days cached")


# --------------------------------------------------------------------- load --
def load_bars(path: str, symbol: str = "QQQ", minutes: int | None = None) -> Series:
    bars = []
    with open(path, newline="") as fh:
        for row in csv.DictReader(fh):
            t = datetime.strptime(row["time"].strip()[:16], "%Y-%m-%d %H:%M")
            bars.append(Bar(t, float(row["open"]), float(row["high"]),
                            float(row["low"]), float(row["close"]),
                            float(row.get("volume") or 0)))
    bars.sort(key=lambda b: b.t)
    if minutes is None:
        gaps = sorted((b.t - a.t).seconds // 60 for a, b in zip(bars, bars[1:])
                      if a.t.date() == b.t.date())
        minutes = gaps[len(gaps) // 2] if gaps else 5
    return Series(symbol, minutes, bars)


def load_daily(path: str) -> dict[date, float]:
    out = {}
    with open(path, newline="") as fh:
        for row in csv.DictReader(fh):
            out[datetime.strptime(row["time"][:10], "%Y-%m-%d").date()] = float(row["close"])
    return out


def load(interval: str = "5m", symbol: str = "QQQ") -> Series:
    """Cached bars with each day's prior-day levels and implied volatility."""
    path = _cache_path(f"{symbol}_{interval}")
    if not os.path.exists(path):
        sys.exit(f"No cached data at {path}. Run:  python data.py")
    vxn_path = _cache_path("VXN_1d")
    vxn = load_daily(vxn_path) if os.path.exists(vxn_path) else None
    return load_bars(path, symbol).build_days(vxn)


if __name__ == "__main__":
    update()
