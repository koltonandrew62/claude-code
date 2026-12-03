"""cheap_momentum: hourly impulse continuation / fade in CHEAP 0DTE QQQ calls and
puts (at the money to 3 strikes out of the money), one-hour holds so capital
recycles intraday, gated per (setup, strike) by a walk-forward edge model.

RULEBOOK (every rule the strategy applies; parameter names in brackets)
=======================================================================
1. Bars. Hourly bars aligned to 09:30 only [BAR_MIN = 60]; any other spacing
   gives no signals. Why: the setups are clock hours and the impulse is
   measured against the options market's implied move for one hour.
2. Impulse. A bar is a candidate when its open->close log move is at least
   [z_min = 1.0] implied bar s.d. (yesterday's VXN x sqrt(60 / minutes per
   year)), the same measure and threshold as growth_fixed. Why: the bar moved
   more than the options market priced for that hour. (Dev check: every
   setup and signal hour below 1.0 s.d. lost money after costs.)
3. Volume. The bar's relative volume (bar volume / mean volume of the same
   clock bar over the previous [vol_window = 20] sessions, today excluded,
   >= 5 sessions) must be >= [vol_floor = 1.0]: above-normal volume for that
   hour. Why: an impulse on heavy volume is real flow, one on light volume is
   noise; 1.0 means "busier than usual", not a tuned cut.
4. Setups. Every eligible signal bar: 09:30 ("open"), 10:30 and 11:30
   ("mid"), 12:30 and 13:30 ("late") [signal_bars]; 14:30 and later leave no
   full bar before the flatten. Each candidate bar gives two setups [modes]:
   "cont" buys in the impulse's direction (up -> call), "fade" buys against
   it (up -> put). 3 bar groups x 2 modes = 6 setups.
5. Entry timing. Signal at the impulse bar's close; the engine buys at the
   next bar's open (10:30 .. 14:30), only inside RiskConfig.first_entry_time
   .. last_entry_time and before RiskConfig.flatten_time.
6. Exits (quick, so the cash recycles and several trades fit in one day):
   (a) time stop [hold_min = 60]: sold at the open of the bar after the
   entry bar (one hourly bar held); (b) QQQ stop [u_stop]: "cont" at the
   impulse bar's open (impulse fully retraced = failed thesis), "fade" at the
   impulse bar's extreme (its high for a put, its low for a call: the move
   resumed = failed fade); (c) an opposite signal that passed every rule
   [exit_on_opposite]; (d) RiskConfig.flatten_time. No profit target and no
   % stop: on dev labels a +30% or +50% target took late continuation from
   about +38% to about 0% per trade (the edge is a few large winners).
7. Strike = affordability. From at the money (strike_k = [k_lo = 0]) out to
   [k_hi = 3] strikes out of the money, take the nearest-to-the-money strike
   whose ask (priced at the signal bar's close with the label pricer, rule
   8) is inside the premium band and for which (a) ask x 100 + fee <=
   size_frac x equity (one contract fits the bet; at $1,500 that is about
   $225, i.e. premium up to ~$2.20) and (b) ask x 100 + 2 x fee <= equity -
   max(RiskConfig.equity_floor, floor_peak_fraction x peak) (the owner's 25%
   maximum drawdown). Equity and peak are those of a paper account (rule 10).
   If no strike fits there is no signal. Why: cheap, near-the-money 0DTE
   contracts are what a $1,500 account can buy; never buys deep OTM lottery
   tickets (k <= 3) or in-the-money premium it cannot afford.
8. Edge gate, per (setup, strike_k) cell (6 setups x 4 strikes). Every past
   candidate is labelled, for every strike k_lo..k_hi, with the ROI of the
   exact engine trade (ask at the next open, rule-6 exits, fees =
   ExecutionConfig.commission_per_contract + fees_per_contract per side),
   priced at the expensive end of the test range [label_iv_mult = 1.0,
   label_slippage = 0.03]. Per cell a Bayesian regression ROI = w0 + w1 x
   (|z| - z_min), prior "break even, no strength effect" worth [prior_n = 10]
   trades, older labels down-weighted by a half-life from [half_lives]
   picked per setup and day by predictive log-likelihood (growth_fixed's
   model). A candidate on day D trades only if the predicted ROI of its cell
   (its setup at the rule-7 strike) is > 0, fitted on labels dated before D.
   If both setups of one bar pass (they point opposite ways) the higher
   predicted ROI wins. Why: setups switch themselves on when their edge is
   real and off when it decays; a new setup starts switched off.
9. Size [sizing: ramp]: size_frac = RiskConfig.bet_ramp(paper equity) - 15%
   of the account at $1,500 or less, rising with each doubling to 25% from
   $10,000 - capped at [max_bet = 0.5]. The engine applies the same ramp to
   the real account. Why: the owner's rule; bets grow only as profits do.
10. Paper account. A paper account starting at RiskConfig.starting_equity
   replays the emitted signals with their labels (one position at a time,
   results applied at the end of each day, contracts = what the bet and the
   floor allow, at least one). It restarts at starting_equity (equity = peak)
   on the first day >= each date in [account_start] (None, one date or a
   list; callers set it to the engine's start). Why: rule 7 needs the
   account's equity and high without looking at the engine.
11. Engine overrides [risk_overrides]: fraction sizing with risk_fraction =
   max_capital_pct = max_bet; premium band [min_premium = 0.05, max_premium =
   20] (one source for the engine and the labels). Everything else is the
   owner's default: equity floor max($950, 75% of the high), the 15% -> 25%
   bet ramp, the daily loss stop (10% of day-start equity or half the room
   above the floor), the loss-streak brake, settled cash only (sale proceeds
   settle T+1, so a day's purchases never exceed settled cash), at most 50
   entries a day, one position at a time.
12. Never: sells or spreads options, holds past the flatten (0DTE), adds to a
   position, buys deeper than at the money or farther than 3 strikes out of
   the money, trades a cell whose predicted edge is not positive, emits a
   signal it cannot afford, or fits anything with data from the trade's own
   day or later.

No look-ahead: features at row i use bars <= i (the volume baseline excludes
the current session; rule 7 prices at the signal bar's close); every fitted
quantity for a trade on day D uses only candidates dated before D, and the
paper account applies a day's results only after that day. tests/
test_cheap_momentum.py regenerates the signals from truncated data.

Live use: generate() learns from every candidate in the data it is given, so
it needs the full 1h history (2024 on) to match the backtest; run with
--apply-strategy-overrides so size_frac and strike_k are used.

Design choices were made on 2024-01-04 .. 2025-08-29 ("dev") only: z_min,
prior_n and half_lives are growth_fixed's values; hold_min, no profit
target, and k 0..3 come from dev label tables; vol_floor = 1.0 and the
expensive label pricing were each picked over one alternative on dev
(no volume filter: dev scenario #10 ended at $2,565; labels at the middle
pricing: $2,514; this design: $15,400). Later data was run once, as is.

Results (scripts/eval_cheap.py, results/cheap_momentum.json), $1,500 cash
account, owner's rules: 56 trades at scenario #10 (target >= 50), 6 days
with two trades, average entry premium $1.47; end $15,400 at #10, $40,196 at
#1, $2,161 at #20; max drawdown -19% to -22.5%. ALL of it is in the dev
period: the account made NO trades after 2025-08-29 at any scenario, and
fresh $1,500 accounts opened 2025-07-01 and 2026-01-02 made 5 and 4 trades
and lost about 20% and 18% before stopping near the floor. Out of sample
it did not make money.

Known limits (honest reading):
* Fragile: one trade (2024-12-18, 14 puts bought at $0.28, sold at $5.89)
  made $7,835 of the $13,900 dev profit at #10; the top 5 trades made more
  than all of it; the median trade lost about 3%. Small changes (the volume
  filter, the label pricing) moved the dev result from $15,400 to ~$2,500.
* Rule 10's paper account is priced at the expensive end and is sized by
  its own floor, so it drifts away from the real account. After 2025-08 it
  sat about 23% below its own high (room ~$63 above its floor), found no
  strike k <= 3 it could afford, and emitted almost no signals even though
  the late-continuation gate was still positive most months and the
  engine's account had room. The same thing blocked most signals in
  Sep-Nov 2024 (dev). Fixing this (e.g. affordability from a fixed
  premium budget) was not done: it was found only after the holdout run,
  so a fix would need a new out-of-sample check.
* The edge model's labels are Black-Scholes prices from the prior day's VXN,
  not real 0DTE quotes; with 1h bars, a stop and the exit hour are coarse.
"""
from __future__ import annotations

import logging
import math

import numpy as np
import pandas as pd

from ..config import BotConfig, ExecutionConfig
from .base import ExitRules, Strategy

log = logging.getLogger(__name__)

YEAR_MIN = 390.0 * 252.0  # trading minutes in a year (annual implied vol -> per-bar s.d.)
BAR_MIN = 60  # hourly bars aligned to 09:30 (rule 1)


def _hm(t) -> int:
    return t.hour * 60 + t.minute


DEFAULTS = dict(
    # rule 2: impulse threshold, implied bar s.d.
    z_min=1.0,
    # rule 3: same-hour relative volume
    vol_window=20,
    vol_floor=1.0,
    # rule 4: signal bars (minutes after 09:30) by group, and the two modes
    signal_bars={"open": (0,), "mid": (60, 120), "late": (180, 240)},
    modes=("cont", "fade"),
    # rule 6: time stop, minutes (one hourly bar)
    hold_min=60,
    # rule 7: strikes tried, 0 = at the money, 3 = three strikes out of the money
    k_lo=0,
    k_hi=3,
    # rule 8: edge model
    half_lives=(math.inf, 365.0, 182.0, 91.0),
    prior_n=10.0,
    label_iv_mult=1.0,
    label_slippage=0.03,
    # rule 9: owner's hard cap per trade (OVERRIDE_LIMITS)
    max_bet=0.5,
    # rule 11: premium band the engine may buy in
    min_premium=0.05,
    max_premium=20.0,
    # rule 10: paper-account restarts (None, a date or a list of dates)
    account_start=None,
)


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


class CheapMomentum(Strategy):
    def __init__(self, params: dict | None = None, config: BotConfig | None = None):
        p = {**DEFAULTS, **(params or {})}
        if int(p["hold_min"]) != BAR_MIN:
            raise ValueError("hold_min must be 60 (one hourly bar): the labels and the paper account assume it")
        if not (0 <= int(p["k_lo"]) <= int(p["k_hi"]) <= 10):
            raise ValueError("need 0 <= k_lo <= k_hi <= 10 (at the money to out of the money)")
        if not set(p["modes"]) <= {"cont", "fade"} or not p["modes"]:
            raise ValueError('modes must be a non-empty subset of ("cont", "fade")')
        super().__init__(
            name="cheap_momentum",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=int(p["hold_min"]),  # rule 6a
                use_underlying_levels=True,  # rule 6b: u_stop
                exit_on_opposite=True,  # rule 6c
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
            "fraction_min_premium": float(p["min_premium"]),
            "fraction_max_premium": float(p["max_premium"]),
        }
        # Engine settings come from the bot's config, never from literals.
        self.config = config or BotConfig()
        rc, ex = self.config.risk, self.config.execution
        self.fee = float(ex.commission_per_contract + ex.fees_per_contract)  # $ per contract per side
        self.inc = float(ex.strike_increment)
        self.flat_min = _hm(rc.flatten_time)
        self.entry_min, self.entry_max = _hm(rc.first_entry_time), _hm(rc.last_entry_time)
        self.band = (float(p["min_premium"]), float(p["max_premium"]))
        self.ks = list(range(int(p["k_lo"]), int(p["k_hi"]) + 1))
        self.groups = list(p["signal_bars"])
        self.setups = [f"{g}_{m}" for g in self.groups for m in p["modes"]]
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
        sessions (the current session excluded); NaN with < 5 sessions."""
        v = f["volume"].astype(float)
        base = v.groupby(f["min_from_open"]).transform(lambda s: s.shift(1).rolling(n, min_periods=5).mean())
        with np.errstate(divide="ignore", invalid="ignore"):
            r = (v / base).to_numpy(float)
        return np.where(np.isfinite(r), r, np.nan)

    @staticmethod
    def _strike(S: float, k: int, call: bool, inc: float) -> float:
        """The engine's strike for strike_k k (backtest.pick_contract)."""
        base = math.floor(S / inc) * inc if call else math.ceil(S / inc) * inc
        return base + k * inc if call else base - k * inc

    # ---------------------------------------------------------- candidates
    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        """One row per (impulse bar, mode): rules 2-4 and the rule-6 stop."""
        p = self.params
        z = self._z(f, interval)
        iv = f["vix_prev"].to_numpy(float)
        start = f["min_from_open"].to_numpy()
        grp = np.full(len(f), -1)
        for g, name in enumerate(self.groups):
            grp[np.isin(start, p["signal_bars"][name])] = g
        rv = self._relvol(f, int(p["vol_window"]))
        vol_ok = np.ones(len(f), bool) if float(p["vol_floor"]) <= 0 else (np.nan_to_num(rv, nan=0.0) >= float(p["vol_floor"]))
        ok = (grp >= 0) & (np.abs(z) >= float(p["z_min"])) & np.isfinite(iv) & (z != 0) & vol_ok
        idx = np.flatnonzero(ok)
        o, h, l = (f[k].to_numpy(float) for k in ("open", "high", "low"))
        parts = []
        modes = list(p["modes"])
        for mi, mode in enumerate(modes):
            sgn = np.sign(z[idx]).astype(int)
            d = sgn if mode == "cont" else -sgn
            if mode == "cont":
                ref = o[idx]  # impulse fully retraced
            else:  # the impulse resumes past its extreme
                ref = np.where(d < 0, h[idx], l[idx])
            parts.append(pd.DataFrame({
                "i": idx,
                "date": pd.DatetimeIndex(f["date"].to_numpy()[idx]),
                "grp": grp[idx],
                "mode": mode,
                "setup": grp[idx] * len(modes) + mi,
                "dir": d,
                "z": z[idx],
                "relv": rv[idx],
                "ref": ref,
            }))
        C = pd.concat(parts, ignore_index=True)
        return C.sort_values(["i", "setup"], kind="stable").reset_index(drop=True)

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
                    cmin=cmin, flat=flat, interval=interval)

    def _pricer(self):
        p = self.params
        return _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv_mult"], slippage=p["label_slippage"]))

    def _simulate(self, A: dict, pr, e: int, d: int, k: int, u_s: float) -> tuple[float, float]:
        """(ROI, entry ask) of one contract of strike_k k bought at bar e's open
        under the engine's rules for this strategy's exits: QQQ stop inside a
        bar (valued at the bar's midpoint time), else sold at the open of the
        next bar once the time stop or the flatten is due. ROI is NaN if the
        engine would not buy it or the data end before the trade closes."""
        o, h, l = A["o"], A["h"], A["l"]
        n = len(o)
        call = d > 0
        iv = A["iv"][e]
        K = self._strike(o[e], k, call, self.inc)
        hold, step = float(self.params["hold_min"]), A["interval"]

        def m_open(j):
            return float(max(A["cmin"][j] - A["mod"][j], 0))

        def m_mid(j):
            return (m_open(j) + float(max(A["cmin"][j] - A["mod"][j] - step, 0))) / 2.0

        ask = pr.ask(o[e], K, m_open(e), iv, call)
        if not (self.band[0] <= ask <= self.band[1]):
            return float("nan"), ask
        j = e
        while True:
            if j >= n or A["dates"][j] != A["dates"][e]:
                return float("nan"), ask
            if j > e and (A["flat"][j] or (A["mod"][j - 1] + step - A["mod"][e]) >= hold):
                x = pr.bid(o[j], K, m_open(j), iv, call)
                break
            adv = l[j] if call else h[j]
            if (call and adv <= u_s) or (not call and adv >= u_s):
                s_hit = min(u_s, o[j]) if call else max(u_s, o[j])
                x = max(pr.bid(s_hit, K, m_mid(j), iv, call), 0.0)
                break
            j += 1
        roi = ((x - ask) * 100.0 - 2 * self.fee) / (ask * 100.0 + self.fee)
        return roi, ask

    def _labels(self, f: pd.DataFrame, C: pd.DataFrame, interval: int) -> tuple[np.ndarray, np.ndarray]:
        """ROI and entry ask of every candidate at every strike in k_lo..k_hi
        (shape len(C) x n_strikes); NaN where the engine could not enter."""
        A = self._arrays(f, interval)
        pr = self._pricer()
        n = len(A["o"])
        roi = np.full((len(C), len(self.ks)), np.nan)
        ask = np.full((len(C), len(self.ks)), np.nan)
        ii, dd, rr = C["i"].to_numpy(), C["dir"].to_numpy(), C["ref"].to_numpy(float)
        for r, i in enumerate(ii):
            e = int(i) + 1
            if not (e < n and A["dates"][e] == A["dates"][i] and not A["flat"][e]
                    and np.isfinite(A["iv"][e]) and self.entry_min <= A["mod"][e] <= self.entry_max):
                continue
            for c, k in enumerate(self.ks):
                roi[r, c], ask[r, c] = self._simulate(A, pr, e, int(dd[r]), int(k), float(rr[r]))
        return roi, ask

    # --------------------------------------------------------- edge model
    def _predict(self, W_h, day_of, onehot, use, x1, r0, V, Z):
        """Walk-forward Bayesian linear regression per setup (growth_fixed's
        model): ROI = w0 + w1 * x1, x1 = |z| - z_min, fitted on the setup's
        labelled candidates dated before D with weights W_h. Prior w = 0
        (break even, no strength effect) worth prior_n trades; noise variance =
        the setup's weighted residual variance shrunk toward the pooled
        variance V (also worth prior_n trades); Z = pooled variance of x1
        scales the slope prior. Returns the predictive mean and variance."""
        n0 = float(self.params["prior_n"])
        fam = np.argmax(onehot, axis=1)

        def S(q):
            return (W_h @ (onehot * (use * q)[:, None]))[day_of, fam]

        s00, s01, s11 = S(np.ones_like(x1)), S(x1), S(x1 * x1)
        sr0, sr1, srr = S(r0), S(r0 * x1), S(r0 * r0)
        v, z2 = V[day_of], Z[day_of]
        p00, p01, p11 = n0 + s00, s01, n0 * z2 + s11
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

    def _edge(self, C: pd.DataFrame, roi: np.ndarray) -> np.ndarray:
        """Predicted ROI of every candidate at every strike (rule 8), each
        fitted only on candidates dated before the candidate's day."""
        p = self.params
        days = np.unique(C["date"].to_numpy())
        day_of = np.searchsorted(days, C["date"].to_numpy())
        t = (days - days[0]) / np.timedelta64(1, "D")  # calendar days
        tj = t[day_of]
        before = tj[None, :] < t[:, None]  # (days, candidates): strictly before day D
        dt = t[:, None] - tj[None, :]
        n_set = len(self.setups)
        setup = C["setup"].to_numpy()
        onehot = np.eye(n_set)[setup]
        Ws = [np.where(before, 1.0 if math.isinf(h) else np.exp2(-dt / h), 0.0) for h in p["half_lives"]]
        I = before.astype(float)
        x1 = np.abs(C["z"].to_numpy(float)) - float(p["z_min"])
        n, s1, s2 = I.sum(axis=1), I @ x1, I @ (x1 * x1)
        with np.errstate(divide="ignore", invalid="ignore"):
            Z = np.where(n >= 2, (s2 - s1 * s1 / n) / (n - 1), np.nan)
        n_days = len(days)
        r = np.arange(len(C))
        mu_out = np.full(roi.shape, np.nan)
        for c in range(roi.shape[1]):
            known = np.isfinite(roi[:, c])
            use = known.astype(float)
            r0 = np.where(known, roi[:, c], 0.0)
            nk, a1, a2 = I @ use, I @ r0, I @ (r0 * r0)
            with np.errstate(divide="ignore", invalid="ignore"):
                V = np.where(nk >= 2, (a2 - a1 * a1 / nk) / (nk - 1), np.nan)
            mus, lls = [], []
            for W_h in Ws:
                mu, pv = self._predict(W_h, day_of, onehot, use, x1, r0, V, Z)
                with np.errstate(divide="ignore", invalid="ignore"):
                    ll = np.where(use > 0, -0.5 * (np.log(2 * np.pi * pv) + (r0 - mu) ** 2 / pv), 0.0)
                ll = np.where(np.isfinite(ll), ll, 0.0)
                day_ll = np.zeros((n_days, n_set))
                np.add.at(day_ll, (day_of, setup), ll)
                lls.append(np.cumsum(day_ll, axis=0) - day_ll)  # labels strictly before D
                mus.append(mu)
            best = np.argmax(np.stack(lls), axis=0)[day_of, setup]  # first half-life wins ties
            mu_out[:, c] = np.stack(mus)[best, r]
        return mu_out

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

    def _starts(self) -> list:
        starts = self.params.get("account_start")
        if starts is None:
            starts = []
        elif isinstance(starts, (str, pd.Timestamp)) or not hasattr(starts, "__iter__"):
            starts = [starts]
        return sorted({np.datetime64(pd.Timestamp(x).date(), "ns") for x in starts})

    def _decide(self, f: pd.DataFrame, C: pd.DataFrame, roi: np.ndarray, ask_e: np.ndarray, mu: np.ndarray,
                interval: int) -> pd.DataFrame:
        """Rules 7, 9, 10: replay the candidates bar by bar in a paper account;
        pick the nearest-to-the-money affordable strike, trade if its cell's
        predicted ROI > 0 (the better of two passing setups on one bar)."""
        p = self.params
        A = self._arrays(f, interval)
        pr = self._pricer()
        fee, (lo, hi) = self.fee, self.band
        rc = self.config.risk
        bt = _engine()
        n_c = len(C)
        out = {k: np.full(n_c, np.nan) for k in ("paper_equity", "paper_peak", "bet", "mu_k")}
        k_col = np.full(n_c, -99, dtype=int)
        traded = np.zeros(n_c, bool)
        equity = peak = float(rc.starting_equity)
        day_pnl, cur_day = 0.0, None
        dates = C["date"].to_numpy()
        ii = C["i"].to_numpy()
        starts, nxt = self._starts(), 0
        r = 0
        while r < n_c:
            if dates[r] != cur_day:  # apply the finished days' results first
                equity += day_pnl
                peak = max(peak, equity)
                day_pnl, cur_day = 0.0, dates[r]
                if nxt < len(starts) and dates[r] >= starts[nxt]:  # a real account opens
                    equity = peak = float(rc.starting_equity)
                    while nxt < len(starts) and dates[r] >= starts[nxt]:
                        nxt += 1
            i = int(ii[r])
            rows = [r]
            while r + len(rows) < n_c and int(ii[r + len(rows)]) == i:
                rows.append(r + len(rows))
            r += len(rows)
            ramp = rc.bet_ramp(equity)
            bet = float(p["max_bet"]) if ramp is None else min(float(ramp), float(p["max_bet"]))
            budget, room = bet * equity, equity - self._floor(peak)
            S, iv = A["c"][i], A["iv"][i]
            m_left = float(max(bt.CLOSE_MIN - (A["mod"][i] + interval), 0))
            best = None
            for q in rows:
                out["paper_equity"][q], out["paper_peak"][q], out["bet"][q] = equity, peak, bet
                call = C["dir"].iat[q] > 0
                for c, k in enumerate(self.ks):  # nearest to the money first
                    a = pr.ask(S, self._strike(S, k, call, self.inc), m_left, iv, call)
                    if math.isfinite(a) and lo <= a <= hi and a * 100.0 + fee <= budget and a * 100.0 + 2 * fee <= room:
                        k_col[q], out["mu_k"][q] = k, mu[q, c]
                        if np.isfinite(mu[q, c]) and mu[q, c] > 0 and (best is None or mu[q, c] > best[1]):
                            best = (q, float(mu[q, c]), c, a)
                        break
            if best is None:
                continue
            q, _, c, a = best
            traded[q] = True
            x = roi[q, c]
            if math.isfinite(x):  # results reach the paper account at the day's end
                a_e = ask_e[q, c] if math.isfinite(ask_e[q, c]) else a
                cost = a_e * 100.0 + fee
                n = max(1, min(int(budget // cost), int(max(room, 0.0) // (a_e * 100.0 + 2 * fee))))
                day_pnl += n * cost * x
        T = C.copy()
        for k, v in out.items():
            T[k] = v
        T["strike_k"] = k_col
        T["traded"] = traded
        return T

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = self._empty(f)
        if len(f) < 2:
            return out
        interval = self._interval(f)
        if interval != BAR_MIN:
            log.warning("cheap_momentum needs %d-minute bars, got %d: no signals", BAR_MIN, interval)
            return out
        C = self._candidates(f, interval)
        if C.empty:
            self.table = C
            return out
        roi, ask_e = self._labels(f, C, interval)
        mu = self._edge(C, roi)
        T = self._decide(f, C, roi, ask_e, mu, interval)
        for c, k in enumerate(self.ks):
            T[f"roi_k{k}"] = roi[:, c]
            T[f"mu_k{k}"] = mu[:, c]
        self.table = T
        X = T[T["traded"]]
        rows = X["i"].to_numpy()
        sig = np.zeros(len(f), dtype=int)
        sig[rows] = X["dir"].to_numpy()
        out["signal"] = sig
        ust = np.full(len(f), np.nan)
        ust[rows] = X["ref"].to_numpy(float)
        out["u_stop"] = ust
        frac = np.zeros(len(f))
        frac[rows] = X["bet"].to_numpy(float)
        out["size_frac"] = frac
        sk = np.zeros(len(f), dtype=int)
        sk[rows] = X["strike_k"].to_numpy()
        out["strike_k"] = sk
        return out
