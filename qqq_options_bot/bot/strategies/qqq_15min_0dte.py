"""qqq_15min_0dte: the owner's "qqq 15 min strategy 0dte".

The owner's words (2026-12-05): "15 min candle pokes below or above
premarket highs and lows result in puts or calls; if pokes above is puts
and below is calls. Have the bot review indicators such as vwap, 20 ema,
and pmh/pml lines. When PMH hits above reg session creates a pocket of
liquidity."

RULEBOOK (fixed before any result was looked at; nothing here was tuned)
========================================================================
1. Levels. PMH / PML = the premarket high / low of the same day, from bars
   that start at or after 04:00 ET and end by 09:30 (bot/premarket.py). They
   are known at the 09:30 open. The feature table must carry `pmh` and `pml`
   columns (bot.premarket.add_premarket_levels); if they are missing or NaN
   for a day, that day gets no signals.
2. Poke. A regular-session candle whose wick goes through the level and
   whose close is back inside:
       high > PMH and close < PMH  ->  buy a PUT  (signal -1)
       low  < PML and close > PML  ->  buy a CALL (signal +1)
   A close at or beyond the level is a breakout, not a poke: no signal. A
   candle that pokes both levels is ambiguous: no signal (it still counts as
   a sweep of both levels for rules 4-5).
3. Timing. The signal is read at the poke candle's close; the engine buys at
   the next bar's open. A candle signals only if its close (start + bar
   length) is inside RiskConfig's entry window, 09:45-15:15 ET, so the fill
   is too. Bar length is read from the index (15 by default): the same code
   runs on 5-minute or hourly candles.
4. Variants [variant]:
     "literal"  every poke candle (the engine holds one position at a time:
                a same-side poke while holding is ignored, an opposite-side
                poke closes the trade and reverses).
     "first"    only the first poke candle of each side per day. "First" is
                counted over every regular-session candle of the day, so if
                the first poke is too early or too late to trade, that side
                is done for the day.
     "pocket"   (the owner's "pocket of liquidity": orders resting just
                beyond the premarket extreme; the first regular-session sweep
                of the level is the setup). PUT side only if the day's 09:30
                open is below PMH, CALL side only if it is above PML, and the
                poke candle must be the FIRST regular-session candle whose
                high exceeds PMH (low below PML): if the first sweep closes
                beyond the level (a breakout), the pocket is gone for the day.
     "confirm"  "first" plus an indicator check: a PUT only if the poke
                candle closes below the 20-period EMA OR below session VWAP;
                a CALL only if it closes above the EMA20 OR above VWAP.
5. Indicators. EMA20 = 20-period EMA of the candle closes (regular session,
   continuing across days, adjust=False, no value before 20 candles).
   VWAP = session VWAP of the typical price from 09:30 (the feature table's
   `vwap`; recomputed here if missing). Both use only candles up to and
   including the poke candle.
6. Exits [exit_mode]:
     "levels" (default) QQQ stop [u_stop] just beyond the poke candle's
              extreme: high + [stop_buffer = $0.05] for a put, low - $0.05
              for a call. QQQ target [u_target]: VWAP or EMA20, whichever is
              nearer on the profit side of the poke candle's close (below it
              for a put, above it for a call); if neither is on that side,
              close -/+ [target_r = 2] x the stop distance. No option %
              stop, no % target, no time stop.
     "hold"   the same stop, no target: held to the 15:45 flatten.
     "default" the bot's default option exits (ExitRules: +50% target,
              -35% stop, 120-minute time stop); u_stop / u_target are still
              written but not used (use_underlying_levels False).
   All modes: an opposite-side poke closes the trade (and reverses), and
   everything is sold at 15:45 ET (12:45 on 13:00 early-close days).
7. Contract. 0DTE only. The engine buys the strike nearest the money among
   the first strike at/in the money and the first two out of the money
   (prefer_otm_strikes = (0, 2), prefer_strict): the nearest of those whose
   one contract fits the bet; if none fits, no trade.
8. Size [risk_overrides]: fraction sizing, risk_fraction = max_capital_pct =
   0.25, premiums $0.05-$20. The owner's ramp then caps each bet at 15% of
   equity at $1,450 (~$217) rising to 25% at $10,000; the equity floor
   max($950, 75% of the high), daily loss stop, loss-streak brake and
   settled-cash rules all stay on (BotConfig defaults).
9. Never: sells or spreads options, holds past the flatten, adds to a
   position, or uses a candle after the poke candle to decide the signal.

Class attributes the live bot reads with getattr: needs_premarket (it must
add pmh / pml to the feature table) and preferred_interval (15-minute bars).
The default (variant "pocket", exits "levels") was chosen before any result.

Result (scripts/eval_qqq15.py, results/qqq15_*.json, reported as is): it
LOSES. On the 60 sessions of real 15-minute candles (2026-09-11 ..
2026-12-04) every variant x exit has a negative average option return at
every price scenario (IV 0.65 x VXN: -3% to -34% a trade), and the $1,450
account under the owner's rules ends below $1,450 at IV 0.65 in every case
($1,103-$1,288). On the 3-year hourly-candle proxy every variant x exit
loses in both the development years and the later holdout (t-stats -1 to
-9), and the owner's account stops at its 25% drawdown floor within the
first months. At the QQQ level the pokes carry no directional move (hourly:
-$0.02 after 60 minutes, 90% interval -$0.15..+$0.10, against the ~$0.50
an at-the-money 0DTE option needs to break even); price touches VWAP/EMA20
before the stop a few points more often than random entries, too little to
pay for the options. Research only: not for live trading.
"""
from __future__ import annotations

from datetime import time

import numpy as np
import pandas as pd

from bot.config import RiskConfig

from .base import ExitRules, Strategy

VARIANTS = ("literal", "first", "pocket", "confirm")
EXIT_MODES = ("levels", "hold", "default")

_LEVEL_EXITS = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=True,
                         exit_on_opposite=True)
_DEFAULT_EXITS = ExitRules(use_underlying_levels=False, exit_on_opposite=True)  # tp 50% / sl 35% / 120 min

DEFAULTS = {
    "variant": "pocket",
    "exit_mode": "levels",
    "ema_n": 20,
    "stop_buffer": 0.05,
    "target_r": 2.0,
    "bar_min": None,  # None = read from the index (fallback preferred_interval)
}


def _exits(mode: str) -> ExitRules:
    return ExitRules(**vars(_DEFAULT_EXITS)) if mode == "default" else ExitRules(**vars(_LEVEL_EXITS))


def _bar_minutes(idx: pd.DatetimeIndex, fallback: int) -> int:
    if len(idx) < 2:
        return fallback
    s = idx.to_series()
    same_day = np.r_[False, np.array(idx.date[1:]) == np.array(idx.date[:-1])]
    d = s.diff()[same_day]
    d = d[(d > pd.Timedelta(0)) & (d < pd.Timedelta(hours=2))]
    return int(d.mode().iloc[0].total_seconds() // 60) if len(d) else fallback


def _session_vwap(f: pd.DataFrame, day: np.ndarray) -> np.ndarray:
    tp = (f["high"] + f["low"] + f["close"]) / 3.0
    vol = f["volume"].replace(0, np.nan).fillna(1.0) if "volume" in f else pd.Series(1.0, index=f.index)
    g = pd.Series(day, index=f.index)
    return ((tp * vol).groupby(g).cumsum() / vol.groupby(g).cumsum()).to_numpy(float)


def _first_in_day(flag: np.ndarray, day: np.ndarray) -> np.ndarray:
    """True where flag is True for the first time that day."""
    s = pd.Series(flag.astype(int))
    before = s.groupby(day).cumsum().to_numpy() - flag.astype(int)
    return flag & (before == 0)


class QQQ15Min0DTE(Strategy):
    """PMH / PML poke reversal on 15-minute candles (see the module rulebook)."""

    needs_premarket = True
    preferred_interval = 15
    premarket_start = time(4, 0)  # informational: the levels' start time used in tests

    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        if p["variant"] not in VARIANTS:
            raise ValueError(f"variant must be one of {VARIANTS} (got {p['variant']!r})")
        if p["exit_mode"] not in EXIT_MODES:
            raise ValueError(f"exit_mode must be one of {EXIT_MODES} (got {p['exit_mode']!r})")
        super().__init__(
            name="qqq_15min_0dte",
            params=p,
            exits=_exits(p["exit_mode"]),
            tier_order=("fraction",),
            prefer_otm_strikes=(0, 2),
            prefer_strict=True,
            risk_overrides={"sizing_mode": "fraction", "risk_fraction": 0.25, "max_capital_pct": 0.25,
                            "fraction_min_premium": 0.05, "fraction_max_premium": 20.0},
        )

    # ------------------------------------------------------------------ rules
    def flags(self, f: pd.DataFrame) -> pd.DataFrame:
        """Every intermediate rule column (for tests and the evaluation)."""
        p = self.params
        idx = f.index
        n = len(f)
        out = pd.DataFrame(index=idx)
        nan = np.full(n, np.nan)
        if n == 0 or not {"pmh", "pml"} <= set(f.columns):
            for c in ("put_poke", "call_poke", "put_ok", "call_ok", "eligible"):
                out[c] = np.zeros(n, bool)
            for c in ("ema", "vwap", "pmh", "pml"):
                out[c] = nan
            return out
        o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        pmh = pd.to_numeric(f["pmh"], errors="coerce").to_numpy(float)
        pml = pd.to_numeric(f["pml"], errors="coerce").to_numpy(float)
        day = np.array(idx.date)
        ema_n = int(p["ema_n"])
        ema = f["close"].astype(float).ewm(span=ema_n, adjust=False, min_periods=ema_n).mean().to_numpy(float)
        vwap = f["vwap"].to_numpy(float) if "vwap" in f else _session_vwap(f, day)

        with np.errstate(invalid="ignore"):
            sweep_up = h > pmh  # NaN levels compare False
            sweep_dn = l < pml
            put_raw = sweep_up & (c < pmh)
            call_raw = sweep_dn & (c > pml)
        both = put_raw & call_raw

        bm = int(p["bar_min"] or _bar_minutes(idx, self.preferred_interval))
        rc = RiskConfig()
        close_t = (idx + pd.Timedelta(minutes=bm)).time
        start_t = idx.time
        eligible = np.array([(t0 >= time(9, 30)) and (rc.first_entry_time <= t1 <= rc.last_entry_time)
                             for t0, t1 in zip(start_t, close_t)], bool) if n else np.zeros(0, bool)

        v = p["variant"]
        if v == "literal":
            put_ok, call_ok = put_raw.copy(), call_raw.copy()
        elif v in ("first", "confirm"):
            put_ok, call_ok = _first_in_day(put_raw, day), _first_in_day(call_raw, day)
            if v == "confirm":
                with np.errstate(invalid="ignore"):
                    put_ok &= (c < ema) | (c < vwap)
                    call_ok &= (c > ema) | (c > vwap)
        else:  # pocket
            day_open = pd.Series(o).groupby(day).transform("first").to_numpy(float)
            with np.errstate(invalid="ignore"):
                open_below_pmh = day_open < pmh
                open_above_pml = day_open > pml
            put_ok = _first_in_day(sweep_up, day) & put_raw & open_below_pmh
            call_ok = _first_in_day(sweep_dn, day) & call_raw & open_above_pml
        put_ok &= eligible & ~both
        call_ok &= eligible & ~both

        out["pmh"], out["pml"], out["ema"], out["vwap"] = pmh, pml, ema, vwap
        out["put_poke"], out["call_poke"] = put_raw & ~both, call_raw & ~both
        out["eligible"] = eligible
        out["put_ok"], out["call_ok"] = put_ok, call_ok
        return out

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        fl = self.flags(f)
        n = len(f)
        sig = np.where(fl["call_ok"].to_numpy(bool), 1, np.where(fl["put_ok"].to_numpy(bool), -1, 0)).astype(int)
        out = pd.DataFrame({"signal": sig, "u_target": np.full(n, np.nan), "u_stop": np.full(n, np.nan)},
                           index=f.index)
        if not sig.any():
            return out
        h, l, c = (f[k].to_numpy(float) for k in ("high", "low", "close"))
        ema, vwap = fl["ema"].to_numpy(float), fl["vwap"].to_numpy(float)
        buf, r = float(p["stop_buffer"]), float(p["target_r"])
        stop = np.where(sig < 0, h + buf, np.where(sig > 0, l - buf, np.nan))
        dist = np.abs(stop - c)
        with np.errstate(invalid="ignore"):
            # nearest indicator on the profit side of the close, else r x the stop distance
            below = np.where(ema < c, ema, -np.inf), np.where(vwap < c, vwap, -np.inf)
            above = np.where(ema > c, ema, np.inf), np.where(vwap > c, vwap, np.inf)
            put_t = np.maximum(*below)
            call_t = np.minimum(*above)
        put_t = np.where(np.isfinite(put_t), put_t, c - r * dist)
        call_t = np.where(np.isfinite(call_t), call_t, c + r * dist)
        tgt = np.where(sig < 0, put_t, np.where(sig > 0, call_t, np.nan))
        if p["exit_mode"] == "hold":
            tgt = np.full(n, np.nan)
        out["u_stop"] = np.where(sig != 0, stop, np.nan)
        out["u_target"] = np.where(sig != 0, tgt, np.nan)
        return out
