#!/usr/bin/env python3
"""Strategy search bot: makes random 0DTE strategies nonstop, backtests each
one, trashes it if it loses or can't reach the goal, and keeps it only if it
could turn $1,400 into $1,000,000 in a year.

    python search.py                    run until Ctrl+C
    python search.py --minutes 30       run for 30 minutes
    python search.py --status           what has been found so far

Each strategy must pass, in order (the first failure trashes it):
  1. TRAINING   hourly bars 2024-01 .. 2025-03: at least 40 trades and the
                average trade makes money.
  2. CONFIRM    hourly bars 2025-04 .. 2026-09-10, which the search never
                picks on: at least 40 trades, and the average trade beats a
                bar that rises with the number of strategies that have
                reached this step (so luck can't sneak through after
                thousands of tries), and still makes money with options 20%
                dearer and with high trading costs.
  3. FINAL      5-minute bars, the last 60 days: still makes money.
  4. ACCOUNT    $1,400 with your rules (15% bets, $950 floor, day-trade
                limit, cash only) from 2025-04 on: ends above $1,400.
  5. $1M        its confirmed and final trades, replayed for a year at the
                pace the day-trade limit allows, with bets up to 50%: at
                least half of 2,000 simulated years reach $1,000,000, and
                the average trade is above zero even at the low end of its
                95% range.

Keepers go to found/keepers/<id>.json (use with  run_backtest.py --spec  and
live.py --spec). The counts carry over between runs (found/state.json),
because the bar in step 2 must know every strategy ever tried.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import statistics
import sys
import time
from dataclasses import replace
from datetime import date, datetime
from statistics import NormalDist

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "trade_backtester"))

import backtest as tb                              # noqa: E402
import data                                        # noqa: E402
from engine import run                             # noqa: E402
from generator import GeneratedStrategy, describe, random_spec   # noqa: E402
from pricing import COST_SCENARIOS                 # noqa: E402
from rules import Rules                            # noqa: E402
from strategies import add_indicators              # noqa: E402

FOUND = os.path.join(HERE, "found")
TRAIN = (date(2024, 1, 1), date(2025, 3, 31))
CONFIRM = (date(2025, 4, 1), date(2026, 9, 10))
MIN_TRADES = 40
EDGE = Rules(start=1_000_000, floor=0, bet_pct=0.001, pdt=False)
STAGES = ["training", "confirm", "final", "account", "$1M", "KEPT"]
STAGE_TEXT = {
    "training": "lost money in training",
    "confirm": "failed confirmation on unseen data",
    "final": "lost money in the final 60 days",
    "account": "lost money for the $1,400 account",
    "$1M": "profitable, but can't reach $1M in a year",
    "KEPT": "KEPT",
}


def mean_t(rets: list[float]) -> tuple[float, float]:
    if len(rets) < 2:
        return (rets[0] if rets else 0.0), 0.0
    m, sd = statistics.fmean(rets), statistics.stdev(rets)
    return m, (m / (sd / math.sqrt(len(rets))) if sd > 0 else math.inf)


def confirm_bar(tries: int, alpha: float = 0.05) -> float:
    """t-stat a strategy needs on the confirm data after `tries` strategies
    have been judged there (Bonferroni: luck passes at most alpha overall)."""
    return NormalDist().inv_cdf(1 - alpha / max(1, tries))


class Search:
    def __init__(self, account: Rules, target: float = 1_000_000, state_dir: str = FOUND,
                 h1=None, m5=None):
        self.account, self.target, self.dir = account, target, state_dir
        os.makedirs(os.path.join(state_dir, "keepers"), exist_ok=True)
        self.h1 = h1 or add_indicators(data.load("1h"))
        self.m5 = m5 or add_indicators(data.load("5m"))
        self.base, self.high = COST_SCENARIOS["base"], COST_SCENARIOS["high"]
        self.state_path = os.path.join(state_dir, "state.json")
        self.state = {"tested": 0, "confirm_tries": 0, "final_tries": 0,
                      "stages": {k: 0 for k in STAGES}, "runs": 0}
        if os.path.exists(self.state_path):
            with open(self.state_path) as fh:
                self.state.update(json.load(fh))

    def save(self) -> None:
        tmp = self.state_path + ".tmp"
        with open(tmp, "w") as fh:
            json.dump(self.state, fh, indent=1)
        os.replace(tmp, self.state_path)

    def evaluate(self, spec: dict) -> tuple[str, str]:
        """(stage it stopped at, one-line reason)."""
        st = GeneratedStrategy(spec)
        er = replace(EDGE, **spec["rules"])

        # 1. training
        rets = [t.ret for t in run(self.h1, st, er, self.base, 1.0, *TRAIN).trades]
        m, _ = mean_t(rets)
        if len(rets) < MIN_TRADES or m <= 0:
            return "training", f"{len(rets)} trades, {m:+.1%}/trade"

        # 2. confirm, on data the search never picks on
        self.state["confirm_tries"] += 1
        bar = confirm_bar(self.state["confirm_tries"])
        rc = run(self.h1, st, er, self.base, 1.0, *CONFIRM)
        rets_c = [t.ret for t in rc.trades]
        m, t = mean_t(rets_c)
        if len(rets_c) < MIN_TRADES or t < bar:
            return "confirm", f"{len(rets_c)} trades, {m:+.1%}/trade, t {t:.1f} < {bar:.1f}"
        for costs, iv in ((self.base, 1.2), (self.high, 1.0)):
            m2, _ = mean_t([x.ret for x in run(self.h1, st, er, costs, iv, *CONFIRM).trades])
            if m2 <= 0:
                return "confirm", f"loses with dearer options or high costs ({m2:+.1%})"

        # 3. final 60 days of 5-minute bars
        self.state["final_tries"] += 1
        rets_f = [x.ret for x in run(self.m5, st, er, self.base, 1.0).trades]
        mf, _ = mean_t(rets_f)
        if not rets_f or mf <= 0:
            return "final", f"{len(rets_f)} trades, {mf:+.1%}/trade"

        # 4. the real account
        acct = run(self.h1, st, replace(self.account, **spec["rules"]), self.base, 1.0,
                   CONFIRM[0], None)
        if acct.end <= self.account.start:
            return "account", f"$1,400 -> {tb.money(acct.end)}"

        # 5. $1M in a year
        rets_all = rets_c + rets_f
        days = sum(1 for d in self.h1.days if CONFIRM[0] <= d.date <= CONFIRM[1] and d.tradable)
        per_day = len(rets_c) / max(days, 1)
        if self.account.pdt:
            per_day = min(per_day, self.account.pdt_limit / self.account.pdt_window_days)
        n = max(1, round(per_day * 252))
        m, t = mean_t(rets_all)
        low = m - 1.96 * statistics.stdev(rets_all) / math.sqrt(len(rets_all))
        k = tb.kelly(rets_all)
        bets = sorted({0.05, 0.10, 0.15, 0.25, 0.50} | ({min(k, 0.5)} if k else set()))
        best = max((tb.project(rets_all, b, n, self.account.start, self.target,
                               self.account.floor) for b in bets), key=lambda p: p.p_target)
        info = (f"{len(rets_all)} trades {m:+.1%}/trade, {n} trades/yr, best bet "
                f"{best.bet:.0%}: median {tb.money(best.median_end)}, "
                f"{best.p_target:.0%} reach $1M")
        if best.p_target < 0.5 or low <= 0:
            return "$1M", info
        return "KEPT", info

    def keep(self, spec: dict, info: str) -> str:
        path = os.path.join(self.dir, "keepers", f"{spec['id']}.json")
        with open(path, "w") as fh:
            json.dump({"spec": spec, "summary": describe(spec), "result": info,
                       "found": datetime.now().isoformat(timespec="seconds"),
                       "strategies_tested_before_it": self.state["tested"],
                       "confirm_tries": self.state["confirm_tries"]}, fh, indent=1)
        return path

    def run(self, seconds: float | None, max_count: int | None, seed: int | None,
            say=print) -> None:
        self.state["runs"] += 1
        run_no = self.state["runs"]
        rnd = random.Random(seed if seed is not None else time.time_ns())
        start = time.time()
        last_print = 0.0
        made = 0
        try:
            while True:
                if seconds is not None and time.time() - start >= seconds:
                    break
                if max_count is not None and made >= max_count:
                    break
                spec = random_spec(rnd, f"r{run_no}-{made + 1}")
                stage, info = self.evaluate(spec)
                made += 1
                self.state["tested"] += 1
                self.state["stages"][stage] += 1
                if stage == "KEPT":
                    path = self.keep(spec, info)
                    say(f"\n*** KEPT {spec['id']}: {describe(spec)}\n    {info}\n    saved {path}\n")
                elif STAGES.index(stage) >= 2:
                    say(f"  {spec['id']} got to step {STAGES.index(stage) + 1} "
                        f"then trashed ({STAGE_TEXT[stage]}): {info}")
                now = time.time()
                if now - last_print >= 2:
                    last_print = now
                    rate = made / max(now - start, 1e-9)
                    say(self.status_line(rate) + f"\n    last: {describe(spec)} -> "
                        f"{STAGE_TEXT[stage]} ({info})")
                    self.save()
        except KeyboardInterrupt:
            pass
        self.save()
        rate = made / max(time.time() - start, 1e-9)
        say("\n" + self.status_line(rate))

    def status_line(self, rate: float | None = None) -> str:
        s = self.state
        kept = s["stages"]["KEPT"]
        parts = " | ".join(f"{STAGE_TEXT[k]} {s['stages'][k]:,}" for k in STAGES[:-1])
        speed = f" | {rate:.1f}/s" if rate is not None else ""
        return (f"Tested {s['tested']:,} | trashed {s['tested'] - kept:,} | KEPT {kept}"
                f"{speed}\n    {parts}\n    confirm bar now t >= "
                f"{confirm_bar(s['confirm_tries'] + 1):.2f}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--minutes", type=float, help="stop after this long")
    ap.add_argument("--count", type=int, help="stop after this many strategies")
    ap.add_argument("--seed", type=int, help="repeatable run")
    ap.add_argument("--status", action="store_true", help="show counts and keepers")
    ap.add_argument("--account", type=float, default=Rules.start)
    ap.add_argument("--target", type=float, default=1_000_000)
    ap.add_argument("--no-pdt", action="store_true",
                    help="no day-trade limit (only if Schwab says it doesn't apply)")
    o = ap.parse_args(argv)
    for name in ("QQQ_1h", "QQQ_5m", "VXN_1d"):
        if not os.path.exists(os.path.join(data.DATA_DIR, name + ".csv")):
            print("Downloading price data first...")
            data.update()
            break
    account = Rules(start=o.account, pdt=not o.no_pdt)
    search = Search(account, o.target)
    if o.status:
        print(search.status_line())
        for f in sorted(os.listdir(os.path.join(FOUND, "keepers"))):
            with open(os.path.join(FOUND, "keepers", f)) as fh:
                k = json.load(fh)
            print(f"KEPT {k['spec']['id']}: {k['summary']}\n    {k['result']}")
        return 0
    print("Searching. Ctrl+C to stop; counts are saved.\n")
    search.run(o.minutes * 60 if o.minutes else None, o.count, o.seed)
    return 0


if __name__ == "__main__":
    sys.exit(main())
