"""VWAP mean reversion: fade stretched moves at support / resistance on
range days, with a quick target back toward VWAP.

Idea
----
On a rotational ("range") day QQQ keeps returning to its volume-weighted
average price. When price is stretched far from VWAP (in units of the prior
days' ATR and in z-score of today's VWAP deviations), runs into a known
support / resistance level and the bar closes back off its extreme, the
strategy buys the option that profits from the snap back:

    stretched below VWAP at support, bar closes up   -> CALL
    stretched above VWAP at resistance, bar closes down -> PUT

The target is part of the way back to VWAP (`tgt_frac` of the distance);
the stop sits just beyond the bar's extreme. Trades are short (time stop
`hold_min`), so several can be taken per day on fine bars.

Range-day filter (all causal, known at the close of the signal bar):
    * the day's range so far is at most `srng_max` x the prior 14-day ATR
      (the day has not expanded into a trend),
    * the move from today's open is at most `eff_max` of the day's range
      so far (price has rotated back rather than closing at the extreme of
      a one-way move),
    * the opening gap is at most `gap_max` x ATR (big gaps tend to trend),
    * optionally, price must already have closed on the other side of VWAP
      earlier today (`need_cross`): two-sided trade.

Everything is expressed in minutes or in ATR units, so the same parameters
mean the same thing on 1-hour and 5-minute bars. Row i uses only data up to
the close of bar i; the engine fills at the open of bar i+1.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

LEVELS = ["pdh", "pdl", "pdc", "pivot", "r1", "s1", "r2", "s2", "orh", "orl", "swing_high", "swing_low"]

DEFAULTS = dict(
    stretch_min=0.25,  # |close - VWAP| / prior-day ATR14 at least this
    z_min=1.0,  # |z_vwap| at least this (0 disables)
    rsi_lo=45.0,  # calls need RSI <= rsi_lo (100 disables)
    rsi_hi=55.0,  # puts need RSI >= rsi_hi (0 disables)
    level_atr=0.10,  # bar extreme within this many ATRs of a S/R level (None = no level needed)
    round_step=5.0,  # round-number levels every $5 (0 disables)
    rej_min=0.5,  # bar must close in the upper (calls) / lower (puts) part of its range
    srng_max=1.0,  # range-day filter: session range so far <= srng_max * ATR14
    eff_max=0.7,  # range-day filter: |close - day open| <= eff_max * session range
    gap_max=0.5,  # range-day filter: |day open - prior close| <= gap_max * ATR14
    need_cross=False,  # range-day filter: price closed on the other side of VWAP earlier today
    first_min=15,  # earliest signal bar END, minutes after 09:30
    last_min=315,  # latest signal bar END, minutes after 09:30 (315 = 14:45)
    tgt_frac=1.0,  # target = close + tgt_frac * (VWAP - close)
    stop_atr=0.10,  # stop = bar extreme -/+ stop_atr * ATR14
    min_rr=0.0,  # minimum (target distance / stop distance)
    direction="both",  # "both", "calls", "puts"
)

DEFAULT_EXITS = dict(
    tp_pct=None,
    sl_pct=0.40,
    max_hold_min=60,
    use_underlying_levels=True,
    exit_on_opposite=True,
)


class VWAPReversion(Strategy):
    def __init__(self, params: dict | None = None, exits: ExitRules | None = None, tier_order=None):
        super().__init__(
            name="vwap_reversion",
            params={**DEFAULTS, **(params or {})},
            exits=exits or ExitRules(**DEFAULT_EXITS),
            tier_order=tier_order or ("atm", "mid", "low", "cheap"),
        )

    # ------------------------------------------------------------------
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = f.index.to_series().diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.mode().iloc[0].total_seconds() // 60)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        im = self._interval(f)
        atr = f["d_atr14"]
        close, high, low, opn = f["close"], f["high"], f["low"], f["open"]
        vwap = f["vwap"]
        date = f["date"]

        stretch = (close - vwap) / atr
        z = f["z_vwap"]
        rsi = f["rsi"]
        rng = (high - low).where(high > low)
        pos_in_bar = ((close - low) / rng).fillna(0.5)

        # --- support / resistance touch with a close back inside --------
        if p["level_atr"] is None:
            sup_ok = pd.Series(True, index=f.index)
            res_ok = pd.Series(True, index=f.index)
        else:
            cols = [c for c in LEVELS if c in f.columns]
            lv = f[cols].to_numpy(dtype=float)
            if p["round_step"]:
                step = float(p["round_step"])
                lo_r = np.floor(low.to_numpy() / step) * step
                hi_r = np.ceil(high.to_numpy() / step) * step
                lv = np.column_stack([lv, lo_r, lo_r + step, hi_r, hi_r - step])
            tol = (p["level_atr"] * atr).to_numpy()[:, None]
            lo_a, hi_a, c_a = low.to_numpy()[:, None], high.to_numpy()[:, None], close.to_numpy()[:, None]
            with np.errstate(invalid="ignore"):
                # support: the low reached (or came within tol of) a level and the bar closed above it
                sup_hit = (lv >= lo_a - tol) & (lv <= lo_a + tol) & (c_a > lv)
                # resistance: the high reached a level and the bar closed below it
                res_hit = (lv >= hi_a - tol) & (lv <= hi_a + tol) & (c_a < lv)
            sup_ok = pd.Series(sup_hit.any(axis=1), index=f.index)
            res_ok = pd.Series(res_hit.any(axis=1), index=f.index)

        # --- range-day filter --------------------------------------------
        # today's first open, carried forward (known from the first bar on)
        day_open = opn.where(f["bar_in_day"] == 0).groupby(date).ffill()
        srng = (f["sess_high"] - f["sess_low"]) / atr
        eff = (close - day_open).abs() / (f["sess_high"] - f["sess_low"]).where(f["sess_high"] > f["sess_low"])
        gap = (day_open - f["pdc"]).abs() / atr
        range_day = (srng <= p["srng_max"]) & (eff.fillna(1.0) <= p["eff_max"]) & (gap <= p["gap_max"])
        if p["need_cross"]:
            above = (close > vwap).astype(int)
            below = (close < vwap).astype(int)
            # closes on each side of VWAP so far today, excluding the current bar
            prev_above = above.groupby(date).cumsum() - above
            prev_below = below.groupby(date).cumsum() - below
            cross_call = prev_above > 0  # was above VWAP earlier, now stretched below
            cross_put = prev_below > 0
        else:
            cross_call = cross_put = pd.Series(True, index=f.index)

        # --- time window (bar END in minutes after the open) --------------
        end_min = f["min_from_open"] + im
        in_time = (end_min >= p["first_min"]) & (end_min <= p["last_min"])

        # --- targets / stops ---------------------------------------------
        call_tgt = close + p["tgt_frac"] * (vwap - close)
        put_tgt = close - p["tgt_frac"] * (close - vwap)
        call_stp = low - p["stop_atr"] * atr
        put_stp = high + p["stop_atr"] * atr
        call_rr = (call_tgt - close) / (close - call_stp)
        put_rr = (close - put_tgt) / (put_stp - close)

        base = in_time & range_day & atr.notna() & vwap.notna()
        go_call = (
            base
            & (stretch <= -p["stretch_min"])
            & ((z <= -p["z_min"]) if p["z_min"] else True)
            & (rsi <= p["rsi_lo"])
            & sup_ok
            & (pos_in_bar >= p["rej_min"])
            & cross_call
            & (call_rr >= p["min_rr"])
        )
        go_put = (
            base
            & (stretch >= p["stretch_min"])
            & ((z >= p["z_min"]) if p["z_min"] else True)
            & (rsi >= p["rsi_hi"])
            & res_ok
            & (pos_in_bar <= 1 - p["rej_min"])
            & cross_put
            & (put_rr >= p["min_rr"])
        )
        if p["direction"] == "calls":
            go_put = go_put & False
        elif p["direction"] == "puts":
            go_call = go_call & False
        go_call = go_call.fillna(False).astype(bool)
        go_put = go_put.fillna(False).astype(bool)

        out = pd.DataFrame(index=f.index)
        out["signal"] = np.where(go_call, 1, np.where(go_put, -1, 0))
        out["u_target"] = np.where(go_call, call_tgt, np.where(go_put, put_tgt, np.nan))
        out["u_stop"] = np.where(go_call, call_stp, np.where(go_put, put_stp, np.nan))
        # Leave as soon as price is back at VWAP (the reversion is done).
        out["exit_call"] = (close >= vwap).to_numpy()
        out["exit_put"] = (close <= vwap).to_numpy()
        return out
