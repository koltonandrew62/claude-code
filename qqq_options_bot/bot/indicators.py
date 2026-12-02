"""Causal indicators: market direction, support/resistance, statistics.

Every column for bar i uses only information available at the close of
bar i (prior-day values are shifted a full day). The backtester enters at
the *next* bar's open, so nothing here may peek forward.
"""
from __future__ import annotations

from datetime import time

import numpy as np
import pandas as pd


def ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=n, adjust=False).mean()


def rsi(close: pd.Series, n: int = 14) -> pd.Series:
    d = close.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    rs = up / dn.replace(0, np.nan)
    return 100 - 100 / (1 + rs)


def true_range(df: pd.DataFrame) -> pd.Series:
    pc = df["close"].shift(1)
    return pd.concat([df["high"] - df["low"], (df["high"] - pc).abs(), (df["low"] - pc).abs()], axis=1).max(axis=1)


def daily_levels(daily: pd.DataFrame) -> pd.DataFrame:
    """Levels known before the session of each date (all from prior days)."""
    d = daily.copy()
    out = pd.DataFrame(index=d.index)
    h, l, c = d["high"], d["low"], d["close"]
    p = (h + l + c) / 3
    lv = pd.DataFrame(
        {
            "pdh": h,
            "pdl": l,
            "pdc": c,
            "pivot": p,
            "r1": 2 * p - l,
            "s1": 2 * p - h,
            "r2": p + (h - l),
            "s2": p - (h - l),
            "d_ema20": ema(c, 20),
            "d_ema50": ema(c, 50),
            "d_sma200": c.rolling(200, min_periods=50).mean(),
            "d_atr14": true_range(d).rolling(14, min_periods=5).mean(),
            "d_ret5": c.pct_change(5),
            "d_hi20": h.rolling(20, min_periods=5).max(),
            "d_lo20": l.rolling(20, min_periods=5).min(),
        }
    )
    # Shift one row so that the row for date D holds values through D-1.
    out = lv.shift(1)
    return out


def build_features(
    bars: pd.DataFrame,
    daily: pd.DataFrame,
    vol_index: pd.Series,
    interval_min: int,
    opening_range_min: int = 30,
    swing_k: int = 2,
) -> pd.DataFrame:
    f = bars.copy()
    dates = pd.DatetimeIndex(f.index.date)
    f["date"] = dates
    f["tod"] = f.index.time
    mins = (f.index.hour - 9) * 60 + f.index.minute - 30
    f["min_from_open"] = mins
    f["bar_in_day"] = f.groupby("date").cumcount()

    # --- prior-day levels & daily trend --------------------------------
    lv = daily_levels(daily)
    lv_aligned = lv.reindex(dates)
    lv_aligned.index = f.index
    f = pd.concat([f, lv_aligned], axis=1)

    vi = vol_index.copy()
    vi.index = pd.DatetimeIndex(vi.index)
    vi_prev = vi.shift(1).reindex(dates, method="ffill")
    f["vix_prev"] = vi_prev.values / 100.0  # prior-day close, as a decimal IV

    # --- intraday VWAP & bands ----------------------------------------
    tp = (f["high"] + f["low"] + f["close"]) / 3
    vol = f["volume"].replace(0, np.nan).fillna(1.0)
    cum_pv = (tp * vol).groupby(f["date"]).cumsum()
    cum_v = vol.groupby(f["date"]).cumsum()
    f["vwap"] = cum_pv / cum_v
    dev = f["close"] - f["vwap"]
    f["vwap_dev_std"] = dev.groupby(f["date"]).transform(lambda s: s.expanding(min_periods=2).std())

    # --- trend on the bar timeframe -----------------------------------
    f["ema_fast"] = ema(f["close"], 9)
    f["ema_slow"] = ema(f["close"], 21)
    f["rsi"] = rsi(f["close"], 14)
    f["atr"] = true_range(f).rolling(14, min_periods=3).mean()
    f["ret1"] = f["close"].pct_change()
    f["rv"] = f["ret1"].rolling(20, min_periods=5).std()  # per-bar realized vol

    # --- opening range (known only after it completes) -----------------
    in_or = f["min_from_open"] < opening_range_min
    orh = f["high"].where(in_or).groupby(f["date"]).transform("max")
    orl = f["low"].where(in_or).groupby(f["date"]).transform("min")
    or_done = (f["min_from_open"] + interval_min) >= opening_range_min
    # Values become usable on the bar whose close ends the range.
    f["orh"] = orh.where(or_done)
    f["orl"] = orl.where(or_done)

    # --- session high/low so far ---------------------------------------
    f["sess_high"] = f["high"].groupby(f["date"]).cummax()
    f["sess_low"] = f["low"].groupby(f["date"]).cummin()

    # --- confirmed swing highs / lows (fractal pivots) ------------------
    k = swing_k
    win = 2 * k + 1
    is_ph = f["high"] == f["high"].rolling(win, center=True).max()
    is_pl = f["low"] == f["low"].rolling(win, center=True).min()
    # A pivot at bar j is only known at bar j+k -> shift by k.
    f["swing_high"] = f["high"].where(is_ph).shift(k).ffill()
    f["swing_low"] = f["low"].where(is_pl).shift(k).ffill()

    # --- direction scores ---------------------------------------------
    f["daily_bias"] = np.sign(f["pdc"] - f["d_ema20"]).fillna(0) + np.sign(f["d_ema20"] - f["d_ema50"]).fillna(0)
    f["intraday_bias"] = np.sign(f["close"] - f["vwap"]).fillna(0) + np.sign(f["ema_fast"] - f["ema_slow"]).fillna(0)
    f["z_vwap"] = dev / f["vwap_dev_std"].replace(0, np.nan)

    return f


LEVEL_COLS = ["pdh", "pdl", "pdc", "pivot", "r1", "s1", "r2", "s2", "orh", "orl", "vwap", "swing_high", "swing_low"]


def nearest_levels(f: pd.DataFrame, cols: list[str] = LEVEL_COLS, round_step: float | None = 5.0) -> pd.DataFrame:
    """Nearest support (below close) and resistance (above close) per bar."""
    px = f["close"].to_numpy()
    mat = f[cols].to_numpy(dtype=float)
    if round_step:
        lo = np.floor(px / round_step) * round_step
        hi = lo + round_step
        mat = np.column_stack([mat, lo, hi])
    below = np.where(mat < px[:, None], mat, -np.inf)
    above = np.where(mat > px[:, None], mat, np.inf)
    sup = below.max(axis=1)
    res = above.min(axis=1)
    sup[np.isinf(sup)] = np.nan
    res[np.isinf(res)] = np.nan
    return pd.DataFrame({"support": sup, "resistance": res}, index=f.index)
