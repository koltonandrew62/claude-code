"""goldmine_trend: catch 0DTE trend days early and let the winner run.

Idea
----
A "trend day" opens, picks a direction in the first hour or two and then
keeps going into the close (the owner's 2026-12-01 example: QQQ dipped to
659.5 early, then trended to 671; a 663 call went from about $2 to about $7).
On such days a near-the-money 0DTE option gains several hundred percent,
which pays for many small losers on the days the detector is wrong.

Detector (evaluated at the close of each bar inside the morning window, at
most one signal per day):

* move from today's open, measured in "expected daily moves"
  (prior-day VXN / sqrt(252)), is at least `min_move_z` in the trade
  direction (an opening drive, scaled to the volatility regime);
* price is on the trend side of VWAP (above for calls, below for puts),
  optionally by a buffer of `vwap_buf_atr` ATRs;
* price sits in the trend end of today's range so far
  (location >= `min_loc` for calls, <= 1 - `min_loc` for puts), i.e. it is
  holding near the session high / low rather than fading;
* optional context filters: price beyond the prior close
  (`need_pdc`), opening gap not against the trade (`gap_filter`),
  daily trend not against the trade (`daily_filter`), and a VXN regime
  band (`vix_min` / `vix_max`);
* `sides` restricts trading to calls (+1), puts (-1) or both (0).

Exits: the trailing stop / stop loss in `ExitRules`, plus a "trend failed"
exit when a bar closes back through VWAP by `fail_buf_atr` ATRs
(exit_call / exit_put), plus an optional structural stop on the
underlying at the session extreme (u_stop). Everything is flat by the
engine's 15:45 flatten rule.

All inputs use information available at the close of the bar (prior-day
levels and VXN are shifted by the feature builder; intraday values are
running / expanding quantities within the day).

Status (scripts/research_goldmine_trend.py, results/goldmine_trend.json):
parameters were picked on TRAIN (2024-01..2025-06), which made money. On
TEST (2025-07..2026-12), starting from $1,500, it LOST money at both
iv_multiplier 1.0 and 0.7. Do not trade it live on these numbers.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

# Defaults = the parameters picked on TRAIN (2024-01-04..2025-06-30) by
# scripts/research_goldmine_trend.py. On TRAIN the call side of the detector
# lost money in every setting tried, so the default trades puts only
# (sides=-1); sides=0 turns the symmetric call side back on.
DEFAULTS = dict(
    # decision window, in minutes from the 09:30 open, measured at the bar's
    # close (bar start + interval). 30 -> 10:00, 150 -> 12:00.
    win_start=30,
    win_end=150,
    min_move_z=0.60,  # |move from open| / (VXN_prev / sqrt(252))
    min_loc=0.80,  # close location in today's range (calls); 1-min_loc for puts
    vwap_buf_atr=0.0,  # close must be this many ATRs beyond VWAP
    need_pdc=True,  # calls only above prior close, puts only below
    gap_filter=True,  # skip calls after a gap down beyond gap_max, puts after a gap up
    gap_max=0.003,
    daily_filter=False,  # skip trades against the daily EMA trend (daily_bias)
    vix_min=0.0,
    vix_max=9.0,
    sides=-1,  # 0 both, 1 calls only, -1 puts only
    fail_buf_atr=0.0,  # trend-failed exit: close back through VWAP by this many ATRs (None = off)
    stop_at_extreme=False,  # u_stop at the session low (calls) / high (puts)
    max_signals_per_day=1,
)

DEFAULT_EXITS = ExitRules(
    tp_pct=None,  # no fixed target: let the trend run
    sl_pct=0.35,
    max_hold_min=None,
    use_underlying_levels=True,
    exit_on_opposite=False,
    trail_activate_pct=1.20,  # trail only once the option is up 120%...
    trail_giveback_pct=0.50,  # ...then exit if it gives back half of its best bid
)


def _day_open(f: pd.DataFrame) -> pd.Series:
    """Open of the day's first bar, carried forward within the day (causal)."""
    first = f["open"].where(f["bar_in_day"] == 0)
    return first.groupby(f["date"]).ffill()


class GoldmineTrend(Strategy):
    def __init__(self, params: dict | None = None, exits: ExitRules | None = None, tier_order=None):
        super().__init__(
            name="goldmine_trend",
            params={**DEFAULTS, **(params or {})},
            exits=exits or ExitRules(**DEFAULT_EXITS.__dict__),
            tier_order=tier_order or ("atm", "mid", "low", "cheap"),
        )

    def features(self, f: pd.DataFrame) -> pd.DataFrame:
        """Detector inputs (all causal). Exposed for research / reporting."""
        interval = int(pd.Series(f.index).diff().dropna().dt.total_seconds().div(60).mode().iloc[0])
        interval = min(interval, 60)
        x = pd.DataFrame(index=f.index)
        day_open = _day_open(f)
        sd = f["vix_prev"] / np.sqrt(252.0)
        x["move"] = f["close"] / day_open - 1.0
        x["move_z"] = x["move"] / sd
        rng = (f["sess_high"] - f["sess_low"]).replace(0, np.nan)
        x["loc"] = (f["close"] - f["sess_low"]) / rng
        x["gap"] = day_open / f["pdc"] - 1.0
        x["bar_end_min"] = f["min_from_open"] + interval
        x["vwap_gap_atr"] = (f["close"] - f["vwap"]) / f["atr"].replace(0, np.nan)
        return x

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        x = self.features(f)
        in_win = (x["bar_end_min"] >= p["win_start"]) & (x["bar_end_min"] <= p["win_end"])
        vix_ok = (f["vix_prev"] >= p["vix_min"]) & (f["vix_prev"] <= p["vix_max"])

        up = (
            in_win
            & vix_ok
            & (x["move_z"] >= p["min_move_z"])
            & (x["vwap_gap_atr"] > p["vwap_buf_atr"])
            & (x["loc"] >= p["min_loc"])
        )
        dn = (
            in_win
            & vix_ok
            & (x["move_z"] <= -p["min_move_z"])
            & (x["vwap_gap_atr"] < -p["vwap_buf_atr"])
            & (x["loc"] <= 1.0 - p["min_loc"])
        )
        if p["need_pdc"]:
            up &= f["close"] > f["pdc"]
            dn &= f["close"] < f["pdc"]
        if p["gap_filter"]:
            up &= x["gap"] > -p["gap_max"]
            dn &= x["gap"] < p["gap_max"]
        if p["daily_filter"]:
            up &= f["daily_bias"] >= 0
            dn &= f["daily_bias"] <= 0
        if p["sides"] == 1:
            dn &= False
        elif p["sides"] == -1:
            up &= False

        raw = pd.Series(np.where(up, 1, np.where(dn, -1, 0)), index=f.index)
        # keep only the first `max_signals_per_day` signals of each day
        nth = (raw != 0).astype(int).groupby(f["date"]).cumsum()
        sig = raw.where(nth <= p["max_signals_per_day"], 0)

        out = pd.DataFrame(index=f.index)
        out["signal"] = sig.astype(int)
        out["u_target"] = np.nan
        if p["stop_at_extreme"]:
            out["u_stop"] = np.where(sig > 0, f["sess_low"], np.where(sig < 0, f["sess_high"], np.nan))
        else:
            out["u_stop"] = np.nan
        if p["fail_buf_atr"] is not None:
            fb = p["fail_buf_atr"]
            out["exit_call"] = (x["vwap_gap_atr"] < -fb).fillna(False)
            out["exit_put"] = (x["vwap_gap_atr"] > fb).fillna(False)
        return out
