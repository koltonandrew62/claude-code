"""cheap_levels: the owner's level trading - breakouts, rejections and
power-hour continuation at support/resistance levels - made systematic, in
cheap 0DTE QQQ calls and puts a $1,500 account can buy, every setup switched
on or off by a walk-forward edge gate.

RULEBOOK (every rule the strategy applies; parameter names in brackets)
=======================================================================
1. Bars. Hourly bars aligned to 09:30 only [BAR_MIN = 60]; any other spacing
   gives no signals. Why: only 1h bars cover 2024-2026; the strength
   threshold is an hourly implied move. Signals come from the 09:30-13:30
   bars, so the engine's fills are the 10:30-14:30 opens.
2. Levels (all known at the signal bar's close): prior-day high, low and
   close (pdh / pdl / pdc; pdc is also the overnight-gap fill level), the
   first hour's high and low (orh / orl; a level from the 10:30 bar on), and
   round numbers, multiples of [round_step = $5]. Why: the levels the owner
   trades.
3. Setup (a) BREAKOUT. The bar started at or beyond a level on one side
   (min(open, previous close) <= L for an up-break; the previous close of
   the 09:30 bar is pdc, so a gap through a level counts) and closed beyond
   it; its open->close move in that direction is >= [z_min = 1.0] implied
   bar s.d. (prior-day VXN x sqrt(60 / 98,280 minutes)); relative volume
   (bar volume / mean volume of the same clock bar over the previous
   [vol_window = 20] sessions, today excluded) >= [vol_min = 1.0], i.e.
   above normal. Up-break -> call, down-break -> put. QQQ stop [u_stop] =
   the farther of the broken level nearest the close and the bar's open
   [stop_mode = "far"]: the breakout has failed once price is back where it
   broke out from. Strength x = move in s.d. - z_min. Families by signal
   bar: brk_am (09:30, 10:30), brk_mid (11:30), brk_pm (12:30, 13:30).
4. Setup (b) REJECTION. The bar opened beyond a level, pierced it and closed
   back on the opening side: support (opened above, low below, closed above)
   -> call; resistance -> put; a bar that rejects both ways is skipped.
   u_stop = the wick's extreme (the bar's low for a call). Strength x = the
   bar's move in s.d. in the trade direction. Families rej_am (09:30-11:30)
   and rej_pm (12:30, 13:30).
5. Setup (c) POWER HOUR. Signal bars 12:30 and 13:30: the day's move from the
   open >= [zday_min = 1.0] implied s.d. over the elapsed time, the close is
   beyond the opening-range extreme and VWAP in that direction, and the bar
   itself closed in that direction -> trade with the day. u_stop = the
   opening-range level (orh for a call). Strength x = day move in s.d. -
   zday_min. Family pwr.
6. Entry. Signal at the bar's close; the engine buys at the next bar's open.
   A bar signals only if its next bar is inside RiskConfig.first_entry_time
   .. last_entry_time and before RiskConfig.flatten_time on a normal
   session (clock only, never the next bar's data). One signal per bar: of
   the candidates that pass rule 10, the one with the highest predicted ROI.
7. Contract (cheap). The engine (backtest.pick_contract with
   prefer_otm_strikes = (0, [otm_max = 2]), prefer_strict) buys the strike
   nearest the money among the first strike at/in the money and up to 2
   strikes out of the money whose ask is inside [[min_premium = 0.10],
   max_premium] and one contract of which fits the bet. max_premium =
   (bet x RiskConfig.starting_equity - fee) / 100 = $1.49 at $1,500: what
   the owner's $1,500 account can buy with rule 11's bet. As equity grows it
   buys more of the same cheap strikes; in a drawdown (smaller bet, the
   loss-streak brake, settled cash, the floor) the engine walks out to a
   cheaper strike or skips. No strike_k is emitted.
8. Exits. Time stop [hold_min = 60]: sold at the open one bar after entry,
   so cash recycles and an afternoon can hold two trades (12:30 and 13:30
   signals). QQQ stop at u_stop inside any bar [use_underlying_levels].
   Everything is sold at RiskConfig.flatten_time (the 15:30 open on hourly
   bars). No profit target, % stop or exit on opposite signals (dev data: a
   +50% target cut the few large winners that pay for the losers).
9. Labels. Each candidate's ROI = the engine's own trade of one contract
   (rules 7-8, ask at the next bar's open, fees
   ExecutionConfig.commission_per_contract + fees_per_contract per side)
   priced at the expensive end of the test range [label_iv_mult = 1.0,
   label_slippage = 0.03], so the gate errs toward caution.
10. Edge gate (walk-forward). Per family a Bayesian regression ROI = w0 + w1
   x on that family's labelled candidates dated BEFORE the trade's day D,
   each weighted 2^(-age / [half_life = 365] days). Prior w = 0 ("break even,
   no strength effect") worth [prior_n = 10] trades; noise variance shrunk
   toward the pooled ROI variance of all families, which needs [min_pool =
   30] labels first (no trades before that). A candidate trades only if
   posterior mean - [gate_z = 0.5] x posterior s.d. of the mean > 0 (about
   a 70% posterior chance that the setup makes money). Why: losing setups
   turn themselves off, and back on if their record recovers.
11. Size. size_frac = [bet = 0.10] of equity per trade; the engine also caps
   it at the owner's ramp (15% at $1,500 -> 25% at $10,000), settled cash
   and the equity floor. Why 10%, below the 15% allowed: an average loser
   gives back ~55% of the premium, so a 10% bet lets the account absorb
   about four losers in a row before the 25% drawdown floor stops it.
12. Engine overrides [risk_overrides]: fraction sizing, risk_fraction =
   max_capital_pct = bet, premium band [min_premium, max_premium]. The
   owner's rules are untouched: floor max($950, 75% of the high), bet ramp,
   daily loss stop, loss-streak brake, cash account / settled cash, 0DTE,
   flat by 15:45.
13. Never: sells or spreads options, holds past the flatten, adds to a
   position, buys deeper than one strike in the money or further than
   otm_max out, trades a setup whose gate is shut, or fits anything with
   data from the trade's own day or later.

Design choices made on the dev period only (2024-01-04 .. 2025-08-29):
z_min, vol_min, zday_min, round_step, prior_n, half_life, min_pool and the
families are a-priori values (dev check: +-0.25 on z_min, prior_n 5-20,
half_life 182-inf change little); hold_min 60 over 120 / flatten (quick
exits, two trades a day); no profit target; bet 0.10 among 0.08-0.15 (no
clear winner; the smallest that keeps the account trading through losing
runs); gate_z 0.5 over 1.0 (same growth on dev within noise, but ~40 instead
of ~31 trades in 20 months, the margin the 50-trade target needs). The
later period was not used for any choice.

What the dev data showed: only late-day breakouts (brk_pm) made money; the
morning and midday breakouts, both rejection families and the power-hour
family lost 6-33% per trade and the gate keeps them shut. The edge is
heavy-tailed: under half the trades win and a handful of +300-700% winners
carry the result.

Result (scripts/eval_cheap.py, results/cheap_levels.json, reported as is;
the later period was looked at once, after the design was frozen): scenario
#10 ends at $3,908.84 from $1,500 with 44 trades (target 50: NOT met), 3
days with two trades, maximum drawdown -23.6%; all of the gain came before
2025-08-29 ($4,468 then; x0.875 after). After 2025-08-29 it made only 3
trades, all losers: late breakouts became rarer (19 in 15 months against 48
in 20) and with QQQ above $600 most of them had no strike within 2 out of
the money under the $1.49 cap, so the engine could not buy them. Fresh
$1,500 accounts: from 2025-01-02 $2,167; from 2025-07-01 $1,213 (5 trades);
from 2026-01-02 $1,361 (2 trades). It does not make money in the later
period.

Known limits: a few trades (top 5 > 100% of the profit) carry the result;
the fixed $1.49 cap does not scale with QQQ's price; labels use the engine's
Black-Scholes prices off prior-day VXN, not real 0DTE quotes.

No look-ahead: features at row i use bars <= i (the volume baseline excludes
today; levels are prior-day or first-hour values); labels use later bars but
only feed days after the label's own day. tests/test_cheap_levels.py
regenerates the signals from truncated data.

Live use: generate() learns from every candidate in the data it is given, so
it needs the full 1h history (2024 on); run with --interval 60 and
--apply-strategy-overrides so size_frac and the premium band are used. It is
not in the strategy registry (bot/strategies/__init__.py) yet; the live
script looks strategies up there.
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
LEVEL_COLS = ("pdh", "pdl", "pdc", "orh", "orl")  # rule 2 (plus round numbers)

DEFAULTS = dict(
    # --- candidates (rules 2-5)
    z_min=1.0,  # breakout bar: move >= z_min implied bar s.d. in the trade direction
    vol_min=1.0,  # breakout bar: relative volume >= this (above normal)
    vol_window=20,  # sessions in the same-clock-bar volume baseline
    round_step=5.0,  # round-number levels: multiples of this many dollars
    zday_min=1.0,  # power hour: the day's move so far >= this many implied s.d.
    stop_mode="far",  # breakout stop: "level", "open" (the bar's open) or "far" (the farther of the two)
    # setup families (one gate each): (name, kind, signal bars in minutes after 09:30)
    families=(
        ("brk_am", "brk", (0, 60)),
        ("brk_mid", "brk", (120,)),
        ("brk_pm", "brk", (180, 240)),
        ("rej_am", "rej", (0, 60, 120)),
        ("rej_pm", "rej", (180, 240)),
        ("pwr", "pwr", (180, 240)),
    ),
    # --- edge gate (rule 10)
    prior_n=10.0,
    min_pool=30,
    half_life=365.0,
    gate_z=0.5,
    # --- size (rule 11)
    bet=0.10,
    # --- contract (rule 7); max_premium None = (bet x starting equity - fee) / 100
    min_premium=0.10,
    max_premium=None,
    otm_max=2,
    # --- exits (rule 8)
    hold_min=60,
    # --- labels (rule 9): the engine trade at the expensive end of the test range
    label_iv_mult=1.0,
    label_slippage=0.03,
)


def _engine():
    from .. import backtest  # lazy: backtest imports strategies

    return backtest


def _hm(t) -> int:
    return t.hour * 60 + t.minute


class CheapLevels(Strategy):
    def __init__(self, params: dict | None = None, config: BotConfig | None = None):
        p = {**DEFAULTS, **(params or {})}
        if p["stop_mode"] not in ("level", "open", "far"):
            raise ValueError(f'stop_mode must be "level", "open" or "far" (got {p["stop_mode"]!r})')
        super().__init__(
            name="cheap_levels",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=int(p["hold_min"]),  # rule 8: time stop
                use_underlying_levels=True,  # rule 8: QQQ stop at u_stop
                exit_on_opposite=False,
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
            prefer_premium=None,
            prefer_otm_strikes=(0, int(p["otm_max"])),  # rule 7
            prefer_strict=True,
        )
        # Engine settings come from the bot's config, never from literals.
        self.config = config or BotConfig()
        rc, ex = self.config.risk, self.config.execution
        self.fee = float(ex.commission_per_contract + ex.fees_per_contract)  # $ per contract per side
        self.inc = float(ex.strike_increment)
        self.flat_min = _hm(rc.flatten_time)
        self.entry_min, self.entry_max = _hm(rc.first_entry_time), _hm(rc.last_entry_time)
        bet = float(p["bet"])
        if p["max_premium"] is None:  # rule 7: one contract + fee = bet x starting equity
            p["max_premium"] = math.floor(bet * float(rc.starting_equity) - self.fee + 1e-9) / 100.0
        self.band = (float(p["min_premium"]), float(p["max_premium"]))
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": bet,
            "max_capital_pct": bet,
            "fraction_min_premium": self.band[0],
            "fraction_max_premium": self.band[1],
        }
        self.table: pd.DataFrame | None = None  # candidates and decisions (for reports)

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60) if len(d) else 60

    def _relvol(self, f: pd.DataFrame) -> np.ndarray:
        """Bar volume / mean volume of the same clock bar over the previous
        vol_window sessions (today excluded; at least 5)."""
        n = int(self.params["vol_window"])
        v = f["volume"].astype(float)
        base = v.groupby(f["min_from_open"]).transform(lambda s: s.shift(1).rolling(n, min_periods=5).mean())
        with np.errstate(divide="ignore", invalid="ignore"):
            r = (v / base).to_numpy(float)
        return np.where(np.isfinite(r), r, np.nan)

    @staticmethod
    def _strike(S: float, k: int, call: bool, inc: float) -> float:
        """The engine's strike k steps out of the money from the first strike
        at/in the money (backtest.pick_contract)."""
        base = math.floor(S / inc) * inc if call else math.ceil(S / inc) * inc
        return base + k * inc if call else base - k * inc

    # ---------------------------------------------------------- candidates
    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        """Rules 2-5: every setup that fired at each bar's close."""
        p = self.params
        n = len(f)
        o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        iv = f["vix_prev"].to_numpy(float)
        mfo = f["min_from_open"].to_numpy()
        dates = np.array(f.index.date)
        same_prev = np.r_[False, dates[1:] == dates[:-1]]
        prev_c = np.where(same_prev, np.r_[np.nan, c[:-1]], f["pdc"].to_numpy(float))
        sd_unit = iv * math.sqrt(interval / YEAR_MIN)  # implied s.d. of one bar (log)
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.log(c / o) / sd_unit
            day_open = f.groupby("date")["open"].transform("first").to_numpy(float)
            zday = np.log(c / day_open) / (iv * math.sqrt(60.0 / YEAR_MIN) * np.sqrt((mfo + interval) / 60.0))
        relv = self._relvol(f)
        vwap = f["vwap"].to_numpy(float)
        lev = {k: f[k].to_numpy(float).copy() for k in LEVEL_COLS}
        for k in ("orh", "orl"):  # the opening range is a level only after its bar
            lev[k] = np.where(mfo >= 60, lev[k], np.nan)
        L = np.column_stack([lev[k] for k in LEVEL_COLS])
        R = float(p["round_step"])
        lo_s, hi_s = np.fmin(o, prev_c), np.fmax(o, prev_c)  # where the bar started from
        with np.errstate(invalid="ignore"):
            # (a) breakouts: nearest broken level to the close (calls: highest, puts: lowest)
            up_L = np.where((c[:, None] > L) & (lo_s[:, None] <= L), L, -np.inf).max(axis=1)
            dn_L = np.where((c[:, None] < L) & (hi_s[:, None] >= L), L, np.inf).min(axis=1)
            r_up, r_dn = np.floor(c / R) * R, np.ceil(c / R) * R
            up_L = np.fmax(up_L, np.where((c > r_up) & (lo_s <= r_up), r_up, -np.inf))
            dn_L = np.fmin(dn_L, np.where((c < r_dn) & (hi_s >= r_dn), r_dn, np.inf))
            # (b) rejections: opened beyond a level, pierced it, closed back
            sup = ((o[:, None] > L) & (l[:, None] < L) & (c[:, None] > L)).any(axis=1)
            res = ((o[:, None] < L) & (h[:, None] > L) & (c[:, None] < L)).any(axis=1)
            r_lo, r_hi = np.ceil(l / R) * R, np.floor(h / R) * R  # round numbers inside the wicks
            sup |= (o > r_lo) & (l < r_lo) & (c > r_lo)
            res |= (o < r_hi) & (h > r_hi) & (c < r_hi)

        fam_of = {}
        for fi, (_name, kind, mins) in enumerate(p["families"]):
            for m in mins:
                fam_of[(kind, int(m))] = fi
        zmin, vmin, zdmin = float(p["z_min"]), float(p["vol_min"]), float(p["zday_min"])
        rows = []
        for i in range(n):
            if not (np.isfinite(iv[i]) and np.isfinite(z[i])):
                continue
            m = int(mfo[i])
            fi = fam_of.get(("brk", m))
            if fi is not None and np.isfinite(relv[i]) and relv[i] >= vmin:
                for d, Lb in ((1, up_L[i]), (-1, dn_L[i])):
                    if np.isfinite(Lb) and d * z[i] >= zmin:
                        if p["stop_mode"] == "level":
                            us = Lb
                        elif p["stop_mode"] == "open":
                            us = o[i]
                        else:
                            us = min(Lb, o[i]) if d > 0 else max(Lb, o[i])
                        rows.append((i, fi, d, d * z[i] - zmin, us, Lb))
            fi = fam_of.get(("rej", m))
            if fi is not None and sup[i] != res[i]:
                d = 1 if sup[i] else -1
                rows.append((i, fi, d, d * z[i], l[i] if d > 0 else h[i], np.nan))
            fi = fam_of.get(("pwr", m))
            if fi is not None and np.isfinite(zday[i]) and abs(zday[i]) >= zdmin:
                d = 1 if zday[i] > 0 else -1
                orx = lev["orh"][i] if d > 0 else lev["orl"][i]
                if np.isfinite(orx) and d * (c[i] - orx) > 0 and d * (c[i] - vwap[i]) > 0 and d * z[i] > 0:
                    rows.append((i, fi, d, abs(zday[i]) - zdmin, orx, orx))
        C = pd.DataFrame(rows, columns=["i", "fam", "dir", "x", "u_stop", "level"])
        idx = C["i"].to_numpy(dtype=int)
        C["date"] = pd.DatetimeIndex(f["date"].to_numpy()[idx])
        return C

    # -------------------------------------------------------------- labels
    def _arrays(self, f: pd.DataFrame, interval: int) -> dict:
        bt = _engine()
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        # 13:00 early-close sessions as the engine reads them (labels only: a
        # label needs the rest of its day, so it never feeds its own day)
        day_close = {d: (bt.EARLY_CLOSE_MIN if m < 15 * 60 else bt.CLOSE_MIN) for d, m in last_bar.items()}
        cmin = np.array([day_close[d] for d in dates])
        last_of_day = np.r_[dates[1:] != dates[:-1], True]
        flat = ((mod + interval) > (cmin - (bt.CLOSE_MIN - self.flat_min))) | last_of_day
        return dict(o=f["open"].to_numpy(float), h=f["high"].to_numpy(float), l=f["low"].to_numpy(float),
                    iv=f["vix_prev"].to_numpy(float), mod=mod, dates=dates, cmin=cmin, flat=flat,
                    interval=interval)

    def _pick_k(self, pr, S: float, m_left: float, iv: float, call: bool):
        """Rule 7 as the engine applies it at $1,500 (pick_contract with
        prefer_otm_strikes, prefer_strict): the strike nearest the money among
        k = 0..otm_max whose ask is inside the premium band. (k, ask) or None."""
        best = None
        for k in range(0, int(self.params["otm_max"]) + 1):
            K = self._strike(S, k, call, self.inc)
            a = pr.ask(S, K, m_left, iv, call)
            if self.band[0] <= a <= self.band[1]:
                key = (abs(K - S), k)
                if best is None or key < best[0]:
                    best = (key, k, a)
        return None if best is None else (best[1], best[2])

    def _simulate(self, A: dict, pr, e: int, d: int, u_s: float):
        """Rule 9: ROI of one contract bought at bar e's open under the engine's
        rules (QQQ stop valued at the bar's midpoint time, time stop and
        flatten at a bar's open). (NaN, -1) if no strike is in the band;
        (NaN, k) if the data end before the trade closes."""
        o, h, l = A["o"], A["h"], A["l"]
        call = d > 0
        iv = A["iv"][e]
        interval, fee = A["interval"], self.fee
        hold = self.exits.max_hold_min

        def m_open(j):
            return float(max(A["cmin"][j] - A["mod"][j], 0))

        def m_mid(j):
            return (m_open(j) + float(max(A["cmin"][j] - A["mod"][j] - interval, 0))) / 2.0

        pick = self._pick_k(pr, o[e], m_open(e), iv, call)
        if pick is None:
            return float("nan"), -1
        k, ask = pick
        K = self._strike(o[e], k, call, self.inc)
        j, pending = e, False
        while True:
            if j >= len(o):
                return float("nan"), k
            if j > e and (pending or A["flat"][j]):
                x = pr.bid(o[j], K, m_open(j), iv, call)
                break
            adv = l[j] if call else h[j]
            if (call and adv <= u_s) or (not call and adv >= u_s):
                s_hit = min(u_s, o[j]) if call else max(u_s, o[j])
                x = max(pr.bid(s_hit, K, m_mid(j), iv, call), 0.0)
                break
            if hold is not None and (A["mod"][j] + interval) - A["mod"][e] >= hold:
                pending = True
            j += 1
        return ((x - ask) * 100.0 - 2 * fee) / (ask * 100.0 + fee), k

    def _labels(self, f: pd.DataFrame, C: pd.DataFrame, interval: int):
        """Rule 9 for every candidate: (ROI, label strike k, entry possible)."""
        p = self.params
        A = self._arrays(f, interval)
        pr = _engine().OptionPricer(ExecutionConfig(iv_multiplier=p["label_iv_mult"], slippage=p["label_slippage"]))
        n = len(A["o"])
        roi = np.full(len(C), np.nan)
        kk = np.full(len(C), -1)
        ok = np.zeros(len(C), bool)
        for r, (i, d, us) in enumerate(zip(C["i"].to_numpy(), C["dir"].to_numpy(), C["u_stop"].to_numpy())):
            e = int(i) + 1
            if not (e < n and A["dates"][e] == A["dates"][i] and not A["flat"][e]
                    and np.isfinite(A["iv"][e]) and self.entry_min <= A["mod"][e] <= self.entry_max):
                continue
            ok[r] = True
            roi[r], kk[r] = self._simulate(A, pr, e, int(d), float(us))
        return roi, kk, ok

    # ---------------------------------------------------------- edge gate
    def _predict(self, C: pd.DataFrame, roi: np.ndarray):
        """Rule 10. Walk-forward Bayesian linear regression per family, ROI =
        w0 + w1 x, fitted on the family's labelled candidates dated before
        each candidate's day, weights 2^(-age / half_life). Prior w = 0 worth
        prior_n trades (slope prior scaled by the pooled variance of x); noise
        variance = the family's weighted residual variance shrunk toward the
        pooled ROI variance (prior_n trades' worth), which needs min_pool
        labels. Returns the posterior mean, the posterior variance of the
        mean and the predictive variance of one trade, per candidate."""
        p = self.params
        n0, hl = float(p["prior_n"]), float(p["half_life"])
        days = np.unique(C["date"].to_numpy())
        day_of = np.searchsorted(days, C["date"].to_numpy())
        t = (days - days[0]) / np.timedelta64(1, "D")  # calendar days
        tj = t[day_of]
        before = tj[None, :] < t[:, None]  # (days, candidates): strictly before day D
        W = np.where(before, 1.0 if math.isinf(hl) else np.exp2(-(t[:, None] - tj[None, :]) / hl), 0.0)
        I = before.astype(float)
        known = np.isfinite(roi)
        kn = known.astype(float)
        r0 = np.where(known, roi, 0.0)
        x = C["x"].to_numpy(float)
        fam = C["fam"].to_numpy()
        onehot = np.eye(len(p["families"]))[fam]
        npool = max(int(p["min_pool"]), 2)
        nn, s1, s2 = I @ kn, I @ r0, I @ (r0 * r0)
        xs1, xs2 = I @ (x * kn), I @ (x * x * kn)
        with np.errstate(divide="ignore", invalid="ignore"):
            V = np.where(nn >= npool, (s2 - s1 * s1 / nn) / (nn - 1), np.nan)  # pooled ROI variance
            Z = np.where(nn >= npool, (xs2 - xs1 * xs1 / nn) / (nn - 1), np.nan)  # pooled variance of x

        def S(q):
            return (W @ (onehot * (kn * q)[:, None]))[day_of, fam]

        s00, s01, s11 = S(np.ones_like(x)), S(x), S(x * x)
        sr0, sr1, srr = S(r0), S(r0 * x), S(r0 * r0)
        v, z2 = V[day_of], Z[day_of]
        p00, p01, p11 = n0 + s00, s01, n0 * z2 + s11  # posterior precision / noise variance
        det = p00 * p11 - p01 * p01
        with np.errstate(divide="ignore", invalid="ignore"):
            i00, i01, i11 = p11 / det, -p01 / det, p00 / det
            w0 = i00 * sr0 + i01 * sr1
            w1 = i01 * sr0 + i11 * sr1
            rss = srr - 2 * (w0 * sr0 + w1 * sr1) + (w0 * w0 * s00 + 2 * w0 * w1 * s01 + w1 * w1 * s11)
            sig2 = (n0 * v + np.maximum(rss, 0.0)) / (n0 + s00)
            mu = w0 + w1 * x
            mv = sig2 * (i00 + 2 * i01 * x + i11 * x * x)
        return mu, mv, sig2 + mv

    # ------------------------------------------------------------ generate
    def _empty(self, f: pd.DataFrame) -> pd.DataFrame:
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["size_frac"] = 0.0
        out["strike_k"] = np.nan  # rule 7: the engine picks the cheap strike
        return out

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = self._empty(f)
        if len(f) < 2:
            return out
        interval = self._interval(f)
        if interval != BAR_MIN:  # rule 1
            log.warning("cheap_levels needs %d-minute bars, got %d: no signals", BAR_MIN, interval)
            return out
        p = self.params
        C = self._candidates(f, interval)
        if C.empty:
            self.table = C
            return out
        roi, kk, ok = self._labels(f, C, interval)
        C["roi"], C["k_label"], C["entry_ok"] = roi, kk, ok
        mu, mv, pv = self._predict(C, roi)
        C["mu"], C["mv"], C["pv"] = mu, mv, pv
        with np.errstate(invalid="ignore"):
            C["lcb"] = mu - float(p["gate_z"]) * np.sqrt(mv)
        # rule 6: the next bar must be an entry bar on a normal session (clock only)
        m_sig = (f.index.hour * 60 + f.index.minute).to_numpy()[C["i"].to_numpy()]
        nxt = m_sig + interval
        C["can_enter"] = (nxt >= self.entry_min) & (nxt <= self.entry_max) & (nxt + interval <= self.flat_min)
        C["pass"] = C["can_enter"] & np.isfinite(C["lcb"]) & (C["lcb"] > 0)
        # rule 6: one signal per bar, the passing candidate with the highest mean
        C["traded"] = False
        P = C[C["pass"]]
        if len(P):
            best = P.sort_values(["i", "mu"], ascending=[True, False], kind="mergesort").drop_duplicates("i")
            C.loc[best.index, "traded"] = True
        self.table = C
        T = C[C["traded"]]
        rows = T["i"].to_numpy()
        sig = np.zeros(len(f), dtype=int)
        sig[rows] = T["dir"].to_numpy()
        out["signal"] = sig
        ust = np.full(len(f), np.nan)
        ust[rows] = T["u_stop"].to_numpy()
        out["u_stop"] = ust
        frac = np.zeros(len(f))
        frac[rows] = float(p["bet"])  # rule 11
        out["size_frac"] = frac
        return out
