"""t1_edge: late-day momentum setups, a walk-forward EV / Kelly-growth gate per
setup, deep in-the-money 0DTE options.

Round 1 of the $20M loop (lens: edge and frequency).

Setups (TA layer; row i uses only bars <= i, the engine enters at bar i+1's open)
---------------------------------------------------------------------------------
* LATE impulse: the 12:30 or 13:30 hourly bar moved at least `late_z`
  implied standard deviations (prior-day VXN scaled to one bar); trade in its
  direction (entries 13:30 / 14:30). Market reason: late-day momentum
  (Gao-Han-Li-Zhou 2018; Baltussen-Da-Lammers-Martens 2021): leveraged /
  inverse ETF rebalancing and short-gamma option dealers hedge in the
  direction of the day's move into the close, and trend followers join.
* MID impulse: the 10:30 or 11:30 bar moved at least `mid_z` s.d. (a stronger
  bar is needed earlier: more time for the move to fade). Entries 11:30 / 12:30.
* BIG day: QQQ is at least `big_z` daily implied s.d. away from yesterday's
  close and today's own move from the open agrees by at least `big_day_z`
  s.d. of the elapsed time (signal bars 09:30 .. 12:30, entries 10:30 ..
  13:30). Same market reason: the rebalancing / hedging flow is proportional
  to the day's return, so the biggest days keep going; days 1.5-2 s.d. from
  yesterday's close were about break-even after costs, days >= 2 s.d. were
  clearly positive. This is the only family found that adds positive-EV
  trades before 13:30 (the "frequency" part of this round).

What the research rejected (walk-forward or by year, all three years): fading
impulses; morning impulses below `mid_z`; generic trend-day alignment
(VWAP / EMA / prior close); 2-bar impulse windows; a 20-feature walk-forward
model over every bar and both directions (its "EV > 0" picks realised -5% to
-10% per trade: on 1h bars there is no broad, session-wide edge after 0DTE
costs); a variance-risk-premium filter (VXN vs. realized vol); session
realized range / VXN level as features; the day's move from yesterday's
close as a second regressor for impulses; pooling all setups into one
hierarchical model; exponential forgetting (half-life 6-12 months); tight
QQQ stops (0.5-1.5 bar s.d.: noise stops); option-% / trailing stops; ATM or
OTM strikes (lower per-trade Sharpe in every family).

Trade structure
---------------
3 strikes in the money (least time value per unit of delta: the best
per-trade Sharpe in every family), held to the engine's flatten (15:30 open)
to keep the whole right tail of a trend day, with a QQQ stop where the
thesis is dead: the impulse bar's open (impulses) or today's open (BIG).

Quant layer (walk-forward, refit every day)
-------------------------------------------
Labels: each candidate is replayed as the exact engine trade (ask in at the
next open, bid out, $0.68/contract/side, stop first, the flatten) priced at
the gauntlet's MOST expensive assumption (IV 1.0 x VXN, $0.03 slippage), so a
setup must pay even there. A label needs the rest of its day, so a candidate
on day D is decided with models fit only on candidates dated before D
(expanding window); the day's own labels are added after its decisions.
Model per setup: Bayesian linear regression ROI = w0 + w1 (z - threshold)
(z = the setup's strength), prior w0 ~ N(0, `sd0`^2), w1 ~ N(0, `sd1`^2),
noise variance = residual variance shrunk toward `v0` (worth `n0` trades).
Its predictive mean mu and second moment m2 (mu^2 + parameter + noise
variance) give
    Kelly f* = mu / m2,   growth g = bet * mu - bet^2 * m2 / 2.
A candidate trades only if mu > 0 (strict EV gate) AND bet <= 2 f*, i.e. the
fixed bet is expected to grow log-equity (g > 0), not just to have a positive
mean. With no history a setup has mu = 0 and does not trade: each setup
first earns its way in on paper (the first trades come in April 2024).
Two candidates on the same bar: the higher g wins.

Sizing: the engine sizes every trade with one static fraction, so `bet` is
static (0.35: one deep ITM contract at $1,500; the walk-forward Kelly of the
traded setups is ~0.2-0.5, and 0.5 over-bet even with the gate). The
walk-forward Kelly therefore acts through the gate above.

Honest limits
-------------
* The $20M target is out of reach on this data. Per-trade Sharpe of the best
  setups is ~0.2; with ~80-130 trades in 35 months the Kelly growth ceiling
  is roughly e^3..e^5. Past ~$0.5M the 500-contract cap makes growth
  linear, and $20M would then need ~$0.8 of net QQQ edge per share on each
  of ~600 capped trades (about 0.4 realized hourly s.d. after costs).
* Most of the profit comes from the high-volatility trend days of
  March-April 2025; late impulses lost in 2026 while BIG days gained.
* Results swing a lot with small changes (single-path luck of a few
  trades). Knobs chosen by looking at full-history backtests (2024-01 ..
  2026-11): big_z (2.0 vs 1.5), sd0 / sd1, bet, kelly_mult, the stop-only
  exit plan, label pricing, mu0, big_day_z, the 1-bar impulse window; late_z
  and mid_z are inherited from q1_quant (tuned on 2024-01..2025-08). With
  big_z = 1.5 the 20-scenario result was min $10.9k / median $44.1k / max
  $114k: lower on this test, but better over many start dates at IV 0.84.
* The engine prices with yesterday's VXN all day; on crash days real 0DTE IV
  rises intraday, so momentum puts would cost somewhat more live (deep ITM
  keeps that effect small, but it is not zero).
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import ExecutionConfig
from .base import ExitRules, Strategy

FEE = 0.68  # $ per contract per side (commission + fees)
YEAR_MIN = 390.0 * 252.0

DEFAULTS = dict(
    # --- setups (bar_in_day of the SIGNAL bar on 1h data)
    late_bars=(3, 4),  # 12:30, 13:30 -> entries 13:30, 14:30
    late_z=1.0,
    mid_bars=(1, 2),  # 10:30, 11:30 -> entries 11:30, 12:30
    mid_z=1.5,
    big_bars=(0, 1, 2, 3),  # 09:30 .. 12:30 -> entries 10:30 .. 13:30
    big_z=2.0,  # daily implied s.d. from yesterday's close (1.5-2 s.d. days ~break even)
    big_day_z=1.0,  # today's own move, s.d. of the elapsed time
    strike_k=-3,  # 3 strikes in the money
    # --- labels: the gauntlet's most expensive pricing
    label_iv=1.0,
    label_slip=0.03,
    # --- quant model (per setup)
    mu0=0.0,  # prior mean ROI: a setup must earn its way in
    sd0=0.20,  # prior sd of a setup's mean ROI
    sd1=0.20,  # prior sd of the strength slope (ROI per s.d.)
    v0=0.35,  # prior ROI variance (deep ITM held to the flatten: sd ~0.6)
    n0=10.0,  # weight of v0, in trades
    kelly_mult=2.0,  # trade only if bet <= kelly_mult * f*  (2 <=> growth > 0)
    bet=0.35,
)

SETUPS = ("late", "mid", "big")


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


class _BLR:
    """Running Bayesian linear regression with a shrunk noise variance."""

    def __init__(self, m0, s0, v0, n0):
        self.P0 = np.diag(1.0 / np.asarray(s0, float) ** 2)
        self.m0 = np.asarray(m0, float)
        self.v0, self.n0 = v0, n0
        self.XtX = np.zeros((len(m0), len(m0)))
        self.Xty = np.zeros(len(m0))
        self.yy = 0.0
        self.n = 0

    def add(self, x, y):
        x = np.asarray(x, float)
        self.XtX += np.outer(x, x)
        self.Xty += x * y
        self.yy += y * y
        self.n += 1

    def predict(self, x):
        """Predictive mean and second moment of ROI at features x."""
        x = np.asarray(x, float)
        v = self.v0
        for _ in range(2):  # noise variance at the posterior mean, shrunk toward v0
            S = np.linalg.inv(self.P0 + self.XtX / v)
            m = S @ (self.P0 @ self.m0 + self.Xty / v)
            rss = self.yy - 2 * m @ self.Xty + m @ self.XtX @ m
            v = (max(rss, 0.0) + self.n0 * self.v0) / (self.n + self.n0)
        mu = float(x @ m)
        return mu, mu * mu + float(x @ S @ x) + v


class T1Edge(Strategy):
    def __init__(self):
        p = dict(DEFAULTS)
        super().__init__(
            name="t1_edge",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=True,  # the thesis stop (u_stop)
                exit_on_opposite=False,
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        k = int(p["strike_k"])
        self.prefer_otm_strikes = (k, k)
        self.prefer_premium = None
        self.prefer_strict = True  # deep ITM or no trade
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": float(p["bet"]),
            "max_capital_pct": float(p["bet"]),
            "fraction_min_premium": 0.05,
            "fraction_max_premium": 20.0,
            "daily_max_loss_pct": 0.60,
        }
        self.diag: pd.DataFrame | None = None  # candidates, labels, decisions (for reports)

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60)

    def _strike(self, S: float, d: int) -> float:
        k = int(self.params["strike_k"])
        return float(math.floor(S) + k) if d > 0 else float(math.ceil(S) - k)

    # ---------------------------------------------------------- candidates
    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        """TA setups from causal values only: the bar's own open / close, the
        day's first open, yesterday's close (build_features shifts it) and
        yesterday's VXN."""
        p = self.params
        c, o = f["close"], f["open"]
        vix = f["vix_prev"]
        bar = f["bar_in_day"].to_numpy()
        ok_iv = np.isfinite(vix.to_numpy())
        zimp = np.nan_to_num((np.log(c / o) / (vix * np.sqrt(interval / YEAR_MIN))).to_numpy())
        day_open = f.groupby("date")["open"].transform("first")
        elapsed = f["min_from_open"] + interval
        zday = np.nan_to_num((np.log(c / day_open) / (vix * np.sqrt(elapsed / YEAR_MIN))).to_numpy())
        zpdc = np.nan_to_num((np.log(c / f["pdc"]) / (vix * np.sqrt(390.0 / YEAR_MIN))).to_numpy())
        rows = []
        for setup, bars_, zmin in (("late", p["late_bars"], p["late_z"]), ("mid", p["mid_bars"], p["mid_z"])):
            m = np.isin(bar, bars_) & (np.abs(zimp) >= zmin) & ok_iv
            for i in np.flatnonzero(m):
                rows.append(dict(i=i, setup=setup, dir=int(np.sign(zimp[i])), z=abs(zimp[i]), ref=float(o.iat[i])))
        d_big = np.sign(zpdc)
        m = np.isin(bar, p["big_bars"]) & (np.abs(zpdc) >= p["big_z"]) & (zday * d_big >= p["big_day_z"]) & ok_iv
        for i in np.flatnonzero(m):
            rows.append(dict(i=i, setup="big", dir=int(d_big[i]), z=abs(zpdc[i]), ref=float(day_open.iat[i])))
        C = pd.DataFrame(rows, columns=["i", "setup", "dir", "z", "ref"])
        C["date"] = f["date"].to_numpy()[C["i"].to_numpy().astype(int)]
        return C.sort_values(["i", "setup"]).reset_index(drop=True)

    # ---------------------------------------------------------------- labels
    def _arrays(self, f: pd.DataFrame, interval: int) -> dict:
        bt = _engine()
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        # labels only (a label needs the rest of its day anyway): the session's close
        day_close = {d: (bt.EARLY_CLOSE_MIN if m < 15 * 60 else bt.CLOSE_MIN) for d, m in last_bar.items()}
        cmin = np.array([day_close[d] for d in dates])
        last_of_day = np.r_[dates[1:] != dates[:-1], True]
        flat_lead = bt.CLOSE_MIN - (15 * 60 + 45)
        return dict(o=f["open"].to_numpy(float), h=f["high"].to_numpy(float), l=f["low"].to_numpy(float),
                    iv=f["vix_prev"].to_numpy(float), mod=mod, dates=dates, cmin=cmin,
                    flat=((mod + interval) > (cmin - flat_lead)) | last_of_day, interval=interval)

    def _simulate(self, A: dict, pr, e: int, d: int, u_s: float) -> float:
        """ROI of one contract entered at bar e's open, engine rules
        (intrabar QQQ stop first, else the flatten at a bar's open)."""
        o, h, l = A["o"], A["h"], A["l"]
        call = d > 0
        iv = A["iv"][e]
        K = self._strike(o[e], d)

        def m_open(j):
            return float(max(A["cmin"][j] - A["mod"][j], 0))

        def m_mid(j):
            return (m_open(j) + float(max(A["cmin"][j] - A["mod"][j] - A["interval"], 0))) / 2.0

        ask = pr.ask(o[e], K, m_open(e), iv, call)
        j = e
        while True:
            if j >= len(o):
                return float("nan")  # data end mid-trade: outcome unknown
            if j > e and A["flat"][j]:
                x = pr.bid(o[j], K, m_open(j), iv, call)
                break
            adv = l[j] if call else h[j]
            if np.isfinite(u_s) and ((call and adv <= u_s) or (not call and adv >= u_s)):
                s_hit = min(u_s, o[j]) if call else max(u_s, o[j])
                x = max(pr.bid(s_hit, K, m_mid(j), iv, call), 0.0)
                break
            j += 1
        return ((x - ask) * 100.0 - 2 * FEE) / (ask * 100.0 + FEE)

    def _label(self, C: pd.DataFrame, A: dict) -> pd.DataFrame:
        p = self.params
        pr = _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv"], slippage=p["label_slip"]))
        n = len(A["o"])
        roi = np.full(len(C), np.nan)
        for r, (i, d, ref) in enumerate(zip(C["i"].to_numpy(), C["dir"].to_numpy(), C["ref"].to_numpy())):
            e = int(i) + 1
            if e >= n or A["dates"][e] != A["dates"][i] or A["flat"][e] or not np.isfinite(A["iv"][e]):
                continue  # no entry possible (last bar of a session / end of data)
            roi[r] = self._simulate(A, pr, e, int(d), float(ref))
        C["roi"] = roi
        return C

    # ---------------------------------------------------------------- generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        interval = self._interval(f)
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        C = self._candidates(f, interval)
        self.diag = C
        if C.empty:
            return out
        C = self._label(C, self._arrays(f, interval))
        bet = p["bet"]
        z_ref = {s: p[f"{s}_z"] for s in SETUPS}  # strength measured from the setup's threshold
        models = {s: _BLR([p["mu0"], 0.0], [p["sd0"], p["sd1"]], p["v0"], p["n0"]) for s in SETUPS}
        sig = np.zeros(len(f), dtype=int)
        ust = np.full(len(f), np.nan)
        dec, chosen = {}, set()
        for _day, g in C.groupby("date", sort=True):
            best_at: dict = {}
            for r, row in g.iterrows():  # decisions: models fit on earlier days only
                mu, m2 = models[row["setup"]].predict([1.0, row["z"] - z_ref[row["setup"]]])
                gr = bet * mu - 0.5 * bet * bet * m2
                if mu > 0 and bet <= p["kelly_mult"] * mu / m2:
                    dec[r] = (gr, mu, mu / m2)
                    i = int(row["i"])
                    if i not in best_at or gr > best_at[i][1]:
                        best_at[i] = (r, gr)
            for i, (r, _) in best_at.items():
                chosen.add(r)
                sig[i] = int(C.at[r, "dir"])
                ust[i] = C.at[r, "ref"]
            for _, row in g.iterrows():  # the day is over: its labels may train later days
                if np.isfinite(row["roi"]):
                    models[row["setup"]].add([1.0, row["z"] - z_ref[row["setup"]]], row["roi"])
        D = pd.DataFrame.from_dict(dec, orient="index", columns=["g", "mu", "kelly"])
        C = C.join(D)
        C["traded"] = C.index.isin(list(chosen))
        self.diag = C
        out["signal"] = sig
        out["u_stop"] = ust
        return out
