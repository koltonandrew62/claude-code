"""Opening-range breakout / breakdown for 0DTE QQQ calls and puts.

Idea
----
The first part of the session (the "opening range", OR) sets the day's
initial balance. When price later closes *outside* that range, in the
direction the broader market already leans, the move tends to keep going
for the rest of the session (trend day). A long 0DTE option is a leveraged,
limited-risk way to ride such a day.

Measured on TRAIN only (2024-01 .. 2025-06, hourly bars), QQQ's realized
move from 10:30 to 15:30 is only ~0.55x what the prior-day VXN implies, so
a long 0DTE option priced off VXN is usually overpriced. The days where the
OR itself is large relative to VXN are the exception (~0.7x on the top
quartile), which is why the main filter here is OR size ("statistical
confirmation"): only trade breakouts on days that are already moving.

Signal, at the close of bar i (the engine fills at the open of bar i+1)
-----------------------------------------------------------------------
CALL (PUT is the mirror image):
  * entry trigger, one of
      - "breakout": close > OR high + buf_datr * daily ATR, first such close of the
        day (bars after the OR is complete),
      - "first":    the bar that completes the OR closed up from the day's
        open and in the top `first_loc` part of the OR (the hourly analogue of
        the classic 5-minute ORB "first candle direction" entry),
      - "both":     either of the above;
    and optionally a "retest" entry: after a breakout, a later bar dips back
    to within `retest_datr` daily ATRs of the OR high and closes above it again.
  * filters (each can be switched off):
      - OR size: (OR high - OR low) / day open >= min_or_z x the move VXN
        implies for the OR's length,
      - noise boundary: move from the day's open >= min_noise x the average
        absolute move at the same time of day over the prior 14 days,
      - daily trend: daily_bias >= min_daily_bias (prior-day EMAs),
      - VWAP side: close above VWAP,
      - gap: today's open vs prior close must not point the other way by more
        than gap_max_atr daily ATRs (gap_mode "agree" needs it to agree),
      - relative volume: day's cumulative volume >= min_rvol x its average at
        the same bar of day over the prior 20 sessions.
  * at most `max_entries` entry signals per day per side.

Exits
-----
  * underlying stop (u_stop): "or_opp" = the other side of the OR,
    "or_mid" = OR midpoint, "datr" = close -/+ stop_datr x daily ATR, "none";
  * option stop sl_pct, trailing stop on the option bid
    (trail_activate_pct / trail_giveback_pct), exit on an opposite signal;
  * optional VWAP exit: close back on the wrong side of VWAP;
  * optional failed-breakout exit (fail_exit): a bar closes back below the
    OR midpoint ("or_mid") or the day's open ("open") for a call (mirror for
    a put); acts at the bar close, so intrabar noise does not trigger it;
  * otherwise held until the engine's 15:45 flatten (15:30 open on 1h bars).

Result (scripts/research_orb_breakout.py, results/orb_breakout.json)
-----------------------------------------------------------------------
Parameters were picked on TRAIN only; the defaults below are that pick.
TRAIN made money only at IV x0.7 and only thanks to a few huge trend days
(2025-04-09 alone is most of it). Out of sample (TEST, 2025-07..2026-12) the
rules lost at both IV x1.0 and x0.7 (every signal traded with one contract:
-48% / -25% average return on premium), and a $1,500 cash account was
ruined (about -84% / -86%). It does not meet the 66%/year goal. Treat this as a
documented negative result, not a strategy to trade.

Everything is causal: per-day values use cumulative operations, cross-day
statistics use only prior sessions (shift(1) inside each bar-of-day group),
daily values come from indicators.build_features (prior days only).
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

DEFAULTS = dict(
    or_min=60,  # opening-range length in minutes (on 1h bars 30 and 60 are the same: the first bar)
    entry="both",  # "breakout" | "first" | "both"
    retest=False,  # also enter on a retest of the OR edge after a breakout
    retest_datr=0.1,  # retest tolerance, in daily ATRs
    first_loc=0.5,  # "first" entry: close in the top/bottom part of the OR (0.5 = upper/lower half)
    buf_datr=0.0,  # breakout must clear the OR edge by this many daily ATRs
    min_or_z=2.0,  # OR size vs the VXN-implied move over the OR's length (0 = off)
    min_noise=0.0,  # move from open vs 14-day avg |move| at the same time of day (0 = off)
    noise_lookback=14,
    min_daily_bias=0,  # 0 = off; 1 = daily_bias must be >= 1 for calls (<= -1 for puts)
    vwap_filter=True,
    gap_mode="not_against",  # "off" | "not_against" | "agree"
    gap_max_atr=0.10,  # "not_against": allowed counter-gap, in daily ATRs
    min_rvol=0.0,  # relative cumulative volume (0 = off)
    rvol_lookback=20,
    sides=0,  # 0 = calls and puts, 1 = calls only, -1 = puts only
    max_entries=1,  # entry signals per day per side
    stop="or_opp",  # "or_opp" | "or_mid" | "datr" | "none"
    stop_datr=0.35,  # "datr" stop distance in daily ATRs (0.35 daily ATR ~ 1 hourly-bar ATR)
    vwap_exit=False,
    fail_exit=None,  # None | "or_mid" | "open": close a CALL when a bar closes below the OR midpoint / day open
    last_signal_min=None,  # no new signals after this many minutes from the open (None = engine window only)
)

# Chosen on TRAIN: no option stop (on hourly bars -30%/-40% option stops are
# hit by noise), the underlying stop at the other side of the OR, otherwise
# held to the 15:45 flatten. Losers therefore often lose most of the premium.
DEFAULT_EXITS = dict(
    tp_pct=None,
    sl_pct=None,
    max_hold_min=None,
    use_underlying_levels=True,
    exit_on_opposite=True,
    trail_activate_pct=None,
    trail_giveback_pct=None,
    ratchet_step_usd=None,
)

# One contract in the $1.50-5.50 band first (closest to the money, least
# overpriced when VXN overstates intraday volatility), then cheaper tiers.
DEFAULT_TIER_ORDER = ("atm", "mid", "low", "cheap")


def _interval(index: pd.DatetimeIndex) -> int:
    d = index.to_series().diff().dropna()
    d = d[d < pd.Timedelta(hours=2)]
    return int(d.mode().iloc[0].total_seconds() // 60) if len(d) else 60


def _prior_days_mean(x: pd.Series, slot: pd.Series, n: int) -> pd.Series:
    """Mean of x at the same bar-of-day over the previous n sessions (today excluded)."""
    return x.groupby(slot).transform(lambda s: s.shift(1).rolling(n, min_periods=max(3, n // 3)).mean())


def orb_features(f: pd.DataFrame, p: dict) -> pd.DataFrame:
    """Causal opening-range features used by the strategy (also handy for reports)."""
    interval = _interval(f.index)
    date = f["date"]
    mfo = f["min_from_open"]
    or_min = max(int(p["or_min"]), 1)

    first_bar = f["bar_in_day"] == 0
    day_open = f["open"].where(first_bar).groupby(date).ffill()

    in_or = mfo < or_min
    or_h = f["high"].where(in_or).groupby(date).cummax().groupby(date).ffill()
    or_l = f["low"].where(in_or).groupby(date).cummin().groupby(date).ffill()
    or_done = (mfo + interval) >= or_min
    or_h, or_l = or_h.where(or_done), or_l.where(or_done)
    # the bar whose close completes the OR
    or_last = (mfo < or_min) & or_done  # mfo < or_min <= mfo + interval

    # OR size vs what VXN implies for a move over the OR's length
    or_len = max(or_min, interval)
    exp_or = f["vix_prev"] * math.sqrt(or_len / (390.0 * 252.0))
    or_z = ((or_h - or_l) / day_open) / exp_or

    # noise boundary: today's |move from open| vs its usual size at this time of day
    slot = f["bar_in_day"]
    mv = f["close"] / day_open - 1.0
    noise = _prior_days_mean(mv.abs(), slot, int(p["noise_lookback"]))
    noise_z = mv / noise.replace(0, np.nan)

    # relative cumulative volume
    cumv = f["volume"].fillna(0).groupby(date).cumsum()
    rvol = cumv / _prior_days_mean(cumv, slot, int(p["rvol_lookback"])).replace(0, np.nan)

    gap_atr = (day_open - f["pdc"]) / f["d_atr14"]
    loc = (f["close"] - or_l) / (or_h - or_l).replace(0, np.nan)

    return pd.DataFrame(
        {
            "day_open": day_open,
            "or_h": or_h,
            "or_l": or_l,
            "or_done": or_done,
            "or_last": or_last,
            "or_z": or_z,
            "noise_z": noise_z,
            "rvol": rvol,
            "gap_atr": gap_atr,
            "or_loc": loc,
            "mv_open": mv,
        },
        index=f.index,
    )


def _first_true_per_day(cond: pd.Series, date: pd.Series, max_n: int) -> pd.Series:
    """Keep only the first `max_n` rising edges of `cond` per day (causal)."""
    c = cond.fillna(False).astype(bool)
    prev = c.groupby(date).shift(1).fillna(False).astype(bool)
    edge = c & ~prev
    n = edge.astype(int).groupby(date).cumsum()
    return edge & (n <= max_n)


class ORBBreakout(Strategy):
    def __init__(self, params: dict | None = None, exits: ExitRules | dict | None = None, tier_order=None):
        if isinstance(exits, dict):
            exits = ExitRules(**{**DEFAULT_EXITS, **exits})
        super().__init__(
            name="orb_breakout",
            params={**DEFAULTS, **(params or {})},
            exits=exits or ExitRules(**DEFAULT_EXITS),
            tier_order=tuple(tier_order or DEFAULT_TIER_ORDER),
        )

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        x = orb_features(f, p)
        date = f["date"]
        close = f["close"]
        # distances in daily ATRs, so 1h and 5m bars mean the same thing
        atr = f["d_atr14"]
        or_h, or_l = x["or_h"], x["or_l"]
        after_or = x["or_done"] & ~x["or_last"]

        # --- triggers ---------------------------------------------------
        up_brk = after_or & (close > or_h + p["buf_datr"] * atr)
        dn_brk = after_or & (close < or_l - p["buf_datr"] * atr)
        up_first = x["or_last"] & (close > x["day_open"]) & (x["or_loc"] >= p["first_loc"])
        dn_first = x["or_last"] & (close < x["day_open"]) & (x["or_loc"] <= 1 - p["first_loc"])
        if p["entry"] == "breakout":
            up_trig, dn_trig = up_brk, dn_brk
        elif p["entry"] == "first":
            up_trig, dn_trig = up_first, dn_first
        else:
            up_trig, dn_trig = up_brk | up_first, dn_brk | dn_first

        # --- filters ----------------------------------------------------
        ok_up = pd.Series(True, index=f.index)
        ok_dn = pd.Series(True, index=f.index)
        if p["min_or_z"]:
            big = x["or_z"] >= p["min_or_z"]
            ok_up &= big
            ok_dn &= big
        if p["min_noise"]:
            ok_up &= x["noise_z"] >= p["min_noise"]
            ok_dn &= x["noise_z"] <= -p["min_noise"]
        if p["min_daily_bias"]:
            ok_up &= f["daily_bias"] >= p["min_daily_bias"]
            ok_dn &= f["daily_bias"] <= -p["min_daily_bias"]
        if p["vwap_filter"]:
            ok_up &= close > f["vwap"]
            ok_dn &= close < f["vwap"]
        if p["gap_mode"] == "not_against":
            ok_up &= x["gap_atr"] >= -p["gap_max_atr"]
            ok_dn &= x["gap_atr"] <= p["gap_max_atr"]
        elif p["gap_mode"] == "agree":
            ok_up &= x["gap_atr"] > 0
            ok_dn &= x["gap_atr"] < 0
        if p["min_rvol"]:
            hv = x["rvol"] >= p["min_rvol"]
            ok_up &= hv
            ok_dn &= hv
        if p["last_signal_min"] is not None:
            early = f["min_from_open"] <= p["last_signal_min"]
            ok_up &= early
            ok_dn &= early
        if p["sides"] > 0:
            ok_dn &= False
        elif p["sides"] < 0:
            ok_up &= False

        go_up = _first_true_per_day(up_trig & ok_up, date, int(p["max_entries"]))
        go_dn = _first_true_per_day(dn_trig & ok_dn, date, int(p["max_entries"]))

        # --- retest of the broken edge ------------------------------------
        if p["retest"]:
            broke_up = up_brk.astype(int).groupby(date).cummax().astype(bool)
            broke_dn = dn_brk.astype(int).groupby(date).cummax().astype(bool)
            prior_up = broke_up.groupby(date).shift(1).fillna(False).astype(bool)
            prior_dn = broke_dn.groupby(date).shift(1).fillna(False).astype(bool)
            rt_up = prior_up & (f["low"] <= or_h + p["retest_datr"] * atr) & (close > or_h) & ok_up
            rt_dn = prior_dn & (f["high"] >= or_l - p["retest_datr"] * atr) & (close < or_l) & ok_dn
            go_up = go_up | _first_true_per_day(rt_up, date, 1)
            go_dn = go_dn | _first_true_per_day(rt_dn, date, 1)

        both = go_up & go_dn
        go_up, go_dn = go_up & ~both, go_dn & ~both

        # --- exit levels ----------------------------------------------------
        mid = (or_h + or_l) / 2
        if p["stop"] == "or_opp":
            st_up, st_dn = or_l, or_h
        elif p["stop"] == "or_mid":
            st_up, st_dn = mid, mid
        elif p["stop"] == "datr":
            st_up, st_dn = close - p["stop_datr"] * atr, close + p["stop_datr"] * atr
        else:
            st_up = st_dn = pd.Series(np.nan, index=f.index)

        out = pd.DataFrame(index=f.index)
        out["signal"] = np.where(go_up, 1, np.where(go_dn, -1, 0))
        out["u_target"] = np.nan
        out["u_stop"] = np.where(go_up, st_up, np.where(go_dn, st_dn, np.nan))
        ex_call = pd.Series(False, index=f.index)
        ex_put = pd.Series(False, index=f.index)
        if p["vwap_exit"]:
            ex_call |= (close < f["vwap"]).fillna(False)
            ex_put |= (close > f["vwap"]).fillna(False)
        if p["fail_exit"] in ("or_mid", "open"):
            lvl = mid if p["fail_exit"] == "or_mid" else x["day_open"]
            ex_call |= (close < lvl).fillna(False)
            ex_put |= (close > lvl).fillna(False)
        if p["vwap_exit"] or p["fail_exit"]:
            out["exit_call"] = ex_call & ~go_up
            out["exit_put"] = ex_put & ~go_dn
        return out
