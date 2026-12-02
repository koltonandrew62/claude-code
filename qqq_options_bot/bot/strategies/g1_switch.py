"""g1_switch: trade only when the market is moving more than the options price in.

Why this design (what was wrong before)
--------------------------------------
The backtest prices every 0DTE option with Black-Scholes at IV = prior-day
VXN. After 10:30 ET, QQQ's realized hourly moves are only about 0.55-0.6 of
that implied volatility (dev data, 2024-01..2025-08), so a long option bought
at a random time bleeds about $25 per hour of holding (spread, fees and
over-priced time value) and a directional guess has to be right about 74% of
the time just to break even. Every setup that fires every day (level
bounces, breakouts, VWAP reclaims, power-hour bars) therefore loses money in
the gauntlet, whatever the exits.

The only clean edge found: when one hour's move is larger than the hourly
move the options are priced for (|bar return| >= `shock_k` implied hourly
standard deviations), the market is in a high-volatility, trending state.
That has two effects that both favour a long option bought right away in
the direction of the move:
  * volatility clusters, so the rest of the day keeps moving more than the
    (stale, prior-day) implied volatility assumes -> the option is cheap;
  * large afternoon moves tend to continue into the close (dealer gamma
    hedging and late-day institutional flow: "market intraday momentum").

Setups (signal at the close of a bar, entry at the next bar's open)
------------------------------------------------------------------
  shock bar: |log(close/open)| of the bar >= shock_k * vix_prev *
  sqrt(bar_minutes / (390*252)), traded in the bar's direction, only for
  bars that start inside the `shock_windows` (minutes after 09:30). The
  opening hour is excluded (it is normally that volatile, so a big first
  hour is not unusual) and so is the lunch hour (thin-volume moves).
At most `max_signals_per_day` entries a day.

Exits: hold into the close (the engine flattens at 15:45 / the 15:30 bar's
open), with the owner's $50 ratchet once the trade is up $50, and an
optional hard stop on the option.

Every input is known at the close of the signal bar: the bar's own open
and close, the prior-day VXN close (shifted by build_features) and the time
of day. No look-ahead.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

DEFAULTS = dict(
    shock_k=1.0,  # bar move must exceed this many implied hourly s.d.
    # (start, end) of eligible signal-bar START times, minutes after 09:30
    shock_windows=((180, 240),),  # 12:30 and 13:30 bars on 1h data
    morning_window=None,  # e.g. (60, 60): 10:30 bar, held `morning_hold_bars`
    morning_k=1.0,
    morning_hold_bars=1,
    max_signals_per_day=1,
    sl_pct=None,
    ratchet_usd=50.0,
    tier_order=("atm", "mid", "low", "cheap"),
    prefer_premium=None,
    prefer_otm=None,
    prefer_strict=False,
)


class G1Switch(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        exits = ExitRules(
            tp_pct=None,
            sl_pct=p["sl_pct"],
            max_hold_min=None,
            use_underlying_levels=False,
            exit_on_opposite=False,
            trail_activate_pct=None,
            trail_giveback_pct=None,
            ratchet_step_usd=p["ratchet_usd"],
        )
        super().__init__(
            name="g1_switch",
            params=p,
            exits=exits,
            tier_order=tuple(p["tier_order"]),
            prefer_premium=tuple(p["prefer_premium"]) if p["prefer_premium"] else None,
            prefer_otm_strikes=tuple(p["prefer_otm"]) if p["prefer_otm"] else None,
            prefer_strict=bool(p["prefer_strict"]),
        )

    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        interval = self._interval(f)
        start = f["min_from_open"].to_numpy()
        # implied s.d. of one bar's log return, from the prior-day VXN
        sd_bar = f["vix_prev"].to_numpy() * np.sqrt(interval / (390.0 * 252.0))
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.log(f["close"].to_numpy() / f["open"].to_numpy()) / sd_bar
        z = np.where(np.isfinite(z), z, 0.0)

        sig = np.zeros(len(f), dtype=int)
        tag = np.array([""] * len(f), dtype=object)
        for lo, hi in p["shock_windows"]:
            w = (start >= lo) & (start <= hi)
            sig = np.where(w & (z >= p["shock_k"]) & (sig == 0), 1, sig)
            sig = np.where(w & (z <= -p["shock_k"]) & (sig == 0), -1, sig)
            tag = np.where(w & (np.abs(z) >= p["shock_k"]), "shock", tag)

        exit_any = np.zeros(len(f), dtype=bool)
        if p["morning_window"]:
            lo, hi = p["morning_window"]
            w = (start >= lo) & (start <= hi)
            m_up = w & (z >= p["morning_k"]) & (sig == 0)
            m_dn = w & (z <= -p["morning_k"]) & (sig == 0)
            sig = np.where(m_up, 1, np.where(m_dn, -1, sig))
            tag = np.where(m_up | m_dn, "morning", tag)
            # morning trades are held `morning_hold_bars` bars: flag the exit at
            # the close of the last holding bar (acts at the next bar's open)
            hold = int(p["morning_hold_bars"])
            m = (m_up | m_dn).astype(int)
            flag = pd.Series(m, index=f.index).groupby(f["date"]).shift(hold).fillna(0).to_numpy() > 0
            exit_any |= flag

        s = pd.Series(sig, index=f.index)
        nth = (s != 0).astype(int).groupby(f["date"]).cumsum()
        s = s.where(nth <= p["max_signals_per_day"], 0)

        out = pd.DataFrame(index=f.index)
        out["signal"] = s.astype(int)
        out["setup"] = np.where(s != 0, tag, "")
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["exit_signal"] = exit_any
        return out
