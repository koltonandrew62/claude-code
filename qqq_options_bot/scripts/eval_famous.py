"""Scorecard for famous 0DTE strategies (round 6): can any of them take a
$1,450 cash account to $10,000,000 in about 3 years?

$1,450 -> $10,000,000 is a 6,897x multiple: about +1,800% a year for three
years in a row. Every strategy is run three ways, each at three option-price
scenarios (#1 cheap, #10 middle, #20 expensive; scripts/target_gauntlet.py),
2024-01-04 .. 2026-12-01 on hourly bars (the only 3-year intraday data):

1. "edge": every signal traded, no account limits (huge account, no floor,
   no daily or streak stop). Gives the strategy's raw per-trade return on
   the option (pnl / cost), win rate and t-statistic, split into dev
   (entered on or before 2025-08-29) and holdout (after). Then the CEILING:
   the equity multiple from compounding those exact trades with the best
   fixed fraction of equity per trade (0 .. 0.50, picked with hindsight,
   whole-number contracts ignored). A best fraction of 0 means no bet size
   grows the account (multiple_at_1pct then shows what 1% bets do). If the
   ceiling is below 6,897x, no fixed-fraction sizing can reach $10M with
   that signal on this data.
2. "owner": the owner's rules as defaults (BotConfig): floor
   max($950, 75% of the high) = 25% max drawdown, bets 15% -> 25% of equity,
   daily loss stop, loss-streak brake, settled cash only. Whole contracts:
   at $1,450 a 15% bet ($217) may buy one contract costing less.
3. "max": the most aggressive the owner's hard limits allow: fixed $950
   floor, up to 50% of equity per trade, no ramp, no daily or streak stop.
   At $1,450 the floor leaves only $500 of room, so a 50% bet is only
   possible above about $1,900.

All runs use the same contract rule: fraction sizing, the nearest-to-the-
money strike whose premium is $0.05-$20 and fits the bet (unless the
strategy sets strike_k / size_frac per signal). The strategy's own
risk_overrides are ignored so every strategy is sized the same way.

Usage:
    python scripts/eval_famous.py --strategy bot.strategies.famous_x:FooBar [--strategy ...] [--json out.json]
    python scripts/eval_famous.py --strategy growth          # registry names work too
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from scripts.gauntlet import _Frozen, _data, load_strategy  # noqa: E402
from scripts.target_gauntlet import END, SPLIT, START, scenario  # noqa: E402

START_EQUITY = 1450.0
TARGET = 10_000_000.0
NEEDED_MULTIPLE = TARGET / START_EQUITY  # ~6,897x
SCEN = (1, 10, 20)
UNIFORM = {"sizing_mode": "fraction", "risk_fraction": 0.50, "max_capital_pct": 0.50,
           "fraction_min_premium": 0.05, "fraction_max_premium": 20.0}
FRACTIONS = np.round(np.arange(0.0, 0.501, 0.01), 2)  # 0 = do not trade


def _base(k: int) -> BotConfig:
    sc = scenario(k)
    c = BotConfig()
    c.risk.account_type = "cash"
    c.risk.starting_equity = START_EQUITY
    for key, v in UNIFORM.items():
        setattr(c.risk, key, v)
    c.execution.iv_multiplier = sc["iv_multiplier"]
    c.execution.slippage = sc["slippage"]
    return c


OWNER_FLOOR: float | None = None  # --owner-floor: tighter floor for the "owner" runs (e.g. 0.85 = 15% max drawdown)


def cfg_owner(k: int) -> BotConfig:
    c = _base(k)  # floor 75% of high, bet ramp, daily stop, streak brake: defaults
    if OWNER_FLOOR is not None:
        c.risk.floor_peak_fraction = OWNER_FLOOR
    return c


def cfg_max(k: int) -> BotConfig:
    c = _base(k)
    c.risk.floor_peak_fraction = None  # fixed $950 floor
    c.risk.bet_ramp_min = None
    c.risk.daily_max_loss_pct = None
    c.risk.daily_loss_room_share = None
    c.risk.loss_streak_halve = None
    c.risk.loss_streak_stop = None
    return c


def cfg_edge(k: int) -> BotConfig:
    c = cfg_max(k)
    c.risk.starting_equity = 1e6
    c.risk.equity_floor = None
    c.risk.risk_fraction = c.risk.max_capital_pct = 0.01  # ~$10k a trade: only the ROI is used
    return c


def _stats(r: np.ndarray) -> dict:
    n = len(r)
    if n == 0:
        return {"n": 0}
    sd = float(r.std(ddof=1)) if n > 1 else float("nan")
    return {"n": n, "win_rate_pct": round(float((r > 0).mean() * 100), 1),
            "mean_roi_pct": round(float(r.mean() * 100), 1), "median_roi_pct": round(float(np.median(r) * 100), 1),
            "t_stat": round(float(r.mean() / (sd / math.sqrt(n))), 2) if n > 1 and sd > 0 else None}


def ceiling(r: np.ndarray, years: float) -> dict:
    """Best fixed-fraction compounding of the trade ROIs (hindsight)."""
    if len(r) == 0:
        return {"best_fraction": None, "multiple": 1.0, "end": START_EQUITY, "years_to_target": None}
    logs = np.array([np.log1p(f * r).sum() for f in FRACTIONS])
    i = int(np.argmax(logs))
    g = float(logs[i])
    per_year = g / years
    out = {"best_fraction": float(FRACTIONS[i]), "multiple": round(float(math.exp(min(g, 700))), 3),
           "end": round(START_EQUITY * math.exp(min(g, 700)), 2), "grows_account": bool(g > 0)}
    out["years_to_target"] = round(math.log(NEEDED_MULTIPLE) / per_year, 1) if per_year > 0 else None
    for f in (0.01, 0.15, 0.25, 0.50):
        out[f"multiple_at_{int(f * 100)}pct"] = round(float(math.exp(min(np.log1p(f * r).sum(), 700))), 3)
    return out


def _summary(r) -> dict:
    eq, t, m = r.equity, r.trades, r.metrics
    n = int(m.get("trades", 0))
    out = {"end": round(float(m.get("final_equity", START_EQUITY)), 2),
           "high": round(float(eq.max()), 2) if len(eq) else START_EQUITY,
           "max_dd_daily_pct": round(float((eq / eq.cummax() - 1).min() * 100), 1) if len(eq) else 0.0,
           "max_dd_trades_pct": m.get("max_drawdown_trades_pct"),
           "trades": n, "win_rate_pct": m.get("win_rate_pct"), "reached_10M": bool(len(eq) and eq.max() >= TARGET)}
    if n:
        days = pd.DatetimeIndex(t["entry_time"]).date
        per_day = pd.Series(1, index=days).groupby(level=0).sum()
        out.update({"days_traded": int(len(per_day)), "max_trades_one_day": int(per_day.max()),
                    "avg_entry_premium": round(float(t["entry_px"].mean()), 2),
                    "last_trade": str(pd.Timestamp(t["entry_time"].iloc[-1]).date())})
        at = eq[eq.index <= pd.Timestamp(SPLIT)]
        if len(at):
            out["multiple_after_2025_08_29"] = round(float(eq.iloc[-1] / at.iloc[-1]), 3)
    return out


def evaluate(strategy, start: str = START, end: str = END, interval: str = "1h") -> dict:
    bars, daily, vxn, f = _data(interval)
    sig = strategy.generate(f)
    frozen = _Frozen(strategy, sig)
    frozen.risk_overrides = {}  # uniform sizing for every strategy (UNIFORM above)
    win = (f.index >= pd.Timestamp(start, tz=f.index.tz)) & (f.index < pd.Timestamp(end, tz=f.index.tz) + pd.Timedelta(days=1))
    years = (pd.Timestamp(end) - pd.Timestamp(start)).days / 365.25
    res = {"strategy": strategy.name, "params": {k: (list(v) if isinstance(v, tuple) else v)
                                                 for k, v in (getattr(strategy, "params", None) or {}).items()},
           "start_equity": START_EQUITY, "target": TARGET, "needed_multiple": round(NEEDED_MULTIPLE, 1),
           "period": [start, end], "years": round(years, 2),
           "owner_floor_peak_fraction": cfg_owner(10).risk.floor_peak_fraction,
           "signal_rows": int((sig["signal"].fillna(0).to_numpy()[win] != 0).sum()),
           "edge": {}, "owner": {}, "max": {}}
    for k in SCEN:
        tr = run_backtest(bars, daily, vxn, frozen, cfg_edge(k), start, end, features=f).trades
        roi = (tr["pnl"] / tr["cost"]).to_numpy(float) if len(tr) else np.array([])
        # dev = entered on or before SPLIT (by date), holdout = entered after it
        dev = (pd.DatetimeIndex(tr["entry_time"]).normalize() <= pd.Timestamp(SPLIT, tz=f.index.tz)) \
            if len(tr) else np.array([], bool)
        e = _stats(roi)
        e["dev"] = _stats(roi[dev])
        e["holdout"] = _stats(roi[~dev])
        e["ceiling"] = ceiling(roi, years)
        e["ceiling_holdout_only"] = ceiling(roi[~dev], max(years - (pd.Timestamp(SPLIT) - pd.Timestamp(start)).days / 365.25, 1e-9))
        res["edge"][f"s{k}"] = e
        res["owner"][f"s{k}"] = _summary(run_backtest(bars, daily, vxn, frozen, cfg_owner(k), start, end, features=f))
        res["max"][f"s{k}"] = _summary(run_backtest(bars, daily, vxn, frozen, cfg_max(k), start, end, features=f))
    res["reached_10M_anywhere"] = any(v["reached_10M"] for mode in ("owner", "max") for v in res[mode].values())
    res["best_ceiling_multiple"] = max(v["ceiling"]["multiple"] for v in res["edge"].values())
    return res


_START_FOR_LOAD = [START]


def _load(spec: str, params: dict | None):
    from bot.strategies import REGISTRY

    if ":" in spec or params is None:
        s = load_strategy(spec)
        if params is None:
            if "account_start" in (getattr(s, "params", None) or {}):  # paper-account strategies
                return type(s)({"account_start": _START_FOR_LOAD[0]}, config=cfg_owner(10))
            return s
        return type(s)(params)
    return REGISTRY[spec](params)


def headline(res: dict) -> str:
    e, o, m = res["edge"]["s10"], res["owner"]["s10"], res["max"]["s10"]
    c = e["ceiling"]
    return (f"{res['strategy']:<28} trades {e['n']:>4}  win {e.get('win_rate_pct')}%  avg/trade {e.get('mean_roi_pct')}% "
            f"(dev {e['dev'].get('mean_roi_pct')}%, holdout {e['holdout'].get('mean_roi_pct')}%)  "
            f"owner ${o['end']:,.0f}  max ${m['end']:,.0f}  "
            + (f"ceiling x{c['multiple']:,.2f} @ {c['best_fraction']}" if c.get("grows_account")
               else f"ceiling: no bet size grows it (1% bets x{c.get('multiple_at_1pct')})") + "  [#10]")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", action="append", required=True)
    ap.add_argument("--params", default=None, help="JSON dict for a single --strategy")
    ap.add_argument("--json", default=None)
    ap.add_argument("--owner-floor", type=float, default=None,
                    help="floor as a share of the high for the owner runs (default: BotConfig, 0.75); 0.85 = 15%% max drawdown")
    ap.add_argument("--start", default=START, help="first day (e.g. 2025-09-02 for a fresh holdout-only account)")
    a = ap.parse_args()
    global OWNER_FLOOR
    if a.owner_floor is not None:
        if not 0.0 < a.owner_floor < 1.0:
            raise SystemExit("--owner-floor must be between 0 and 1")
        OWNER_FLOOR = a.owner_floor
    _START_FOR_LOAD[0] = a.start
    params = json.loads(a.params) if a.params else None
    out = []
    for spec in a.strategy:
        res = evaluate(_load(spec, params), start=a.start)
        out.append(res)
        print(headline(res), flush=True)
    if a.json:
        Path(a.json).write_text(json.dumps(out if len(out) > 1 else out[0], indent=2, default=str))


if __name__ == "__main__":
    main()
