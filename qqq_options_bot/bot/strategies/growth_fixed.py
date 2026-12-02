"""growth_fixed: T1Growth's late-day momentum trade with four faults fixed.

T1Growth (bot/strategies/t1_growth.py) buys a deep in-the-money 0DTE QQQ
option in the direction of a big hourly impulse bar and holds it to the 15:30
flatten, with a QQQ stop at the impulse bar's open. An independent judge found
four faults; each is fixed here, one step at a time:

1. Its edge decays and nothing turns it off  ->  a walk-forward edge gate.
   Every candidate is labelled with the ROI of the exact engine trade (ask in
   at the next open, the QQQ stop valued like the engine, the flatten bid,
   $0.68/contract/side) priced at the expensive end of the test range (IV 1.0
   x VXN, $0.03 slippage), so a setup must pay even there. A label needs the
   rest of its day, so a candidate on day D only learns from labels dated
   before D, refitted every day. Per setup family, a Bayesian linear
   regression (T1Edge's model) ROI = w0 + w1 (|z| - z_min), with a memory:
   older labels are down-weighted by a half-life chosen walk-forward per setup
   from {none, 365, 182, 91 days} by the predictive log-likelihood of that
   setup's past labels (the usual way to fit a discount factor in Bayesian
   dynamic models). A candidate trades only if its predicted ROI is > 0, so a
   setup goes off when its estimated edge turns negative and back on when it
   recovers. In the run the late setup was on for all 63 candidates before
   2025-08-29 that passed the volume filter; after that its predicted edge
   was negative for 8 of 23 (from the 2025-Q4 losses on, mostly with a 182-day
   memory), and the bets it did place shrank from ~0.3 to 0.05-0.15 in 2026
   (mostly too small to buy a contract). The mid family's edge was negative
   for 132 of its 160 candidates.
2. All-or-nothing 50% bets  ->  size_frac = half Kelly on the model's
   predictive mean and second moment of ROI (parameter uncertainty included),
   capped at 0.5. Small or uncertain edges get small bets. One deep ITM
   contract is 25-30% of $1,500 (more at today's prices), so a bet below one
   contract buys nothing: the engine (and the live bot) skip it.
3. Its strike got shallower (3 strikes ITM = ~1.6 hourly s.d. in 2024, ~0.8 in
   2026)  ->  strike_k = -round(depth x hourly implied s.d.), the hourly s.d.
   from the signal bar's close and yesterday's VXN. The depth is chosen
   walk-forward from {0.5, 1, 1.5, 2, 2.5, 3} s.d. (2.0-2.5 most of the run).
4. Overfitting and dead code  ->  every setting T1Growth picked by looking at
   full-history results is now a walk-forward choice or gone:
   * the 11:30 bar is back as a candidate (with 10:30 in the "mid" family, at
     the same 1.0 s.d. threshold as the late bars); the gate and the strength
     slope decide walk-forward whether any of it trades (T1Growth's separate
     1.5 s.d. threshold for 10:30 is gone too);
   * the volume filter: relative volume over a window of {10, 20, 40}
     sessions with a floor of {no filter, 1.0, 1.25, 1.5} x normal;
   * the 0.5 bet: replaced by half Kelly (fix 2);
   * exit_z (the opposite-impulse exit) and the 2-entries-a-day cap: deleted.
     Inside T1Growth exit_z never changed a trade (a 1 s.d. adverse bar always
     crosses the impulse-open stop first); with the deeper strikes of fix 3 it
     changed 2 of 61 trades.
   The volume window, the volume floor and the depth are chosen each day as
   the values whose settings (averaged over the other two) grew a paper
   account (sum of log(1 + bet x label)) most over the days before D.

Hand-set constants (7, each with its market reason)
---------------------------------------------------
1. z_min = 1.0: an impulse is an hourly bar that moved more than one implied
   s.d., i.e. more than the options market priced for that hour.
2. Setup families: mid = 10:30 and 11:30 bars, late = 12:30 and 13:30 bars
   (T1Edge's grouping); entries 11:30-14:30 leave at least one full bar before
   the 15:30 flatten. The 09:30 bar is left out: the opening hour is gap and
   overnight-news price discovery, not the afternoon flows (leveraged-ETF
   rebalancing, dealer hedging) behind late-day momentum. (A draft that
   included it lost money; disclosed because that was seen.)
3. Stop on QQQ at the impulse bar's open: a fully retraced impulse is a failed
   thesis.
4. prior_n = 10: the prior (break even, no strength effect) and the pooled
   noise variance it shrinks toward are each worth 10 trades.
5. kelly_mult = 0.5: half Kelly keeps ~3/4 of full-Kelly growth at 1/4 of its
   variance; the usual hedge against an edge model that is wrong.
6. Label pricing at IV 1.0 x VXN and $0.03 slippage: the most expensive
   scenario of the test, set before looking.
7. The walk-forward search ranges above (memory, volume window and floor,
   depth): each spans the natural choices, "none" included.
Not tuning knobs: the 0.5 cap (owner's hard limit), and the engine settings
kept from T1Growth (premium band $0.05-$20, 60% daily loss stop).

Ablation (scripts/target_gauntlet.py, 20 scenarios; harsh = intrabar fills at
the bar's end and doubled spreads 3+ strikes ITM)
---------------------------------------------------------------------------
                  scen 20   after 2025-08-29   harsh median   worst dd   trades
T1Growth         $176,834        x0.76          $336,383       -78%       80
+ fix 1 gate     $251,158        x1.03          $230,775       -55%       48
+ fix 2 Kelly     $24,814        x1.06           $32,077       -28%       60
+ fix 3 depth     $31,194        x1.47           $19,766       -27%       61
+ fix 4 (this)     $5,546        x0.91            $4,064       -37%       49
Fix 4 step by step (scenario 20): deleting exit_z $26,999; the 11:30 bar and
1.0-1.5 s.d. 10:30 impulses back in $4,825 (the model has to lose on a few of
them to learn they don't pay, and an early loss shrinks every later bet);
"no filter" in the volume grid $4,304; the window grid $5,546. Most of
T1Growth's growth came from settings chosen with hindsight and from 0.5 bets
that were about full Kelly in hindsight; an honest learner starting in 2024-01
with no history does not get it. The numbers swing a lot with small changes
(a handful of trades decide them): moving any one constant +/-20% gives
scenario 20 $1.5k-$9.8k (the $1.5k is half Kelly x0.8: its bets mostly buy
nothing at $1,500).

Live use
--------
* generate() learns from every candidate in the data it is given; the live
  bot's default 30-day history gives it almost nothing to learn from, so it
  needs the full 1h history (2024 on) to behave like the backtest.
* At QQQ ~$670 and VXN ~30% the chosen 2.5 s.d. strike is ~13 strikes in the
  money (~$1,345 a contract); even 0.5 s.d. is ~$500. A $1,500 account cannot
  buy it at the 0.5 cap, so the bot will not trade until the account is larger.

No look-ahead: every feature at row i uses bars <= i (the volume baseline
excludes the current session); every fitted quantity (labels, regression,
memory, volume setting, depth, pooled variances) for a trade on day D uses
only candidates dated before D; the engine fills at the next bar's open.
tests/test_growth_fixed.py regenerates the signals from truncated data.
"""
from __future__ import annotations

import itertools
import math

import numpy as np
import pandas as pd

from ..config import ExecutionConfig
from .base import ExitRules, Strategy

YEAR_MIN = 390.0 * 252.0
FEE = 0.68  # $ per contract per side (Schwab commission + regulatory fees), as in the engine
K_MIN, K_MAX = -25, 0  # strike_k range this strategy emits (0 = first strike at/in the money)

DEFAULTS = dict(
    # --- TA candidates: an hourly bar whose open->close move is >= z_min implied
    # bar s.d. (prior-day VXN scaled to the bar); trade in its direction at the
    # next bar's open. Setup families by signal bar (minutes after 09:30).
    z_min=1.0,
    setups={"mid": (60, 120), "late": (180, 240)},
    # --- walk-forward search ranges (memory: per setup, see _run_config;
    # volume window, volume floor and depth: one each per day, see _select)
    vol_windows=(10, 20, 40),  # sessions in the same-hour volume baseline
    vol_cuts=(0.0, 1.0, 1.25, 1.5),  # relative-volume floor; 0 = no filter
    half_lives=(math.inf, 365.0, 182.0, 91.0),  # calendar days of the edge model's memory
    depths=(0.5, 1.0, 1.5, 2.0, 2.5, 3.0),  # strike depth, hourly implied s.d. in the money
    # --- edge model and sizing
    prior_n=10.0,  # prior (break even, no strength effect) worth this many trades
    kelly_mult=0.5,  # half Kelly
    max_bet=0.5,  # owner's hard cap (OVERRIDE_LIMITS)
    # --- labels: the exact engine trade at the expensive end of the test range
    label_iv_mult=1.0,
    label_slippage=0.03,
)


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


class GrowthFixed(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="growth_fixed",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=True,  # u_stop: the impulse bar's open
                exit_on_opposite=True,  # an opposite signal (that passed the gate) reverses
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        mb = float(p["max_bet"])
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": mb,
            "max_capital_pct": mb,
            "fraction_min_premium": 0.05,
            "fraction_max_premium": 20.0,
            "daily_max_loss_pct": 0.60,
        }
        self.table: pd.DataFrame | None = None  # candidates and decisions (for reports)

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60) if len(d) else 60

    @staticmethod
    def _z(f: pd.DataFrame, interval: int) -> np.ndarray:
        """Each bar's open->close log move in implied bar s.d.; 0 where undefined."""
        o, c = f["open"].to_numpy(float), f["close"].to_numpy(float)
        sd_bar = f["vix_prev"].to_numpy(float) * math.sqrt(interval / YEAR_MIN)
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.log(c / o) / sd_bar
        return np.where(np.isfinite(z), z, 0.0)

    @staticmethod
    def _relvol(f: pd.DataFrame, n: int) -> np.ndarray:
        """Bar volume / mean volume of the same clock bar over the previous n
        sessions (the current session excluded)."""
        v = f["volume"].astype(float)
        base = v.groupby(f["min_from_open"]).transform(lambda s: s.shift(1).rolling(n, min_periods=5).mean())
        with np.errstate(divide="ignore", invalid="ignore"):
            r = (v / base).to_numpy(float)
        return np.where(np.isfinite(r), r, np.nan)

    # ---------------------------------------------------------- candidates
    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        p = self.params
        z = self._z(f, interval)
        iv = f["vix_prev"].to_numpy(float)
        start = f["min_from_open"].to_numpy()
        fam = np.full(len(f), -1)
        names = list(p["setups"])
        for s, name in enumerate(names):
            fam[np.isin(start, p["setups"][name])] = s
        ok = (fam >= 0) & (np.abs(z) >= p["z_min"]) & np.isfinite(iv) & (z != 0)
        idx = np.flatnonzero(ok)
        # hourly implied s.d. in dollars, from yesterday's VXN and this bar's close
        sdh = f["close"].to_numpy(float) * iv * math.sqrt(60.0 / YEAR_MIN)
        C = pd.DataFrame({
            "i": idx,
            "date": pd.DatetimeIndex(f["date"].to_numpy()[idx]),
            "fam": fam[idx],
            "dir": np.sign(z[idx]).astype(int),
            "z": z[idx],
            "sdh": sdh[idx],
            "ref": f["open"].to_numpy(float)[idx],  # thesis stop: the impulse bar's open
        })
        for w in p["vol_windows"]:
            C[f"relv{w}"] = self._relvol(f, int(w))[idx]
        return C

    def _depth_k(self, C: pd.DataFrame, depth: float) -> np.ndarray:
        """strike_k for a constant depth in hourly implied s.d. (negative = ITM)."""
        k = -np.round(depth * C["sdh"].to_numpy(float))
        return np.clip(k, K_MIN, K_MAX).astype(int)

    def _strike_options(self, C: pd.DataFrame) -> list[np.ndarray]:
        return [self._depth_k(C, d) for d in self.params["depths"]]

    # -------------------------------------------------------------- labels
    def _arrays(self, f: pd.DataFrame, interval: int) -> dict:
        bt = _engine()
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        # 13:00 early-close sessions as the engine reads them (labels only: a
        # label needs the rest of its day, so a session in progress is never used)
        day_close = {d: (bt.EARLY_CLOSE_MIN if m < 15 * 60 else bt.CLOSE_MIN) for d, m in last_bar.items()}
        cmin = np.array([day_close[d] for d in dates])
        last_of_day = np.r_[dates[1:] != dates[:-1], True]
        flat = ((mod + interval) > (cmin - (bt.CLOSE_MIN - (15 * 60 + 45)))) | last_of_day
        return dict(o=f["open"].to_numpy(float), h=f["high"].to_numpy(float), l=f["low"].to_numpy(float),
                    iv=f["vix_prev"].to_numpy(float), mod=mod, dates=dates, cmin=cmin, flat=flat,
                    interval=interval)

    @staticmethod
    def _simulate(A: dict, pr, e: int, d: int, k: int, u_s: float) -> float:
        """ROI of one contract of strike_k k bought at bar e's open, engine rules:
        QQQ stop first (valued at the bar's midpoint time), else sold at the
        open of the flatten bar. NaN if the engine would not buy it or the data
        end before the trade closes."""
        o, h, l = A["o"], A["h"], A["l"]
        call = d > 0
        iv = A["iv"][e]
        base = math.floor(o[e]) if call else math.ceil(o[e])
        K = base + k if call else base - k

        def m_open(j):
            return float(max(A["cmin"][j] - A["mod"][j], 0))

        def m_mid(j):
            return (m_open(j) + float(max(A["cmin"][j] - A["mod"][j] - A["interval"], 0))) / 2.0

        ask = pr.ask(o[e], K, m_open(e), iv, call)
        if not (0.05 <= ask <= 20.0):  # outside the strategy's premium band
            return float("nan")
        j = e
        while True:
            if j >= len(o):
                return float("nan")
            if j > e and A["flat"][j]:
                x = pr.bid(o[j], K, m_open(j), iv, call)
                break
            adv = l[j] if call else h[j]
            if (call and adv <= u_s) or (not call and adv >= u_s):
                s_hit = min(u_s, o[j]) if call else max(u_s, o[j])
                x = max(pr.bid(s_hit, K, m_mid(j), iv, call), 0.0)
                break
            j += 1
        return ((x - ask) * 100.0 - 2 * FEE) / (ask * 100.0 + FEE)

    def _labels(self, f: pd.DataFrame, C: pd.DataFrame, ks: list[np.ndarray], interval: int) -> list[np.ndarray]:
        p = self.params
        A = self._arrays(f, interval)
        pr = _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv_mult"], slippage=p["label_slippage"]))
        n = len(A["o"])
        ii, dd, rr = C["i"].to_numpy(), C["dir"].to_numpy(), C["ref"].to_numpy()
        entry_ok = np.zeros(len(C), bool)
        for r, i in enumerate(ii):
            e = int(i) + 1
            entry_ok[r] = (e < n and A["dates"][e] == A["dates"][i] and not A["flat"][e]
                           and np.isfinite(A["iv"][e]) and 585 <= A["mod"][e] <= 915)  # engine window 09:45-15:15
        out = []
        for k in ks:
            roi = np.full(len(C), np.nan)
            for r in np.flatnonzero(entry_ok):
                roi[r] = self._simulate(A, pr, int(ii[r]) + 1, int(dd[r]), int(k[r]), float(rr[r]))
            out.append(roi)
        return out

    # ------------------------------------------------------ edge and sizing
    def _bets(self, mu: np.ndarray, m2: np.ndarray) -> np.ndarray:
        """Fractional Kelly on the model's predictive ROI mean / second moment;
        0 unless the estimated edge is positive."""
        p = self.params
        with np.errstate(divide="ignore", invalid="ignore"):
            f = p["kelly_mult"] * mu / m2
        return np.where((mu > 0) & np.isfinite(f), np.clip(f, 0.0, p["max_bet"]), 0.0)

    def _predict(self, W_h, day_of, onehot, use, x1, r0, V, Z):
        """Walk-forward Bayesian linear regression per setup (T1Edge's model with
        a memory): ROI = w0 + w1 * x1, x1 = |z| - z_min (impulse strength),
        fitted on the setup's labelled candidates dated before D with weights
        W_h. Prior: w = 0 (break even, no strength effect), worth `prior_n`
        trades; noise variance = the setup's weighted residual variance shrunk
        toward the pooled variance V (also worth `prior_n` trades); Z = pooled
        variance of x1 scales the slope prior. Returns the predictive mean and
        variance of each candidate's ROI."""
        n0 = float(self.params["prior_n"])
        fam = np.argmax(onehot, axis=1)

        def S(q):
            return (W_h @ (onehot * (use * q)[:, None]))[day_of, fam]

        s00, s01, s11 = S(np.ones_like(x1)), S(x1), S(x1 * x1)
        sr0, sr1, srr = S(r0), S(r0 * x1), S(r0 * r0)
        v, z2 = V[day_of], Z[day_of]
        p00, p01, p11 = n0 + s00, s01, n0 * z2 + s11  # posterior precision / noise variance
        det = p00 * p11 - p01 * p01
        with np.errstate(divide="ignore", invalid="ignore"):
            i00, i01, i11 = p11 / det, -p01 / det, p00 / det
            w0 = i00 * sr0 + i01 * sr1
            w1 = i01 * sr0 + i11 * sr1
            rss = srr - 2 * (w0 * sr0 + w1 * sr1) + (w0 * w0 * s00 + 2 * w0 * w1 * s01 + w1 * w1 * s11)
            sig2 = (n0 * v + np.maximum(rss, 0.0)) / (n0 + s00)
            mu = w0 + w1 * x1
            pv = sig2 * (1.0 + i00 + 2 * i01 * x1 + i11 * x1 * x1)
        return mu, pv

    def _run_config(self, C, Ws, day_of, onehot, passed, roi, V, Z):
        """Walk-forward decisions of one (volume filter, strike depth) setting.

        Each setup's edge comes from _predict on its candidates that pass the
        filter. The memory (half-life) is chosen per setup and day as the one
        whose one-step-ahead predictions of that setup's labels before D were
        most likely (predictive log-likelihood).
        Returns (bet, mu) per candidate and the paper log-growth of each day."""
        known = np.isfinite(roi)
        use = (passed & known).astype(float)
        r0 = np.where(known, roi, 0.0)
        x1 = np.abs(C["z"].to_numpy(float)) - float(self.params["z_min"])
        fam = C["fam"].to_numpy()
        n_days, n_fam = Ws[0].shape[0], onehot.shape[1]
        mus, pvs, lls = [], [], []
        for W_h in Ws:
            mu, pv = self._predict(W_h, day_of, onehot, use, x1, r0, V, Z)
            with np.errstate(divide="ignore", invalid="ignore"):
                ll = np.where(use > 0, -0.5 * (np.log(2 * np.pi * pv) + (r0 - mu) ** 2 / pv), 0.0)
            ll = np.where(np.isfinite(ll), ll, 0.0)
            day_ll = np.zeros((n_days, n_fam))
            np.add.at(day_ll, (day_of, fam), ll)
            lls.append(np.cumsum(day_ll, axis=0) - day_ll)  # labels strictly before D
            mus.append(mu)
            pvs.append(pv)
        best = np.argmax(np.stack(lls), axis=0)[day_of, fam]  # first half-life wins ties
        r = np.arange(len(C))
        mu = np.stack(mus)[best, r]
        m2 = mu * mu + np.stack(pvs)[best, r]
        ok = passed & np.isfinite(mu) & np.isfinite(m2)
        bet = np.where(ok, self._bets(np.nan_to_num(mu), np.nan_to_num(m2, nan=1.0)), 0.0)
        g = np.where(known & (bet > 0), np.log1p(np.maximum(bet * r0, -0.999)), 0.0)
        paper = np.bincount(day_of, weights=g, minlength=n_days)
        return bet, mu, paper

    def _configs(self):
        p = self.params
        return list(itertools.product(range(len(p["vol_windows"])), p["vol_cuts"], range(len(p["depths"]))))

    def _select(self, C: pd.DataFrame, rois: list[np.ndarray]):
        """Run every (volume window, volume cut, depth) setting walk-forward. For
        each day D, each of the three is set to the value whose settings (averaged
        over the other two) grew the paper account most over the days before D."""
        p = self.params
        days = np.unique(C["date"].to_numpy())
        day_of = np.searchsorted(days, C["date"].to_numpy())
        t = (days - days[0]) / np.timedelta64(1, "D")  # calendar days
        tj = t[day_of]
        before = tj[None, :] < t[:, None]  # (days, candidates): labelled strictly before day D
        dt = t[:, None] - tj[None, :]
        onehot = np.eye(len(p["setups"]))[C["fam"].to_numpy()]
        Ws = [np.where(before, 1.0 if math.isinf(h) else np.exp2(-dt / h), 0.0) for h in p["half_lives"]]
        # pooled ROI variance of all labelled candidates before D (per strike option)
        Vs = []
        I = before.astype(float)
        for roi in rois:
            kn = np.isfinite(roi)
            r0 = np.where(kn, roi, 0.0)
            n, s1, s2 = I @ kn.astype(float), I @ r0, I @ (r0 * r0)
            with np.errstate(divide="ignore", invalid="ignore"):
                V = (s2 - s1 * s1 / n) / (n - 1)
            Vs.append(np.where(n >= 2, V, np.nan))
        x1 = np.abs(C["z"].to_numpy(float)) - float(p["z_min"])
        n, s1, s2 = I.sum(axis=1), I @ x1, I @ (x1 * x1)
        with np.errstate(divide="ignore", invalid="ignore"):
            Z = np.where(n >= 2, (s2 - s1 * s1 / n) / (n - 1), np.nan)  # pooled variance of strength
        relv = {w: np.nan_to_num(C[f"relv{w}"].to_numpy(float), nan=0.0) for w in p["vol_windows"]}
        cfgs = self._configs()
        bets = np.zeros((len(cfgs), len(C)))
        mus = np.zeros((len(cfgs), len(C)))
        paper = np.zeros((len(cfgs), len(days)))
        for c, (wi, cut, di) in enumerate(cfgs):
            passed = relv[p["vol_windows"][wi]] >= cut if cut > 0 else np.ones(len(C), bool)
            bets[c], mus[c], paper[c] = self._run_config(C, Ws, day_of, onehot, passed, rois[di], Vs[di], Z)
        score = np.cumsum(paper, axis=1) - paper  # growth over days strictly before D
        choice = []
        for d in range(len(cfgs[0])):
            vals = list(dict.fromkeys(c[d] for c in cfgs))  # grid order: the first wins ties
            avg = np.array([score[[c[d] == v for c in cfgs]].mean(axis=0) for v in vals])
            choice.append([vals[a] for a in np.argmax(avg, axis=0)])
        lookup = {c: n for n, c in enumerate(cfgs)}
        pick = np.array([lookup[tuple(ch[m] for ch in choice)] for m in range(len(days))])
        return cfgs, pick, day_of, bets, mus

    # ------------------------------------------------------------ generate
    def _empty(self, f: pd.DataFrame) -> pd.DataFrame:
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["size_frac"] = 0.0
        out["strike_k"] = 0
        return out

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = self._empty(f)
        if len(f) < 2:
            return out
        interval = self._interval(f)
        C = self._candidates(f, interval)
        if C.empty:
            self.table = C
            return out
        ks = self._strike_options(C)
        rois = self._labels(f, C, ks, interval)
        cfgs, pick, day_of, bets, mus = self._select(C, rois)
        cj = pick[day_of]  # configuration used for each candidate's day
        r = np.arange(len(C))
        bet = bets[cj, r]
        k = np.array([ks[cfgs[c][2]][j] for j, c in enumerate(cj)], dtype=int)
        C["cfg"] = cj
        C["mu"] = mus[cj, r]
        C["bet"] = bet
        C["strike_k"] = k
        C["traded"] = bet > 0
        self.table = C
        T = C[C["traded"]]
        rows = T["i"].to_numpy()
        sig = np.zeros(len(f), dtype=int)
        sig[rows] = T["dir"].to_numpy()
        out["signal"] = sig
        ust = np.full(len(f), np.nan)
        ust[rows] = T["ref"].to_numpy()
        out["u_stop"] = ust
        frac = np.zeros(len(f))
        frac[rows] = T["bet"].to_numpy()
        out["size_frac"] = frac
        sk = np.zeros(len(f), dtype=int)
        sk[rows] = T["strike_k"].to_numpy()
        out["strike_k"] = sk
        return out
