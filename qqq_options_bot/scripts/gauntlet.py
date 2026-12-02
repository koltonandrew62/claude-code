"""The 20-backtest gauntlet: one backtest per calendar month, each starting
fresh with $1,500 in a cash account. A month "succeeds" if it ends with a
profit after fees (a month with no trades does not count as a success).

    DEV     = 2024-01 .. 2025-08  (20 months; the improvement loop uses only these)
    HOLDOUT = 2025-09 .. 2026-11  (15 months; run once at the end)

Usage:
    python scripts/gauntlet.py --strategy bot.strategies.owner_style:OwnerStyle --split dev
    python scripts/gauntlet.py --strategy sr_trend --split dev --iv 0.7

From Python:
    from scripts.gauntlet import run_gauntlet
    res = run_gauntlet(strategy_obj, split="dev")
    res["streak"], res["months"]
"""
from __future__ import annotations

import argparse
import copy
import importlib
import json
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402

SPLITS = {
    "dev": ("2024-01", "2025-08"),
    "holdout": ("2025-09", "2026-11"),
    "all": ("2024-01", "2026-11"),
}

_CACHE: dict = {}


def _data(interval: str):
    if interval not in _CACHE:
        bars = load_intraday("QQQ", interval)
        daily = load_daily("QQQ")
        vxn = load_vol_index("VXN")
        f = build_features(bars, daily, vxn, interval_minutes(bars))
        _CACHE[interval] = (bars, daily, vxn, f)
    return _CACHE[interval]


class _Frozen(Strategy):
    """Wraps a strategy so its signals are generated once, not per month."""

    def __init__(self, inner: Strategy, sig: pd.DataFrame):
        super().__init__(name=inner.name, params=inner.params, exits=inner.exits, tier_order=inner.tier_order)
        self.prefer_premium = inner.prefer_premium
        self.prefer_otm_strikes = inner.prefer_otm_strikes
        self.prefer_strict = inner.prefer_strict
        self.risk_overrides = dict(getattr(inner, "risk_overrides", {}) or {})
        self._sig = sig

    def generate(self, f):
        return self._sig.loc[f.index]


def run_gauntlet(strategy: Strategy, split: str = "dev", iv_multiplier: float = 1.0, interval: str = "1h",
                 account_type: str = "cash", equity: float = 1500.0, cfg: BotConfig | None = None) -> dict:
    bars, daily, vxn, f = _data(interval)
    first, last = SPLITS[split]
    months = pd.period_range(first, last, freq="M")
    params = getattr(strategy, "params", None)
    if isinstance(params, dict) and "account_start" in params:
        # GrowthFixed (rule 10): each month is a fresh account of `equity`, so its
        # paper account restarts there on every month start. Restored afterwards.
        saved = (params["account_start"], strategy.config)
        strategy.config = copy.deepcopy(strategy.config)
        strategy.config.risk.starting_equity = equity
        params["account_start"] = [m.start_time.strftime("%Y-%m-%d") for m in months]
        try:
            sig = strategy.generate(f)
        finally:
            params["account_start"], strategy.config = saved
    else:
        sig = strategy.generate(f)
    frozen = _Frozen(strategy, sig)
    rows = []
    for m in months:
        c = cfg or BotConfig()
        c.risk.account_type = account_type
        c.risk.starting_equity = equity
        c.execution.iv_multiplier = iv_multiplier
        start = m.start_time.strftime("%Y-%m-%d")
        end = m.end_time.strftime("%Y-%m-%d")
        r = run_backtest(bars, daily, vxn, frozen, c, start, end, features=f)
        n = int(r.metrics.get("trades", 0))
        pnl = float(r.trades["pnl"].sum()) if n else 0.0
        wins = int((r.trades["pnl"] > 0).sum()) if n else 0
        rows.append({
            "month": str(m),
            "return_pct": round(pnl / equity * 100, 2),
            "pnl": round(pnl, 2),
            "trades": n,
            "win_rate_pct": r.metrics.get("win_rate_pct"),
            "wins": wins,
            "success": bool(n > 0 and pnl > 0),
        })
    streak = best = 0
    for row in rows:
        streak = streak + 1 if row["success"] else 0
        best = max(best, streak)
    rets = [r["return_pct"] for r in rows]
    return {
        "split": split,
        "iv_multiplier": iv_multiplier,
        "interval": interval,
        "months": rows,
        "n_months": len(rows),
        "n_success": sum(r["success"] for r in rows),
        "longest_streak": best,
        "all_succeeded": best == len(rows),
        "avg_monthly_return_pct": round(sum(rets) / len(rets), 2),
        "sum_monthly_return_pct": round(sum(rets), 1),
        "worst_month_pct": min(rets),
        "total_trades": sum(r["trades"] for r in rows),
        "win_rate_pct": round(100 * sum(r["wins"] for r in rows) / max(sum(r["trades"] for r in rows), 1), 1),
    }


def load_strategy(spec: str) -> Strategy:
    """'sr_trend' (registry name) or 'package.module:ClassName'."""
    if ":" in spec:
        mod, cls = spec.split(":")
        return getattr(importlib.import_module(mod), cls)()
    from bot.strategies import REGISTRY

    return REGISTRY[spec]()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", required=True)
    ap.add_argument("--split", default="dev", choices=sorted(SPLITS))
    ap.add_argument("--iv", type=float, default=1.0)
    ap.add_argument("--interval", default="1h")
    a = ap.parse_args()
    res = run_gauntlet(load_strategy(a.strategy), a.split, a.iv, a.interval)
    for row in res["months"]:
        print(f"{row['month']}  {'PASS' if row['success'] else 'fail'}  {row['return_pct']:>7.2f}%  trades={row['trades']}")
    print(json.dumps({k: v for k, v in res.items() if k != "months"}, indent=2))


if __name__ == "__main__":
    main()
