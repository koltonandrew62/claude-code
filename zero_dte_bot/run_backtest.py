#!/usr/bin/env python3
"""Backtest the 0DTE strategies.

    python data.py                                  get / update price data first
    python run_backtest.py                          scorecard: every strategy
    python run_backtest.py orb                      one strategy, full report
    python run_backtest.py orb --bars 1h --list     ...on hourly bars, every trade

The scorecard asks two questions:
  1. Edge: is the average trade profitable after costs? Every signal counts
     here (no day-trade limit), on three separate stretches of data, with
     option prices 20% cheaper or dearer than the model and with high costs.
     A strategy has an edge only if it makes money in ALL of them.
  2. Your account: what $1,400 would have become with the real rules
     (15% bets, $950 floor, 3 day trades per 5 days, cash only).
"""
from __future__ import annotations

import argparse
import os
import sys
from dataclasses import replace
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "trade_backtester"))

import backtest as tb                      # noqa: E402  (the trade backtester)
import data                                # noqa: E402
from engine import Result, run             # noqa: E402
from pricing import COST_SCENARIOS         # noqa: E402
from rules import Rules                    # noqa: E402
from strategies import STRATEGIES, add_indicators   # noqa: E402

DEV = (date(2024, 1, 1), date(2025, 6, 30))       # hourly, first half
HOLDOUT = (date(2025, 7, 1), date(2026, 12, 31))  # hourly, second half


def load_series(bars: str):
    return add_indicators(data.load(bars))


def avg_ret(r: Result) -> float | None:
    return sum(t.ret for t in r.trades) / len(r.trades) if r.trades else None


def fmt_ret(r: Result) -> str:
    a = avg_ret(r)
    return "    -    " if a is None else f"{a * 100:+6.1f}% {len(r.trades):>3}"


# Edge test: every signal taken at a tiny fixed size, so the account's
# ups and downs (floor, day-trade limit) never decide which trades happen.
EDGE = Rules(start=1_000_000, floor=0, bet_pct=0.001, pdt=False)
EXITS = {"stops": True, "no stop": False}


def scorecard(o: argparse.Namespace) -> None:
    s5, s1 = load_series("5m"), load_series("1h")
    base, high = COST_SCENARIOS["base"], COST_SCENARIOS["high"]
    print(f"Data: 5-minute bars {s5.days[0].date} to {s5.days[-1].date} "
          f"({sum(d.tradable for d in s5.days)} days); hourly bars "
          f"{s1.days[0].date} to {s1.days[-1].date} "
          f"({sum(d.tradable for d in s1.days)} days).")
    print("Option prices are modeled (Black-Scholes on VXN), not real quotes.\n")

    print("1. EDGE: average return per trade on the premium paid, after costs,"
          " and number of trades")
    print("   (every signal taken; an edge must be positive in every column)\n")
    head = (f"   {'strategy':<11}{'exits':<9}{'5m 60 days':>12}{'1h 2024-25':>12}"
            f"{'1h 2025-26':>12}{'IV x0.7':>12}{'IV x1.2':>12}"
            f"{'high costs':>12}   edge?")
    print(head)
    verdicts = {}
    for name, st in STRATEGIES.items():
        for exits, stops in EXITS.items():
            er = replace(EDGE, use_stops=stops)
            cols = [
                run(s5, st, er, base, o.iv),
                run(s1, st, er, base, o.iv, *DEV),
                run(s1, st, er, base, o.iv, *HOLDOUT),
                run(s1, st, er, base, o.iv * 0.7, *HOLDOUT),
                run(s1, st, er, base, o.iv * 1.2, *HOLDOUT),
                run(s1, st, er, high, o.iv, *HOLDOUT),
            ]
            avgs = [avg_ret(r) for r in cols]
            ok = all(a is not None and a > 0 for a in avgs) and name != "coin_flip"
            verdicts[(name, exits)] = ok
            print(f"   {name:<11}{exits:<9}" + "".join(f"{fmt_ret(r):>12}" for r in cols)
                  + f"   {'YES' if ok else 'no'}")

    print(f"\n2. YOUR ACCOUNT: {tb.money(o.rules.start)} start, "
          f"{o.rules.bet_pct:.0%} bets, {tb.money(o.rules.floor)} floor, "
          f"{'3 day trades per 5 days' if o.rules.pdt else 'no day-trade limit'}, "
          "cash only\n")
    print(f"   {'strategy':<11}{'exits':<9}{'data':<14}{'trades':>7}{'won':>6}{'end':>11}"
          f"{'worst drop':>12}   skipped: day-trade limit / too pricey / floor")
    for name, st in STRATEGIES.items():
        for (exits, stops), (label, s) in (
                (e, d) for e in EXITS.items()
                for d in (("5m 60 days", s5), ("1h 2024-26", s1))):
            r = run(s, st, replace(o.rules, use_stops=stops), base, o.iv)
            won = sum(t.net > 0 for t in r.trades)
            k = r.skipped
            print(f"   {name:<11}{exits:<9}{label:<14}{len(r.trades):>7}"
                  f"{(won / len(r.trades) * 100 if r.trades else 0):>5.0f}%"
                  f"{tb.money(r.end):>11}{-r.max_drawdown * 100:>11.0f}%"
                  f"{k['pdt']:>13} / {k['too_expensive']} / {k['floor']}")
    good = [f"{n} ({e})" for (n, e), ok in verdicts.items() if ok]
    print()
    if good:
        print(f"Made money in every edge test: {', '.join(good)}.")
        print("Full report and the $1M check:  python run_backtest.py <strategy>")
    else:
        print("No strategy made money in every edge test, so none has a proven edge.")


def single(o: argparse.Namespace) -> None:
    if o.spec:
        from generator import load_spec
        st, overrides = load_spec(o.spec)
        o.rules = replace(o.rules, **overrides)
    else:
        st = STRATEGIES[o.strategy]
    s = load_series(o.bars)
    start = date.fromisoformat(o.start) if o.start else None
    end = date.fromisoformat(o.end) if o.end else None
    r = run(s, st, o.rules, COST_SCENARIOS[o.costs], o.iv, start, end)
    print(f"{st.name}: {st.summary}\n")
    print(f"{o.bars} bars, {r.days} trading days, IV {o.iv:g}x VXN, "
          f"{o.costs} costs, {o.rules.bet_pct:.0%} bets, "
          f"{'stops' if o.rules.use_stops else 'no stop'}, "
          f"{'PDT limit on' if o.rules.pdt else 'no PDT limit'}. "
          f"Skipped: {r.skipped['pdt']} day-trade limit, "
          f"{r.skipped['too_expensive']} too pricey, {r.skipped['floor']} floor.\n")
    if o.list:
        print(f"{'date':<11}{'in':>6}{'out':>6} {'type':<5}{'strike':>7}{'qty':>4}"
              f"{'entry':>7}{'exit':>7}{'net':>10}  why in / why out")
        for t in r.trades:
            print(f"{t.day!s:<11}{t.entry_time:>6}{t.exit_time:>6} {t.kind:<5}"
                  f"{t.strike:>7g}{t.qty:>4}{t.entry:>7.2f}{t.exit:>7.2f}"
                  f"{tb.money(t.net, cents=True, sign=True):>10}  "
                  f"{t.reason} / {t.exit_reason}")
        print()
    # Hand the trades to the trade backtester for the stats and the goal check.
    trades = [to_tb_trade(n, t) for n, t in enumerate(r.trades, 1)]
    opts = tb.parse_args(["--start", str(o.rules.start), "--target", str(o.target),
                          "--floor", str(o.rules.floor), "--no-numpy"]
                         if tb.np is None else
                         ["--start", str(o.rules.start), "--target", str(o.target),
                          "--floor", str(o.rules.floor)])
    opts.all = False
    tb.report(trades, [], opts)


def to_tb_trade(n: int, t) -> "tb.Trade":
    return tb.Trade(line=n, text="", date=str(t.day), day=None, time=t.entry_time,
                    symbol="QQQ", contract=f"{t.strike:g}{t.kind[0].upper()}",
                    kind=t.kind, qty=t.qty, entry=t.entry, exit=t.exit,
                    fees=t.fees, net=t.net, cost=t.cost, ret=t.ret)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("strategy", nargs="?", choices=sorted(STRATEGIES),
                    help="one strategy for a full report (default: scorecard)")
    ap.add_argument("--bars", choices=("5m", "1h"), default="5m")
    ap.add_argument("--start", help="first day, e.g. 2025-07-01")
    ap.add_argument("--end", help="last day")
    ap.add_argument("--iv", type=float, default=1.0,
                    help="implied volatility = this x VXN (default 1.0)")
    ap.add_argument("--costs", choices=sorted(COST_SCENARIOS), default="base")
    ap.add_argument("--account", type=float, default=Rules.start)
    ap.add_argument("--bet", type=float, default=Rules.bet_pct * 100,
                    help="%% of the account per trade (default 15)")
    ap.add_argument("--floor", type=float, default=Rules.floor)
    ap.add_argument("--no-pdt", action="store_true",
                    help="no 3-day-trades-per-5-days limit (only if Schwab "
                         "confirms it doesn't apply, or the account is $25k+)")
    ap.add_argument("--target", type=float, default=1_000_000)
    ap.add_argument("--no-stop", action="store_true",
                    help="no stop/target/trail: only the strategy's exit and 15:45")
    ap.add_argument("--list", action="store_true", help="list every trade")
    ap.add_argument("--spec", help="a saved strategy, e.g. found/keepers/r1-123.json")
    o = ap.parse_args(argv)
    o.rules = Rules(start=o.account, bet_pct=o.bet / 100, floor=o.floor,
                    pdt=not o.no_pdt, use_stops=not o.no_stop)
    if o.strategy or o.spec:
        single(o)
    else:
        scorecard(o)
    return 0


if __name__ == "__main__":
    sys.exit(main())
