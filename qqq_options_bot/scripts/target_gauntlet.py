"""The $20M target test.

20 backtests of the whole history (2024-01-04 .. 2026-12-01), each starting
with $1,500 in a cash account and compounding with the strategy's own
sizing. They run from the cheapest to the most expensive option-price
assumption:

    scenario k = 1..20:  IV       = (0.70 + 0.30 * (k-1)/19) x prior-day VXN
                         slippage = $0.01 + $0.02 * (k-1)/19 per share, per side

A run passes if it ends with at least $20,000,000. The goal is 20 passes in
a row. Liquidity limits from ExecutionConfig apply in every run (orders of at
most 500 contracts; past 100 contracts each further 100 costs $0.01 a share
more on both sides).

For honesty the report also splits each run at 2025-08-29: everything up to
then is the period earlier rounds were tuned on.

Usage:
    python scripts/target_gauntlet.py --strategy bot.strategies.q2_ta:Q2TA
    python scripts/target_gauntlet.py --strategy q2_ta --scenarios 1,10,20   # quick check
    python scripts/target_gauntlet.py --strategy ... --json out.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from scripts.gauntlet import _Frozen, _data, load_strategy  # noqa: E402

TARGET = 20_000_000.0
START_EQUITY = 1_500.0
START, END = "2024-01-04", "2026-12-01"
SPLIT = "2025-08-29"


def scenario(k: int) -> dict:
    x = (k - 1) / 19.0
    return {"k": k, "iv_multiplier": round(0.70 + 0.30 * x, 4), "slippage": round(0.01 + 0.02 * x, 4)}


def run_target(strategy, scenarios=range(1, 21), interval: str = "1h", account_type: str = "cash") -> dict:
    bars, daily, vxn, f = _data(interval)
    frozen = _Frozen(strategy, strategy.generate(f))
    rows = []
    for k in scenarios:
        sc = scenario(k)
        c = BotConfig()
        c.risk.account_type = account_type
        c.risk.starting_equity = START_EQUITY
        c.execution.iv_multiplier = sc["iv_multiplier"]
        c.execution.slippage = sc["slippage"]
        r = run_backtest(bars, daily, vxn, frozen, c, START, END, features=f)
        m, eq, tr = r.metrics, r.equity, r.trades
        final = float(m.get("final_equity", START_EQUITY))
        at_split = float(eq[eq.index <= pd.Timestamp(SPLIT)].iloc[-1]) if len(eq) and (eq.index <= pd.Timestamp(SPLIT)).any() else START_EQUITY
        n = int(m.get("trades", 0))
        rows.append({
            **sc,
            "final_equity": round(final, 2),
            "multiple": round(final / START_EQUITY, 2),
            "pass": final >= TARGET,
            "equity_2025_08_29": round(at_split, 2),
            "multiple_after_2025_08": round(final / at_split, 3) if at_split > 0 else None,
            "max_drawdown_pct": m.get("max_drawdown_trades_pct", m.get("max_drawdown_pct")),
            "trades": n,
            "win_rate_pct": m.get("win_rate_pct"),
            "max_contracts": int(tr["contracts"].max()) if n else 0,
            "peak_equity": round(float(eq.max()), 2) if len(eq) else START_EQUITY,
        })
    streak = best = 0
    for row in rows:
        streak = streak + 1 if row["pass"] else 0
        best = max(best, streak)
    finals = [r["final_equity"] for r in rows]
    return {
        "target": TARGET,
        "needed_multiple": TARGET / START_EQUITY,
        "scenarios": rows,
        "n_runs": len(rows),
        "n_pass": sum(r["pass"] for r in rows),
        "longest_streak": best,
        "all_passed": len(rows) == 20 and best == 20,
        "min_final_equity": min(finals) if finals else None,
        "median_final_equity": float(pd.Series(finals).median()) if finals else None,
        "max_final_equity": max(finals) if finals else None,
        "worst_drawdown_pct": min((r["max_drawdown_pct"] or 0) for r in rows) if rows else None,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", required=True)
    ap.add_argument("--scenarios", default="1-20", help="e.g. 1-20 or 1,10,20")
    ap.add_argument("--json", default=None)
    a = ap.parse_args()
    if "-" in a.scenarios:
        lo, hi = a.scenarios.split("-")
        ks = list(range(int(lo), int(hi) + 1))
    else:
        ks = [int(x) for x in a.scenarios.split(",")]
    res = run_target(load_strategy(a.strategy), ks)
    for r in res["scenarios"]:
        print(f"#{r['k']:>2} iv {r['iv_multiplier']:.3f} slip {r['slippage']:.3f}  "
              f"{'PASS' if r['pass'] else 'fail'}  final ${r['final_equity']:>16,.2f}  "
              f"x{r['multiple']:<12,.2f} dd {r['max_drawdown_pct']}%  trades {r['trades']}  "
              f"win {r['win_rate_pct']}%  max contracts {r['max_contracts']}")
    print(json.dumps({k: v for k, v in res.items() if k != "scenarios"}, indent=2))
    if a.json:
        Path(a.json).write_text(json.dumps(res, indent=2, default=str))


if __name__ == "__main__":
    main()
