"""growth_plus: GrowthFixed plus optional independent setups, each behind its
own walk-forward edge gate (fault 5: too few trades).

RESULT: NO ADDED SETUP HELPED. With its defaults (added=()) GrowthPlus sends
exactly the same signals as GrowthFixed (a test checks this). The three setups
below were built and measured separately; none improves the expensive-price
result (scenario 20 and the late period), so all are off. They stay here as
opt-in switches (params={"added": (...)}) so the measurement can be
reproduced, and the tests cover them.

Design (starts from a copy of bot/strategies/growth_fixed.py)
-------------------------------------------------------------
The impulse families (mid = 10:30/11:30 bars, late = 12:30/13:30 bars) are
GrowthFixed unchanged: one group with its own gate, half-Kelly size, memory,
volume setting and strike depth. Each added setup is a separate group that
runs the same machinery on its own candidates only:

* candidates with a market reason and the impulses' threshold (z_min = 1
  implied s.d.: a move larger than the options market priced), so no new
  numeric constant;
* engine-exact labels (the exact trade, priced at IV 1.0 x VXN and $0.03
  slippage), its own Bayesian edge model, half-life, volume setting and
  depth, all chosen walk-forward from that setup's candidates dated before D.
  It trades only while its predicted ROI is above 0, and nothing it learns
  changes another group's decisions;
* cold start (`cold_start`, "added" by default): an added group's pooled
  noise and strength variances, which the prior counts as worth `prior_n`
  trades, must come from at least `prior_n` labels before D. Without it a
  sparse setup's variance came from 2-5 labels and it bet the full 0.5 cap
  after 2 candidates (gap, 2024-07-24) or 5 (bigday, 2024-01-19);
* when two groups fire on the same bar, the one with the higher expected log
  growth (bet x mu - bet^2 x m2 / 2) is sent. The engine holds one position,
  so a later same-direction signal is ignored and an opposite one reverses.

The setups:

* "bigday": T1Edge's big-day continuation. QQQ is >= z_min daily implied
  s.d. from yesterday's close and today's move from the open agrees by
  >= z_min s.d. of the elapsed time; the first such bar of the day, 09:30 ..
  13:30 (one observation per day). Stop: today's open. Strength: s.d. from
  yesterday's close. Market reason: leveraged / inverse ETF rebalancing and
  short-gamma dealer hedging scale with the day's return and push big days
  into the close. T1Edge's 2.0 s.d. threshold was picked by looking at
  full-history results, so the threshold here is z_min and the strength slope
  learns walk-forward whether bigger days pay more.
* "drive": a strong first hour. The 09:30 bar moves >= z_min hourly implied
  s.d. (entry 10:30). Stop: the day's open. Market reason: institutions work
  overnight news into the market in the first hour; a large one-sided first
  hour is order flow that often takes the day to finish.
* "gap": gap and go. Today's open is >= z_min daily implied s.d. from
  yesterday's close and the first hour extends the gap (entry 10:30). Stop:
  yesterday's close (a filled gap is a failed thesis). Strength: the gap in
  daily s.d. Market reason: a big gap that holds and extends is news being
  priced in, not an overreaction that fills.

Ablation (scripts/target_gauntlet.py, 20 scenarios; harsh = intrabar fills at
the bar's end and doubled spreads 3+ strikes ITM)
---------------------------------------------------------------------------
                        scen 20  after 2025-08-29  harsh median  worst dd  trades  top-5 share
GrowthFixed (default)    $5,546       x0.911          $4,064       -37%      49      121%
+ bigday                 $4,742       x0.542          $4,355       -58%      60      188%
+ drive                  $5,345       x0.937          $4,946       -40%      57      127%
+ gap                    $2,541       x0.940          $2,304       -52%      44      327%
+ bigday + drive         $4,965       x0.442          $4,275       -65%      75      213%
+ bigday + gap           $4,678       x0.611          $2,899       -58%      61      164%
+ drive + gap            $5,345       x0.937          $2,286       -43%      59      127%
+ all three              $4,718       x0.474          $3,014       -62%      77      222%
(trades and top-5 share at scenario 20)

Why each was dropped:
* bigday: its own 13 trades at scenario 20 lost $4,541 (31% winners), and it
  halves the late-period multiple.
* drive: better at cheap prices (higher final in scenarios 1-15) but not at
  scenarios 16-20, and it makes the late period worse. Its gate-admitted
  labels at the expensive pricing averaged +16% per trade up to 2025-08-29
  (24 trades) and -18% after (16 trades, 19% winners): the same decay as fault
  1. Across the +/-20% constant sweep, +drive has the higher scenario-20 final in
  12 of 19 settings but the worse late-period multiple in 12 (better in 5).
* gap: 24 candidates in 35 months, too few to learn from; its admitted labels
  lost in both periods.
Informational only (not adopted): before the cold-start rule, +gap showed
scenario 20 $5,554 and a $12,940 harsh median. That was one 0.5 bet placed
after 2 labelled candidates, a +150% trade on 2024-07-24. T1Edge's exact
bigday (2.0 s.d., every bar 09:30-12:30) shows scenario 20 $8,915, x0.904
after 2025-08-29, $8,368 harsh median, -31% worst drawdown. It is 3 trades
at scenario 20 on 10 candidate days, and most of
the gain is one interplay: on 2025-04-10 its put was already open, so it
blocked a mid-family put that stopped out at -86% in the base. Its threshold
is also a hindsight pick.

Hand-set constants: GrowthFixed's 7, unchanged (the defaults add none). An
added setup brings only its structure (signal bars, direction rule and
stop, listed above); its threshold is z_min and its cold start reuses prior_n.

No look-ahead: every feature at row i uses bars <= i (yesterday's close and
VXN come from the prior session; the volume baseline excludes the current
session; bigday's "first bar of the day" counts only bars <= i); every fitted
quantity for a trade on day D uses only candidates of the same group dated
before D; the engine fills at the next bar's open. tests/test_growth_plus.py
regenerates the signals from truncated data with all setups on.
"""
from __future__ import annotations

import itertools
import math

import numpy as np
import pandas as pd

from ..config import ExecutionConfig
from .base import ExitRules, Strategy

YEAR_MIN = 390.0 * 252.0
DAY_MIN = 390.0
FEE = 0.68  # $ per contract per side (Schwab commission + regulatory fees), as in the engine
K_MIN, K_MAX = -25, 0  # strike_k range this strategy emits (0 = first strike at/in the money)
ADDED_SETUPS = ("bigday", "drive", "gap")  # every setup this file knows how to add
BIG_BARS = (0, 60, 120, 180, 240)  # bigday signal bars: entries 10:30 .. 14:30

DEFAULTS = dict(
    # --- TA candidates. Impulse families (GrowthFixed): an hourly bar whose
    # open->close move is >= z_min implied bar s.d.; trade in its direction at
    # the next bar's open. Families by signal bar (minutes after 09:30).
    z_min=1.0,
    setups={"mid": (60, 120), "late": (180, 240)},
    # --- added setups, each an independent group (see the module docstring).
    # Off: none improved the expensive-price result. Any of ADDED_SETUPS.
    added=(),
    # --- walk-forward search ranges (memory: per family; volume window, volume
    # floor and depth: one each per group and day, see _select)
    vol_windows=(10, 20, 40),  # sessions in the same-hour volume baseline
    vol_cuts=(0.0, 1.0, 1.25, 1.5),  # relative-volume floor; 0 = no filter
    half_lives=(math.inf, 365.0, 182.0, 91.0),  # calendar days of the edge model's memory
    depths=(0.5, 1.0, 1.5, 2.0, 2.5, 3.0),  # strike depth, hourly implied s.d. in the money
    # --- edge model and sizing
    prior_n=10.0,  # prior (break even, no strength effect) worth this many trades
    # groups whose pooled variances need >= prior_n labels before D (cold start):
    # "added" = the added setups only (the impulse group stays exactly GrowthFixed),
    # "all" = every group, "none" = GrowthFixed's rule (>= 2) everywhere
    cold_start="added",
    kelly_mult=0.5,  # half Kelly
    max_bet=0.5,  # owner's hard cap (OVERRIDE_LIMITS)
    # --- labels: the exact engine trade at the expensive end of the test range
    label_iv_mult=1.0,
    label_slippage=0.03,
)


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


class GrowthPlus(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        bad = set(p["added"]) - set(ADDED_SETUPS)
        if bad:
            raise ValueError(f"unknown added setups: {sorted(bad)}")
        super().__init__(
            name="growth_plus",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=True,  # u_stop: each setup's thesis stop
                exit_on_opposite=True,  # an opposite signal (that passed its gate) reverses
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
    def families(self) -> list[tuple[str, int]]:
        """(family name, group) in a fixed order. Group 0 = the impulse families
        (one sub-strategy, exactly GrowthFixed); each added setup is its own group."""
        p = self.params
        fams = [(name, 0) for name in p["setups"]]
        fams += [(name, g + 1) for g, name in enumerate(s for s in ADDED_SETUPS if s in p["added"])]
        return fams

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
    def _setup_rows(self, f: pd.DataFrame, interval: int) -> dict[str, tuple]:
        """For each family: (mask, direction, strength above z_min, stop level),
        all from values known at the bar's close."""
        p = self.params
        zmin = float(p["z_min"])
        z = self._z(f, interval)
        iv = f["vix_prev"].to_numpy(float)
        ok_iv = np.isfinite(iv) & (iv > 0)
        start = f["min_from_open"].to_numpy()
        o, c = f["open"].to_numpy(float), f["close"].to_numpy(float)
        out = {}
        for name in p["setups"]:
            m = np.isin(start, p["setups"][name]) & (np.abs(z) >= zmin) & ok_iv & (z != 0)
            out[name] = (m, np.sign(z), np.abs(z) - zmin, o)
        added = set(p["added"])
        if not added:
            return out
        pdc = f["pdc"].to_numpy(float)
        day_open = f.groupby("date")["open"].transform("first").to_numpy(float)
        sd_day = iv * math.sqrt(DAY_MIN / YEAR_MIN)
        with np.errstate(divide="ignore", invalid="ignore"):
            zpdc = np.log(c / pdc) / sd_day  # close vs yesterday's close, daily s.d.
            zday = np.log(c / day_open) / (iv * np.sqrt((start + interval) / YEAR_MIN))  # today's own move
            zgap = np.log(day_open / pdc) / sd_day  # today's open vs yesterday's close
        ok = ok_iv & np.isfinite(pdc) & (pdc > 0)
        zpdc, zday, zgap = (np.where(np.isfinite(x), x, 0.0) for x in (zpdc, zday, zgap))
        if "bigday" in added:
            d = np.sign(zpdc)
            m = np.isin(start, BIG_BARS) & ok & (np.abs(zpdc) >= zmin) & (zday * d >= zmin) & (d != 0)
            m &= pd.Series(m).groupby(f["date"].to_numpy()).cumsum().to_numpy() == 1  # the day's first
            out["bigday"] = (m, d, np.abs(zpdc) - zmin, day_open)
        if "drive" in added:
            m = (start == 0) & (np.abs(z) >= zmin) & ok_iv & (z != 0)
            out["drive"] = (m, np.sign(z), np.abs(z) - zmin, o)
        if "gap" in added:
            d = np.sign(zgap)
            m = (start == 0) & ok & (np.abs(zgap) >= zmin) & (d != 0) & (z * d > 0)
            out["gap"] = (m, d, np.abs(zgap) - zmin, pdc)
        return out

    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        p = self.params
        rows = self._setup_rows(f, interval)
        z = self._z(f, interval)
        iv = f["vix_prev"].to_numpy(float)
        # hourly implied s.d. in dollars, from yesterday's VXN and this bar's close
        sdh = f["close"].to_numpy(float) * iv * math.sqrt(60.0 / YEAR_MIN)
        dates = f["date"].to_numpy()
        relv = {w: self._relvol(f, int(w)) for w in p["vol_windows"]}
        parts = []
        for fam, (name, grp) in enumerate(self.families()):
            m, d, x1, ref = rows[name]
            idx = np.flatnonzero(m)
            P = pd.DataFrame({
                "i": idx,
                "date": pd.DatetimeIndex(dates[idx]),
                "fam": fam,
                "grp": grp,
                "dir": d[idx].astype(int),
                "z": z[idx],  # the signal bar's own move (reports)
                "x1": x1[idx],  # the setup's strength above z_min
                "sdh": sdh[idx],
                "ref": np.asarray(ref, float)[idx],  # thesis stop on QQQ
            })
            for w in p["vol_windows"]:
                P[f"relv{w}"] = relv[w][idx]
            parts.append(P)
        C = pd.concat(parts, ignore_index=True)
        return C.sort_values(["i", "fam"], kind="stable").reset_index(drop=True)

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
        """Walk-forward Bayesian linear regression per family (T1Edge's model with
        a memory): ROI = w0 + w1 * x1, x1 = the setup's strength above z_min,
        fitted on the family's labelled candidates dated before D with weights
        W_h. Prior: w = 0 (break even, no strength effect), worth `prior_n`
        trades; noise variance = the family's weighted residual variance shrunk
        toward the group's pooled variance V (also worth `prior_n` trades); Z =
        the group's pooled variance of x1 scales the slope prior. Returns the
        predictive mean and variance of each candidate's ROI."""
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
        """Walk-forward decisions of one (volume filter, strike depth) setting
        within one group.

        Each family's edge comes from _predict on its candidates that pass the
        filter. The memory (half-life) is chosen per family and day as the one
        whose one-step-ahead predictions of that family's labels before D were
        most likely (predictive log-likelihood).
        Returns (bet, mu, m2) per candidate and the paper log-growth of each day."""
        known = np.isfinite(roi)
        use = (passed & known).astype(float)
        r0 = np.where(known, roi, 0.0)
        x1 = C["x1"].to_numpy(float)
        fam = np.argmax(onehot, axis=1)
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
        return bet, mu, m2, paper

    def _configs(self):
        p = self.params
        return list(itertools.product(range(len(p["vol_windows"])), p["vol_cuts"], range(len(p["depths"]))))

    def _select(self, C: pd.DataFrame, rois: list[np.ndarray], min_n: float = 2.0):
        """One group's walk-forward run (C and rois hold that group's candidates
        only). Every (volume window, volume cut, depth) setting is run; for each
        day D, each of the three is set to the value whose settings (averaged over
        the other two) grew the group's paper account most over the days before D."""
        p = self.params
        days = np.unique(C["date"].to_numpy())
        day_of = np.searchsorted(days, C["date"].to_numpy())
        t = (days - days[0]) / np.timedelta64(1, "D")  # calendar days
        tj = t[day_of]
        before = tj[None, :] < t[:, None]  # (days, candidates): labelled strictly before day D
        dt = t[:, None] - tj[None, :]
        _, local = np.unique(C["fam"].to_numpy(), return_inverse=True)
        onehot = np.eye(int(local.max()) + 1)[local]
        Ws = [np.where(before, 1.0 if math.isinf(h) else np.exp2(-dt / h), 0.0) for h in p["half_lives"]]
        # pooled ROI variance of the group's labelled candidates before D (per strike option)
        Vs = []
        I = before.astype(float)
        for roi in rois:
            kn = np.isfinite(roi)
            r0 = np.where(kn, roi, 0.0)
            n, s1, s2 = I @ kn.astype(float), I @ r0, I @ (r0 * r0)
            with np.errstate(divide="ignore", invalid="ignore"):
                V = (s2 - s1 * s1 / n) / (n - 1)
            Vs.append(np.where(n >= min_n, V, np.nan))
        x1 = C["x1"].to_numpy(float)
        n, s1, s2 = I.sum(axis=1), I @ x1, I @ (x1 * x1)
        with np.errstate(divide="ignore", invalid="ignore"):
            Z = np.where(n >= min_n, (s2 - s1 * s1 / n) / (n - 1), np.nan)  # pooled variance of strength
        relv = {w: np.nan_to_num(C[f"relv{w}"].to_numpy(float), nan=0.0) for w in p["vol_windows"]}
        cfgs = self._configs()
        bets = np.zeros((len(cfgs), len(C)))
        mus = np.zeros((len(cfgs), len(C)))
        m2s = np.zeros((len(cfgs), len(C)))
        paper = np.zeros((len(cfgs), len(days)))
        for c, (wi, cut, di) in enumerate(cfgs):
            passed = relv[p["vol_windows"][wi]] >= cut if cut > 0 else np.ones(len(C), bool)
            bets[c], mus[c], m2s[c], paper[c] = self._run_config(C, Ws, day_of, onehot, passed, rois[di], Vs[di], Z)
        score = np.cumsum(paper, axis=1) - paper  # growth over days strictly before D
        choice = []
        for d in range(len(cfgs[0])):
            vals = list(dict.fromkeys(c[d] for c in cfgs))  # grid order: the first wins ties
            avg = np.array([score[[c[d] == v for c in cfgs]].mean(axis=0) for v in vals])
            choice.append([vals[a] for a in np.argmax(avg, axis=0)])
        lookup = {c: n for n, c in enumerate(cfgs)}
        pick = np.array([lookup[tuple(ch[m] for ch in choice)] for m in range(len(days))])
        return cfgs, pick, day_of, bets, mus, m2s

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
        n = len(C)
        bet, mu, m2 = np.zeros(n), np.full(n, np.nan), np.full(n, np.nan)
        k, cfg = np.zeros(n, dtype=int), np.full(n, -1)
        for g in np.unique(C["grp"].to_numpy()):
            rows = np.flatnonzero(C["grp"].to_numpy() == g)
            Cg = C.iloc[rows].reset_index(drop=True)
            cs = self.params["cold_start"]
            min_n = max(2.0, float(self.params["prior_n"])) if (cs == "all" or (cs == "added" and g > 0)) else 2.0
            cfgs, pick, day_of, bets, mus, m2s = self._select(Cg, [r[rows] for r in rois], min_n)
            cj = pick[day_of]  # configuration used for each candidate's day
            r = np.arange(len(Cg))
            bet[rows], mu[rows], m2[rows], cfg[rows] = bets[cj, r], mus[cj, r], m2s[cj, r], cj
            k[rows] = [ks[cfgs[c][2]][rows[j]] for j, c in enumerate(cj)]
        names = [name for name, _ in self.families()]
        C["setup"] = [names[x] for x in C["fam"].to_numpy()]
        C["cfg"] = cfg
        C["mu"] = mu
        C["bet"] = bet
        C["strike_k"] = k
        with np.errstate(invalid="ignore"):
            C["growth"] = np.where(bet > 0, bet * mu - 0.5 * bet * bet * m2, -np.inf)
        # one signal per bar: the traded candidate with the highest expected log growth
        T = C[bet > 0].sort_values(["i", "growth", "fam"], ascending=[True, False, True], kind="stable")
        T = T.drop_duplicates("i", keep="first")
        C["traded"] = C.index.isin(T.index)
        self.table = C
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
