"""Baseline: trade with the market's direction from support / resistance.

CALL when the trend is up and price bounces off support; PUT when the trend
is down and price is rejected at resistance. A trade is only taken when the
odds of reaching the target before the stop (Brownian motion with the
recent drift) clear `min_prob`, and reward/risk clears `min_rr`.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..indicators import nearest_levels
from ..options_math import prob_hit_upper_first
from .base import ExitRules, Strategy

DEFAULTS = dict(
    near_atr=0.5,  # how close (in ATRs) to a level counts as "at" it
    stop_atr=0.5,  # stop distance beyond the level, in ATRs
    min_rr=1.2,
    min_prob=0.45,
    min_daily_bias=1,  # -2..+2 score from daily EMAs
    min_intraday_bias=1,  # -2..+2 score from VWAP + intraday EMAs
    drift_lookback=12,
)


class SRTrend(Strategy):
    def __init__(self, params: dict | None = None, exits: ExitRules | None = None, tier_order=None):
        super().__init__(
            name="sr_trend",
            params={**DEFAULTS, **(params or {})},
            exits=exits or ExitRules(),
            tier_order=tier_order or ("cheap", "low", "mid", "atm"),
        )

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        lv = nearest_levels(f)
        sup, res = lv["support"], lv["resistance"]
        atr = f["atr"]
        close = f["close"]
        drift = close.diff().rolling(p["drift_lookback"], min_periods=3).mean()
        sd = close.diff().rolling(p["drift_lookback"], min_periods=3).std()

        up = (f["daily_bias"] >= p["min_daily_bias"]) & (f["intraday_bias"] >= p["min_intraday_bias"])
        dn = (f["daily_bias"] <= -p["min_daily_bias"]) & (f["intraday_bias"] <= -p["min_intraday_bias"])

        # Bounce: bar dipped into the support zone and closed up, above it.
        at_sup = (f["low"] - sup) <= p["near_atr"] * atr
        bounce = at_sup & (close > f["open"]) & (close > sup)
        # Rejection: bar poked into the resistance zone and closed down.
        at_res = (res - f["high"]) <= p["near_atr"] * atr
        reject = at_res & (close < f["open"]) & (close < res)

        call_stop = sup - p["stop_atr"] * atr
        call_tgt = res
        put_stop = res + p["stop_atr"] * atr
        put_tgt = sup

        call_rr = (call_tgt - close) / (close - call_stop)
        put_rr = (close - put_tgt) / (put_stop - close)

        pc = np.array([
            prob_hit_upper_first(s, u, lo, m, v) if np.isfinite([s, u, lo, m, v]).all() else np.nan
            for s, u, lo, m, v in zip(close, call_tgt, call_stop, drift, sd)
        ])
        pp = np.array([
            1 - prob_hit_upper_first(s, u, lo, m, v) if np.isfinite([s, u, lo, m, v]).all() else np.nan
            for s, u, lo, m, v in zip(close, put_stop, put_tgt, drift, sd)
        ])

        go_call = up & bounce & (call_rr >= p["min_rr"]) & (pc >= p["min_prob"])
        go_put = dn & reject & (put_rr >= p["min_rr"]) & (pp >= p["min_prob"])

        out = pd.DataFrame(index=f.index)
        out["signal"] = np.where(go_call, 1, np.where(go_put, -1, 0))
        out["u_target"] = np.where(go_call, call_tgt, np.where(go_put, put_tgt, np.nan))
        out["u_stop"] = np.where(go_call, call_stop, np.where(go_put, put_stop, np.nan))
        return out
