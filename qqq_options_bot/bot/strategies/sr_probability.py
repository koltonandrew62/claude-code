"""sr_probability: support/resistance reactions, barrier odds and an EV gate.

What was wrong with the sr_trend baseline
-----------------------------------------
(numbers from scripts/research_sr_probability.py, 1h bars, TRAIN period
2024-01-04..2025-06-30 unless stated)

1. Contract choice. The baseline tries the cheapest tier first, so 39 of its
   41 trades were 4-ish $0.50-0.75 contracts 1-7 strikes out of the money.
   In this engine IV = prior-day VXN, while QQQ's realized volatility between
   10:30 and 15:30 is only ~0.5-0.7x VXN. Far-OTM 0DTE options are almost
   pure volatility, so they are the most over-priced per dollar: buying one at
   a random time and holding it to the flatten loses ~60-70% on average,
   against ~30% for the one-contract $1.50-5.50 near-the-money option.
2. Stops inside the noise. A -35% option stop on a $0.60 option leaves about
   $0.17 of room after paying the ask (the bid is already ~$0.04 lower) and
   half an hour of theta. 34 of 41 baseline trades were stopped out, several
   while QQQ was moving in the trade's favour.
3. Wrong side of the market. The baseline buys calls at support only when
   the daily trend is up (and puts at resistance only when it is down). On
   TRAIN, QQQ's next-hour move after those signals averaged about 0 bp,
   so the option's time decay and spread made every variant lose. The
   bullish S/R reactions that *were* followed by a real move came while the
   daily trend was down (a pullback inside the 2024-25 bull market): about
   +11..17 bp in the next hour, in each of the three half-years of TRAIN.
   Bearish reactions had no edge in any daily regime. Pre-2024 daily data
   shows the same pullback drift in 2010-2023 but not in 2000-2009, so this
   is a bull-market effect, not a law.

Design
------
* Direction: `call_regime="pullback"` buys calls only when the daily trend is
  down (prior close < EMA20 < EMA50, i.e. daily_bias <= -1). Puts are off by
  default (`put_regime="off"`); "bear_rally" (below the 200-day SMA and
  daily_bias >= 1) is the mirror image for a bear market and never fired on
  TRAIN, so it is untested.
* Trigger: the bar tested a support level (its low came within `near_atr`
  ATRs of the level, or pierced it) and closed green above it, or it closed
  up through a level (`use_breakouts`). Levels: prior-day high/low/close,
  floor pivots (P, R1, S1, R2, S2), the 30-minute opening range, VWAP,
  confirmed swing pivots and $5 round numbers.
* Geometry: the stop on QQQ sits `stop_atr` ATRs below the level that held
  (and at least `min_stop_atr` ATRs below the close); the target is the next
  level overhead at least `tgt_min_atr` ATRs away (`target="level"`), or
  there is no target and the trade is closed by the time stop
  (`target="none"`).
* Probability and EV: QQQ is modelled as Brownian motion with today's
  realized volatility (Parkinson estimate over `vol_lookback_min` minutes)
  and an assumed drift of `edge_sd_hr` hourly sigmas in the trade's
  direction. `p_target` = P(target before stop) from
  options_math.prob_hit_upper_first. The EV gate simulates `n_paths` paths
  (fixed seed) to the target, the stop or the time stop and prices the
  option at each exit with the engine's own OptionPricer model (ask on
  entry, bid on exit, fees both ways). A trade is taken only if the expected
  return on the premium is at least `min_ev`. Late entries (little time
  value left, fast decay), stops that are too tight for the spread and
  targets too close to pay for it fail this test.
* Contract: `contract="atm"` tries the one-contract $1.50-5.50 tier first
  (nearest the money that fits the 20% cap), then $1.01-1.25, $0.76-1.00,
  $0.50-0.75. "itm" prefers the first 0-2 strikes in the money,
  "owner" the owner's 1-3 strikes OTM at $1.50-2.50, "cheap" the baseline's
  cheapest-first order.

Everything a row uses is known at that bar's close: prior-day levels and VXN
come shifted from build_features, intraday levels are running values, and
realized volatility is a trailing window. The engine fills at the next bar's
open.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd
from scipy.special import ndtr

from ..config import DEFAULT_TIERS, ExecutionConfig
from ..options_math import prob_hit_upper_first
from ..sizing import tier_for_premium
from .base import ExitRules, Strategy

CLOSE_MIN = 390  # minutes from 09:30 to 16:00
FLATTEN_MIN = 375  # 15:45

LEVELS = ["pdh", "pdl", "pdc", "pivot", "r1", "s1", "r2", "s2", "orh", "orl", "vwap", "swing_high", "swing_low"]

# Defaults = the parameters chosen on TRAIN by scripts/research_sr_probability.py
DEFAULTS = dict(
    # market direction
    call_regime="pullback",  # "pullback": daily_bias <= -1 | "trend": daily_bias >= 1 | "any" | "off"
    put_regime="off",  # "off" | "bear_rally": pdc < SMA200 and daily_bias >= 1 | "trend": daily_bias <= -1 | "any"
    # S/R trigger
    near_atr=0.35,
    use_breakouts=True,
    round_step=5.0,
    # trade geometry (QQQ price levels)
    stop_atr=0.5,
    min_stop_atr=0.5,
    target="none",  # "level" | "none"
    tgt_min_atr=1.0,
    hold_min=120,
    # probability / expected value
    edge_sd_hr=0.30,
    vol_lookback_min=840,
    min_prob=0.0,
    min_ev=0.0,
    ev_max_ask=3.00,  # premium cap used to guess the strike (20% of $1,500)
    n_paths=400,
    seed=7,
    # contract choice
    contract="atm",
    sl_pct=0.50,  # backstop stop on the option itself
)

_TIER_ORDERS = {
    "atm": ("atm", "mid", "low", "cheap"),
    "itm": ("atm", "mid", "low", "cheap"),
    "owner": ("atm", "mid", "low", "cheap"),
    "cheap": ("cheap", "low", "mid", "atm"),
}


def _bs_vec(S, K, T, sig, r, is_call):
    """Vectorized Black-Scholes (T in years); intrinsic value at T <= 0."""
    S = np.asarray(S, dtype=float)
    T = np.asarray(T, dtype=float) * np.ones_like(S)
    sig = np.asarray(sig, dtype=float) * np.ones_like(S)
    out = np.where(is_call, np.maximum(S - K, 0.0), np.maximum(K - S, 0.0))
    live = (T > 0) & (sig > 0)
    if live.any():
        s, t, v = S[live], T[live], sig[live]
        sq = v * np.sqrt(t)
        d1 = (np.log(s / K) + (r + 0.5 * v * v) * t) / sq
        d2 = d1 - sq
        if is_call:
            out[live] = s * ndtr(d1) - K * np.exp(-r * t) * ndtr(d2)
        else:
            out[live] = K * np.exp(-r * t) * ndtr(-d2) - s * ndtr(-d1)
    return out


class SRProbability(Strategy):
    def __init__(self, params: dict | None = None, exits: ExitRules | None = None, tier_order=None,
                 exe: ExecutionConfig | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="sr_probability",
            params=p,
            exits=exits or ExitRules(
                tp_pct=None,
                sl_pct=p["sl_pct"],
                max_hold_min=p["hold_min"],
                use_underlying_levels=True,
                exit_on_opposite=True,
                trail_activate_pct=None,
                trail_giveback_pct=None,
            ),
            tier_order=tier_order or _TIER_ORDERS[p["contract"]],
        )
        if p["contract"] == "itm":
            self.prefer_premium, self.prefer_otm_strikes, self.prefer_strict = (1.50, 5.50), (-2, 0), False
        elif p["contract"] == "owner":
            self.prefer_premium, self.prefer_otm_strikes, self.prefer_strict = (1.50, 2.50), (1, 3), False
        # Pricing model for the EV gate. In a backtest pass the engine's
        # ExecutionConfig (the strategy then "sees" the same option prices the
        # engine fills at, as a live bot sees real quotes); default = 1.0x VXN.
        self.exe = exe or ExecutionConfig()

    # ------------------------------------------------------------------ pricing
    def _iv(self, atm_iv, S, K):
        e = self.exe
        base = atm_iv * e.iv_multiplier
        m = np.log(K / np.asarray(S, dtype=float))
        return np.maximum(np.where(m < 0, base + e.put_skew * (-m) * 10.0, base - e.call_skew * m * 10.0), 0.01)

    def _quote(self, S, K, minutes_left, atm_iv, is_call, side):
        e = self.exe
        T = np.maximum(np.asarray(minutes_left, dtype=float), 0.0) / (390.0 * 252.0)
        mid = _bs_vec(S, K, T, self._iv(atm_iv, S, K), e.risk_free_rate, is_call)
        hs = np.maximum(e.min_spread, e.spread_pct * mid) / 2.0
        if side == "ask":
            return np.round(mid + hs + e.slippage + 1e-9, 2)
        return np.maximum(np.round(mid - hs - e.slippage + 1e-9, 2), 0.0)

    def _guess_contract(self, S, minutes_left, atm_iv, is_call):
        """Mimic backtest.pick_contract (ignoring the equity cap except ev_max_ask)."""
        inc = self.exe.strike_increment
        base = math.floor(S / inc) * inc if is_call else math.ceil(S / inc) * inc
        ks = np.array([base + k * inc for k in range(-3, 40)]) if is_call else np.array([base - k * inc for k in range(-3, 40)])
        asks = self._quote(np.full(len(ks), S), ks, minutes_left, atm_iv, is_call, "ask")
        cap = self.params["ev_max_ask"]
        dist = np.abs(ks - S)
        pp, po = getattr(self, "prefer_premium", None), getattr(self, "prefer_otm_strikes", None)
        if pp is not None or po is not None:
            otm = np.ceil(((ks - S) if is_call else (S - ks)) / inc - 1e-9)
            ok = (asks <= cap) & np.array([tier_for_premium(a, DEFAULT_TIERS) is not None for a in asks])
            if pp is not None:
                ok &= (asks >= pp[0]) & (asks <= pp[1])
            if po is not None:
                ok &= (otm >= po[0]) & (otm <= po[1])
            if ok.any():
                j = np.where(ok)[0][np.argmin(dist[ok])]
                return float(ks[j]), float(asks[j])
        names = np.array([(tier_for_premium(a, DEFAULT_TIERS).name if tier_for_premium(a, DEFAULT_TIERS) else "")
                          for a in asks])
        for name in self.tier_order:
            ok = (names == name) & (asks <= cap)
            if ok.any():
                j = np.where(ok)[0][np.argmin(dist[ok])]
                return float(ks[j]), float(asks[j])
        return None

    def _ev(self, d, S0, tau0, H, tgt, stp, mu, sig, atm_iv, Z, dt):
        """Expected return on premium of one trade (Monte Carlo, Brownian QQQ)."""
        is_call = d > 0
        pick = self._guess_contract(S0, tau0, atm_iv, is_call)
        if pick is None:
            return np.nan, np.nan
        K, ask = pick
        fee = (self.exe.commission_per_contract + self.exe.fees_per_contract) / 100.0
        n_steps = max(int(math.ceil(H / dt)), 1)
        z = Z[:, :n_steps]
        # x = move in the trade's favour (price units)
        x = np.cumsum(mu * dt + sig * math.sqrt(dt) * z, axis=1)
        a = d * (tgt - S0) if np.isfinite(tgt) else np.inf
        b = d * (S0 - stp) if np.isfinite(stp) else np.inf
        hit_a = x >= a
        hit_b = x <= -b
        first_a = np.where(hit_a.any(axis=1), hit_a.argmax(axis=1), n_steps)
        first_b = np.where(hit_b.any(axis=1), hit_b.argmax(axis=1), n_steps)
        k = np.minimum(first_a, first_b)
        t_exit = np.minimum((k + 1) * dt, H)
        x_end = x[:, -1]
        x_exit = np.where(first_b <= first_a, -b, a)  # stop wins ties (engine does the same)
        x_exit = np.where(k >= n_steps, x_end, x_exit)
        S_exit = S0 + d * x_exit
        bids = self._quote(S_exit, K, tau0 - t_exit, atm_iv, is_call, "bid")
        ev = (bids.mean() - fee - (ask + fee)) / (ask + fee)
        return float(ev), float(ask)

    # ----------------------------------------------------------------- signals
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        idx = f.index
        step = idx.to_series().diff().dropna()
        interval = int(step[step < pd.Timedelta(hours=2)].mode().iloc[0].total_seconds() // 60)

        c, o, h, l = f["close"], f["open"], f["high"], f["low"]
        atr = f["atr"]
        prev_c = c.shift(1)

        # ---- realized volatility per minute, in QQQ dollars (Parkinson, trailing window)
        pk = (np.log(h / l) ** 2) / (4.0 * math.log(2.0))
        nb = max(int(round(p["vol_lookback_min"] / interval)), 3)
        sig_min = np.sqrt(pk.rolling(nb, min_periods=3).mean() / interval) * c

        # ---- S/R reaction triggers
        lv = {k: f[k] for k in LEVELS if k in f}
        if p["round_step"]:
            rs = p["round_step"]
            lv["round_dn"] = np.floor(c / rs) * rs  # nearest round number below
            lv["round_up"] = np.ceil(c / rs) * rs
        near = p["near_atr"] * atr
        green, red = c > o, c < o
        call_lvl = pd.Series(-np.inf, index=idx)
        put_lvl = pd.Series(np.inf, index=idx)
        for name, L in lv.items():
            Lp = L.shift(1) if name not in ("round_dn", "round_up") else L
            held_sup = (l <= L + near) & (c > L) & green
            held_res = (h >= L - near) & (c < L) & red
            if p["use_breakouts"]:
                held_sup |= (c > L) & (prev_c <= Lp) & green
                held_res |= (c < L) & (prev_c >= Lp) & red
            call_lvl = call_lvl.where(~held_sup.fillna(False) | (call_lvl >= L), L)
            put_lvl = put_lvl.where(~held_res.fillna(False) | (put_lvl <= L), L)
        call_trig = np.isfinite(call_lvl)
        put_trig = np.isfinite(put_lvl)

        # ---- market direction
        db = f["daily_bias"]
        regimes_call = {
            "pullback": db <= -1,
            "trend": db >= 1,
            "any": pd.Series(True, index=idx),
            "off": pd.Series(False, index=idx),
        }
        regimes_put = {
            "bear_rally": (f["pdc"] < f["d_sma200"]) & (db >= 1),
            "trend": db <= -1,
            "any": pd.Series(True, index=idx),
            "off": pd.Series(False, index=idx),
        }
        want_call = regimes_call[p["call_regime"]] & call_trig
        want_put = regimes_put[p["put_regime"]] & put_trig

        # ---- levels for stop and target
        all_lv = pd.DataFrame(lv)
        mat = all_lv.to_numpy(dtype=float)
        cv = c.to_numpy()
        av = atr.to_numpy()
        call_stop = np.minimum(call_lvl - p["stop_atr"] * atr, c - p["min_stop_atr"] * atr)
        put_stop = np.maximum(put_lvl + p["stop_atr"] * atr, c + p["min_stop_atr"] * atr)
        if p["target"] == "level":
            if p["round_step"]:
                mat = np.column_stack([mat, all_lv["round_up"].to_numpy() + p["round_step"],
                                       all_lv["round_dn"].to_numpy() - p["round_step"]])
            up_min = cv + p["tgt_min_atr"] * av
            dn_max = cv - p["tgt_min_atr"] * av
            above = np.where(mat >= up_min[:, None], mat, np.inf).min(axis=1)
            below = np.where(mat <= dn_max[:, None], mat, -np.inf).max(axis=1)
            call_tgt = np.where(np.isfinite(above), above, np.nan)
            put_tgt = np.where(np.isfinite(below), below, np.nan)
        else:
            call_tgt = np.full(len(f), np.nan)
            put_tgt = np.full(len(f), np.nan)

        # ---- probability + EV gate (only where a setup exists)
        mfo = f["min_from_open"].to_numpy()
        tau0 = CLOSE_MIN - (mfo + interval)  # minutes left at the next bar's open
        H_all = np.minimum(p["hold_min"], FLATTEN_MIN - (mfo + interval))
        ivs = f["vix_prev"].to_numpy(dtype=float)
        sg = sig_min.to_numpy()
        rng = np.random.default_rng(p["seed"])
        dt = float(min(interval, 5))
        max_steps = int(math.ceil(CLOSE_MIN / dt)) + 1
        Z = rng.standard_normal((p["n_paths"], max_steps))

        n = len(f)
        sig_out = np.zeros(n, dtype=int)
        tgt_out = np.full(n, np.nan)
        stp_out = np.full(n, np.nan)
        ev_out = np.full(n, np.nan)
        pr_out = np.full(n, np.nan)
        wc, wp = want_call.to_numpy(), want_put.to_numpy()
        cs, ps = call_stop.to_numpy(), put_stop.to_numpy()
        for i in np.where(wc | wp)[0]:
            if not (np.isfinite(sg[i]) and np.isfinite(ivs[i]) and np.isfinite(av[i])) or H_all[i] <= 0:
                continue
            best = None
            for d, want, stp, tgt in ((1, wc[i], cs[i], call_tgt[i]), (-1, wp[i], ps[i], put_tgt[i])):
                if not want or not np.isfinite(stp):
                    continue
                S0 = cv[i]
                mu = p["edge_sd_hr"] * sg[i] * math.sqrt(60.0) / 60.0  # drift per minute, in the trade's favour
                if np.isfinite(tgt):
                    up, lo = (tgt, stp) if d > 0 else (stp, tgt)
                    pr = prob_hit_upper_first(S0, up, lo, d * mu, sg[i])
                    pr = pr if d > 0 else 1.0 - pr
                else:
                    pr = np.nan
                ev, _ = self._ev(d, S0, tau0[i], H_all[i], tgt, stp, mu, sg[i], ivs[i], Z, dt)
                if not np.isfinite(ev):
                    continue
                if ev < p["min_ev"] or (np.isfinite(pr) and pr < p["min_prob"]):
                    continue
                if best is None or ev > best[1]:
                    best = (d, ev, pr, tgt, stp)
            if best is not None:
                d, ev, pr, tgt, stp = best
                sig_out[i], ev_out[i], pr_out[i], tgt_out[i], stp_out[i] = d, ev, pr, tgt, stp

        out = pd.DataFrame(index=idx)
        out["signal"] = sig_out
        out["u_target"] = tgt_out
        out["u_stop"] = stp_out
        out["ev"] = ev_out
        out["p_target"] = pr_out
        return out
