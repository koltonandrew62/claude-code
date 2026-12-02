"""Research / validation for the orb_breakout strategy (opening-range breakout).

Reproduces every number reported for orb_breakout:

    python scripts/research_orb_breakout.py              # everything
    python scripts/research_orb_breakout.py --train-only # stops after the TRAIN grid

Protocol
--------
TRAIN = 2024-01-04 .. 2025-06-30, TEST = 2025-07-01 .. 2026-12-01 (1h bars).

0. Causality check: signals generated on data cut at random points (with the
   cut day's daily bar and VXN value scrambled) must equal the full-data
   signals up to the cut.
1. Exploration (TRAIN only, logged in the JSON): which filters/exits matter.
   Main finding: QQQ's realized 10:30->15:30 move is ~0.55x what prior-day
   VXN implies, so long 0DTE options are overpriced on most days; the
   exceptions are days with a large opening range. Tight option stops
   (-30%/-40%) get shaken out on hourly bars.
2. Grid of 48 combinations on TRAIN only:
       min_or_z    1.75, 2.0, 2.25
       gap filter  off, not_against 0.10 / 0.25 / 0.50 daily ATR
       stop        other side of the OR, 0.35 daily ATR from entry
       exit        hold to the 15:45 flatten / trail (activate +100%, give back 50%)
   Selection score ("fixed ticket", no ruin): every signal traded with the
   contract a fresh $1,500 account buys (cap fixed at $300, account "none",
   no daily-loss stop); score = mean over IV x1.0 and x0.7 of TRAIN P&L
   *excluding the single best trade* (so no pick rests on one lucky day,
   e.g. the 2025-04-09 tariff-pause rally). Pick = best plateau score (own
   score averaged with the mean of its one-step neighbours).
3. The chosen parameters are then run once on TEST, on the full period and
   on the 5m bars (2026-09-08 .. 2026-12-01), IV x1.0 and x0.7, account
   "cash" (headline) and "none". Also: a variant whose capital cap lets one
   $5.50 contract fit at $1,500 (max_capital_pct 0.37; the owner said the bot
   may pay up to $5.50 for its one contract), and the trades on 2026-12-01.
4. Writes results/orb_breakout.json.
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
from bot.strategies.orb_breakout import DEFAULT_EXITS, DEFAULTS, ORBBreakout, orb_features  # noqa: E402

TRAIN = ("2024-01-04", "2025-06-30")
TEST = ("2025-07-01", "2026-12-01")
FULL = ("2024-01-04", "2026-12-01")
CHECK5 = ("2026-09-08", "2026-12-01")
IVS = (1.0, 0.7)

HOLD = dict(sl_pct=None, trail_activate_pct=None, trail_giveback_pct=None)
TRAIL = dict(sl_pct=None, trail_activate_pct=1.0, trail_giveback_pct=0.5)
EXIT_SETS = {"hold": HOLD, "trail100_50": TRAIL}

GRID = {
    "min_or_z": [1.75, 2.0, 2.25],
    "gap": [None, 0.10, 0.25, 0.50],
    "stop": ["or_opp", "datr"],
    "exit": ["hold", "trail100_50"],
}
# Fixed (from exploration on TRAIN): both triggers, any up/down first-hour close.
FIXED = dict(entry="both", first_loc=0.5, vwap_filter=True, min_daily_bias=0, min_noise=0.0, min_rvol=0.0,
             retest=False, max_entries=1, or_min=60, sides=0)

KEEP = ["avg_yearly_return_pct", "yearly_return_pct", "cagr_pct", "total_return_pct", "max_drawdown_pct", "sharpe",
        "trades", "win_rate_pct", "profit_factor", "avg_win", "avg_loss", "final_equity", "exit_reasons", "tiers_used",
        "avg_trades_per_active_day", "max_trades_in_a_day", "trading_days"]


# ----------------------------------------------------------------- helpers
def combo_to_strategy(c: dict) -> ORBBreakout:
    p = dict(FIXED)
    p["min_or_z"] = c["min_or_z"]
    if c["gap"] is None:
        p["gap_mode"] = "off"
    else:
        p["gap_mode"], p["gap_max_atr"] = "not_against", c["gap"]
    p["stop"] = c["stop"]
    return ORBBreakout(p, dict(EXIT_SETS[c["exit"]]))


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
        "calls": int((t["direction"] > 0).sum()),
        "puts": int((t["direction"] < 0).sum()),
        "avg_entry_px": round(float(t["entry_px"].mean()), 2),
        "mean_return_on_premium": round(float((t["exit_px"] / t["entry_px"] - 1).mean()), 3),
    }


def fixed_score(data, strat) -> dict:
    out = {}
    for iv in IVS:
        r = bt(data, strat, fixed_ticket_cfg(iv), TRAIN)
        out[f"iv{iv}"] = trade_stats(r.trades)
    vals = [out[f"iv{iv}"].get("pnl_ex_best_trade", 0.0) for iv in IVS]
    out["score"] = round(float(np.mean(vals)), 2)
    return out


def tag(c: dict) -> str:
    return f"orz{c['min_or_z']}|gap{c['gap']}|{c['stop']}|{c['exit']}"


# ------------------------------------------------------------- causality
def causality_check(bars, daily, vol, strat, n_cuts=10, seed=0) -> dict:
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
        if day in d2.index:  # scramble anything that would only be known after today's close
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
    base = dict(DEFAULTS, entry="both", min_or_z=2.0, first_loc=0.6, gap_mode="off", gap_max_atr=0.25, stop="or_opp",
                fail_exit=None, vwap_exit=False, retest=False, min_noise=0.0, min_rvol=0.0, min_daily_bias=0, sides=0)
    sl40_trail = dict(DEFAULT_EXITS, sl_pct=0.40, trail_activate_pct=0.50, trail_giveback_pct=0.35)
    rows = []

    def one(name, params, exits, tier=None):
        s = ORBBreakout(params, exits, tier)
        sc = fixed_score(data, s)
        rows.append({"variant": name, **{f"iv{iv}_pnl": sc[f"iv{iv}"].get("pnl_total") for iv in IVS},
                     **{f"iv{iv}_pnl_ex_best": sc[f"iv{iv}"].get("pnl_ex_best_trade") for iv in IVS},
                     "trades": sc["iv1.0"].get("n"), "score": sc["score"]})

    for oz in (0.0, 1.5, 2.0, 2.5):
        one(f"OR-size filter min_or_z={oz} (sl40, trail 50/35)", {**base, "min_or_z": oz}, sl40_trail)
    one("sl40 + trail 50/35", base, sl40_trail)
    one("sl30 + trail 50/35", base, {**sl40_trail, "sl_pct": 0.30})
    one("sl60, no trail", base, {**HOLD, "sl_pct": 0.60})
    one("no option stop, hold to flatten (OR stop only)", base, HOLD)
    one("no option stop, trail 100/50", base, TRAIL)
    one("no option stop, take profit +100%", base, {**HOLD, "tp_pct": 1.0})
    one("hold + VWAP exit", {**base, "vwap_exit": True}, HOLD)
    one("hold + stop at OR mid", {**base, "stop": "or_mid"}, HOLD)
    one("hold + daily trend filter", {**base, "min_daily_bias": 1}, HOLD)
    one("hold + gap must agree", {**base, "gap_mode": "agree"}, HOLD)
    one("hold + gap not against (0.25)", {**base, "gap_mode": "not_against"}, HOLD)
    one("hold + rel. volume >= 1.0", {**base, "min_rvol": 1.0}, HOLD)
    one("hold + noise boundary >= 1.0", {**base, "min_noise": 1.0}, HOLD)
    one("hold + retest entries", {**base, "retest": True}, HOLD)
    one("hold, entry=first only", {**base, "entry": "first"}, HOLD)
    one("hold, entry=breakout only", {**base, "entry": "breakout"}, HOLD)
    one("hold, first_loc 0.5", {**base, "first_loc": 0.5}, HOLD)
    one("hold, calls only", {**base, "sides": 1}, HOLD)
    one("hold, puts only", {**base, "sides": -1}, HOLD)
    b2 = {**base, "first_loc": 0.5, "gap_mode": "not_against"}
    one("gap0.25+first_loc0.5, hold, cheap tier first", b2, HOLD, ("cheap", "low", "mid", "atm"))
    one("gap0.25+first_loc0.5, hold, atm tier first", b2, HOLD)
    return rows


def post_grid_checks(data, chosen: dict) -> list[dict]:
    """TRAIN-only checks run after the grid (not adopted; see the report)."""
    rows = []
    for fe in (None, "open", "or_mid"):
        for ex in ("hold", "trail100_50"):
            s = combo_to_strategy({**chosen, "exit": ex})
            s.params["fail_exit"] = fe
            sc = fixed_score(data, s)
            cash = [bt(data, s, cfg_for(iv, "cash"), TRAIN).metrics for iv in IVS]
            rows.append({"variant": f"chosen filters, fail_exit={fe}, exit={ex}", "score": sc["score"],
                         **{f"iv{iv}_pnl": sc[f"iv{iv}"].get("pnl_total") for iv in IVS},
                         **{f"iv{iv}_pnl_ex_best": sc[f"iv{iv}"].get("pnl_ex_best_trade") for iv in IVS},
                         **{f"train_cash_iv{iv}": {k: m.get(k) for k in ("avg_yearly_return_pct", "max_drawdown_pct")}
                            for iv, m in zip(IVS, cash)}})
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


def day_readings(data, strat, day: str, every_min: int | None = None) -> dict:
    bars, daily, vol, feats = data
    x = orb_features(feats, strat.params)
    sig = strat.generate(feats)
    m = feats.index.normalize() == pd.Timestamp(day, tz=feats.index.tz)
    out = {}
    for ts in feats.index[m]:
        if every_min and ts.minute % every_min and not sig.loc[ts, "signal"]:
            continue
        out[ts.strftime("%H:%M")] = {
            "close": round(float(feats.loc[ts, "close"]), 2),
            "or_h": None if pd.isna(x.loc[ts, "or_h"]) else round(float(x.loc[ts, "or_h"]), 2),
            "or_l": None if pd.isna(x.loc[ts, "or_l"]) else round(float(x.loc[ts, "or_l"]), 2),
            "or_z": None if pd.isna(x.loc[ts, "or_z"]) else round(float(x.loc[ts, "or_z"]), 2),
            "gap_datr": round(float(x.loc[ts, "gap_atr"]), 2),
            "signal": int(sig.loc[ts, "signal"]),
        }
    return out


def monthly_pnl(t: pd.DataFrame) -> dict:
    if len(t) == 0:
        return {}
    s = t.groupby(pd.DatetimeIndex(t["entry_time"]).strftime("%Y-%m"))["pnl"].sum().round(2)
    return s.to_dict()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-only", action="store_true")
    ap.add_argument("--out", default=str(ROOT / "results" / "orb_breakout.json"))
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
        print(f"  {r['variant']:55s} n={r['trades']:4d} iv1.0 {r['iv1.0_pnl']:8.0f} (ex-best {r['iv1.0_pnl_ex_best']:8.0f})"
              f"  iv0.7 {r['iv0.7_pnl']:8.0f} (ex-best {r['iv0.7_pnl_ex_best']:8.0f})")

    # 2) grid on TRAIN
    keys = list(GRID)
    combos = [dict(zip(keys, vals)) for vals in itertools.product(*GRID.values())]
    rows = []
    for c in combos:
        s = combo_to_strategy(c)
        sc = fixed_score(d1, s)
        real = bt(d1, s, cfg_for(1.0, "cash"), TRAIN).metrics
        rows.append({"combo": c, "tag": tag(c), "score": sc["score"], "fixed_ticket": sc,
                     "train_cash_iv10": {k: real.get(k) for k in
                                         ("avg_yearly_return_pct", "max_drawdown_pct", "trades", "final_equity")}})
    by_tag = {r["tag"]: r for r in rows}

    def neighbours(c):
        out = []
        for k in keys:
            vals = GRID[k]
            i = vals.index(c[k])
            if k in ("min_or_z", "gap"):
                js = [j for j in (i - 1, i + 1) if 0 <= j < len(vals)]
            else:
                js = [j for j in range(len(vals)) if j != i]
            for j in js:
                out.append(by_tag[tag({**c, k: vals[j]})]["score"])
        return out

    for r in rows:
        nb = neighbours(r["combo"])
        r["plateau"] = round(0.5 * r["score"] + 0.5 * float(np.mean(nb)), 2)
    rows.sort(key=lambda r: r["plateau"], reverse=True)
    chosen = rows[0]
    print("\nTRAIN grid, top 10 by plateau score (fixed-ticket P&L ex-best, mean of IV 1.0 / 0.7):")
    for r in rows[:10]:
        print(f"  {r['tag']:40s} score={r['score']:8.1f} plateau={r['plateau']:8.1f} "
              f"cash iv1.0 avg-yr={r['train_cash_iv10']['avg_yearly_return_pct']}")
    print("chosen:", chosen["tag"])
    strat = combo_to_strategy(chosen["combo"])
    params_chosen = {"params": strat.params, "exits": strat.exits.__dict__, "tier_order": list(strat.tier_order)}
    cls_default = ORBBreakout()
    same_as_defaults = (cls_default.params == strat.params and cls_default.exits == strat.exits
                        and cls_default.tier_order == strat.tier_order)
    print("chosen == ORBBreakout() class defaults:", same_as_defaults)

    out = {
        "strategy": "orb_breakout",
        "protocol": {"train": TRAIN, "test": TEST, "full": FULL, "check_5m": CHECK5, "grid": GRID, "fixed": FIXED,
                     "grid_size": len(combos),
                     "selection": "fixed-ticket TRAIN P&L excluding best trade, mean of IV x1.0/x0.7, plateau-smoothed",
                     "exploration_runs_on_train": len(explo)},
        "exploration_train": explo,
        "grid_train": [{k: r[k] for k in ("tag", "score", "plateau", "train_cash_iv10")} |
                       {"fixed_iv1.0": r["fixed_ticket"]["iv1.0"], "fixed_iv0.7": r["fixed_ticket"]["iv0.7"]}
                       for r in rows],
        "chosen": params_chosen,
        "chosen_tag": chosen["tag"],
        "chosen_equals_class_defaults": bool(same_as_defaults),
    }
    out["post_grid_checks_train_not_adopted"] = post_grid_checks(d1, chosen["combo"])
    if a.train_only:
        Path(a.out).write_text(json.dumps(out, indent=1, default=str))
        print(f"train-only results written ({time.time() - t0:.0f}s)")
        return

    # 0) causality on the chosen strategy
    out["causality_check"] = {"1h": causality_check(b1, daily, vol, strat), "5m": causality_check(b5, daily, vol, strat)}
    print("causality:", out["causality_check"])

    # 3) evaluation
    ev = {}
    for name, data, period in (("train", d1, TRAIN), ("test", d1, TEST), ("full", d1, FULL), ("check_5m", d5, CHECK5)):
        for acct in ("cash", "none"):
            for iv in IVS:
                r = bt(data, strat, cfg_for(iv, acct), period)
                key = f"{name}_{acct}_iv{str(iv).replace('.', '')}"
                ev[key] = slim(r.metrics) | {"per_trade": trade_stats(r.trades)}
                print(f"{key:24s} avg-yr={r.metrics.get('avg_yearly_return_pct')} cagr={r.metrics.get('cagr_pct')} "
                      f"dd={r.metrics.get('max_drawdown_pct')} n={r.metrics.get('trades')} "
                      f"win={r.metrics.get('win_rate_pct')} pf={r.metrics.get('profit_factor')} "
                      f"final={r.metrics.get('final_equity')}")
    out["results"] = ev
    out["meets_66pct_on_test_cash_iv10"] = bool((ev["test_cash_iv10"]["avg_yearly_return_pct"] or -1e9) >= 66)
    out["meets_66pct_on_test_cash_iv07"] = bool((ev["test_cash_iv07"]["avg_yearly_return_pct"] or -1e9) >= 66)

    # fixed-ticket view of TEST (every signal, no ruin) and monthly P&L in the real cash run
    out["test_fixed_ticket"] = {f"iv{iv}": trade_stats(bt(d1, strat, fixed_ticket_cfg(iv), TEST).trades) for iv in IVS}
    out["full_cash_monthly_pnl"] = {f"iv{iv}": monthly_pnl(bt(d1, strat, cfg_for(iv, "cash"), FULL).trades)
                                    for iv in IVS}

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
    # diagnostic only (not a tuning step): the same rules without the OR-size filter
    unf = ORBBreakout({**strat.params, "min_or_z": 0.0}, dict(strat.exits.__dict__), strat.tier_order)
    for nm, data in (("5m", d5), ("1h", d1)):
        for iv in IVS:
            dec1[f"diagnostic_no_or_size_filter_{nm}_cash_iv{str(iv).replace('.', '')}"] = day_trades(
                data, unf, cfg_for(iv, "cash"), "2026-12-01")
    dec1["readings_1h"] = day_readings(d1, strat, "2026-12-01")
    dec1["readings_5m_every_15min"] = day_readings(d5, strat, "2026-12-01", every_min=15)
    pr = OptionPricer(BotConfig().execution)
    f5 = d5[3]
    ts = pd.Timestamp("2026-12-01 10:30", tz=f5.index.tz)
    if ts in f5.index:
        S, ivp = float(f5.loc[ts, "open"]), float(f5.loc[ts, "vix_prev"])
        dec1["model_663C_at_10_30"] = {"QQQ_open": round(S, 2), "vxn_prev": round(ivp, 4),
                                       "ask_iv1.0": pr.ask(S, 663, 330, ivp, True),
                                       "ask_iv0.7": pr.ask(S, 663, 330, ivp * 0.7, True)}
    out["dec_1_2026"] = dec1
    out["bot_config_used"] = BotConfig().to_dict()
    out["runtime_s"] = round(time.time() - t0, 1)
    Path(a.out).write_text(json.dumps(out, indent=1, default=str))
    print(f"written {a.out} ({out['runtime_s']}s)")


if __name__ == "__main__":
    main()
