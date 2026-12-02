"""Research / validation for the intraday_momentum strategy.

Reproduces every number reported for intraday_momentum:

    python scripts/research_intraday_momentum.py              # everything
    python scripts/research_intraday_momentum.py --train-only # stops after the TRAIN grid

Protocol
--------
TRAIN = 2024-01-04 .. 2025-06-30, TEST = 2025-07-01 .. 2026-12-01 (1h bars,
features built on the full data so indicators are warm; start/end passed to
run_backtest).

1. Exploration (TRAIN only, logged in the JSON): which windows, filters,
   exits and tiers matter. Main findings:
     * long 0DTE options priced off prior-day VXN lose on average whatever the
       timing (always-call / always-put / Gao first-hour sign, any window);
       hourly realized volatility after 10:30 is only ~0.5-0.6x what VXN
       implies;
     * the power-hour window (enter 14:30, out at the 15:30 open on hourly
       bars) loses at both IV x1.0 and x0.7: one hour of last-hour theta is
       too expensive for the small late-day drift;
     * the move from TODAY'S OPEN works better than Gao's move from the prior
       close (the overnight gap tends to reverse in the 2nd hour), and the
       first-hour RANGE filter (day already moving vs VXN) matters most;
     * option stops / take-profits on hourly bars mostly cut winners.
2. Grid of 48 combinations on TRAIN only (early 10:30 window, ref = open):
       gap_mode     any, fill (first hour moved against the gap), go (with it)
       min_rng_z    1.25, 1.5, 1.75, 2.0
       early_min_z  0.25, 0.5
       exit         hold to the 15:45 flatten / -50% option stop
   Selection score ("fixed ticket", no ruin): every signal is traded with the
   contract a fresh $1,500 account buys (cap fixed at $300, account "none",
   no daily-loss stop); score = mean over IV x1.0 and x0.7 of TRAIN P&L
   *excluding the single best trade* (2025-04-09, the tariff-pause rally, is
   most of the raw P&L of nearly every variant). Combos with fewer than 30
   TRAIN trades are not eligible. Pick = best plateau score: own score
   averaged with the mean score of its one-step neighbours along the two
   ordered axes (min_rng_z, early_min_z).
3. The chosen parameters are run once on TEST, the full period and the 5m
   bars (2026-09-08 .. 2026-12-01), IV x1.0 and x0.7, account "cash"
   (headline) and "none". Also reported: TEST "fixed ticket" per-trade stats,
   monthly P&L, a variant whose capital cap lets one $5.50 contract fit at
   $1,500 (max_capital_pct 0.37: the owner said the bot may pay up to $5.50
   for its one contract), and what the strategy did on 2026-12-01. A
   diagnostic (computed after the choice, not used for it) shows TEST
   fixed-ticket P&L for the five best TRAIN plateau picks.
4. Writes results/intraday_momentum.json.
"""
from __future__ import annotations

import argparse
import itertools
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from bot.backtest import OptionPricer, run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.intraday_momentum import (  # noqa: E402
    DEFAULT_EXITS, DEFAULT_TIER_ORDER, DEFAULTS, IntradayMomentum, momentum_features)

TRAIN = ("2024-01-04", "2025-06-30")
TEST = ("2025-07-01", "2026-12-01")
FULL = ("2024-01-04", "2026-12-01")
CHECK5 = ("2026-09-08", "2026-12-01")
IVS = (1.0, 0.7)
MIN_TRADES = 30

HOLD = dict(tp_pct=None, sl_pct=None, trail_activate_pct=None, trail_giveback_pct=None)
SL50 = dict(HOLD, sl_pct=0.50)
EXIT_SETS = {"hold": HOLD, "sl50": SL50}

GRID = {
    "gap_mode": ["any", "fill", "go"],
    "min_rng_z": [1.25, 1.5, 1.75, 2.0],
    "early_min_z": [0.25, 0.5],
    "exit": ["hold", "sl50"],
}
ORDERED = ("min_rng_z", "early_min_z")
# Fixed from the TRAIN exploration: 10:30 decision only, move from today's open,
# VWAP side, both directions, no daily-trend / VXN filters, no power-hour window.
FIXED = dict(early_start=60, early_end=60, ref="open", vwap_filter=True, gap_min_z=0.0, daily_filter=False,
             vix_min=0.0, vix_max=9.0, sides=0, late_min_z=None, max_signals_per_day=1, stop="none",
             vwap_exit=False)

KEEP = ["avg_yearly_return_pct", "yearly_return_pct", "cagr_pct", "total_return_pct", "max_drawdown_pct", "sharpe",
        "trades", "win_rate_pct", "profit_factor", "avg_win", "avg_loss", "final_equity", "exit_reasons", "tiers_used",
        "avg_trades_per_active_day", "max_trades_in_a_day", "trading_days"]


# ----------------------------------------------------------------- helpers
def combo_to_strategy(c: dict) -> IntradayMomentum:
    p = dict(FIXED)
    for k in ("gap_mode", "min_rng_z", "early_min_z"):
        p[k] = c[k]
    return IntradayMomentum(p, dict(EXIT_SETS[c["exit"]]))


def cfg_for(iv: float = 1.0, account: str = "cash", max_capital_pct: float | None = None) -> BotConfig:
    cfg = BotConfig()
    cfg.execution.iv_multiplier = iv
    cfg.risk.account_type = account
    if max_capital_pct is not None:
        cfg.risk.max_capital_pct = max_capital_pct
    return cfg


def fixed_ticket_cfg(iv: float) -> BotConfig:
    """Every signal gets the contract a fresh $1,500 account would buy (cap $300), never ruined."""
    cfg = cfg_for(iv, "none")
    cfg.risk.starting_equity = 1e6
    cfg.risk.max_capital_pct = 300.0 / 1e6
    cfg.risk.daily_max_loss_pct = None
    return cfg


def bt(data, strat, cfg, period):
    bars, daily, vol, feats = data
    return run_backtest(bars, daily, vol, strat, cfg, period[0], period[1], features=feats)


def slim(m: dict) -> dict:
    return {k: m.get(k) for k in KEEP}


def trade_stats(t: pd.DataFrame) -> dict:
    if len(t) == 0:
        return {"n": 0}
    p = np.sort(t["pnl"].to_numpy())
    best = t.loc[t["pnl"].idxmax()]
    return {
        "n": int(len(t)),
        "pnl_total": round(float(p.sum()), 2),
        "pnl_ex_best_trade": round(float(p[:-1].sum()), 2),
        "best_trade_pnl": round(float(p[-1]), 2),
        "best_trade_date": str(pd.Timestamp(best["entry_time"]).date()),
        "median_trade_pnl": round(float(np.median(p)), 2),
        "win_rate": round(float((p > 0).mean()), 3),
        "calls": int((t["direction"] > 0).sum()),
        "puts": int((t["direction"] < 0).sum()),
        "avg_entry_px": round(float(t["entry_px"].mean()), 2),
        "mean_return_on_premium": round(float((t["exit_px"] / t["entry_px"] - 1).mean()), 3),
    }


def fixed_score(data, strat, period=TRAIN) -> dict:
    out = {}
    for iv in IVS:
        r = bt(data, strat, fixed_ticket_cfg(iv), period)
        out[f"iv{iv}"] = trade_stats(r.trades)
    vals = [out[f"iv{iv}"].get("pnl_ex_best_trade", 0.0) for iv in IVS]
    out["score"] = round(float(np.mean(vals)), 2)
    out["n"] = out["iv1.0"].get("n", 0)
    return out


def tag(c: dict) -> str:
    return f"gap={c['gap_mode']}|rng{c['min_rng_z']}|z{c['early_min_z']}|{c['exit']}"


def monthly_pnl(t: pd.DataFrame) -> dict:
    if len(t) == 0:
        return {}
    s = t.groupby(pd.DatetimeIndex(t["entry_time"]).strftime("%Y-%m"))["pnl"].sum().round(2)
    return s.to_dict()


# ------------------------------------------------------------- causality
def causality_check(bars, daily, vol, strat, n_cuts=12, seed=0) -> dict:
    """Signals from data cut at bar k (cut day's daily row and VXN scrambled) must match the full run."""
    f = build_features(bars, daily, vol, interval_minutes(bars))
    full = strat.generate(f)
    rng = np.random.default_rng(seed)
    mism = 0
    cuts = sorted(int(x) for x in rng.integers(len(bars) // 4, len(bars), n_cuts))
    for cut in cuts:
        b = bars.iloc[:cut]
        day = pd.Timestamp(b.index[-1].date())
        d2, v2 = daily[daily.index <= day].copy(), vol[vol.index <= day].copy()
        if day in d2.index:  # scramble anything only known after today's close
            d2.loc[day, ["open", "high", "low", "close"]] = d2.loc[day, ["open", "high", "low", "close"]] * 1.37
        if day in v2.index:
            v2.loc[day] = v2.loc[day] * 3.0
        g = strat.generate(build_features(b, d2, v2, interval_minutes(bars)))
        a = full.iloc[:cut]
        same = (a["signal"].fillna(0).to_numpy() == g["signal"].fillna(0).to_numpy()).all()
        same &= np.allclose(a["u_stop"].to_numpy(dtype=float), g["u_stop"].to_numpy(dtype=float), equal_nan=True)
        mism += int(not same)
    return {"cuts": len(cuts), "mismatches": mism, "passed": mism == 0}


# ------------------------------------------------------------ exploration
def exploration(data) -> list[dict]:
    """The TRAIN-only exploration that shaped the grid (fixed-ticket P&L)."""
    rows = []
    base = dict(FIXED, early_min_z=0.3, min_rng_z=1.5, gap_mode="any")

    def one(name, params, exits=HOLD, tier=None):
        s = IntradayMomentum(params, dict(exits), tier)
        sc = fixed_score(data, s)
        rows.append({"variant": name, "trades": sc["n"],
                     **{f"iv{iv}_pnl": sc[f"iv{iv}"].get("pnl_total") for iv in IVS},
                     **{f"iv{iv}_pnl_ex_best": sc[f"iv{iv}"].get("pnl_ex_best_trade") for iv in IVS},
                     **{f"iv{iv}_mean_ret_on_premium": sc[f"iv{iv}"].get("mean_return_on_premium") for iv in IVS},
                     "score": sc["score"]})

    # Gao et al. as published: move from the prior close, no range filter
    one("Gao: move from prior close >=0.5, no range filter, hold", {**base, "ref": "pdc", "early_min_z": 0.5,
                                                                    "min_rng_z": 0.0})
    one("Gao: move from prior close >=0.5, trail 100/50", {**base, "ref": "pdc", "early_min_z": 0.5, "min_rng_z": 0.0},
        dict(HOLD, trail_activate_pct=1.0, trail_giveback_pct=0.5))
    one("move from prior close >=0.5, range >=1.5", {**base, "ref": "pdc", "early_min_z": 0.5})
    one("move from open >=0.3, no range filter", {**base, "min_rng_z": 0.0})
    one("move from open >=0.3, range >=1.5 (base)", base)
    one("base, check 10:30..12:30 (2 signals max)", {**base, "early_end": 180, "max_signals_per_day": 2})
    one("base, no VWAP filter", {**base, "vwap_filter": False})
    one("base, daily trend filter", {**base, "daily_filter": True})
    one("base, calls only", {**base, "sides": 1})
    one("base, puts only", {**base, "sides": -1})
    one("base, VXN <= 22", {**base, "vix_max": 0.22})
    one("base, VXN > 22", {**base, "vix_min": 0.22})
    one("base, gap fill, |gap| >= 0.25", {**base, "gap_mode": "fill", "gap_min_z": 0.25})
    one("base, gap and go, |gap| >= 0.25", {**base, "gap_mode": "go", "gap_min_z": 0.25})
    one("base, -35% option stop", base, dict(HOLD, sl_pct=0.35))
    one("base, +100% take profit", base, dict(HOLD, tp_pct=1.0))
    one("base, trail 50/30", base, dict(HOLD, trail_activate_pct=0.5, trail_giveback_pct=0.3))
    one("base, trail 100/50", base, dict(HOLD, trail_activate_pct=1.0, trail_giveback_pct=0.5))
    one("base, VWAP-cross exit", {**base, "vwap_exit": True})
    one("base, stop at today's open", {**base, "stop": "ref"})
    one("base, cheap tier first (4 x $0.50-0.75)", base, HOLD, ("cheap", "low", "mid", "atm"))
    one("base, mid tier first (2 x $1.01-1.25)", base, HOLD, ("mid", "low", "atm", "cheap"))
    late = dict(FIXED, early_min_z=None, late_min_z=0.5, late_start=300, late_end=300)
    one("power hour only: prior close->14:30 >=0.0, enter 14:30", {**late, "late_min_z": 0.0})
    one("power hour only: prior close->14:30 >=0.5, enter 14:30", late)
    one("power hour only: prior close->14:30 >=1.0, enter 14:30", {**late, "late_min_z": 1.0})
    one("power hour only: prior close->13:30 >=0.5, enter 13:30", {**late, "late_start": 240, "late_end": 240})
    one("base + power hour >=1.0", {**base, "late_min_z": 1.0})
    return rows


# ------------------------------------------------------------- reporting
def day_trades(data, strat, cfg, day: str) -> list[dict]:
    r = bt(data, strat, cfg, (day, day))
    if len(r.trades) == 0:
        return []
    cols = ["entry_time", "exit_time", "direction", "strike", "contracts", "tier", "entry_px", "exit_px", "pnl",
            "reason", "S_entry", "S_exit"]
    t = r.trades[cols].copy()
    t["entry_time"] = t["entry_time"].astype(str)
    t["exit_time"] = t["exit_time"].astype(str)
    return json.loads(t.round(2).to_json(orient="records"))


def day_readings(data, strat, day: str) -> dict:
    bars, daily, vol, feats = data
    x = momentum_features(feats)
    sig = strat.generate(feats)
    m = feats.index.normalize() == pd.Timestamp(day, tz=feats.index.tz)
    out = {}
    for ts in feats.index[m]:
        if not (55 <= x.loc[ts, "elapsed"] <= 65 or x.loc[ts, "elapsed"] % 60 == 0 or sig.loc[ts, "signal"]):
            continue
        close_ts = ts + pd.Timedelta(minutes=interval_minutes(bars))
        out["bar closing " + close_ts.strftime("%H:%M")] = {
            "bar_start": ts.strftime("%H:%M"),
            "close": round(float(feats.loc[ts, "close"]), 2),
            "vwap": round(float(feats.loc[ts, "vwap"]), 2),
            "gap_z": round(float(x.loc[ts, "gap_z"]), 2),
            "z_open": round(float(x.loc[ts, "z_open"]), 2),
            "rng_z": round(float(x.loc[ts, "rng_z"]), 2),
            "signal": int(sig.loc[ts, "signal"]),
        }
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-only", action="store_true")
    ap.add_argument("--out", default=str(ROOT / "results" / "intraday_momentum.json"))
    a = ap.parse_args()
    t0 = time.time()

    daily, vol = load_daily("QQQ"), load_vol_index("VXN")
    b1, b5 = load_intraday("QQQ", "1h"), load_intraday("QQQ", "5m")
    d1 = (b1, daily, vol, build_features(b1, daily, vol, interval_minutes(b1)))
    d5 = (b5, daily, vol, build_features(b5, daily, vol, interval_minutes(b5)))

    # 1) exploration on TRAIN
    explo = exploration(d1)
    print("exploration (TRAIN, fixed ticket):")
    for r in explo:
        print(f"  {r['variant']:62s} n={r['trades']:4d} iv1.0 {r['iv1.0_pnl']:8.0f} (ex-best {r['iv1.0_pnl_ex_best']:8.0f})"
              f"  iv0.7 {r['iv0.7_pnl']:8.0f} (ex-best {r['iv0.7_pnl_ex_best']:8.0f})")

    # 2) grid on TRAIN
    keys = list(GRID)
    combos = [dict(zip(keys, vals)) for vals in itertools.product(*GRID.values())]
    rows = []
    for c in combos:
        s = combo_to_strategy(c)
        sc = fixed_score(d1, s)
        real = {iv: bt(d1, s, cfg_for(iv, "cash"), TRAIN).metrics for iv in IVS}
        rows.append({"combo": c, "tag": tag(c), "score": sc["score"], "n": sc["n"], "fixed_ticket": sc,
                     **{f"train_cash_iv{iv}": {k: real[iv].get(k) for k in
                                               ("avg_yearly_return_pct", "max_drawdown_pct", "trades", "final_equity")}
                        for iv in IVS}})
    by_tag = {r["tag"]: r for r in rows}

    def neighbours(c):
        out = []
        for k in ORDERED:
            vals = GRID[k]
            i = vals.index(c[k])
            for j in (i - 1, i + 1):
                if 0 <= j < len(vals):
                    out.append(by_tag[tag({**c, k: vals[j]})]["score"])
        return out

    for r in rows:
        r["plateau"] = round(0.5 * r["score"] + 0.5 * float(np.mean(neighbours(r["combo"]))), 2)
        r["eligible"] = r["n"] >= MIN_TRADES
    rows.sort(key=lambda r: (r["eligible"], r["plateau"]), reverse=True)
    chosen = rows[0]
    print("\nTRAIN grid, top 12 by plateau score (fixed-ticket P&L ex-best, mean of IV 1.0 / 0.7):")
    for r in rows[:12]:
        print(f"  {r['tag']:36s} n={r['n']:4d} score={r['score']:8.1f} plateau={r['plateau']:8.1f} "
              f"cash avg-yr iv1.0={r['train_cash_iv1.0']['avg_yearly_return_pct']} "
              f"iv0.7={r['train_cash_iv0.7']['avg_yearly_return_pct']}")
    print("chosen:", chosen["tag"])
    strat = combo_to_strategy(chosen["combo"])
    params_chosen = {"params": strat.params, "exits": strat.exits.__dict__, "tier_order": list(strat.tier_order)}
    cls_default = IntradayMomentum()
    same_as_defaults = (cls_default.params == strat.params and cls_default.exits == strat.exits
                        and cls_default.tier_order == strat.tier_order)
    print("chosen == IntradayMomentum() class defaults:", same_as_defaults)

    out = {
        "strategy": "intraday_momentum",
        "protocol": {"train": TRAIN, "test": TEST, "full": FULL, "check_5m": CHECK5, "grid": GRID, "fixed": FIXED,
                     "grid_size": len(combos), "min_train_trades": MIN_TRADES,
                     "selection": "fixed-ticket TRAIN P&L excluding best trade, mean of IV x1.0/x0.7, "
                                  "plateau-smoothed over min_rng_z / early_min_z neighbours",
                     "exploration_runs_on_train": len(explo)},
        "exploration_train": explo,
        "grid_train": [{k: r[k] for k in ("tag", "n", "score", "plateau", "eligible", "train_cash_iv1.0",
                                          "train_cash_iv0.7")} |
                       {"fixed_iv1.0": r["fixed_ticket"]["iv1.0"], "fixed_iv0.7": r["fixed_ticket"]["iv0.7"]}
                       for r in rows],
        "chosen": params_chosen,
        "chosen_tag": chosen["tag"],
        "chosen_equals_class_defaults": bool(same_as_defaults),
    }
    if a.train_only:
        Path(a.out).write_text(json.dumps(out, indent=1, default=str))
        print(f"train-only results written ({time.time() - t0:.0f}s)")
        return

    # 0) causality on the chosen strategy
    out["causality_check"] = {"1h": causality_check(b1, daily, vol, strat), "5m": causality_check(b5, daily, vol, strat)}
    print("causality:", out["causality_check"])

    # 3) evaluation (TEST is run once, with the chosen parameters)
    ev = {}
    for name, data, period in (("train", d1, TRAIN), ("test", d1, TEST), ("full", d1, FULL),
                                ("check_5m", d5, CHECK5), ("same_window_1h", d1, CHECK5)):
        for acct in ("cash", "none"):
            for iv in IVS:
                r = bt(data, strat, cfg_for(iv, acct), period)
                key = f"{name}_{acct}_iv{str(iv).replace('.', '')}"
                ev[key] = slim(r.metrics) | {"per_trade": trade_stats(r.trades)}
                print(f"{key:28s} avg-yr={r.metrics.get('avg_yearly_return_pct')} cagr={r.metrics.get('cagr_pct')} "
                      f"dd={r.metrics.get('max_drawdown_pct')} n={r.metrics.get('trades')} "
                      f"win={r.metrics.get('win_rate_pct')} pf={r.metrics.get('profit_factor')} "
                      f"final={r.metrics.get('final_equity')} yearly={r.metrics.get('yearly_return_pct')}")
    out["results"] = ev
    out["meets_66pct_on_test_cash_iv10"] = bool((ev["test_cash_iv10"]["avg_yearly_return_pct"] or -1e9) >= 66)
    out["meets_66pct_on_test_cash_iv07"] = bool((ev["test_cash_iv07"]["avg_yearly_return_pct"] or -1e9) >= 66)

    # fixed-ticket view of TEST (every signal, no ruin) and monthly P&L in the real cash run
    out["test_fixed_ticket"] = {f"iv{iv}": trade_stats(bt(d1, strat, fixed_ticket_cfg(iv), TEST).trades) for iv in IVS}
    out["full_cash_monthly_pnl"] = {f"iv{iv}": monthly_pnl(bt(d1, strat, cfg_for(iv, "cash"), FULL).trades)
                                    for iv in IVS}
    # Diagnostic only, computed after the choice was fixed and NOT used for it:
    # how much does TEST depend on which of the top TRAIN plateau picks was taken?
    out["diagnostic_test_fixed_ticket_top5_train_picks"] = [
        {"tag": r["tag"], "train_plateau": r["plateau"],
         **{f"test_iv{iv}": trade_stats(bt(d1, combo_to_strategy(r["combo"]), fixed_ticket_cfg(iv), TEST).trades)
            for iv in IVS}}
        for r in rows[:5]]

    # owner: one contract may cost up to $5.50 -> cap that fits one $5.50 contract at $1,500
    var = {}
    for name, data, period in (("train", d1, TRAIN), ("test", d1, TEST), ("full", d1, FULL), ("check_5m", d5, CHECK5)):
        for iv in IVS:
            r = bt(data, strat, cfg_for(iv, "cash", max_capital_pct=0.37), period)
            var[f"{name}_cash_iv{str(iv).replace('.', '')}"] = slim(r.metrics) | {"per_trade": trade_stats(r.trades)}
    out["variant_cap_037_one_5_50_contract"] = var

    # 2026-12-01 (owner's 663 call bought at $2.00 near QQQ 660)
    dec1 = {}
    for nm, data in (("5m", d5), ("1h", d1)):
        for iv in IVS:
            dec1[f"{nm}_cash_iv{str(iv).replace('.', '')}"] = day_trades(data, strat, cfg_for(iv, "cash"), "2026-12-01")
            dec1[f"{nm}_cash_cap037_iv{str(iv).replace('.', '')}"] = day_trades(
                data, strat, cfg_for(iv, "cash", 0.37), "2026-12-01")
    dec1["readings_1h"] = day_readings(d1, strat, "2026-12-01")
    dec1["readings_5m"] = day_readings(d5, strat, "2026-12-01")
    pr = OptionPricer(BotConfig().execution)
    f5 = d5[3]
    ts = pd.Timestamp("2026-12-01 10:30", tz=f5.index.tz)
    if ts in f5.index:
        S, ivp = float(f5.loc[ts, "open"]), float(f5.loc[ts, "vix_prev"])
        dec1["model_663C_at_10_30"] = {"QQQ_open": round(S, 2), "vxn_prev": round(ivp, 4),
                                       "ask_iv1.0": pr.ask(S, 663, 330, ivp, True),
                                       "ask_iv0.7": pr.ask(S, 663, 330, ivp * 0.7, True)}
    out["dec_1_2026"] = dec1
    # data sessions shorter than a full day: the engine treats any day whose last bar starts
    # before 15:00 as a 13:00 half day (bot/backtest.py day_close), which is wrong for data gaps
    out["short_sessions_in_data"] = {
        nm: {str(k): int(v) for k, v in data[0].groupby(data[0].index.date).size().items()
             if v < (7 if nm == "1h" else 78)} for nm, data in (("1h", d1), ("5m", d5))}
    out["bot_config_used"] = BotConfig().to_dict()
    out["defaults_in_file"] = {"params": DEFAULTS, "exits": DEFAULT_EXITS, "tier_order": list(DEFAULT_TIER_ORDER)}
    out["runtime_s"] = round(time.time() - t0, 1)
    Path(a.out).write_text(json.dumps(out, indent=1, default=str))
    print(f"results written to {a.out} ({out['runtime_s']}s)")


if __name__ == "__main__":
    main()
