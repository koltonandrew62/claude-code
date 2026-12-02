"""growth_fixed ("growth" in the registry): volume-confirmed late-day momentum
in in-the-money 0DTE QQQ calls and puts, gated by a walk-forward edge model.

RULEBOOK (every rule the strategy applies; parameter names in brackets)
=======================================================================
1. Bars. Hourly bars aligned to 09:30 only [BAR_MIN = 60]; any other spacing
   gives no signals (live: run with --interval 60). Why: the setups are clock
   hours and the threshold is an hourly implied move.
2. Impulse. A bar is a candidate when its open->close log move is at least
   [z_min = 1.0] implied bar s.d. (yesterday's VXN x sqrt(60 / minutes per
   year)). Direction = the move's sign: up -> call, down -> put. Why: the bar
   moved more than the options market priced for that hour.
3. Setups. Signal bars 10:30 and 11:30 form "mid", 12:30 and 13:30 form
   "late" [setups]. The 09:30 bar is excluded (opening gap / overnight-news
   price discovery, not the afternoon flows - leveraged-ETF rebalancing and
   dealer hedging - behind late-day momentum); 14:30 and later leave no full
   bar before the flatten.
4. Volume confirmation. Relative volume = bar volume / mean volume of the same
   clock bar over the previous N sessions (today excluded, >= 5 sessions)
   must be >= a floor. N from [vol_windows], floor from [vol_cuts] (0 = no
   filter), both chosen walk-forward each day (rule 9). Why: an impulse on
   heavy volume is real flow, one on light volume is noise.
5. Entry timing. Signal at the impulse bar's close; the engine buys at the
   next bar's open, only inside RiskConfig.first_entry_time ..
   last_entry_time and before RiskConfig.flatten_time (labels use the same).
6. Edge gate. Every past candidate is labelled with the ROI of the exact
   engine trade (ask at the next open, the rule-10 exits, fees =
   ExecutionConfig.commission_per_contract + fees_per_contract per side)
   priced at the expensive end of the test range [label_iv_mult = 1.0,
   label_slippage = 0.03]. Per setup a Bayesian regression ROI = w0 + w1 x
   (|z| - z_min), prior "break even, no strength effect" worth [prior_n = 10]
   trades, older labels down-weighted by a half-life from [half_lives] picked
   by predictive log-likelihood. A candidate on day D trades only if its
   predicted ROI > 0, fitted on labels dated before D. Why: a setup switches
   itself off when its edge decays and back on when it recovers.
7. Size. [sizing = "ramp"] (default, the owner's rule): every trade that
   passes the gate bets RiskConfig.bet_ramp(equity) of the account - 15% at
   $1,500 or less, rising with each doubling to 25% from $10,000 (see
   bot/config.py) - capped at [max_bet = 0.5]. The engine applies the same
   ramp to the real account's equity. [sizing = "kelly"]: size_frac =
   [kelly_mult = 0.5] x mean / second moment of predicted ROI (half Kelly).
   Either way the Kelly bet must be > 0 (rule 6's gate) to trade. Why: bets
   grow only as profits do, and the 25% drawdown floor caps the damage.
8. Strike. strike_k = -round(depth x hourly implied s.d. in $ /
   ExecutionConfig.strike_increment), depth from [depths] (implied s.d. in
   the money) chosen walk-forward (rule 9). Why: a constant depth in s.d.
   keeps the same delta / stop-survival as volatility and price change.
9. Walk-forward settings. Each day the volume window, volume floor and depth
   are the values whose settings (averaged over the other two) grew a paper
   account (sum of log(1 + bet x label)) most over the days before D.
10. Small account. A paper account starting at RiskConfig.starting_equity
   replays the signals (one position at a time, results applied at day end).
   It starts at the data start and restarts at RiskConfig.starting_equity
   (equity = peak = that) on the first day >= each date in [account_start]
   (None, one date or a list of dates; callers set it to the engine's start;
   the gauntlet passes every month start).
   From the rule-8 strike it steps toward the money (never shallower than one
   strike in the money) and keeps the deepest strike whose ask is inside the
   premium band and for which (a) ask x 100 + fee <= size_frac x equity (one
   contract affordable; size_frac from rule 7 at the paper equity) and (b)
   ask x 100 + 2 x fee <= equity - max(RiskConfig.equity_floor,
   floor_peak_fraction x paper peak) (default: 75% of the high, the owner's
   25% maximum drawdown). If none fits,
   no signal is emitted. Why: a signal that cannot buy one contract is noise
   (and would still close an open trade as an "opposite" signal).
11. Exits. QQQ stop at the impulse bar's open [u_stop; use_underlying_levels]
   (a fully retraced impulse is a failed thesis); an opposite signal that
   passed every rule closes the trade [exit_on_opposite]; otherwise sold at
   RiskConfig.flatten_time. No profit target, trailing stop or time stop.
12. Engine overrides [risk_overrides]: fraction sizing with risk_fraction =
   max_capital_pct = max_bet; premium band [min_premium = 0.05, max_premium
   = 20] (one source for the engine and the labels); daily loss stop 60%
   of day-start equity, but the engine's dollar stop (RiskConfig
   daily_loss_room_share: half the room above the floor) and its
   loss-streak brake usually bind first.
   The owner's equity floor max($950, 50% of peak) is enforced by the engine
   (RiskManager.floor_room) on top of rule 10.
13. Never: sells or spreads options, holds past the flatten (0DTE), trades the
   09:30 bar, adds to a position, trades a setup with a non-positive
   predicted edge, emits a signal it cannot afford, or fits anything with
   data from the trade's own day or later.

No look-ahead: features at row i use bars <= i (the volume baseline excludes
the current session; rule 10 prices at the signal bar's close); every fitted
quantity for a trade on day D uses only candidates dated before D. tests/
test_growth_fixed.py regenerates the signals from truncated data.

Live use: generate() learns from every candidate in the data it is given, so
it needs the full 1h history (2024 on), not a 30-day window, to match the
backtest; run with --apply-strategy-overrides so size_frac is used.

Owner's rules in force (bot/config.py): equity floor max($950, 75% of the
high) = 25% maximum drawdown, and the 15% -> 25% bet ramp. Under them a
$1,500 account can only afford the strikes rule 10 allows while the room
above the floor covers one contract; about 25% below its high it stops
trading until the owner resets the high. In the 2024-2026 backtest it
traded ~20 times, all before May 2025; a fresh $1,500 account started
after mid-2025 makes no trades (no affordable strike with an edge).

Known limits (judge's review, still open): the result rests on few trades
(~50-70 over 2024-2026, top-5 trades > 100% of profit); the after-2025-08
edge is weak; labels use the engine's spread, which understates deep-ITM
costs; the walk-forward paper score (rule 9) still sums same-day candidates
and ignores affordability (rule 10 corrects the emitted trades only).
"""
from __future__ import annotations

import itertools
import logging
import math

import numpy as np
import pandas as pd

from ..config import BotConfig, ExecutionConfig
from .base import ExitRules, Strategy

log = logging.getLogger(__name__)

YEAR_MIN = 390.0 * 252.0  # trading minutes in a year (annual implied vol -> per-bar s.d.)
BAR_MIN = 60  # the strategy is defined on hourly bars aligned to 09:30 (rule 1)
K_MIN, K_MAX = -25, 0  # strike_k range this strategy emits (0 = first strike at/in the money)


def _hm(t) -> int:
    return t.hour * 60 + t.minute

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
    sizing="ramp",  # "ramp" = owner's 15% -> 25% of equity (RiskConfig.bet_ramp); "kelly"
    kelly_mult=0.5,  # half Kelly (the gate always; the size only with sizing="kelly")
    max_bet=0.5,  # owner's hard cap (OVERRIDE_LIMITS)
    # --- premium band the engine may buy in (one source for risk_overrides and labels)
    min_premium=0.05,
    max_premium=20.0,
    # --- small-account rule (rule 10): the shallowest strike it may step to
    # (-1 = one strike in the money, 0 = at the money, 1 = one out of the money)
    shallowest_k=-1,
    # --- small-account rule (rule 10): None, one date or a list of dates. The
    # paper account restarts at RiskConfig.starting_equity on the first day >=
    # each one (None = data start only). Callers set it to the engine's start;
    # the gauntlet passes every month start.
    account_start=None,
    # --- labels: the exact engine trade at the expensive end of the test range
    label_iv_mult=1.0,
    label_slippage=0.03,
)


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


class GrowthFixed(Strategy):
    def __init__(self, params: dict | None = None, config: BotConfig | None = None):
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
        if p["sizing"] not in ("ramp", "kelly"):
            raise ValueError(f'sizing must be "ramp" or "kelly" (got {p["sizing"]!r})')
        mb = float(p["max_bet"])
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": mb,
            "max_capital_pct": mb,
            "fraction_min_premium": float(p["min_premium"]),
            "fraction_max_premium": float(p["max_premium"]),
            "daily_max_loss_pct": 0.60,
        }
        # Engine settings come from the bot's config, never from literals.
        self.config = config or BotConfig()
        rc, ex = self.config.risk, self.config.execution
        self.fee = float(ex.commission_per_contract + ex.fees_per_contract)  # $ per contract per side
        self.inc = float(ex.strike_increment)
        self.flat_min = _hm(rc.flatten_time)
        self.entry_min, self.entry_max = _hm(rc.first_entry_time), _hm(rc.last_entry_time)
        self.band = (float(p["min_premium"]), float(p["max_premium"]))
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
        k = -np.round(depth * C["sdh"].to_numpy(float) / self.inc)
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
        flat = ((mod + interval) > (cmin - (bt.CLOSE_MIN - self.flat_min))) | last_of_day
        return dict(o=f["open"].to_numpy(float), h=f["high"].to_numpy(float), l=f["low"].to_numpy(float),
                    c=f["close"].to_numpy(float), iv=f["vix_prev"].to_numpy(float), mod=mod, dates=dates,
                    cmin=cmin, flat=flat, interval=interval, fee=self.fee, inc=self.inc, band=self.band)

    @staticmethod
    def _strike(S: float, k: int, call: bool, inc: float) -> float:
        """The engine's strike for strike_k k (backtest.pick_contract)."""
        base = math.floor(S / inc) * inc if call else math.ceil(S / inc) * inc
        return base + k * inc if call else base - k * inc

    @staticmethod
    def _simulate(A: dict, pr, e: int, d: int, k: int, u_s: float, with_exit: bool = False):
        """ROI of one contract of strike_k k bought at bar e's open, engine rules:
        QQQ stop first (valued at the bar's midpoint time), else sold at the
        open of the flatten bar. NaN if the engine would not buy it or the data
        end before the trade closes."""
        o, h, l = A["o"], A["h"], A["l"]
        call = d > 0
        iv = A["iv"][e]
        K = GrowthFixed._strike(o[e], k, call, A["inc"])
        fee = A["fee"]

        def m_open(j):
            return float(max(A["cmin"][j] - A["mod"][j], 0))

        def m_mid(j):
            return (m_open(j) + float(max(A["cmin"][j] - A["mod"][j] - A["interval"], 0))) / 2.0

        ask = pr.ask(o[e], K, m_open(e), iv, call)
        if not (A["band"][0] <= ask <= A["band"][1]):  # outside the strategy's premium band
            return (float("nan"), e) if with_exit else float("nan")
        j = e
        while True:
            if j >= len(o):
                return (float("nan"), j) if with_exit else float("nan")
            if j > e and A["flat"][j]:
                x = pr.bid(o[j], K, m_open(j), iv, call)
                break
            adv = l[j] if call else h[j]
            if (call and adv <= u_s) or (not call and adv >= u_s):
                s_hit = min(u_s, o[j]) if call else max(u_s, o[j])
                x = max(pr.bid(s_hit, K, m_mid(j), iv, call), 0.0)
                break
            j += 1
        roi = ((x - ask) * 100.0 - 2 * fee) / (ask * 100.0 + fee)
        return (roi, j) if with_exit else roi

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
                           and np.isfinite(A["iv"][e]) and self.entry_min <= A["mod"][e] <= self.entry_max)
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

    def _floor(self, peak: float) -> float:
        """The owner's equity floor: max(equity_floor, floor_peak_fraction x peak)."""
        rc = self.config.risk
        return max(float(rc.equity_floor or 0.0), float(rc.floor_peak_fraction or 0.0) * peak)

    def _afford(self, f: pd.DataFrame, C: pd.DataFrame, bet: np.ndarray, k: np.ndarray, interval: int):
        """Small-account rule (rule 10): replay the candidates with bet > 0 in a
        paper account that starts at RiskConfig.starting_equity (and restarts
        there on the first day >= each params["account_start"]). For each one,
        walk from the chosen strike_k toward the money and keep the deepest
        strike that (a) one contract of bet x equity can buy (ask x 100 + fee)
        and (b) whose ask x 100 + 2 x fee fits the floor room, equity -
        max(equity_floor, floor_peak_fraction x paper peak). If none fits the
        signal is dropped (bet 0), so no signal is too small to buy a contract.

        Leak-free: the ask is priced at the signal bar's close (the fill is the
        next open) with the expensive label pricer; equity and peak are those
        at the start of the candidate's day, i.e. only labels of earlier days
        (each label needs its whole day) have moved them.
        Returns (bet, strike_k, paper equity and paper peak at the start of the day)."""
        p = self.params
        bt = _engine()
        A = self._arrays(f, interval)
        pr = bt.OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv_mult"], slippage=p["label_slippage"]))
        fee, (lo, hi) = self.fee, self.band
        rc = self.config.risk
        ramp_cfg = rc.bet_ramp(rc.starting_equity) is not None
        ramp_on = p.get("sizing", "ramp") == "ramp" and ramp_cfg
        bet, k = bet.copy(), k.copy()
        eq_col, peak_col = np.full(len(C), np.nan), np.full(len(C), np.nan)
        equity = peak = float(self.config.risk.starting_equity)
        day_pnl, cur_day, busy_until = 0.0, None, -1
        dates = C["date"].to_numpy()
        starts = p.get("account_start")
        if starts is None:
            starts = []
        elif isinstance(starts, (str, pd.Timestamp)) or not hasattr(starts, "__iter__"):
            starts = [starts]
        # restart dates, ascending; each fires once, on the first day >= it
        starts = sorted({np.datetime64(pd.Timestamp(x).date(), "ns") for x in starts})
        nxt = 0
        for r in range(len(C)):
            if dates[r] != cur_day:  # apply the finished days' results first
                equity += day_pnl
                peak = max(peak, equity)
                day_pnl, cur_day = 0.0, dates[r]
                if nxt < len(starts) and dates[r] >= starts[nxt]:  # a real account opens
                    equity = peak = float(self.config.risk.starting_equity)
                    while nxt < len(starts) and dates[r] >= starts[nxt]:
                        nxt += 1
            eq_col[r], peak_col[r] = equity, peak
            if bet[r] <= 0:
                continue
            if ramp_on:  # rule 7: the owner's bet-size ramp at the paper equity
                bet[r] = min(float(rc.bet_ramp(equity)), float(p["max_bet"]))
            elif ramp_cfg:  # kelly: the engine caps size_frac at the same ramp (sizing.size_order)
                bet[r] = min(float(bet[r]), float(rc.bet_ramp(equity)))
            i, d = int(C["i"].iat[r]), int(C["dir"].iat[r])
            call = d > 0
            S, iv = A["c"][i], A["iv"][i]
            m_left = float(max(bt.CLOSE_MIN - (A["mod"][i] + interval), 0))
            budget = bet[r] * equity
            room = equity - self._floor(peak)
            chosen = None
            # deepest first, toward the money; stop one strike in the money (k = -1)
            for kk in range(int(k[r]), max(int(k[r]), int(p["shallowest_k"])) + 1):
                ask = pr.ask(S, self._strike(S, kk, call, self.inc), m_left, iv, call)
                if not (math.isfinite(ask) and lo <= ask <= hi):
                    continue
                if ask * 100.0 + fee <= budget and ask * 100.0 + 2 * fee <= room:
                    chosen = (kk, ask)
                    break
            if chosen is None:
                bet[r] = 0.0
                continue
            k[r] = chosen[0]
            e = i + 1
            # the paper account holds one position at a time, like the engine
            if e < len(A["o"]) and A["dates"][e] == A["dates"][i] and not A["flat"][e] and e > busy_until:
                roi, busy_until = self._simulate(A, pr, e, d, chosen[0], float(C["ref"].iat[r]), with_exit=True)
                if math.isfinite(roi):
                    cost = chosen[1] * 100.0 + fee
                    n = max(1, min(int(budget // cost), int(room // (chosen[1] * 100.0 + 2 * fee))))
                    day_pnl += n * cost * roi
        return bet, k, eq_col, peak_col

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = self._empty(f)
        if len(f) < 2:
            return out
        interval = self._interval(f)
        if interval != BAR_MIN:  # minute offsets and the hourly s.d. assume 1h bars
            log.warning("growth_fixed needs %d-minute bars, got %d: no signals", BAR_MIN, interval)
            return out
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
        C["bet_model"] = bet
        C["k_model"] = k
        bet, k, eq, pk = self._afford(f, C, bet, k, interval)
        C["paper_equity"], C["paper_peak"] = eq, pk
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
