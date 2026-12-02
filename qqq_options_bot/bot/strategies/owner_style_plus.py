"""owner_style_plus: the owner's own QQQ 0DTE playbook plus four math gates.

The owner's playbook (kept as-is)
---------------------------------
Three setups, always in the market's direction (here: calls only while QQQ
closes above VWAP, puts only while it closes below):

1. Breakout of a level: the bar closes above a level that the previous
   bar closed below (on the day's first bar: that the bar opened below)
   -> CALL; mirror image -> PUT. VWAP is not a breakout level.
2. Bounce / reject at a level: the bar dips to support and closes up above
   it -> CALL; pokes into resistance (VWAP counts) and closes down below it
   -> PUT.
3. Afternoon / power hour: at a bar close at or after 14:00 ET, QQQ is at a
   new session high (low) on a bar that closed up (down) -> CALL (PUT).

Levels: prior-day high/low/close, floor pivots (P, R1, S1, R2, S2), the
opening-range high/low, VWAP, the last confirmed swing high/low, and round
$5 numbers. All of them are known at the close of the bar that uses them.

Contract: one contract 1-3 strikes out of the money priced $1.50-$5.50
(`prefer_premium`, `prefer_otm_strikes`, `prefer_strict`). The owner's
latest instruction is "the bot can trade up to 5.50 per contract, only one
contract at 1.50-5.50", which also matches the sizing tier.

Exits: no fixed target ("ride it and trail it"); the owner's $50 ratchet
(`ExitRules.ratchet_step_usd=50`: at +$50 the stop goes to break-even, then
up $50 for every extra $50), a stop before the first +$50 (chosen on TRAIN,
see `STOP_MODES`), and the engine's 15:45 flatten.

The "plus": four gates the owner asked the bot to use
------------------------------------------------------
* direction gate: daily trend (`daily_bias`, from prior-day EMAs) and
  intraday trend (`intraday_bias`, VWAP + 9/21 EMAs) both agree with the
  trade;
* probability gate: Brownian-motion barrier odds (`prob_hit_upper_first`)
  of QQQ reaching the next level before the setup's stop, with the recent
  drift and volatility of bar-to-bar changes;
* statistics gate: z-score vs VWAP not stretched past `z_max` in the trade
  direction, breakout size at least `brk_min_atr` ATRs past the level, and
  the prior-day VXN inside [`vxn_min`, `vxn_max`];
* expected-value gate: price the contract the bot would buy with the
  engine's own `OptionPricer` (ask now; bid at the target and at the stop
  `ev_horizon_min` minutes later) and require
  p*gain - (1-p)*loss - fees >= `ev_min` dollars per contract.

ATR-based distances use an hourly-equivalent ATR (`atr * sqrt(60/interval)`)
so the same parameters mean the same thing on 1h and 5m bars, and the drift
look-back is set in minutes for the same reason.

No look-ahead: every input is a feature from `build_features` (causal by
construction) or a backward-looking rolling statistic; the only shifts are
`close.shift(1)` (the previous bar's close) and same-day `sess_high` /
`sess_low` of the previous bar (all positive shifts); carried stop levels
use a within-day forward fill.

What TRAIN said (scripts/research_owner_style_plus.py)
------------------------------------------------------
Only the EV gate helped, and only at IV x0.7; the direction and probability
gates made the average trade worse at both IVs and the statistics gate was
neutral. TEST (2025-07-01..2026-12-01) lost money at both IVs; see
results/owner_style_plus.json. The chosen parameters are `CHOSEN_PARAMS`.

Engine note (bot/backtest.py, not changed here): when the ratchet stop and a
lower stop (sl_pct or u_stop) trigger in the same bar, the engine fills at
the lower one (min of the stop fills), although a falling price reaches the
ratchet stop first. Stop mode "close" avoids that (its stop is a bar-close
exit, never an intrabar stop); "pct40", chosen on TRAIN, is affected.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import ExecutionConfig
from ..options_math import prob_hit_upper_first
from .base import ExitRules, Strategy

LEVELS = ["pdh", "pdl", "pdc", "pivot", "r1", "s1", "r2", "s2", "orh", "orl", "vwap", "swing_high", "swing_low"]
# Breakouts use the same levels except VWAP (crossing VWAP is a reclaim, and
# VWAP is already the owner's direction line).
BREAKOUT_LEVELS = [c for c in LEVELS if c != "vwap"]

DEFAULTS = dict(
    # ---- owner's setups --------------------------------------------------
    use_breakout=True,
    use_bounce=True,
    use_power=True,
    round_step=5.0,  # round-number levels every $5
    near_atr=0.25,  # "at the level": bar extreme within this many hourly ATRs
    stop_buf_atr=0.25,  # setup stop sits this far beyond the level
    tgt_gap_atr=0.10,  # next level must be at least this far away
    power_start_min=270,  # bar close at/after 14:00 ET (minutes from 09:30)
    # ---- gates ("plus") ----------------------------------------------------
    dir_gate=True,
    min_daily_bias=1,  # calls need daily_bias >= this, puts <= -this
    min_intraday_bias=2,  # calls need intraday_bias >= this, puts <= -this
    prob_gate=True,
    min_prob=0.50,
    drift_lookback_min=720,  # 12 hourly bars
    stat_gate=True,
    z_max=2.0,  # do not chase a move already > z_max std from VWAP
    brk_min_atr=0.10,  # breakout must clear the level by this many ATRs
    vxn_min=0.0,
    vxn_max=0.40,  # prior-day VXN as a decimal
    ev_gate=True,
    ev_min=0.0,  # dollars per contract, after fees
    ev_horizon_min=60,
    # ---- contract preference (owner) --------------------------------------
    pmin=1.50,
    pmax=5.50,
    otm_min=1,
    otm_max=3,
    strict=True,
    # ---- stop before the first +$50 ----------------------------------------
    stop_mode="pct30",
)

# Stop before the first +$50 (the owner did not specify one).
STOP_MODES = {
    "none": dict(sl_pct=None, level=False),  # only ratchet + 15:45 flatten
    "pct25": dict(sl_pct=0.25, level=False),
    "pct30": dict(sl_pct=0.30, level=False),
    "pct40": dict(sl_pct=0.40, level=False),
    "level": dict(sl_pct=None, level=True),  # intrabar: QQQ trades back through the setup's stop level
    # QQQ *closes* back through the setup's stop level -> exit at the next
    # bar's open (exit_call / exit_put). Not an intrabar stop, so it never
    # competes with the ratchet inside a bar (see the engine note below).
    "close": dict(sl_pct=None, level=False, close=True),
    "close_pct40": dict(sl_pct=0.40, level=False, close=True),
}

SETUP_NAMES = {0: "", 1: "breakout", 2: "bounce_reject", 3: "power_hour"}

# Parameters chosen on TRAIN (2024-01-04..2025-06-30) by
# scripts/research_owner_style_plus.py (see results/owner_style_plus.json).
# DEFAULTS above are the pre-registered starting point of that search and are
# kept unchanged so the search reproduces.
CHOSEN_PARAMS = {
    **DEFAULTS,
    "dir_gate": False,  # hurt per-trade P&L on TRAIN at both IVs
    "prob_gate": False,  # hurt per-trade P&L on TRAIN at both IVs
    "stat_gate": False,  # neutral alone; with the EV gate it left < 20 TRAIN trades
    "ev_gate": True,  # the only gate that helped on TRAIN (at IV x0.7)
    "ev_min": 10.0,
    "ev_horizon_min": 60,
    "drift_lookback_min": 720,
    "strict": True,
    "stop_mode": "pct40",
}


def _interval_min(idx: pd.DatetimeIndex) -> int:
    d = pd.Series(idx).diff().dropna()
    d = d[d < pd.Timedelta(hours=2)]
    return int(d.dt.total_seconds().div(60).mode().iloc[0])


def make_exits(stop_mode: str) -> ExitRules:
    sm = STOP_MODES[stop_mode]
    return ExitRules(
        tp_pct=None,  # ride it
        sl_pct=sm["sl_pct"],
        max_hold_min=None,
        use_underlying_levels=sm["level"],
        exit_on_opposite=False,
        trail_activate_pct=None,
        trail_giveback_pct=None,
        ratchet_step_usd=50.0,  # owner's $50 ratchet
    )


class OwnerStylePlus(Strategy):
    def __init__(self, params: dict | None = None, exe: ExecutionConfig | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="owner_style_plus",
            params=p,
            exits=make_exits(p["stop_mode"]),
            tier_order=("atm",),  # fallback (if not strict): one contract at $1.50-$5.50
            prefer_premium=(p["pmin"], p["pmax"]),
            prefer_otm_strikes=(p["otm_min"], p["otm_max"]),
            prefer_strict=p["strict"],
        )
        # Pricing assumptions used by the EV gate (same model as the engine).
        self.exe = exe or ExecutionConfig()
        from ..backtest import OptionPricer  # lazy: bot.backtest imports bot.strategies

        self.pricer = OptionPricer(self.exe)

    # ------------------------------------------------------------------ helpers
    def _pick_strike(self, S: float, minutes_left: float, iv: float, is_call: bool):
        """The strike the engine would prefer (ignores the account's capital cap)."""
        p, inc = self.params, self.exe.strike_increment
        for otm in range(p["otm_min"], p["otm_max"] + 1):
            K = (math.floor(S / inc) + otm) * inc if is_call else (math.ceil(S / inc) - otm) * inc
            a = self.pricer.ask(S, K, minutes_left, iv, is_call)
            if p["pmin"] <= a <= p["pmax"]:
                return K, a
        if p["strict"]:
            return None
        base = math.floor(S / inc) * inc if is_call else math.ceil(S / inc) * inc
        cands = [base + k * inc * (1 if is_call else -1) for k in range(-3, 6)]
        for K in sorted(cands, key=lambda k: abs(k - S)):
            a = self.pricer.ask(S, K, minutes_left, iv, is_call)
            if p["pmin"] <= a <= p["pmax"]:
                return K, a
        return None

    # ---------------------------------------------------------------- generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        n = len(f)
        interval = _interval_min(f.index)
        close = f["close"].to_numpy(float)
        open_ = f["open"].to_numpy(float)
        high = f["high"].to_numpy(float)
        low = f["low"].to_numpy(float)
        vwap = f["vwap"].to_numpy(float)
        atr_h = (f["atr"] * math.sqrt(60.0 / interval)).to_numpy(float)
        bar_end = (f["min_from_open"] + interval).to_numpy(float)
        same_day = (f["date"] == f["date"].shift(1)).to_numpy()
        # Reference price a breakout must cross from: the previous bar's close
        # within the day; on the day's first bar its own open (an overnight
        # gap through a level is not a breakout on that bar).
        prev_close = np.where(same_day, f["close"].shift(1).to_numpy(float), open_)
        prev_sh = np.where(same_day, f["sess_high"].shift(1).to_numpy(float), np.nan)
        prev_sl = np.where(same_day, f["sess_low"].shift(1).to_numpy(float), np.nan)

        M = f[LEVELS].to_numpy(float)
        Mb = f[BREAKOUT_LEVELS].to_numpy(float)
        rs = p["round_step"]

        # --- setup 1: breakout of a level (highest level crossed up / lowest crossed down)
        cross_up = (Mb >= prev_close[:, None]) & (Mb < close[:, None])
        brk_up_lvl = np.where(cross_up, Mb, -np.inf).max(axis=1)
        r_up = np.floor(close / rs) * rs
        r_up = np.where((r_up >= prev_close) & (r_up < close), r_up, -np.inf)
        brk_up_lvl = np.maximum(brk_up_lvl, r_up)
        cross_dn = (Mb <= prev_close[:, None]) & (Mb > close[:, None])
        brk_dn_lvl = np.where(cross_dn, Mb, np.inf).min(axis=1)
        r_dn = np.ceil(close / rs) * rs
        r_dn = np.where((r_dn <= prev_close) & (r_dn > close), r_dn, np.inf)
        brk_dn_lvl = np.minimum(brk_dn_lvl, r_dn)
        brk_up = np.isfinite(brk_up_lvl)
        brk_dn = np.isfinite(brk_dn_lvl)

        # --- nearest support / resistance relative to the close (+ round numbers)
        below = np.where(M < close[:, None], M, -np.inf).max(axis=1)
        sup = np.maximum(below, np.floor(close / rs) * rs - np.where(np.floor(close / rs) * rs >= close, rs, 0))
        above = np.where(M > close[:, None], M, np.inf).min(axis=1)
        res = np.minimum(above, np.ceil(close / rs) * rs + np.where(np.ceil(close / rs) * rs <= close, rs, 0))

        # --- setup 2: bounce off support / rejection at resistance (VWAP is a level)
        near = p["near_atr"] * atr_h
        bounce = (low <= sup + near) & (close > open_) & (close > sup)
        reject = (high >= res - near) & (close < open_) & (close < res)

        # --- setup 3: power hour (bar closes at/after 14:00) new session extreme
        late = bar_end >= p["power_start_min"]
        pw_up = late & (close > prev_sh) & (close > open_)
        pw_dn = late & (close < prev_sl) & (close < open_)

        # --- owner's own "market direction": the side of VWAP
        up_dir = close > vwap
        dn_dir = close < vwap

        setup = np.zeros(n, int)
        sig = np.zeros(n, int)
        stop = np.full(n, np.nan)
        brk_size = np.full(n, np.nan)
        buf = p["stop_buf_atr"] * atr_h

        def assign(mask, s_code, direction, stop_lvl, size=None):
            m = mask & (sig == 0)
            sig[m] = direction
            setup[m] = s_code
            stop[m] = stop_lvl[m]
            if size is not None:
                brk_size[m] = size[m]

        if p["use_breakout"]:
            assign(brk_up & up_dir, 1, 1, brk_up_lvl - buf, (close - brk_up_lvl) / atr_h)
            assign(brk_dn & dn_dir, 1, -1, brk_dn_lvl + buf, (brk_dn_lvl - close) / atr_h)
        if p["use_bounce"]:
            assign(bounce & up_dir, 2, 1, sup - buf)
            assign(reject & dn_dir, 2, -1, res + buf)
        if p["use_power"]:
            assign(pw_up & up_dir, 3, 1, np.minimum(low, vwap) - buf)
            assign(pw_dn & dn_dir, 3, -1, np.maximum(high, vwap) + buf)

        # Target = next level beyond the close, at least tgt_gap ATRs away.
        gap = p["tgt_gap_atr"] * atr_h
        tgt_up = np.where(M > (close + gap)[:, None], M, np.inf).min(axis=1)
        tgt_up = np.minimum(tgt_up, (np.floor((close + gap) / rs) + 1) * rs)
        tgt_dn = np.where(M < (close - gap)[:, None], M, -np.inf).max(axis=1)
        tgt_dn = np.maximum(tgt_dn, (np.ceil((close - gap) / rs) - 1) * rs)
        target = np.where(sig > 0, tgt_up, np.where(sig < 0, tgt_dn, np.nan))

        ok = (sig != 0) & np.isfinite(stop) & np.isfinite(atr_h)
        # stop must be on the losing side of the close
        ok &= np.where(sig > 0, stop < close, stop > close)

        # ---------------- gate: market direction (daily + intraday) ---------------
        db = f["daily_bias"].to_numpy(float)
        ib = f["intraday_bias"].to_numpy(float)
        dir_ok = np.where(sig > 0, (db >= p["min_daily_bias"]) & (ib >= p["min_intraday_bias"]),
                          (db <= -p["min_daily_bias"]) & (ib <= -p["min_intraday_bias"]))

        # ---------------- gate: probability (barrier odds with recent drift) ------
        lb = max(int(round(p["drift_lookback_min"] / interval)), 3)
        dc = f["close"].diff()
        mu = dc.rolling(lb, min_periods=3).mean().to_numpy(float)
        sd = dc.rolling(lb, min_periods=3).std().to_numpy(float)
        p_hit = np.full(n, np.nan)
        for i in np.flatnonzero(ok):
            if not (np.isfinite(mu[i]) and np.isfinite(sd[i])):
                continue
            if sig[i] > 0:
                p_hit[i] = prob_hit_upper_first(close[i], target[i], stop[i], mu[i], sd[i])
            else:
                p_hit[i] = 1.0 - prob_hit_upper_first(close[i], stop[i], target[i], mu[i], sd[i])
        prob_ok = p_hit >= p["min_prob"]

        # ---------------- gate: statistics ----------------------------------------
        z = f["z_vwap"].to_numpy(float)
        vx = f["vix_prev"].to_numpy(float)
        z_ok = np.where(sig > 0, ~(z > p["z_max"]), ~(z < -p["z_max"]))  # NaN z passes
        brk_ok = np.where(setup == 1, brk_size >= p["brk_min_atr"], True)
        vx_ok = (vx >= p["vxn_min"]) & (vx <= p["vxn_max"])
        stat_ok = z_ok & brk_ok & vx_ok

        # ---------------- gate: expected value with modeled option prices ---------
        ev = np.full(n, np.nan)
        fees = 2 * (self.exe.commission_per_contract + self.exe.fees_per_contract)
        for i in np.flatnonzero(ok & np.isfinite(p_hit)):
            if not np.isfinite(vx[i]):
                continue
            is_call = sig[i] > 0
            m_entry = 390.0 - bar_end[i]  # minutes left at the next bar's open
            if m_entry <= 15:
                continue
            pk = self._pick_strike(close[i], m_entry, vx[i], is_call)
            if pk is None:
                ev[i] = -np.inf  # the engine would not find a contract either
                continue
            K, a = pk
            m_later = max(m_entry - p["ev_horizon_min"], 15.0)
            v_t = self.pricer.bid(target[i], K, m_later, vx[i], is_call)
            v_s = self.pricer.bid(stop[i], K, m_later, vx[i], is_call)
            ev[i] = 100.0 * (p_hit[i] * (v_t - a) + (1 - p_hit[i]) * (v_s - a)) - fees
        ev_ok = ev >= p["ev_min"]

        go = ok.copy()
        if p["dir_gate"]:
            go &= dir_ok
        if p["prob_gate"]:
            go &= prob_ok
        if p["stat_gate"]:
            go &= stat_ok
        if p["ev_gate"]:
            go &= ev_ok

        final = np.where(go, sig, 0)
        out = pd.DataFrame(index=f.index)
        out["signal"] = final.astype(int)
        out["u_target"] = np.nan  # ride it: no fixed target
        sm = STOP_MODES[p["stop_mode"]]
        out["u_stop"] = np.where(final != 0, stop, np.nan) if sm["level"] else np.nan
        if sm.get("close"):
            # Stop level of the latest call / put signal today, carried forward
            # within the day (causal ffill). While a position is open, a newer
            # same-side signal moves the stop to its (usually tighter) level.
            day = f["date"]
            cs = pd.Series(np.where(final > 0, stop, np.nan), index=f.index).groupby(day).ffill()
            ps = pd.Series(np.where(final < 0, stop, np.nan), index=f.index).groupby(day).ffill()
            out["exit_call"] = (f["close"] < cs).fillna(False)
            out["exit_put"] = (f["close"] > ps).fillna(False)
        # diagnostics (ignored by the engine)
        out["setup"] = np.where(final != 0, setup, 0)
        out["raw_signal"] = np.where(ok, sig, 0)
        out["raw_setup"] = np.where(ok, setup, 0)
        out["target"] = target
        out["stop"] = stop
        out["p_hit"] = p_hit
        out["ev"] = ev
        out["dir_ok"] = dir_ok & ok
        out["prob_ok"] = prob_ok & ok
        out["stat_ok"] = stat_ok & ok
        out["ev_ok"] = ev_ok & ok
        return out
