"""Scorecard for strategies built around cheap contracts (round 5).

The owner's rules apply as in live trading (BotConfig defaults): $1,500 cash
account, equity floor max($950, 75% of the high) = 25% maximum drawdown,
bet ramp 15% of equity at $1,500 rising to 25% at $10,000, 0DTE long
calls/puts only, flat by 15:45 ET.

Target set by the owner: at least 125% more trades than `growth` made under
these rules (22 trades over 2024-01-04 .. 2026-12-01 at scenario #10), i.e.
>= 50 trades, with more than one trade on some days.

Reports, for the whole history at three option-price scenarios (#1 cheap,
#10 middle, #20 expensive; see scripts/target_gauntlet.py):
  end equity, high, max drawdown (daily marks), trades, days traded, most
  trades in one day, win rate, average entry premium, the equity multiple
  after 2025-08-29 (the period earlier rounds did not tune on);
and fresh $1,500 accounts started 2025-01-02, 2025-07-01 and 2026-01-02
(scenario #10).

Usage:
    python scripts/eval_cheap.py --strategy bot.strategies.cheap_x:CheapX [--json out.json]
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
from scripts.target_gauntlet import END, SPLIT, START, scenario  # noqa: E402

BASELINE_TRADES = 22  # growth, owner's rules, scenario #10, 2024-01-04 .. 2026-12-01
TARGET_TRADES = 50  # 125% more than the baseline, rounded up
FRESH_STARTS = ("2025-01-02", "2025-07-01", "2026-01-02")


def _cfg(k: int) -> BotConfig:
    sc = scenario(k)
    c = BotConfig()
    c.risk.account_type = "cash"
    c.risk.starting_equity = 1500.0
    c.execution.iv_multiplier = sc["iv_multiplier"]
    c.execution.slippage = sc["slippage"]
    return c


def _summary(r) -> dict:
    eq, t, m = r.equity, r.trades, r.metrics
    n = int(m.get("trades", 0))
    out = {
        "end": round(float(m.get("final_equity", 1500.0)), 2),
        "high": round(float(eq.max()), 2) if len(eq) else 1500.0,
        "max_dd_pct": round(float((eq / eq.cummax() - 1).min() * 100), 1) if len(eq) else 0.0,
        "trades": n,
        "win_rate_pct": m.get("win_rate_pct"),
    }
    if n:
        days = pd.DatetimeIndex(t["entry_time"]).date
        per_day = pd.Series(1, index=days).groupby(level=0).sum()
        out.update({
            "days_traded": int(len(per_day)),
            "max_trades_one_day": int(per_day.max()),
            "days_with_2plus": int((per_day >= 2).sum()),
            "avg_entry_premium": round(float(t["entry_px"].mean()), 2),
            "max_entry_premium": round(float(t["entry_px"].max()), 2),
            "avg_cost": round(float(t["cost"].mean()), 2),
        })
        at = eq[eq.index <= pd.Timestamp(SPLIT)]
        if len(at):
            out["multiple_after_2025_08_29"] = round(float(eq.iloc[-1] / at.iloc[-1]), 3)
    return out


def evaluate(strategy) -> dict:
    bars, daily, vxn, f = _data("1h")
    frozen = _Frozen(strategy, strategy.generate(f))
    res = {"baseline_trades": BASELINE_TRADES, "target_trades": TARGET_TRADES, "full": {}, "fresh": {}}
    for k in (1, 10, 20):
        r = run_backtest(bars, daily, vxn, frozen, _cfg(k), START, END, features=f)
        res["full"][f"s{k}"] = _summary(r)
    for st in FRESH_STARTS:
        params = getattr(strategy, "params", None) or {}
        strat = frozen
        if "account_start" in params:  # strategies with their own paper account restart it
            cls = type(strategy)
            s2 = cls({**params, "account_start": st}, config=_cfg(10)) if "config" in cls.__init__.__code__.co_varnames \
                else cls({**params, "account_start": st})
            strat = _Frozen(s2, s2.generate(f))
        r = run_backtest(bars, daily, vxn, strat, _cfg(10), st, END, features=f)
        res["fresh"][st] = _summary(r)
    s10 = res["full"]["s10"]
    res["meets_trade_target"] = s10["trades"] >= TARGET_TRADES and s10.get("days_with_2plus", 0) > 0
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", required=True)
    ap.add_argument("--json", default=None)
    a = ap.parse_args()
    res = evaluate(load_strategy(a.strategy))
    print(json.dumps(res, indent=2, default=str))
    if a.json:
        Path(a.json).write_text(json.dumps(res, indent=2, default=str))


if __name__ == "__main__":
    main()
