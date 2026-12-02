"""VWAP mean reversion: fade stretched moves at support / resistance on
range days, with a quick target back toward VWAP.

Idea
----
On a rotational ("range") day QQQ tends to return to its volume-weighted
average price. When price is stretched far from VWAP (in units of the prior
14-day ATR, and as a z-score of today's VWAP deviations, with RSI agreeing),
runs into a known support / resistance level and the bar closes back off
its extreme, the strategy buys the option that profits from the snap back:

    stretched below VWAP at support, bar closes off its low   -> CALL
    stretched above VWAP at resistance, bar closes off its high -> PUT

The target is part of the way back to VWAP (`tgt_frac` of the distance);
the stop sits just beyond the bar's extreme; a time stop (`exits.max_hold_min`)
keeps trades short, and any open trade is closed as soon as a bar closes
back across VWAP (the reversion is done).

Range-day filter (all causal, known at the close of the signal bar):
    * the day's range so far is at most `srng_max` x the prior 14-day ATR
      (the day has not expanded into a trend),
    * the distance from today's open is at most `eff_max` of the day's range
      so far (price has rotated rather than sitting at the end of a one-way
      move),
    * the opening gap is at most `gap_max` x ATR (large gaps tend to trend),
    * optionally (`need_cross`) price must already have closed on the other
      side of VWAP earlier today (two-sided trade).

Levels used for support / resistance: prior-day high / low / close, floor
pivots (P, R1, S1, R2, S2), the opening range, confirmed swing highs / lows
and round $5 numbers. VWAP itself is the target, not a level.

Everything is expressed in minutes or in ATR units, so the same parameters
mean the same thing on 1-hour and 5-minute bars (the z-score and RSI are the
exceptions: they are computed per bar by bot.indicators). Row i uses only
data up to the close of bar i; the engine fills at the open of bar i+1.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

LEVELS = ["pdh", "pdl", "pdc", "pivot", "r1", "s1", "r2", "s2", "orh", "orl", "swing_high", "swing_low"]

# Defaults = the combination picked on TRAIN (2024-01-04..2025-06-30, 1h bars)
# by scripts/research_vwap_reversion.py. Every combination tried lost money
# on TRAIN; these were the least bad (see results/vwap_reversion.json).
DEFAULTS = dict(
    stretch_min=0.25,  # |close - VWAP| / prior-day ATR14 at least this
    z_min=1.0,  # |z_vwap| at least this (0 disables)
    rsi_lo=40.0,  # calls need RSI <= rsi_lo (100 disables)
    rsi_hi=60.0,  # puts need RSI >= rsi_hi (0 disables)
    level_atr=0.10,  # bar extreme within this many ATRs of a S/R level (None = no level needed)
    round_step=5.0,  # round-number levels every $5 (0 disables)
    rej_min=0.0,  # calls: close in the top (1 - rej_min) of the bar's range; puts mirrored (0 = off)
    srng_max=1.2,  # range-day filter: session range so far <= srng_max * ATR14
    eff_max=0.8,  # range-day filter: |close - day open| <= eff_max * session range so far
    gap_max=0.75,  # range-day filter: |day open - prior close| <= gap_max * ATR14
    need_cross=False,  # range-day filter: price closed on the other side of VWAP earlier today
    first_min=15,  # earliest signal-bar END, minutes after 09:30
    last_min=315,  # latest signal-bar END, minutes after 09:30 (315 = 14:45)
    tgt_frac=1.0,  # target = close + tgt_frac * (VWAP - close)
    stop_atr=0.10,  # stop = bar extreme -/+ stop_atr * ATR14
    onset_only=True,  # signal only on the first bar of a run of signal bars (no chasing after a stop)
    vwap_exit=True,  # close the trade when a bar closes back across VWAP
    direction="both",  # "both", "calls", "puts"
)

DEFAULT_EXITS = dict(
    tp_pct=None,
    sl_pct=0.40,
    max_hold_min=60,
    use_underlying_levels=True,
    exit_on_opposite=True,
)


def default_exits(**over) -> ExitRules:
    return ExitRules(**{**DEFAULT_EXITS, **over})


class VWAPReversion(Strategy):
    def __init__(self, params: dict | None = None, exits: ExitRules | None = None, tier_order=None):
        super().__init__(
            name="vwap_reversion",
            params={**DEFAULTS, **(params or {})},
            exits=exits or default_exits(),
            # Near-the-money one-contract tier first: smallest spread / theta
            # cost relative to delta; cheap OTM options were far worse.
            tier_order=tier_order or ("atm", "mid", "low", "cheap"),
        )

    # ------------------------------------------------------------------
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = f.index.to_series().diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.mode().iloc[0].total_seconds() // 60)

    def levels_touched(self, f: pd.DataFrame) -> tuple[pd.Series, pd.Series]:
        """(support_ok, resistance_ok): the bar's low (high) came within
        level_atr * ATR of a level and the bar closed on the far side of it."""
        p = self.params
        if p["level_atr"] is None:
            t = pd.Series(True, index=f.index)
            return t, t
        atr = f["d_atr14"]
        low, high, close = f["low"].to_numpy(), f["high"].to_numpy(), f["close"].to_numpy()
        cols = [c for c in LEVELS if c in f.columns]
        lv = f[cols].to_numpy(dtype=float)
        if p["round_step"]:
            step = float(p["round_step"])
            lo_r = np.floor(low / step) * step
            hi_r = np.ceil(high / step) * step
            lv = np.column_stack([lv, lo_r, lo_r + step, hi_r, hi_r - step])
        tol = (p["level_atr"] * atr).to_numpy()[:, None]
        lo_a, hi_a, c_a = low[:, None], high[:, None], close[:, None]
        with np.errstate(invalid="ignore"):
            sup_hit = (lv >= lo_a - tol) & (lv <= lo_a + tol) & (c_a > lv)
            res_hit = (lv >= hi_a - tol) & (lv <= hi_a + tol) & (c_a < lv)
        return pd.Series(sup_hit.any(axis=1), index=f.index), pd.Series(res_hit.any(axis=1), index=f.index)

    def range_day(self, f: pd.DataFrame) -> pd.Series:
        p = self.params
        atr = f["d_atr14"]
        # today's first open, carried forward (known from the first bar on)
        day_open = f["open"].where(f["bar_in_day"] == 0).groupby(f["date"]).ffill()
        span = (f["sess_high"] - f["sess_low"]).where(f["sess_high"] > f["sess_low"])
        srng = span / atr
        eff = ((f["close"] - day_open).abs() / span).fillna(1.0)
        gap = (day_open - f["pdc"]).abs() / atr
        return (srng <= p["srng_max"]) & (eff <= p["eff_max"]) & (gap <= p["gap_max"])

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        im = self._interval(f)
        atr = f["d_atr14"]
        close, high, low = f["close"], f["high"], f["low"]
        vwap = f["vwap"]
        date = f["date"]

        stretch = (close - vwap) / atr
        z = f["z_vwap"]
        rsi = f["rsi"]
        rng = (high - low).where(high > low)
        pos_in_bar = ((close - low) / rng).fillna(0.5)

        sup_ok, res_ok = self.levels_touched(f)
        rday = self.range_day(f)
        if p["need_cross"]:
            above = (close > vwap).astype(int)
            below = (close < vwap).astype(int)
            # closes on each side of VWAP earlier today (current bar excluded)
            cross_call = (above.groupby(date).cumsum() - above) > 0
            cross_put = (below.groupby(date).cumsum() - below) > 0
        else:
            cross_call = cross_put = pd.Series(True, index=f.index)

        end_min = f["min_from_open"] + im  # signal bar's END, minutes after 09:30
        in_time = (end_min >= p["first_min"]) & (end_min <= p["last_min"])

        call_tgt = close + p["tgt_frac"] * (vwap - close)
        put_tgt = close - p["tgt_frac"] * (close - vwap)
        call_stp = low - p["stop_atr"] * atr
        put_stp = high + p["stop_atr"] * atr

        base = in_time & rday & atr.notna() & vwap.notna()
        z_call = (z <= -p["z_min"]) if p["z_min"] else pd.Series(True, index=f.index)
        z_put = (z >= p["z_min"]) if p["z_min"] else pd.Series(True, index=f.index)
        go_call = (base & (stretch <= -p["stretch_min"]) & z_call & (rsi <= p["rsi_lo"]) & sup_ok
                   & (pos_in_bar >= p["rej_min"]) & cross_call)
        go_put = (base & (stretch >= p["stretch_min"]) & z_put & (rsi >= p["rsi_hi"]) & res_ok
                  & (pos_in_bar <= 1 - p["rej_min"]) & cross_put)
        go_call = go_call.fillna(False).astype(bool)
        go_put = go_put.fillna(False).astype(bool)
        if p["direction"] == "calls":
            go_put[:] = False
        elif p["direction"] == "puts":
            go_call[:] = False
        if p["onset_only"]:
            # first bar of a run only (previous bar, same day, had no same-side signal)
            same_day = date.eq(date.shift(1))
            go_call = go_call & ~(go_call.shift(1, fill_value=False) & same_day)
            go_put = go_put & ~(go_put.shift(1, fill_value=False) & same_day)

        out = pd.DataFrame(index=f.index)
        out["signal"] = np.where(go_call, 1, np.where(go_put, -1, 0))
        out["u_target"] = np.where(go_call, call_tgt, np.where(go_put, put_tgt, np.nan))
        out["u_stop"] = np.where(go_call, call_stp, np.where(go_put, put_stp, np.nan))
        if p["vwap_exit"]:
            out["exit_call"] = (close >= vwap).to_numpy()
            out["exit_put"] = (close <= vwap).to_numpy()
        return out
