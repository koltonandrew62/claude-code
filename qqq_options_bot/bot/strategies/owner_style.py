"""owner_style: the account owner's own QQQ 0DTE playbook, encoded literally.

The owner's rules (how they grew $50 into $1,600):

Entries -- three setups, always in the market's direction
  1. Breakout of a level: QQQ closes above a resistance level it was below
     -> CALL; closes below a support level it was above -> PUT.
  2. Bounce / reject at a level: the bar tags a support level (or VWAP) and
     closes back up above it -> CALL; the bar tags a resistance level or
     VWAP and closes back down below it -> PUT.
  3. Afternoon / power hour (bars that close at or after ~14:00): a bar
     that closes further in the market's direction (up bar above the prior
     close in an up market -> CALL; down bar below the prior close in a
     down market -> PUT).

Market direction ("all in the market's direction")
  direction="intraday": close vs VWAP and EMA9 vs EMA21 agree
                        (intraday_bias == +2 up, -2 down)
  direction="vwap":     close above / below VWAP only

Levels (what "support" and "resistance" are)
  level_set="all": prior-day high/low/close, floor pivot, R1/S1/R2/S2,
                   opening-range high/low, VWAP, last confirmed swing
                   high/low, and $5 round numbers (the project's standard
                   nearest_levels set).
  level_set="key": prior-day high/low/close, opening-range high/low and
                   VWAP only.

Contract (engine-side, via Strategy fields)
  1-3 strikes out of the money, premium $1.50-$5.50, one contract
  (prefer_otm_strikes=(1, 3), prefer_premium=(1.50, 5.50),
  prefer_strict=True: if no strike in that box fits the caps, no trade).
  The owner corrected the range to "up to 5.50 per contract, only one
  contract at 1.50-5.50"; the 20%-of-equity cap still applies, so with
  $1,500 the dearest affordable contract is about $2.99.

Exits
  * The owner's $50 ratchet: at +$50 open profit the stop goes to
    break-even, then up $50 for every further +$50
    (ExitRules.ratchet_step_usd=50).
  * Winners ride: no profit target, no time stop; everything is flat by the
    engine's 15:45 rule.
  * Stop before the first +$50 (not specified by the owner, chosen on
    TRAIN): stop_mode="pct" -> option stop at -sl_pct;
    stop_mode="level" -> QQQ breaking back through the setup's level by
    stop_atr ATRs (u_stop).
  * trend_exit="vwap": close back through VWAP against the trade, or an
    opposite signal, exits at the next bar's open. "none": no such exit.
    stop_mode="none" is the most literal reading (no stop until +$50).

Chosen on TRAIN (2024-01-04..2025-06-30, scripts/research_owner_style.py):
level_set="key", confirm_atr=0.25, direction="intraday", stop_mode="pct",
sl_pct=0.30, trend_exit="vwap". Every one of the 64 combinations lost
money on TRAIN, and TEST (2025-07-01..2026-12-01) lost about 52% at IV x1.0
and x0.7; see results/owner_style.json.

Every input is known at the close of the signal bar (prior-day levels and
VXN are shifted by build_features; VWAP, EMAs, ATR, opening range and
swings are causal). The engine fills at the next bar's open.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

KEY_LEVELS = ["pdh", "pdl", "pdc", "orh", "orl", "vwap"]
ALL_LEVELS = ["pdh", "pdl", "pdc", "pivot", "r1", "s1", "r2", "s2", "orh", "orl", "vwap", "swing_high", "swing_low"]

DEFAULTS = dict(
    level_set="key",  # "all" | "key"   (defaults = the TRAIN pick)
    round_step=5.0,  # $ round-number levels added when level_set == "all"
    confirm_atr=0.25,  # breakout close must clear the level by this many ATRs
    near_atr=0.25,  # bounce/reject: bar must reach within this many ATRs of the level
    power_start=14 * 60,  # power-hour setup: bars closing at/after 14:00 ET
    direction="intraday",  # "intraday" | "vwap"
    stop_mode="pct",  # "pct" | "level" | "none" (no stop until the ratchet engages)
    sl_pct=0.30,  # option stop before the ratchet engages (stop_mode == "pct")
    stop_atr=0.25,  # u_stop buffer beyond the setup level (stop_mode == "level")
    trend_exit="vwap",  # "none" | "vwap"
    ratchet_usd=50.0,
    prefer_premium=(1.50, 5.50),
    prefer_otm=(1, 3),
)


class OwnerStyle(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        exits = ExitRules(
            tp_pct=None,  # ride winners
            sl_pct=p["sl_pct"] if p["stop_mode"] == "pct" else None,
            max_hold_min=None,
            use_underlying_levels=p["stop_mode"] == "level",
            exit_on_opposite=p["trend_exit"] == "vwap",
            trail_activate_pct=None,
            trail_giveback_pct=None,
            ratchet_step_usd=p["ratchet_usd"],
        )
        super().__init__(
            name="owner_style",
            params=p,
            exits=exits,
            tier_order=("atm",),
            prefer_premium=tuple(p["prefer_premium"]),
            prefer_otm_strikes=tuple(p["prefer_otm"]),
            prefer_strict=True,
        )

    # ------------------------------------------------------------------
    def _levels(self, f: pd.DataFrame) -> np.ndarray:
        p = self.params
        cols = ALL_LEVELS if p["level_set"] == "all" else KEY_LEVELS
        mat = f[cols].to_numpy(dtype=float)
        if p["level_set"] == "all" and p["round_step"]:
            # $5 round numbers just below and just above the bar's range
            step = p["round_step"]
            lo = np.floor(f["low"].to_numpy() / step) * step
            hi = np.ceil(f["high"].to_numpy() / step) * step
            mat = np.column_stack([mat, lo, lo + step, hi - step, hi])
        return mat

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        o = f["open"].to_numpy(dtype=float)
        h = f["high"].to_numpy(dtype=float)
        l = f["low"].to_numpy(dtype=float)
        c = f["close"].to_numpy(dtype=float)
        atr = f["atr"].to_numpy(dtype=float)
        vwap = f["vwap"].to_numpy(dtype=float)
        date = f["date"].to_numpy()

        # previous close inside the same session; for the first bar of a day,
        # the day's open (so an overnight gap alone is not a "break")
        prev_c = np.r_[np.nan, c[:-1]]
        same_day = np.r_[False, date[1:] == date[:-1]]
        ref = np.where(same_day, prev_c, o)

        # ---- market direction ---------------------------------------
        if p["direction"] == "intraday":
            ib = f["intraday_bias"].to_numpy(dtype=float)
            up, dn = ib >= 2, ib <= -2
        else:
            up, dn = c > vwap, c < vwap

        L = self._levels(f)  # (n, k), NaN where a level is unknown
        A = atr[:, None]
        ok = np.isfinite(L) & np.isfinite(A)
        with np.errstate(invalid="ignore"):
            # 1) breakout: was at/below the level, closes above it (+ buffer)
            brk_up_m = ok & (ref[:, None] <= L) & (c[:, None] > L + p["confirm_atr"] * A)
            brk_dn_m = ok & (ref[:, None] >= L) & (c[:, None] < L - p["confirm_atr"] * A)
            # 2) bounce: tagged the level from above, closed back above it, up bar
            bnc_m = ok & (l[:, None] <= L + p["near_atr"] * A) & (c[:, None] > L) & (ref[:, None] > L)
            bnc_m &= (c > o)[:, None]
            # reject: tagged the level from below, closed back below it, down bar
            rej_m = ok & (h[:, None] >= L - p["near_atr"] * A) & (c[:, None] < L) & (ref[:, None] < L)
            rej_m &= (c < o)[:, None]

        brk_up, brk_dn = brk_up_m.any(1), brk_dn_m.any(1)
        bounce, reject = bnc_m.any(1), rej_m.any(1)

        # 3) power hour: bars closing at/after power_start
        interval = int(pd.Series(f.index).diff().dropna().dt.total_seconds().mode().iloc[0] // 60)
        close_min = (f.index.hour * 60 + f.index.minute).to_numpy() + interval
        pm = close_min >= p["power_start"]
        with np.errstate(invalid="ignore"):
            ph_up = pm & same_day & (c > o) & (c > prev_c)
            ph_dn = pm & same_day & (c < o) & (c < prev_c)

        call_set = up & (brk_up | bounce | ph_up)
        put_set = dn & (brk_dn | reject | ph_dn)
        go_call = call_set & ~put_set
        go_put = put_set & ~call_set

        out = pd.DataFrame(index=f.index)
        out["signal"] = np.where(go_call, 1, np.where(go_put, -1, 0))
        out["setup"] = np.where(
            go_call,
            np.where(brk_up, "breakout", np.where(bounce, "bounce", "power_hour")),
            np.where(go_put, np.where(brk_dn, "breakdown", np.where(reject, "reject", "power_hour")), ""),
        )
        out["u_target"] = np.nan

        # ---- level stop: the setup's level, stop_atr ATRs beyond it --------
        if p["stop_mode"] == "level":
            big = np.where(ok, L, np.nan)
            with np.errstate(invalid="ignore"):
                # calls: highest level the bar broke / bounced from; else VWAP
                lc = np.where(brk_up_m | bnc_m, big, -np.inf).max(1)
                lc = np.where(np.isfinite(lc), lc, vwap)
                lp = np.where(brk_dn_m | rej_m, big, np.inf).min(1)
                lp = np.where(np.isfinite(lp), lp, vwap)
            # never place the stop on the wrong side of the entry close
            cs = np.minimum(lc, c) - p["stop_atr"] * atr
            ps = np.maximum(lp, c) + p["stop_atr"] * atr
            out["u_stop"] = np.where(go_call, cs, np.where(go_put, ps, np.nan))
        else:
            out["u_stop"] = np.nan

        if p["trend_exit"] == "vwap":
            out["exit_call"] = c < vwap
            out["exit_put"] = c > vwap
        return out
