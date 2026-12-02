"""intraday_momentum: market intraday momentum and time-of-day effects.

Idea
----
Gao, Han, Li and Zhou (2018, "Market intraday momentum") show that the
market's return over the first part of the session (measured from the PRIOR
CLOSE, so the overnight gap is included) predicts the sign of the rest of the
day and especially of the last half hour. Baltussen, Da, Lammers and Martens
(2021) tie the late-day part to option dealers' gamma hedging: on days that
have already moved a lot, hedging flows push the market further the same way
into the close ("power hour"). Gap studies add a conditioning variable: big
gaps that keep going in the first hour tend to run ("gap and go"), gaps whose
first hour already moves against them tend to fill.

A long 0DTE option needs more than a direction: it only pays when the move
that follows is large enough to beat the option's time decay. So the rule
only fires on days that are already moving (move and range measured in units
of the prior-day VXN, i.e. relative to what the option price assumes), and in
the direction the day is already going.

Signal (read at the close of a bar; the engine fills at the next bar's open)
---------------------------------------------------------------------------
Two independent windows, each with at most `max_signals_per_day` signals:

* "early" window (`early_start`..`early_end`, minutes after 09:30 measured at
  the bar's close; 60 = the 10:30 close of the first hourly bar):
    move_z = (close / ref - 1) / (VXN_prev / sqrt(252)), ref = prior close
             ("pdc", Gao et al.) or today's open ("open");
    CALL if move_z >= early_min_z, PUT if move_z <= -early_min_z, and
      - the session range so far is at least `min_rng_z` times the move VXN
        implies for the elapsed time (the day is actually moving),
      - close on the trade side of VWAP (`vwap_filter`),
      - gap condition (`gap_mode`): "any"; "go" = the opening gap points the
        same way as the trade (gap and go); "fill" = the gap points against
        the trade (first hour already fading the gap); a gap smaller than
        `gap_min_z` counts as "no gap" (allowed by "any" only),
      - optional daily-trend filter (`daily_filter`: daily_bias not against
        the trade) and VXN band (`vix_min`..`vix_max`).
* "power hour" window (`late_start`..`late_end`): the same test with
  `late_min_z` (move from the prior close to now, Gao/Baltussen "rest of
  day" return) and VWAP side. `late_min_z` = None switches it off.

Exits: the option rules in ExitRules (default: no fixed target or stop, a
trailing stop once the option has doubled), an optional underlying stop
(`stop`: "ref" = back through the reference price, "vwap_atr" = VWAP -/+
`stop_atr` ATRs at entry, "none"), an optional "momentum failed" exit when a
bar closes back on the wrong side of VWAP (`vwap_exit`), and the engine's
15:45 flatten (15:30 open on hourly bars).

Causality: every input is known at the bar's close. Day open, VWAP, session
high/low and signal counts are running (cumulative) quantities within the
day; prior close, daily trend and VXN are prior-day values from
indicators.build_features.

Result (scripts/research_intraday_momentum.py, results/intraday_momentum.json)
-------------------------------------------------------------------------------
The defaults below are the parameters picked on TRAIN (2024-01-04..2025-06-30)
only: at the 10:30 close, a first hour that moved >= 0.5 expected daily moves
from the open, with a range >= 1.75x the VXN-implied hourly move, in the same
direction as the opening gap ("gap and go"), on the VWAP side; one near-the-
money contract; -50% option stop, otherwise held to the flatten.
Even on TRAIN no variant of this family made money at IV x1.0 once the single
best day (2025-04-09) is removed; at IV x0.7 several did. Out of sample
(TEST, 2025-07-01..2026-12-01) the chosen rules lost at both IV x1.0 and x0.7
(27 signals, win rate 7% / 19%): the $1,500 cash account fell to about $250
(avg yearly about -57% / -54%). The power-hour window lost on TRAIN at both IV
levels and is off. It does NOT meet the 66%/year goal; treat it as a
documented negative result, not a strategy to trade.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

DEFAULTS = dict(
    early_start=60,  # first bar close (minutes after 09:30) checked for an early signal
    early_end=60,  # last bar close checked (60 = only the 10:30 close on hourly bars)
    ref="open",  # "open" = move from today's open, "pdc" = from the prior close (incl. the gap, as in Gao et al.)
    early_min_z=0.5,  # |move| in units of VXN_prev/sqrt(252); None = early window off
    min_rng_z=1.75,  # session range so far / VXN-implied move over the elapsed time
    vwap_filter=True,
    gap_mode="go",  # "any" | "go" (gap points the trade's way) | "fill" (gap points against it)
    gap_min_z=0.0,  # |gap| (units of VXN_prev/sqrt(252)) below this = no gap
    daily_filter=False,
    vix_min=0.0,
    vix_max=9.0,
    sides=0,  # 0 both, 1 calls only, -1 puts only
    late_start=300,  # power-hour window (300 = the 14:30 close)
    late_end=300,
    late_min_z=None,  # None = power-hour window off (it lost money on TRAIN)
    max_signals_per_day=1,  # per window
    stop="none",  # "none" | "ref" | "vwap_atr"
    stop_atr=1.0,
    vwap_exit=False,  # close a call when a bar closes below VWAP (put: above)
)

# Chosen on TRAIN: -50% stop on the option, otherwise held to the 15:45 flatten
# (no take-profit, no trailing stop: on hourly bars both mostly cut winners).
DEFAULT_EXITS = dict(
    tp_pct=None,
    sl_pct=0.50,
    max_hold_min=None,
    use_underlying_levels=True,
    exit_on_opposite=True,
    trail_activate_pct=None,
    trail_giveback_pct=None,
    ratchet_step_usd=None,
)

# One near-the-money contract ($1.50-5.50 band) first, then cheaper tiers.
DEFAULT_TIER_ORDER = ("atm", "mid", "low", "cheap")

SESSION_MIN = 390.0
YEAR_MIN = SESSION_MIN * 252.0


def _interval(index: pd.DatetimeIndex) -> int:
    d = index.to_series().diff().dropna()
    d = d[d < pd.Timedelta(hours=2)]
    return int(d.mode().iloc[0].total_seconds() // 60) if len(d) else 60


def _first_n_per_day(cond: pd.Series, date: pd.Series, n: int) -> pd.Series:
    """True on the first n bars of each day where cond is True (running count, causal)."""
    c = cond.astype(int)
    k = c.groupby(date).cumsum()
    return cond & (k <= n)


def momentum_features(f: pd.DataFrame) -> pd.DataFrame:
    """Causal per-bar inputs (also used by the research script)."""
    interval = _interval(f.index)
    date = f["date"]
    first_bar = f["bar_in_day"] == 0
    day_open = f["open"].where(first_bar).groupby(date).ffill()
    elapsed = f["min_from_open"] + interval  # minutes from 09:30 to this bar's close
    sig_day = f["vix_prev"] / np.sqrt(252.0)  # VXN-implied 1-day move (fraction)
    sig_el = f["vix_prev"] * np.sqrt(elapsed.clip(lower=1) / YEAR_MIN)
    out = pd.DataFrame(index=f.index)
    out["elapsed"] = elapsed
    out["day_open"] = day_open
    out["gap_z"] = (day_open / f["pdc"] - 1.0) / sig_day
    out["z_pdc"] = (f["close"] / f["pdc"] - 1.0) / sig_day
    out["z_open"] = (f["close"] / day_open - 1.0) / sig_day
    out["rng_z"] = ((f["sess_high"] - f["sess_low"]) / day_open) / sig_el
    return out


class IntradayMomentum(Strategy):
    def __init__(self, params: dict | None = None, exits: ExitRules | dict | None = None, tier_order=None):
        if isinstance(exits, dict):
            exits = ExitRules(**{**DEFAULT_EXITS, **exits})
        super().__init__(
            name="intraday_momentum",
            params={**DEFAULTS, **(params or {})},
            exits=exits or ExitRules(**DEFAULT_EXITS),
            tier_order=tuple(tier_order or DEFAULT_TIER_ORDER),
        )

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        m = momentum_features(f)
        date = f["date"]
        close, vwap = f["close"], f["vwap"]
        el = m["elapsed"]
        ok_vix = (f["vix_prev"] >= p["vix_min"]) & (f["vix_prev"] <= p["vix_max"]) & f["vix_prev"].notna()
        above, below = close > vwap, close < vwap
        if not p["vwap_filter"]:
            above = below = pd.Series(True, index=f.index)

        call = pd.Series(False, index=f.index)
        put = pd.Series(False, index=f.index)
        ref_px = pd.Series(np.nan, index=f.index)

        # ---- early window: is the day already moving, and which way? ----
        if p["early_min_z"] is not None:
            z = m["z_pdc"] if p["ref"] == "pdc" else m["z_open"]
            ref = f["pdc"] if p["ref"] == "pdc" else m["day_open"]
            in_win = (el >= p["early_start"]) & (el <= p["early_end"])
            base = in_win & ok_vix & (m["rng_z"] >= p["min_rng_z"])
            g = m["gap_z"]
            no_gap = g.abs() < max(p["gap_min_z"], 1e-12)
            if p["gap_mode"] == "go":
                gap_c, gap_p = (g > 0) & ~no_gap, (g < 0) & ~no_gap
            elif p["gap_mode"] == "fill":
                gap_c, gap_p = (g < 0) & ~no_gap, (g > 0) & ~no_gap
            else:
                gap_c = gap_p = pd.Series(True, index=f.index)
            c_e = base & (z >= p["early_min_z"]) & above & gap_c
            p_e = base & (z <= -p["early_min_z"]) & below & gap_p
            if p["daily_filter"]:
                c_e &= f["daily_bias"] >= 0
                p_e &= f["daily_bias"] <= 0
            c_e = _first_n_per_day(c_e, date, p["max_signals_per_day"])
            p_e = _first_n_per_day(p_e, date, p["max_signals_per_day"])
            call |= c_e
            put |= p_e
            ref_px = ref_px.where(~(c_e | p_e), ref)

        # ---- power hour: rest-of-day momentum into the close ----
        if p["late_min_z"] is not None:
            z = m["z_pdc"]
            in_win = (el >= p["late_start"]) & (el <= p["late_end"]) & ok_vix
            c_l = in_win & (z >= p["late_min_z"]) & above
            p_l = in_win & (z <= -p["late_min_z"]) & below
            c_l = _first_n_per_day(c_l, date, p["max_signals_per_day"]) & ~put
            p_l = _first_n_per_day(p_l, date, p["max_signals_per_day"]) & ~call
            call |= c_l
            put |= p_l
            ref_px = ref_px.where(~((c_l | p_l) & ref_px.isna()), f["pdc"])

        if p["sides"] == 1:
            put[:] = False
        elif p["sides"] == -1:
            call[:] = False
        call &= ~put  # never both

        out = pd.DataFrame(index=f.index)
        out["signal"] = np.where(call, 1, np.where(put, -1, 0))
        if p["stop"] == "ref":
            stp = ref_px
        elif p["stop"] == "vwap_atr":
            stp = pd.Series(np.where(call, vwap - p["stop_atr"] * f["atr"], vwap + p["stop_atr"] * f["atr"]),
                            index=f.index)
        else:
            stp = pd.Series(np.nan, index=f.index)
        out["u_stop"] = np.where(call | put, stp, np.nan)
        out["u_target"] = np.nan
        if p["vwap_exit"]:
            out["exit_call"] = close < vwap
            out["exit_put"] = close > vwap
        return out
