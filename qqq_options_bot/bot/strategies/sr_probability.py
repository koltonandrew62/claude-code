"""sr_probability: support/resistance reactions, barrier odds and an EV gate.

What was wrong with the sr_trend baseline
-----------------------------------------
(numbers from scripts/research_sr_probability.py -> results/sr_probability.json;
1h bars, TRAIN = 2024-01-04..2025-06-30 unless stated)

1. Contract choice. The baseline tries the cheapest tier first, so 39 of its
   41 trades (2024-2026) bought $0.50-0.75 options, on average 2.7 strikes out
   of the money. The engine prices with IV = prior-day VXN, while QQQ's
   realized intraday volatility is only ~0.7-0.8x VXN (less in the 10:30-15:30
   window). Far-OTM 0DTE options are almost pure volatility, so they are the
   most over-priced per dollar: buying one every day at 10:30 and holding it
   to 15:30 lost 58-68% of the premium on average on TRAIN, against ~37% for
   the one-contract $1.50-5.50 near-the-money option (at 0.7x VXN: ~14% for
   the near-the-money option, 7-27% for the cheap one).
2. Stops inside the noise. A -35% stop on a $0.60 option leaves ~$0.17 after
   paying the ask, and the bid already starts ~$0.04 lower. 34 of 41
   baseline trades were stopped out, after an average QQQ move of only
   -16 bp.
3. Wrong side of the market. The baseline buys calls at support only when
   the daily trend is up (puts at resistance only when it is down). On TRAIN
   the next-hour QQQ move after those setups averaged ~0 bp, so theta and
   the spread made them lose (-17% per trade at 1.0x). The bullish S/R
   reactions that *were* followed by a move came while the daily trend was
   down (pullbacks in the 2024-25 bull market): +11.5 bp in the next hour
   (+15, +14, +10 bp in 2024H1, 2024H2, 2025H1). Bearish reactions had no
   edge in any daily regime. Pre-2024 daily bars show the same pullback drift
   in 2010-2023 but not in 2000-2009: a bull-market effect, not a law.

Design
------
* Direction: `call_regime="pullback"` buys calls only when the daily trend is
  down (daily_bias <= -1: prior close < EMA20 < EMA50). Puts are off by
  default (`put_regime="off"`); "bear_rally" (below the 200-day SMA and
  daily_bias >= 1) is the mirror image for a bear market and never fired on
  TRAIN, so it is untested.
* Trigger: the bar tested a support level (its low came within `near_atr`
  ATRs of the level, or pierced it) and closed green above it, or it closed
  up through a level (`use_breakouts`). Levels: prior-day high/low/close,
  floor pivots (P, R1, S1, R2, S2), the opening range, VWAP, confirmed swing
  pivots and $5 round numbers.
* Geometry: the QQQ stop sits `stop_atr` ATRs below the level that held (and
  at least `min_stop_atr` ATRs below the close); the target is the next
  level overhead at least `tgt_min_atr` ATRs away (`target="level"`), or
  none (`target="none"`, time stop only). `sl_pct` is a backstop on the
  option, `hold_min` the time stop.
* Probability and EV: QQQ is modelled as Brownian motion with recent realized
  volatility (Parkinson, `vol_lookback_min` minutes) and an assumed drift of
  `edge_sd_hr` hourly sigmas in the trade's favour. `p_target` = P(target
  before stop) from options_math.prob_hit_upper_first. The EV gate simulates
  `n_paths` paths (fixed seed) to the first of target / QQQ stop / option
  stop / time stop and prices the option with the engine's OptionPricer model
  (ask in, bid out, fees both ways). A trade needs an expected return on the
  premium of at least `min_ev`. Late entries, stops too tight for the
  spread and targets too close to pay for it fail this test. Because the
  drift is a fixed multiple of sigma, the gate mostly ranks setups by
  realized-vs-implied volatility, which leans on the engine's
  one-IV-per-day pricing (see the stress test in the research script).
* Contract: `contract="atm"` tries the one-contract $1.50-5.50 tier first
  (nearest the money that fits the 20% cap), then $1.01-1.25, $0.76-1.00,
  $0.50-0.75. "itm" prefers the first 0-2 strikes in the money, "owner" the
  owner's 1-3 strikes OTM at $1.50-2.50, "cheap" the baseline order.

Out of sample (TEST 2025-07-01..2026-12-01) these defaults LOST money
(see results/sr_probability.json): the pullback edge seen on TRAIN did not
show up, and with $1,500 the 20% cap cannot buy an at-the-money 0DTE QQQ
option at ~$650-700, so the engine fell back to further-OTM strikes.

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
    stop_atr=0.75,
    min_stop_atr=0.5,
    target="level",  # "level" | "none"
    tgt_min_atr=1.0,
    hold_min=240,
    # probability / expected value
    edge_sd_hr=0.30,
    vol_lookback_min=840,
    min_prob=0.0,
    min_ev=0.30,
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
        """Mimic backtest.pick_contract with the engine's OptionPricer.

        The account's 20% cap is not known here; `ev_max_ask` stands in for it.
        """
        from ..backtest import OptionPricer  # lazy: backtest imports strategies

        pricer = OptionPricer(self.exe)
        inc = self.exe.strike_increment
        base = math.floor(S / inc) * inc if is_call else math.ceil(S / inc) * inc
        ks = [base + k * inc for k in range(-3, 40)] if is_call else [base - k * inc for k in range(-3, 40)]
        cap = self.params["ev_max_ask"]
        cands = []  # (strike, ask, tier name, strikes OTM)
        for K in ks:
            a = pricer.ask(S, K, minutes_left, atm_iv, is_call)
            if a < DEFAULT_TIERS[0].min_premium * 0.5:
                break
            t = tier_for_premium(a, DEFAULT_TIERS)
            if t is not None and a <= cap:
                otm = math.ceil(((K - S) if is_call else (S - K)) / inc - 1e-9)
                cands.append((K, a, t.name, otm))
        pp, po = getattr(self, "prefer_premium", None), getattr(self, "prefer_otm_strikes", None)
        if pp is not None or po is not None:
            pref = [c for c in cands if (pp is None or pp[0] <= c[1] <= pp[1]) and (po is None or po[0] <= c[3] <= po[1])]
            if pref:
                K, a, _, _ = min(pref, key=lambda c: abs(c[0] - S))
                return K, a
        for name in self.tier_order:
            tier = [c for c in cands if c[2] == name]
            if tier:
                K, a, _, _ = min(tier, key=lambda c: abs(c[0] - S))
                return K, a
        return None

    def _ev(self, d, S0, tau0, H, tgt, stp, mu, sig, atm_iv, Z, dt):
        """Expected return on the premium of one trade.

        Monte Carlo of QQQ as Brownian motion (drift `mu`, vol `sig`, both in
        dollars per minute) from the signal close. Each path exits at the first
        of: QQQ target, QQQ stop, the option stop (sl_pct) or the time stop H;
        the option is bought at the modeled ask and sold at the modeled bid
        (same formulas as backtest.OptionPricer), fees on both sides.
        """
        is_call = d > 0
        pick = self._guess_contract(S0, tau0, atm_iv, is_call)
        if pick is None:
            return np.nan, np.nan
        K, ask = pick
        fee = (self.exe.commission_per_contract + self.exe.fees_per_contract) / 100.0
        n_steps = max(int(math.ceil(H / dt)), 1)
        z = Z[:, :n_steps]
        t_grid = np.minimum(np.arange(1, n_steps + 1) * dt, H)
        x = np.cumsum(mu * dt + sig * math.sqrt(dt) * z, axis=1)  # move in the trade's favour ($)
        a = d * (tgt - S0) if np.isfinite(tgt) else np.inf
        b = d * (S0 - stp) if np.isfinite(stp) else np.inf
        sl = self.exits.sl_pct
        bid_path = self._quote(S0 + d * x, K, tau0 - t_grid[None, :], atm_iv, is_call, "bid")
        sl_lvl = round(ask * (1 - sl) + 1e-9, 2) if sl is not None else -np.inf

        def first(mask):
            return np.where(mask.any(axis=1), mask.argmax(axis=1), n_steps)

        f_tgt, f_stp, f_sl = first(x >= a), first(x <= -b), first(bid_path <= sl_lvl)
        f_loss = np.minimum(f_stp, f_sl)
        k = np.minimum(f_tgt, f_loss)
        rows = np.arange(len(x))
        kk = np.minimum(k, n_steps - 1)
        tau_exit = tau0 - t_grid[kk]
        px = bid_path[rows, -1].copy()  # time stop
        hit = k < n_steps
        loss = hit & (f_loss <= f_tgt)  # a stop and a target on the same step: stop first
        win = hit & ~loss
        if win.any():
            px[win] = self._quote(np.full(win.sum(), S0 + d * a), K, tau_exit[win], atm_iv, is_call, "bid")
        if loss.any():
            # engine: every stop that triggers in the bar is a candidate fill; it takes the lowest
            if np.isfinite(b):
                stp_px = self._quote(np.full(loss.sum(), S0 - d * b), K, tau_exit[loss], atm_iv, is_call, "bid")
            else:
                stp_px = np.full(loss.sum(), np.inf)
            fs, fl = f_stp[loss], f_sl[loss]
            px[loss] = np.where(fl < fs, sl_lvl, np.where(fs < fl, stp_px, np.minimum(sl_lvl, stp_px)))
        ev = (px.mean() - fee - (ask + fee)) / (ask + fee)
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
