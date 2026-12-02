"""Research / validation for the owner_style strategy (the owner's playbook).

Reproduces every number reported for owner_style:

    python scripts/research_owner_style.py

1. Grid of 64 parameter combinations, scored on TRAIN only
   (2024-01-04 .. 2025-06-30, 1h bars, IV x1.0 and x0.7).
   Real-account score (cash, $1,500): every combination is ruined within
   about 20 trades (equity falls below ~$754, where one $1.50 contract no
   longer fits the 20% cap), so that score only ranks the first ~20
   trades of 2024 and is reported but not used.
   Selection score ("fixed ticket"): the same rules with a constant ~$300
   capital cap that never shrinks (starting_equity 1e6, max_capital_pct
   300/1e6, account "none"), i.e. every signal is traded with the one
   contract the $1,500 account would buy; score = mean over IV x1.0 and
   x0.7 of TRAIN P&L in dollars. The pick is the best plateau score (own
   score averaged with the mean of its one-step neighbours).
   `--train-only` stops after the grid (that is how the pick was made
   before TEST was ever run).
2. The chosen parameters are then run once on TEST
   (2025-07-01 .. 2026-12-01), on the full period, and on the 5m bars
   (2026-09-08 .. 2026-12-01), at IV x1.0 and x0.7, cash and none.
3. Writes results/owner_style.json.
"""
from __future__ import annotations

import itertools
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.owner_style import DEFAULTS, OwnerStyle  # noqa: E402

TRAIN = ("2024-01-04", "2025-06-30")
TEST = ("2025-07-01", "2026-12-01")
FULL = ("2024-01-04", "2026-12-01")
CHECK5 = ("2026-09-08", "2026-12-01")

GRID = {
    "level_set": ["all", "key"],
    "confirm_atr": [0.0, 0.25],
    "direction": ["intraday", "vwap"],
    "stop": ["pct30", "pct50", "level", "none"],
    "trend_exit": ["none", "vwap"],
}
STOPS = {
    "pct30": dict(stop_mode="pct", sl_pct=0.30),
    "pct50": dict(stop_mode="pct", sl_pct=0.50),
    "level": dict(stop_mode="level"),
    "none": dict(stop_mode="none"),  # literal reading: no stop until +$50
}
KEEP = ["avg_yearly_return_pct", "yearly_return_pct", "cagr_pct", "total_return_pct", "max_drawdown_pct", "sharpe",
        "trades", "win_rate_pct", "profit_factor", "avg_win", "avg_loss", "final_equity", "exit_reasons",
        "avg_trades_per_active_day", "trading_days"]


def to_params(combo: dict) -> dict:
    p = {k: v for k, v in combo.items() if k != "stop"}
    p.update(STOPS[combo["stop"]])
    return p


def cfg_for(iv: float, account: str) -> BotConfig:
    cfg = BotConfig()
    cfg.execution.iv_multiplier = iv
    cfg.risk.account_type = account
    return cfg


def run(data, params, period, iv=1.0, account="cash"):
    bars, daily, vol, feats = data
    return run_backtest(bars, daily, vol, OwnerStyle(params), cfg_for(iv, account), period[0], period[1],
                        features=feats)


def run_fixed_ticket(data, params, period, iv=1.0):
    """Every signal traded with the contract a fresh $1,500 account buys (cap ~$300), no ruin."""
    bars, daily, vol, feats = data
    cfg = cfg_for(iv, "none")
    cfg.risk.starting_equity = 1e6
    cfg.risk.max_capital_pct = 300.0 / 1e6
    return run_backtest(bars, daily, vol, OwnerStyle(params), cfg, period[0], period[1], features=feats)


def _maxfill_engine():
    """Diagnostic copy of run_backtest where, if several stops trigger in one bar, the fill is the
    first one touched on the way down (max of the stop fills) instead of the farthest (min).
    Built in memory from the engine's source; the shared bot/backtest.py is not modified."""
    import inspect

    import bot.backtest as bt
    src = inspect.getsource(bt.run_backtest)
    old = "max(min(stop_fills), 0.0)"
    assert old in src
    ns = dict(vars(bt))
    exec(src.replace(old, "max(max(stop_fills), 0.0)"), ns)
    return ns["run_backtest"]


def slim(m: dict) -> dict:
    return {k: m.get(k) for k in KEEP}


def main() -> None:
    daily, vol = load_daily("QQQ"), load_vol_index("VXN")
    b1 = load_intraday("QQQ", "1h")
    b5 = load_intraday("QQQ", "5m")
    d1 = (b1, daily, vol, build_features(b1, daily, vol, interval_minutes(b1)))
    d5 = (b5, daily, vol, build_features(b5, daily, vol, interval_minutes(b5)))

    # ------------------------------------------------------------ 1) TRAIN grid
    keys = list(GRID)
    combos = [dict(zip(keys, vals)) for vals in itertools.product(*GRID.values())]
    rows = []
    for cb in combos:
        p = to_params(cb)
        r10 = run(d1, p, TRAIN, 1.0)
        r07 = run(d1, p, TRAIN, 0.7)
        x10 = run_fixed_ticket(d1, p, TRAIN, 1.0)
        x07 = run_fixed_ticket(d1, p, TRAIN, 0.7)
        f10, f07 = r10.metrics["final_equity"], r07.metrics["final_equity"]
        pnl10 = float(x10.trades["pnl"].sum()) if len(x10.trades) else 0.0
        pnl07 = float(x07.trades["pnl"].sum()) if len(x07.trades) else 0.0
        rows.append({**cb,
                     "score": (pnl10 + pnl07) / 2,
                     "ft_pnl_iv10": round(pnl10, 0), "ft_pnl_iv07": round(pnl07, 0),
                     "ft_trades_iv10": x10.metrics.get("trades", 0), "ft_trades_iv07": x07.metrics.get("trades", 0),
                     "ft_win_iv10": x10.metrics.get("win_rate_pct"), "ft_pf_iv10": x10.metrics.get("profit_factor"),
                     "ft_pf_iv07": x07.metrics.get("profit_factor"),
                     "acct_log_growth": float(np.mean([math.log(max(f10, 1.0) / 1500.0),
                                                       math.log(max(f07, 1.0) / 1500.0)])),
                     "acct_final_iv10": f10, "acct_final_iv07": f07,
                     "acct_trades_iv10": r10.metrics.get("trades", 0)})
    g = pd.DataFrame(rows)

    def neighbours(i):
        row = g.iloc[i]
        out = []
        for k in keys:
            for v in GRID[k]:
                if v == row[k]:
                    continue
                m = np.ones(len(g), bool)
                for k2 in keys:
                    m &= (g[k2] == (v if k2 == k else row[k2])).to_numpy()
                out.extend(np.flatnonzero(m).tolist())
        return out

    g["plateau"] = [0.5 * g.score.iloc[i] + 0.5 * g.score.iloc[neighbours(i)].mean() for i in range(len(g))]
    g = g.sort_values("plateau", ascending=False).reset_index(drop=True)
    pd.set_option("display.width", 200)
    print("TRAIN grid, best fixed-ticket plateau first:")
    print(g.head(15).to_string())
    print("...\n", g.tail(5).to_string())
    best = {k: g.iloc[0][k] for k in keys}
    best = {k: (float(v) if isinstance(v, (np.floating,)) else v) for k, v in best.items()}
    params = to_params(best)
    print("\nchosen:", best, "->", params)
    if "--train-only" in sys.argv:
        return

    # ------------------------------------------------- 2) chosen params, once
    res = {}
    plan = {
        "train_cash_iv10": (d1, TRAIN, 1.0, "cash"),
        "train_cash_iv07": (d1, TRAIN, 0.7, "cash"),
        "train_none_iv10": (d1, TRAIN, 1.0, "none"),
        "test_cash_iv10": (d1, TEST, 1.0, "cash"),
        "test_cash_iv07": (d1, TEST, 0.7, "cash"),
        "test_none_iv10": (d1, TEST, 1.0, "none"),
        "test_none_iv07": (d1, TEST, 0.7, "none"),
        "full_cash_iv10": (d1, FULL, 1.0, "cash"),
        "full_cash_iv07": (d1, FULL, 0.7, "cash"),
        "full_none_iv10": (d1, FULL, 1.0, "none"),
        "check_5m_cash_iv10": (d5, CHECK5, 1.0, "cash"),
        "check_5m_cash_iv07": (d5, CHECK5, 0.7, "cash"),
        "check_5m_none_iv10": (d5, CHECK5, 1.0, "none"),
        "check_1h_same_window_cash_iv10": (d1, CHECK5, 1.0, "cash"),
    }
    runs = {}
    for name, (dd, per, iv, acct) in plan.items():
        r = run(dd, params, per, iv, acct)
        runs[name] = r
        res[name] = slim(r.metrics)
        m = r.metrics
        print(f"{name:34s} avg_yr={m.get('avg_yearly_return_pct')} cagr={m.get('cagr_pct')} "
              f"dd={m.get('max_drawdown_pct')} trades={m.get('trades')} win={m.get('win_rate_pct')} "
              f"pf={m.get('profit_factor')} final={m.get('final_equity')}")

    # setups that produced the trades (TEST, cash, IV x1.0)
    sig = OwnerStyle(params).generate(d1[3])
    tt = runs["test_cash_iv10"].trades
    if len(tt):
        # the signal bar is the bar before the entry bar
        pos = d1[3].index.get_indexer(pd.DatetimeIndex(tt["entry_time"])) - 1
        tt = tt.assign(setup=sig["setup"].to_numpy()[pos])
        by_setup = tt.groupby("setup")["pnl"].agg(["count", "sum", "mean"]).round(2)
        print("\nTEST (cash, IV x1.0) P&L by setup:\n", by_setup)
        res["test_cash_iv10_by_setup"] = by_setup.reset_index().to_dict(orient="records")

    # what the account looked like when it stopped being able to trade
    for name in ("train_cash_iv10", "test_cash_iv10", "full_cash_iv10"):
        tr = runs[name].trades
        if len(tr):
            res[name]["last_trade"] = str(tr["exit_time"].iloc[-1])

    # ------------------------------------------------- 3) 2026-12-01 on 5m
    r5 = runs["check_5m_cash_iv10"]
    t5 = r5.trades
    day = t5[pd.DatetimeIndex(t5["entry_time"]).date == pd.Timestamp("2026-12-01").date()] if len(t5) else t5
    sig5 = OwnerStyle(params).generate(d5[3])
    s5 = sig5.loc["2026-12-01"]
    s5 = s5[s5["signal"] != 0]
    one_day = run(d5, params, ("2026-12-01", "2026-12-01"), 1.0, "cash")
    one_day07 = run(d5, params, ("2026-12-01", "2026-12-01"), 0.7, "cash")
    print("\n2026-12-01 signals (5m):\n", s5[["signal", "setup", "u_stop"]].to_string())
    print("\n2026-12-01 trades inside the 5m check run (cash, IV x1.0):\n",
          day.to_string() if len(day) else "none")
    print("\n2026-12-01 alone, fresh $1,500 (cash, IV x1.0):\n", one_day.trades.to_string())
    print("\n2026-12-01 alone, fresh $1,500 (cash, IV x0.7):\n", one_day07.trades.to_string())

    def trade_list(df):
        cols = ["entry_time", "exit_time", "direction", "strike", "contracts", "entry_px", "exit_px", "pnl",
                "reason", "S_entry", "S_exit"]
        return [{k: (str(v) if k.endswith("time") else v) for k, v in r.items()} for r in
                df[cols].to_dict(orient="records")] if len(df) else []

    res["day_2026_12_01_5m"] = {
        "signals": [{"time": str(t), "signal": int(r.signal), "setup": r.setup} for t, r in s5.iterrows()],
        "trades_in_check_run_cash_iv10": trade_list(day),
        "fresh_1500_cash_iv10": trade_list(one_day.trades),
        "fresh_1500_cash_iv07": trade_list(one_day07.trades),
    }

    # ------------------------------------- diagnostics (reported only, chose nothing)
    diag = {}
    for name, (dd, per) in {"train": (d1, TRAIN), "test": (d1, TEST), "check_5m": (d5, CHECK5)}.items():
        for iv in (1.0, 0.7):
            x = run_fixed_ticket(dd, params, per, iv)
            t = x.trades
            diag[f"fixed_ticket_{name}_iv{int(iv * 10):02d}"] = {
                "trades": int(len(t)), "pnl_usd": round(float(t["pnl"].sum()), 2) if len(t) else 0.0,
                "pnl_per_trade": round(float(t["pnl"].mean()), 2) if len(t) else None,
                "win_rate_pct": x.metrics.get("win_rate_pct"), "profit_factor": x.metrics.get("profit_factor"),
                "exit_reasons": x.metrics.get("exit_reasons")}
    mf = _maxfill_engine()
    for name, (dd, per) in {"train": (d1, TRAIN), "test": (d1, TEST)}.items():
        x = mf(dd[0], dd[1], dd[2], OwnerStyle(params), cfg_for(1.0, "cash"), per[0], per[1], features=dd[3])
        diag[f"engine_maxfill_{name}_cash_iv10"] = slim(x.metrics)
    # positions carried past a half-day close (engine assumes a 16:00 close every day)
    eod = []
    for name in ("train_cash_iv10", "test_cash_iv10", "test_cash_iv07", "full_cash_iv07"):
        t = runs[name].trades
        if len(t):
            for _, r in t[t["reason"] == "eod_force"].iterrows():
                eod.append({"run": name, "entry": str(r["entry_time"]), "exit": str(r["exit_time"]),
                            "pnl": round(float(r["pnl"]), 2)})
    diag["eod_force_trades"] = eod
    for k, val in diag.items():
        print(k, val)
    res["diagnostics"] = diag

    # --------------------------------- variant: the computed task's $1.50-2.50 box
    # Not used for selection (the owner corrected the range to $1.50-5.50).
    pv = {**params, "prefer_premium": (1.50, 2.50)}
    res["variant_premium_150_250"] = {
        "note": "same params, prefer_premium=(1.50, 2.50); reported only, not used to choose anything",
        "train_cash_iv10": slim(run(d1, pv, TRAIN, 1.0).metrics),
        "test_cash_iv10": slim(run(d1, pv, TEST, 1.0).metrics),
        "test_cash_iv07": slim(run(d1, pv, TEST, 0.7).metrics),
    }

    test_avg = res["test_cash_iv10"]["avg_yearly_return_pct"]
    out = {
        "name": "owner_style",
        "params_chosen": {**{k: v for k, v in DEFAULTS.items()}, **params},
        "selection": {
            "train": TRAIN, "test": TEST, "combos": len(combos), "grid": GRID,
            "score": "fixed ticket: mean over IV x1.0 and x0.7 of TRAIN P&L ($) with a constant ~$300 cap "
                     "(starting_equity 1e6, max_capital_pct 300/1e6, account none), 1h; pick = best plateau "
                     "(0.5*own score + 0.5*mean of one-step neighbours). acct_* columns = the real $1,500 cash "
                     "account on TRAIN (every combo ruined in ~20 trades, so not used).",
            "top10": g.head(10).to_dict(orient="records"),
            "all": g.to_dict(orient="records"),
        },
        "results": res,
        "meets_66pct_on_test": bool(test_avg is not None and test_avg >= 66.0),
    }
    path = ROOT / "results" / "owner_style.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(out, indent=1, default=str))
    print("\nwrote", path)


if __name__ == "__main__":
    main()
