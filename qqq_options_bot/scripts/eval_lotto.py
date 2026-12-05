"""Lotto test (round 8): 30 really cheap 0DTE QQQ options (~$0.05, i.e. about
$5 a contract, ~$150 a trade + fees) bought only when a trend detector says
a major up- or downtrend is starting.

The owner's example: "buy 30 contracts of $5 ... if the code thinks there
would be a major uptrend or downtrend". $0.05 premiums are assumed ($5.00
premiums x 30 = $15,000, more than the account).

For each detector the signals are kept as they are (direction and timing);
only the contract and the exit change:
  * contract: the nearest-to-the-money strike whose ask is $0.03-$0.05
    (prefer_strict: no other strike), 30 contracts (fewer only if a limit
    binds);
  * exit "hold": held to the flatten (15:30 open on hourly bars), no stop
    (a stop on a $0.05 option sells near zero anyway); "tp10": also sold if
    the bid reaches 10x the entry (checked on the bar's high/low: optimistic
    on hourly bars).
Three accounts, each at option-price scenarios #1 / #10 / #20:
  * "edge": no account limits, every signal traded (P&L per 30-lot);
  * "floor950": $1,450 start, fixed $950 floor only, 30 contracts each time;
  * "owner": $1,450 start, the owner's rules (25% max drawdown floor, daily
    loss stop, loss-streak brake), 30 contracts each time.
Costs: Schwab's $0.65 + ~$0.03 fees per contract per side ($20.40 each way
for 30), the model's bid/ask spread (at least $0.02 wide) and slippage.
Prices are Black-Scholes at the prior day's VXN x the scenario multiplier
with NO skew: real far out-of-the-money puts cost more than this, so put
lottos look better here than they would be.

Usage:
    python scripts/eval_lotto.py [--json results/lotto.json] [--exit hold|tp10] [--strategy spec ...]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig, PremiumTier  # noqa: E402
from bot.strategies.base import ExitRules  # noqa: E402
from scripts.eval_famous import _load  # noqa: E402
from scripts.gauntlet import _Frozen, _data  # noqa: E402
from scripts.target_gauntlet import END, SPLIT, START, scenario  # noqa: E402

START_EQUITY = 1450.0
N_CONTRACTS = 30
BAND = (0.03, 0.05)
DETECTORS = [
    # (label, spec): "a major up/down trend is starting" detectors already in the repo
    ("goldmine_trend (trend-day hunter)", "goldmine_trend"),
    ("noise-area breakout (Beat the Market)", "bot.strategies.famous_academic:NoiseAreaMomentum"),
    ("opening-range breakout (60 min)", "bot.strategies.famous_academic:OpeningRangeBreakout"),
    ("gap and go", "bot.strategies.famous_calendar:GapAndGo"),
    ("Supertrend flip", "bot.strategies.famous_ta:Supertrend"),
    ("TTM Squeeze fire", "bot.strategies.famous_ta:TTMSqueeze"),
    ("big hourly impulse (t1_apriori)", "bot.strategies.t1_apriori:T1APriori"),
    ("big impulse + volume (cheap_momentum)", "cheap_momentum"),
    ("control: every day at 10:30, call", "bot.strategies.famous_controls:AlwaysCall"),
    ("control: every day at 10:30, put", "bot.strategies.famous_controls:AlwaysPut"),
]


def _exits(style: str) -> ExitRules:
    return ExitRules(tp_pct=9.0 if style == "tp10" else None, sl_pct=None, max_hold_min=None,
                     use_underlying_levels=False, exit_on_opposite=False)


def _cfg(k: int, mode: str) -> BotConfig:
    sc = scenario(k)
    c = BotConfig()
    c.risk.account_type = "cash"
    c.risk.starting_equity = START_EQUITY
    c.risk.sizing_mode = "tiers"
    c.tiers = (PremiumTier("lotto", 0.01, 0.10, N_CONTRACTS),)
    c.risk.max_capital_pct = 0.50
    c.execution.iv_multiplier = sc["iv_multiplier"]
    c.execution.slippage = sc["slippage"]
    if mode in ("edge", "floor950"):
        c.risk.floor_peak_fraction = None
        c.risk.bet_ramp_min = None
        c.risk.daily_max_loss_pct = None
        c.risk.daily_loss_room_share = None
        c.risk.loss_streak_halve = None
        c.risk.loss_streak_stop = None
    if mode == "edge":
        c.risk.starting_equity = 1e6
        c.risk.equity_floor = None
    return c


def _lotto(strategy, sig: pd.DataFrame, style: str):
    fr = _Frozen(strategy, sig[["signal"]].copy())  # direction and timing only
    fr.risk_overrides = {}
    fr.exits = _exits(style)
    fr.tier_order = ("lotto",)
    fr.prefer_premium, fr.prefer_otm_strikes, fr.prefer_strict = BAND, None, True
    return fr


def _summ(r, mode: str) -> dict:
    t, eq = r.trades, r.equity
    out = {"trades": int(len(t))}
    if not len(t):
        out.update({"end": START_EQUITY if mode != "edge" else None, "pnl": 0.0})
        return out
    pnl = t["pnl"].to_numpy(float)
    roi = pnl / t["cost"].to_numpy(float)
    dev = pd.DatetimeIndex(t["entry_time"]).normalize() <= pd.Timestamp(SPLIT, tz=pd.DatetimeIndex(t["entry_time"]).tz)
    out.update({
        "wins": int((pnl > 0).sum()), "win_rate_pct": round(float((pnl > 0).mean() * 100), 1),
        "avg_contracts": round(float(t["contracts"].mean()), 1),
        "avg_premium": round(float(t["entry_px"].mean()), 3),
        "avg_cost": round(float(t["cost"].mean()), 2),
        "avg_roi_pct": round(float(roi.mean() * 100), 1), "median_roi_pct": round(float(np.median(roi) * 100), 1),
        "pnl": round(float(pnl.sum()), 2), "pnl_dev": round(float(pnl[dev].sum()), 2),
        "pnl_holdout": round(float(pnl[~dev].sum()), 2), "trades_holdout": int((~dev).sum()),
        "best_trade": round(float(pnl.max()), 2), "best_trade_date": str(pd.Timestamp(t["entry_time"].iloc[int(pnl.argmax())]).date()),
        "trades_10x_or_more": int((roi >= 9.0).sum()), "trades_worthless": int((t["exit_px"].to_numpy(float) <= 0).sum()),
        "pnl_without_best_3": round(float(np.sort(pnl)[:-3].sum()), 2) if len(pnl) > 3 else None,
        "last_trade": str(pd.Timestamp(t["entry_time"].iloc[-1]).date()),
    })
    if mode != "edge":
        out.update({"end": round(float(r.metrics.get("final_equity", START_EQUITY)), 2),
                    "high": round(max(float(eq.max()), START_EQUITY), 2) if len(eq) else START_EQUITY,
                    "max_dd_trades_pct": r.metrics.get("max_drawdown_trades_pct")})
    return out


def evaluate(spec: str, style: str = "hold") -> dict:
    bars, daily, vxn, f = _data("1h")
    strat = _load(spec, None)
    sig = strat.generate(f)
    fr = _lotto(strat, sig, style)
    res = {"detector": strat.name, "spec": spec, "exit": style,
           "signals": int((sig["signal"].fillna(0).to_numpy() != 0)[f.index >= pd.Timestamp(START, tz=f.index.tz)].sum())}
    for mode in ("edge", "floor950", "owner"):
        res[mode] = {f"s{k}": _summ(run_backtest(bars, daily, vxn, fr, _cfg(k, mode), START, END, features=f), mode)
                     for k in (1, 10, 20)}
    return res


def line(label: str, r: dict) -> str:
    e, a, o = r["edge"]["s10"], r["floor950"]["s10"], r["owner"]["s10"]
    if not e["trades"]:
        return f"{label:<42} no affordable $0.03-0.05 contract on any signal"
    return (f"{label:<42} trades {e['trades']:>4}  win {e['win_rate_pct']:>4}%  10x+ {e['trades_10x_or_more']:>3}  "
            f"avg {e['avg_roi_pct']:>6}%  P&L/30-lot ${e['pnl']:>9,.0f} (holdout ${e['pnl_holdout']:,.0f})  "
            f"$1,450 -> ${a['end']:,.0f} ($950 floor) / ${o['end']:,.0f} (owner)  [#10]")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", action="append", default=None)
    ap.add_argument("--exit", default="hold", choices=("hold", "tp10"))
    ap.add_argument("--json", default=None)
    a = ap.parse_args()
    dets = [(s, s) for s in a.strategy] if a.strategy else DETECTORS
    out = []
    for label, spec in dets:
        r = evaluate(spec, a.exit)
        r["label"] = label
        out.append(r)
        print(line(label, r), flush=True)
    if a.json:
        Path(a.json).write_text(json.dumps(out, indent=2, default=str))


if __name__ == "__main__":
    main()
