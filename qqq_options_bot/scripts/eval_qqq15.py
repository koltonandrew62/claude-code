"""Scorecard for qqq_15min_0dte (the owner's "qqq 15 min strategy 0dte":
15-minute candle pokes through the premarket high / low -> puts / calls).

All rules were fixed in bot/strategies/qqq_15min_0dte.py before any result
was looked at; nothing below is tuned. Every variant x exit is reported.

Variants: V1 literal (every poke), V2 first (first poke per side per day),
V3 pocket (session opened inside the premarket range and the first sweep of
the level is a poke), V4 confirm (V2 + close beyond EMA20 or VWAP).
Exits: levels (stop beyond the poke wick, target = nearer of VWAP / EMA20 on
the profit side, else 2x the stop distance), hold (same stop, held to 15:45),
default (the bot's option exits: +50% / -35% / 120 min).

Price scenarios (Black-Scholes at prior-day VXN x IV multiplier):
    s1     IV 0.70 x VXN, slippage $0.01   (target_gauntlet #1, cheapest)
    s10    IV 0.84 x VXN, slippage $0.02   (#10)
    s20    IV 1.00 x VXN, slippage $0.03   (#20, most expensive)
    iv065  IV 0.65 x VXN, slippage $0.01   (closest to real 0DTE prices found earlier)

Accounts:
    edge      unlimited money: $1M equity, ~$10k per trade, no floor, no
              daily / streak stops, no size impact up to 500 contracts. Gives
              option ROI per trade and P&L per contract.
    owner     $1,450 under the owner's rules (BotConfig defaults): floor
              max($950, 75% of the high), bets 15% -> 25% of equity, daily
              loss stop, loss-streak brake, settled cash only.
    floor950  $1,450 with only the fixed $950 floor (no 75%-of-high floor,
              no daily loss stop, no loss-streak brake); same 15% -> 25% bets.
Contract (all accounts): the nearest strike among at-the-money and 1-2
strikes out of the money whose one contract fits the bet (else no trade).

Parts:
  a) EXACT test on 15-minute candles, 2026-09-11 .. 2026-12-04 (60 sessions),
     PMH/PML from 04:00 and (sensitivity) from 07:00.  -> results/qqq15_15m.json
  b) underlying-only signal quality (no options): QQQ's move in the trade's
     direction 15/30/60 min after the fill and at the 15:45 flatten, and how
     often the target came before the stop, against random entries with the
     same direction and stop/target distances, with day-bootstrap 90% CIs.
  c) 3-YEAR PROXY on hourly candles, 2024-01-09 .. 2026-12-04, dev (entered
     on/before 2025-08-29) vs holdout, owner account from the start and a
     fresh one from 2025-09-02.                    -> results/qqq15_1h_proxy.json
  d) the same rules on 5-minute candles over the 60 days (sensitivity).
                                                     -> results/qqq15_5m.json
Data cleaning: on 13:00 early-close days the *_ext files carry zero-volume
after-hours bars from 13:00 to 16:00 that load_intraday keeps as "regular
session"; they are dropped here (EARLY_CLOSE), so the engine sees a 13:00
close and flattens at 12:45.

Usage:
    python scripts/eval_qqq15.py                 # all parts (a-d), writes results/qqq15_*.json
    python scripts/eval_qqq15.py --parts 15m     # only the exact 15m test (a, b)
    python scripts/eval_qqq15.py --parts 15m,1h,5m --no-json
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import date, time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import brentq

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import OptionPricer, run_backtest  # noqa: E402
from bot.config import BotConfig, ExecutionConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.premarket import add_premarket_levels, load_extended, premarket_levels  # noqa: E402
from bot.strategies.qqq_15min_0dte import EXIT_MODES, VARIANTS, QQQ15Min0DTE  # noqa: E402
from scripts.gauntlet import _Frozen  # noqa: E402
from scripts.target_gauntlet import SPLIT, scenario  # noqa: E402

START_EQUITY = 1450.0
FRESH_START = "2025-09-02"
PROXY_START, PROXY_END = "2024-01-09", "2026-12-04"
SCENARIOS = {"s1": scenario(1), "s10": scenario(10), "s20": scenario(20),
             "iv065": {"k": None, "iv_multiplier": 0.65, "slippage": 0.01}}
VLABEL = {"literal": "V1 literal", "first": "V2 first", "pocket": "V3 pocket", "confirm": "V4 confirm"}
# NYSE 13:00 early closes in the data window (known in advance from the calendar)
EARLY_CLOSE = {date(2024, 7, 3), date(2024, 11, 29), date(2024, 12, 24), date(2025, 7, 3),
               date(2025, 11, 28), date(2025, 12, 24), date(2026, 11, 27), date(2026, 12, 24)}
FLAT_LEAD_MIN = 15  # flat 15 minutes before the close (15:45, or 12:45 on early closes)
SIZING = {"sizing_mode": "fraction", "risk_fraction": 0.25, "max_capital_pct": 0.25,
          "fraction_min_premium": 0.05, "fraction_max_premium": 20.0}

# ------------------------------------------------------------------ data
DATASETS = {  # name -> (regular-session bars file, extended file for PMH/PML)
    "15m": ("15m", "15m"),
    "5m": ("5m_ext", "5m"),
    "1h": ("1h_ext", "1h"),
}
_CACHE: dict = {}


def drop_after_hours(bars: pd.DataFrame) -> pd.DataFrame:
    """Remove bars at or after 13:00 on early-close days (after-hours data)."""
    d = np.array(bars.index.date)
    late = np.array([x in EARLY_CLOSE for x in d]) & (bars.index.time >= time(13, 0))
    return bars[~late]


def load_set(name: str, pm_start: time = time(4, 0)):
    key = (name, pm_start)
    if key not in _CACHE:
        reg, ext = DATASETS[name]
        bars = drop_after_hours(load_intraday("QQQ", reg))
        daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
        f = build_features(bars, daily, vxn, interval_minutes(bars))
        f = add_premarket_levels(f, premarket_levels(load_extended("QQQ", ext), start=pm_start))
        _CACHE[key] = (bars, daily, vxn, f)
    return _CACHE[key]


# ------------------------------------------------------------------ configs
def _cfg(sc: dict, mode: str) -> BotConfig:
    c = BotConfig()
    c.risk.account_type = "cash"
    c.risk.starting_equity = START_EQUITY
    for k, v in SIZING.items():
        setattr(c.risk, k, v)
    c.execution.iv_multiplier = sc["iv_multiplier"]
    c.execution.slippage = sc["slippage"]
    if mode in ("floor950", "edge"):
        c.risk.floor_peak_fraction = None
        c.risk.daily_max_loss_pct = None
        c.risk.daily_loss_room_share = None
        c.risk.loss_streak_halve = None
        c.risk.loss_streak_stop = None
    if mode == "edge":
        c.risk.starting_equity = 1e6
        c.risk.equity_floor = None
        c.risk.bet_ramp_min = None
        c.risk.risk_fraction = c.risk.max_capital_pct = 0.01  # ~$10k a trade; only ROI / per-contract used
        c.execution.impact_free_contracts = c.execution.max_contracts_per_order
    return c


def frozen(strategy: QQQ15Min0DTE, sig: pd.DataFrame) -> _Frozen:
    fr = _Frozen(strategy, sig)
    fr.risk_overrides = {}  # sizing comes from _cfg (same values as the strategy's own)
    return fr


# ------------------------------------------------------------------ summaries
def _r(x, n=2):
    return None if x is None or (isinstance(x, float) and not math.isfinite(x)) else round(float(x), n)


def edge_summary(t: pd.DataFrame, split: bool = False) -> dict:
    if not len(t):
        return {"trades": 0}
    pnl = t["pnl"].to_numpy(float)
    roi = pnl / t["cost"].to_numpy(float)
    pc = pnl / t["contracts"].to_numpy(float)  # P&L per contract, fees included
    n = len(t)
    sd = float(roi.std(ddof=1)) if n > 1 else float("nan")
    top3 = np.sort(pc)[-3:].sum() if n > 3 else float("nan")
    out = {
        "trades": n, "calls": int((t["direction"] > 0).sum()), "puts": int((t["direction"] < 0).sum()),
        "win_rate_pct": _r((pnl > 0).mean() * 100, 1),
        "avg_roi_pct": _r(roi.mean() * 100, 1), "median_roi_pct": _r(np.median(roi) * 100, 1),
        "t_stat": _r(roi.mean() / (sd / math.sqrt(n)), 2) if n > 1 and sd > 0 else None,
        "worst_roi_pct": _r(roi.min() * 100, 1), "best_roi_pct": _r(roi.max() * 100, 1),
        "worst_trade_per_contract": _r(pc.min()), "best_trade_per_contract": _r(pc.max()),
        "pnl_per_contract_total": _r(pc.sum()), "pnl_per_contract_avg": _r(pc.mean()),
        "pnl_per_contract_without_best_3": _r(pc.sum() - top3) if n > 3 else None,
        "avg_entry_premium": _r(t["entry_px"].mean(), 3),
        "exit_reasons": {str(k): int(v) for k, v in t["reason"].value_counts().items()},
        "first_trade": str(pd.Timestamp(t["entry_time"].iloc[0]).date()),
        "last_trade": str(pd.Timestamp(t["entry_time"].iloc[-1]).date()),
    }
    if split:
        et = pd.DatetimeIndex(t["entry_time"])
        dev = et.normalize() <= pd.Timestamp(SPLIT, tz=et.tz)
        for lab, m in (("dev", dev), ("holdout", ~dev)):
            r_, p_ = roi[m], pc[m]
            k = int(m.sum())
            s_ = float(r_.std(ddof=1)) if k > 1 else float("nan")
            out[lab] = {"trades": k, "win_rate_pct": _r((r_ > 0).mean() * 100, 1) if k else None,
                        "avg_roi_pct": _r(r_.mean() * 100, 1) if k else None,
                        "median_roi_pct": _r(np.median(r_) * 100, 1) if k else None,
                        "t_stat": _r(r_.mean() / (s_ / math.sqrt(k)), 2) if k > 1 and s_ > 0 else None,
                        "pnl_per_contract_total": _r(p_.sum()) if k else 0.0}
    return out


def account_summary(r) -> dict:
    eq, t, m = r.equity, r.trades, r.metrics
    n = int(m.get("trades", 0))
    out = {"end": _r(m.get("final_equity", START_EQUITY)),
           "high": _r(max(float(eq.max()), START_EQUITY)) if len(eq) else START_EQUITY,
           "max_dd_daily_pct": m.get("max_drawdown_pct"), "max_dd_trades_pct": m.get("max_drawdown_trades_pct"),
           "trades": n, "win_rate_pct": m.get("win_rate_pct"),
           "last_trade": str(pd.Timestamp(t["entry_time"].iloc[-1]).date()) if n else None}
    if n:
        out["avg_cost"] = _r(t["cost"].mean())
        out["avg_contracts"] = _r(t["contracts"].mean(), 2)
    return out


# ------------------------------------------------------------------ backtests
def run_grid(name: str, pm_start: time, start=None, end=None, fresh: str | None = None,
             split: bool = False, keep_trades: bool = False) -> dict:
    bars, daily, vxn, f = load_set(name, pm_start)
    out: dict = {}
    for v in VARIANTS:
        out[v] = {}
        for ex in EXIT_MODES:
            strat = QQQ15Min0DTE({"variant": v, "exit_mode": ex})
            sig = strat.generate(f)
            fr = frozen(strat, sig)
            win = np.ones(len(f), bool)
            if start:
                win &= f.index >= pd.Timestamp(start, tz=f.index.tz)
            cell = {"signals": int((sig["signal"].to_numpy()[win] != 0).sum())}
            for sk, sc in SCENARIOS.items():
                e = run_backtest(bars, daily, vxn, fr, _cfg(sc, "edge"), start, end, features=f)
                o = run_backtest(bars, daily, vxn, fr, _cfg(sc, "owner"), start, end, features=f)
                a = run_backtest(bars, daily, vxn, fr, _cfg(sc, "floor950"), start, end, features=f)
                c = {"edge": edge_summary(e.trades, split), "owner": account_summary(o),
                     "floor950": account_summary(a)}
                if fresh:
                    c["owner_fresh"] = account_summary(
                        run_backtest(bars, daily, vxn, fr, _cfg(sc, "owner"), fresh, end, features=f))
                if keep_trades and sk == "iv065" and len(e.trades):
                    t = e.trades
                    c["edge_trades"] = [
                        {"entry": str(r.entry_time), "exit": str(r.exit_time), "dir": "call" if r.direction > 0 else "put",
                         "strike": r.strike, "entry_px": r.entry_px, "exit_px": r.exit_px,
                         "roi_pct": _r(r.pnl / r.cost * 100, 1), "reason": r.reason,
                         "S_entry": _r(r.S_entry), "S_exit": _r(r.S_exit)} for r in t.itertuples()]
                cell[sk] = c
            out[v][ex] = cell
    return out


# ------------------------------------------------------------------ signal quality (underlying only)
def _entries(f: pd.DataFrame, sig: pd.DataFrame, bar_min: int) -> pd.DataFrame:
    """One row per signal: entry bar (the next bar), price, direction, stop/target distances."""
    idx = f.index
    day = np.array(idx.date)
    mod = (idx.hour * 60 + idx.minute).to_numpy()
    s = sig["signal"].to_numpy()
    rows = []
    for i in np.flatnonzero(s):
        j = i + 1
        if j >= len(f) or day[j] != day[i]:
            continue
        p0 = float(f["open"].iloc[j])
        d = int(s[i])
        stop, tgt = float(sig["u_stop"].iloc[i]), float(sig["u_target"].iloc[i])
        rows.append({"i": int(i), "j": j, "day": day[j], "mod": int(mod[j]), "dir": d, "p0": p0,
                     "d_stop": d * (p0 - stop), "d_tgt": d * (tgt - p0), "iv": float(f["vix_prev"].iloc[j])})
    return pd.DataFrame(rows)


class _Paths:
    """Per-day arrays for fast path lookups."""

    def __init__(self, f: pd.DataFrame, bar_min: int):
        self.bar_min = bar_min
        idx = f.index
        self.day = np.array(idx.date)
        self.mod = (idx.hour * 60 + idx.minute).to_numpy()
        self.o, self.h, self.l, self.c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        last = pd.Series(self.mod, index=self.day).groupby(level=0).max()
        self.close_min = {d: (13 * 60 if m < 15 * 60 else 16 * 60) for d, m in last.items()}
        # index of each day's flatten bar (first bar running past close - 15 min, else the last bar)
        self.flat_idx = {}
        for d in np.unique(self.day):
            ii = np.flatnonzero(self.day == d)
            cm = self.close_min[d] - FLAT_LEAD_MIN
            k = [x for x in ii if self.mod[x] + bar_min > cm]
            self.flat_idx[d] = k[0] if k else ii[-1]

    def move(self, j: int, d: int, p0: float, h_min: int | None) -> float:
        """Directional move from p0 (entry at bar j's open) after h_min minutes,
        capped at the flatten price; h_min None = at the flatten."""
        fj = self.flat_idx[self.day[j]]
        if fj <= j:
            return 0.0
        if h_min is None:
            return d * (self.o[fj] - p0)
        k = j + h_min // self.bar_min - 1  # bar whose close is h_min after the entry
        if k >= fj:
            return d * (self.o[fj] - p0)
        return d * (self.c[k] - p0)

    def target_first(self, j: int, d: int, p0: float, d_stop: float, d_tgt: float) -> str:
        """'target', 'stop' (also when both in one bar) or 'neither' by the flatten."""
        stop, tgt = p0 - d * d_stop, p0 + d * d_tgt
        for k in range(j, self.flat_idx[self.day[j]]):
            adv = self.h[k] if d < 0 else self.l[k]
            fav = self.l[k] if d < 0 else self.h[k]
            hit_s = adv >= stop if d < 0 else adv <= stop
            hit_t = fav <= tgt if d < 0 else fav >= tgt
            if hit_s:
                return "stop"
            if hit_t:
                return "target"
        return "neither"


def _stats_block(ent: pd.DataFrame, P: _Paths, horizons) -> dict:
    out = {}
    for h in horizons:
        key = f"move_{h}m" if h else "move_flatten"
        out[key] = np.array([P.move(r.j, r.dir, r.p0, h) for r in ent.itertuples()])
    out["tf"] = np.array([P.target_first(r.j, r.dir, r.p0, r.d_stop, r.d_tgt) for r in ent.itertuples()])
    return out


def _breakeven_move(ent: pd.DataFrame, P: _Paths, hold_min: int = 60) -> np.ndarray:
    """QQQ move (in the trade's direction) an at-the-money 0DTE option bought
    at the entry ask needs to be sold at the bid for zero P&L after hold_min
    minutes (or at the flatten if sooner), fees included. IV 0.65 x VXN,
    slippage $0.01."""
    exe = ExecutionConfig(iv_multiplier=0.65, slippage=0.01)
    pr = OptionPricer(exe)
    fee2 = 2 * (exe.commission_per_contract + exe.fees_per_contract) / 100.0
    out = []
    for r in ent.itertuples():
        call = r.dir > 0
        K = math.floor(r.p0) if call else math.ceil(r.p0)
        cm = P.close_min[r.day]
        m0 = max(cm - r.mod, 0)
        fl = P.mod[P.flat_idx[r.day]]
        m1 = max(cm - min(r.mod + hold_min, fl), 0)
        a = pr.ask(r.p0, K, m0, r.iv, call)
        need = a + fee2

        def g(x):
            return pr.bid(r.p0 + r.dir * x, K, m1, r.iv, call) - need
        try:
            out.append(0.0 if g(0.0) >= 0 else brentq(g, 0.0, 0.2 * r.p0))
        except ValueError:
            out.append(float("nan"))
    return np.array(out)


def signal_quality(f: pd.DataFrame, sig: pd.DataFrame, bar_min: int, n_null: int = 2000,
                   n_boot: int = 5000, seed: int = 0, split: bool = False) -> dict:
    rng = np.random.default_rng(seed)
    P = _Paths(f, bar_min)
    ent = _entries(f, sig, bar_min)
    if len(ent):  # the engine never enters on the flatten bar (e.g. a 12:45 fill on an early close)
        ent = ent[[P.flat_idx[r.day] > r.j for r in ent.itertuples()]].reset_index(drop=True)
    horizons = [h for h in (15, 30, 60) if h % bar_min == 0 and h >= bar_min] + [None]
    if not len(ent):
        return {"n": 0}

    def summarize(e: pd.DataFrame) -> dict:
        if not len(e):
            return {"n": 0}
        st = _stats_block(e, P, horizons)
        days = e["day"].to_numpy()
        ud = np.unique(days)
        groups = [np.flatnonzero(days == d) for d in ud]
        res = {"n": int(len(e)), "days": int(len(ud)), "calls": int((e["dir"] > 0).sum()),
               "puts": int((e["dir"] < 0).sum())}
        # null: random eligible entry bars, same direction and stop/target distances
        elig = np.flatnonzero([(P.mod[k] >= 9 * 60 + 45) and (P.mod[k] <= 15 * 60 + 15)
                               and P.flat_idx[P.day[k]] > k for k in range(len(P.day))])
        null_draw = rng.choice(elig, size=(n_null, len(e)))
        for key in [k for k in st if k.startswith("move")]:
            x = st[key]
            boot = np.array([x[np.concatenate([groups[g] for g in rng.integers(0, len(groups), len(groups))])].mean()
                             for _ in range(n_boot)])
            hz = None if key == "move_flatten" else int(key[5:-1])
            null = np.empty(n_null)
            for b in range(n_null):
                ks = null_draw[b]
                null[b] = np.mean([P.move(k, d, P.o[k], hz) for k, d in zip(ks, e["dir"].to_numpy())])
            res[key] = {"mean_usd": _r(x.mean(), 3), "median_usd": _r(np.median(x), 3),
                        "mean_bps": _r((x / e["p0"].to_numpy()).mean() * 1e4, 1),
                        "hit_rate_pct": _r((x > 0).mean() * 100, 1),
                        "boot90_mean_usd": [_r(np.percentile(boot, 5), 3), _r(np.percentile(boot, 95), 3)],
                        "random_mean_usd": _r(null.mean(), 3),
                        "random_90_usd": [_r(np.percentile(null, 5), 3), _r(np.percentile(null, 95), 3)],
                        "p_random_ge_actual": _r((null >= x.mean()).mean(), 3)}
        tf = st["tf"]
        tgt_rate = (tf == "target").mean()
        boot = np.array([(tf[np.concatenate([groups[g] for g in rng.integers(0, len(groups), len(groups))])]
                          == "target").mean() for _ in range(n_boot)])
        null = np.empty(n_null)
        dd = e[["dir", "d_stop", "d_tgt"]].to_numpy()
        for b in range(min(n_null, 500)):
            ks = null_draw[b]
            null[b] = np.mean([P.target_first(k, int(d), P.o[k], ds, dt) == "target"
                               for k, (d, ds, dt) in zip(ks, dd)])
        null = null[:min(n_null, 500)]
        res["target_before_stop"] = {
            "target_pct": _r(tgt_rate * 100, 1), "stop_pct": _r((tf == "stop").mean() * 100, 1),
            "neither_pct": _r((tf == "neither").mean() * 100, 1),
            "boot90_target_pct": [_r(np.percentile(boot, 5) * 100, 1), _r(np.percentile(boot, 95) * 100, 1)],
            "random_target_pct": _r(null.mean() * 100, 1),
            "random_90_target_pct": [_r(np.percentile(null, 5) * 100, 1), _r(np.percentile(null, 95) * 100, 1)],
            "p_random_ge_actual": _r((null >= tgt_rate).mean(), 3),
            "median_stop_dist_usd": _r(np.median(e["d_stop"]), 3),
            "median_target_dist_usd": _r(np.median(e["d_tgt"]), 3)}
        be = _breakeven_move(e, P)
        res["atm_option_breakeven_move_60m_usd"] = {"median": _r(np.nanmedian(be), 3), "mean": _r(np.nanmean(be), 3)}
        return res

    out = summarize(ent)
    if split:
        dev = np.array([pd.Timestamp(d) <= pd.Timestamp(SPLIT) for d in ent["day"]])
        out["dev"] = summarize(ent[dev].reset_index(drop=True))
        out["holdout"] = summarize(ent[~dev].reset_index(drop=True))
    return out


def run_quality(name: str, pm_start: time = time(4, 0), split: bool = False, start=None, **kw) -> dict:
    _, _, _, f = load_set(name, pm_start)
    if start:
        f = f[f.index >= pd.Timestamp(start, tz=f.index.tz)]
    bm = interval_minutes(f)
    out = {}
    for v in VARIANTS:
        sig = QQQ15Min0DTE({"variant": v, "exit_mode": "levels"}).generate(f)
        out[v] = signal_quality(f, sig, bm, split=split, **kw)
    return out


# ------------------------------------------------------------------ printing
def print_grid(title: str, g: dict, fresh: bool = False) -> None:
    print(f"\n=== {title} ===")
    hdr = (f"{'variant':<11}{'exit':<8}{'sc':<6}{'n':>4}{'win%':>6}{'avgROI%':>8}{'medROI%':>8}"
           f"{'$/ct':>9}{'$/ct-top3':>10}{'worst%':>7}{'best%':>7} | owner end   high   dd%  n | $950 end   n")
    if fresh:
        hdr += " | fresh end  n"
    print(hdr)
    for v, ex_d in g.items():
        for ex, cell in ex_d.items():
            for sk in SCENARIOS:
                c = cell[sk]
                e, o, a = c["edge"], c["owner"], c["floor950"]
                if not e.get("trades"):
                    line = f"{VLABEL[v]:<11}{ex:<8}{sk:<6}{0:>4}  (no trades)"
                else:
                    line = (f"{VLABEL[v]:<11}{ex:<8}{sk:<6}{e['trades']:>4}{e['win_rate_pct']:>6}{e['avg_roi_pct']:>8}"
                            f"{e['median_roi_pct']:>8}{e['pnl_per_contract_total']:>9.0f}"
                            f"{(e['pnl_per_contract_without_best_3'] or 0):>10.0f}{e['worst_roi_pct']:>7.0f}"
                            f"{e['best_roi_pct']:>7.0f}")
                line += (f" | {o['end']:>9,.0f} {o['high']:>6,.0f} {o['max_dd_trades_pct'] or 0:>5} {o['trades']:>2}"
                         f" | {a['end']:>8,.0f} {a['trades']:>3}")
                if fresh:
                    fr = c["owner_fresh"]
                    line += f" | {fr['end']:>9,.0f} {fr['trades']:>2}"
                print(line)


def print_quality(title: str, q: dict) -> None:
    print(f"\n=== {title} ===")
    for v, r in q.items():
        if not r.get("n"):
            print(f"{VLABEL[v]:<11} no signals")
            continue
        parts = []
        for k in ("move_15m", "move_30m", "move_60m", "move_flatten"):
            if k in r:
                m = r[k]
                parts.append(f"{k[5:]}: {m['mean_usd']:+.2f} [{m['boot90_mean_usd'][0]:+.2f},{m['boot90_mean_usd'][1]:+.2f}]"
                             f" rnd {m['random_mean_usd']:+.2f} p={m['p_random_ge_actual']}")
        tb = r["target_before_stop"]
        print(f"{VLABEL[v]:<11} n={r['n']:<4} " + " | ".join(parts))
        print(f"{'':<11} target-first {tb['target_pct']}% [{tb['boot90_target_pct'][0]},{tb['boot90_target_pct'][1]}]"
              f" vs random {tb['random_target_pct']}% (p={tb['p_random_ge_actual']}); stop {tb['stop_pct']}%,"
              f" neither {tb['neither_pct']}%; median stop ${tb['median_stop_dist_usd']}, target"
              f" ${tb['median_target_dist_usd']}; ATM option needs {r['atm_option_breakeven_move_60m_usd']['median']}"
              f" $ in 60m to break even")
        for lab in ("dev", "holdout"):
            if lab in r and r[lab].get("n"):
                s = r[lab]
                m = s.get("move_60m", {})
                print(f"{'':<11} {lab}: n={s['n']} 60m {m.get('mean_usd')} [{m.get('boot90_mean_usd')}] rnd "
                      f"{m.get('random_mean_usd')} p={m.get('p_random_ge_actual')}; target-first "
                      f"{s['target_before_stop']['target_pct']}% vs rnd {s['target_before_stop']['random_target_pct']}%")


META = {
    "strategy": "qqq_15min_0dte (bot/strategies/qqq_15min_0dte.py; rules fixed before results)",
    "variants": {
        "literal": "V1: every poke candle (high > PMH & close < PMH -> put; low < PML & close > PML -> call)",
        "first": "V2: first poke per side per day (counted over all regular-session candles)",
        "pocket": "V3: 09:30 open inside the range on that side and the poke is the first sweep of the level",
        "confirm": "V4: V2 and (put: close < EMA20 or close < VWAP; call: close > EMA20 or close > VWAP)",
    },
    "exits": {
        "levels": "QQQ stop = poke wick +/- $0.05; QQQ target = nearer of VWAP/EMA20 on the profit side, else 2x stop distance",
        "hold": "same stop, no target, held to the 15:45 flatten",
        "default": "option exits +50% / -35% / 120 min (QQQ levels not used)",
    },
    "all_exits": "opposite-side poke closes and reverses; flat at 15:45 (12:45 on early closes)",
    "contract": "0DTE; nearest of at-the-money / 1-2 strikes OTM whose one contract fits the bet, else no trade",
    "scenarios": SCENARIOS,
    "accounts": {
        "edge": "unlimited money ($1M, ~$10k per trade, no floor/daily/streak stops, no size impact): ROI and P&L per contract",
        "owner": "$1,450, BotConfig defaults: floor max($950, 75% of high), bets 15%->25%, daily loss stop, streak brake, settled cash",
        "floor950": "$1,450, fixed $950 floor only (no 75%-of-high floor, no daily stop, no streak brake), bets 15%->25%",
        "owner_fresh": f"owner rules, fresh $1,450 from {FRESH_START} (1h proxy only)",
    },
    "fill": "signal at the poke candle's close, fill at the next bar's open (Black-Scholes, prior-day VXN x IV multiplier)",
    "data_cleaning": "after-hours bars (13:00-16:00) on 13:00 early-close days dropped: " + ", ".join(sorted(map(str, EARLY_CLOSE))),
}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--parts", default="15m,1h,5m")
    ap.add_argument("--no-json", action="store_true")
    ap.add_argument("--quick", action="store_true", help="fewer bootstrap / random draws")
    a = ap.parse_args()
    parts = a.parts.split(",")
    kw = {"n_null": 300, "n_boot": 1000} if a.quick else {}
    res_dir = ROOT / "results"

    if "15m" in parts:
        _, _, _, f = load_set("15m")
        days = sorted(set(f.index.date))
        g4 = run_grid("15m", time(4, 0), keep_trades=True)
        g7 = run_grid("15m", time(7, 0))
        q4 = run_quality("15m", time(4, 0), **kw)
        q7 = run_quality("15m", time(7, 0), **kw)
        print_grid(f"(a) EXACT 15m candles {days[0]} .. {days[-1]} ({len(days)} sessions), PMH/PML from 04:00", g4)
        print_grid("(a') same, PMH/PML from 07:00 (sensitivity)", g7)
        print_quality("(b) 15m signal quality (QQQ $ move in trade direction; [boot 90%]; rnd = random entries)", q4)
        print_quality("(b') 15m signal quality, PMH/PML from 07:00", q7)
        if not a.no_json:
            (res_dir / "qqq15_15m.json").write_text(json.dumps(
                {"meta": {**META, "period": [str(days[0]), str(days[-1])], "sessions": len(days)},
                 "pm0400": g4, "pm0700": g7, "signal_quality_pm0400": q4, "signal_quality_pm0700": q7},
                indent=2, default=str))
    if "1h" in parts:
        g = run_grid("1h", time(4, 0), PROXY_START, PROXY_END, fresh=FRESH_START, split=True)
        q = run_quality("1h", time(4, 0), split=True, start=PROXY_START, **kw)
        print_grid(f"(c) 3-YEAR PROXY, hourly candles {PROXY_START} .. {PROXY_END}, PMH/PML from 04:00"
                   f" (owner from start | fresh from {FRESH_START})", g, fresh=True)
        print_quality("(c) hourly signal quality (60m = the entry candle; dev <= 2025-08-29 / holdout)", q)
        g7 = run_grid("1h", time(7, 0), PROXY_START, PROXY_END, fresh=FRESH_START, split=True)
        print_grid("(c') hourly proxy, PMH/PML from 07:00 (sensitivity)", g7, fresh=True)
        if not a.no_json:
            (res_dir / "qqq15_1h_proxy.json").write_text(json.dumps(
                {"meta": {**META, "period": [PROXY_START, PROXY_END], "split": SPLIT, "fresh_start": FRESH_START,
                          "note": "hourly candles are a PROXY: an hourly poke is not a 15-minute poke"},
                 "pm0400": g, "pm0700": g7, "signal_quality_pm0400": q}, indent=2, default=str))
    if "5m" in parts:
        _, _, _, f = load_set("5m")
        days = sorted(set(f.index.date))
        g = run_grid("5m", time(4, 0))
        q = run_quality("5m", time(4, 0), **kw)
        print_grid(f"(d) 5-minute candles {days[0]} .. {days[-1]} ({len(days)} sessions), PMH/PML from 04:00", g)
        print_quality("(d) 5m signal quality", q)
        if not a.no_json:
            (res_dir / "qqq15_5m.json").write_text(json.dumps(
                {"meta": {**META, "period": [str(days[0]), str(days[-1])], "sessions": len(days),
                          "note": "same rules on 5-minute candles (EMA20 = 20 x 5m)"},
                 "pm0400": g, "signal_quality_pm0400": q}, indent=2, default=str))


if __name__ == "__main__":
    main()
