#!/usr/bin/env python3
"""Strategy search bot: makes random 0DTE strategies nonstop, backtests each
one, trashes it if it loses or can't reach the goal, and keeps it only if it
could turn $1,400 into $1,000,000 in a year.

    python search.py                    run until Ctrl+C
    python search.py --minutes 30       run for 30 minutes
    python search.py --status           what has been found so far
    python search.py --best             the most profitable strategies so far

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

Every strategy that passes training also goes through all the later tests,
and the 20 with the best average trade on the CONFIRM data make the
leaderboard (found/leaderboard.json, one file each in found/best/). That
data played no part in creating them, but picking the best of thousands
there still favors luck: the "last 60 days" column is the one test none of
them has been chosen on.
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
BOARD = 20                      # strategies kept on the leaderboard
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
        for sub in ("keepers", "best"):
            os.makedirs(os.path.join(state_dir, sub), exist_ok=True)
        self.h1 = h1 or add_indicators(data.load("1h"))
        self.m5 = m5 or add_indicators(data.load("5m"))
        self.base, self.high = COST_SCENARIOS["base"], COST_SCENARIOS["high"]
        self.confirm_days = sum(1 for d in self.h1.days
                                if CONFIRM[0] <= d.date <= CONFIRM[1] and d.tradable)
        self.state_path = os.path.join(state_dir, "state.json")
        self.board_path = os.path.join(state_dir, "leaderboard.json")
        self.state = {"tested": 0, "confirm_tries": 0, "final_tries": 0,
                      "stages": {k: 0 for k in STAGES}, "runs": 0}
        if os.path.exists(self.state_path):
            with open(self.state_path) as fh:
                self.state.update(json.load(fh))
        self.board: list[dict] = []
        if os.path.exists(self.board_path):
            with open(self.board_path) as fh:
                self.board = json.load(fh)

    def save(self) -> None:
        for path, obj in ((self.state_path, self.state), (self.board_path, self.board)):
            tmp = path + ".tmp"
            with open(tmp, "w") as fh:
                json.dump(obj, fh, indent=1)
            os.replace(tmp, path)

    def evaluate(self, spec: dict) -> tuple[str, str]:
        """(stage it stopped at, one-line reason)."""
        st = GeneratedStrategy(spec)
        er = replace(EDGE, **spec["rules"])

        # 1. training
        rets = [t.ret for t in run(self.h1, st, er, self.base, 1.0, *TRAIN).trades]
        m, _ = mean_t(rets)
        if len(rets) < MIN_TRADES or m <= 0:
            return "training", f"{len(rets)} trades, {m:+.1%}/trade"

        # Past training, every test is run, so the leaderboard (--best) can
        # rank the most profitable strategies even when none is kept.
        self.state["confirm_tries"] += 1
        bar = confirm_bar(self.state["confirm_tries"])
        p = self.profile(st, er, spec, rets)
        self.rank(spec, p)

        # 2. confirm, on data the search never picks on
        if p["conf_n"] < MIN_TRADES or p["conf_t"] < bar:
            return "confirm", (f"{p['conf_n']} trades, {p['conf_avg']:+.1%}/trade, "
                               f"t {p['conf_t']:.1f} < {bar:.1f}")
        worst = min(p["dearer_avg"], p["costly_avg"])
        if worst <= 0:
            return "confirm", f"loses with dearer options or high costs ({worst:+.1%})"

        # 3. final 60 days of 5-minute bars
        self.state["final_tries"] += 1
        if not p["final_n"] or p["final_avg"] <= 0:
            return "final", f"{p['final_n']} trades, {p['final_avg']:+.1%}/trade"

        # 4. the real account
        if p["acct_end"] <= self.account.start:
            return "account", f"{tb.money(self.account.start)} -> {tb.money(p['acct_end'])}"

        # 5. $1M in a year
        info = (f"{p['all_n']} trades {p['all_avg']:+.1%}/trade, {p['per_year']} trades/yr, "
                f"best bet {p['best_bet']:.0%}: median {tb.money(p['median_end'])}, "
                f"{p['p_1m']:.0%} reach {tb.money(self.target)}")
        if p["p_1m"] < 0.5 or p["all_low"] <= 0:
            return "$1M", info
        return "KEPT", info

    def profile(self, st: GeneratedStrategy, er: Rules, spec: dict,
                train_rets: list[float]) -> dict:
        """Every test after training, as plain numbers."""
        h1 = self.h1
        rets_c = [t.ret for t in run(h1, st, er, self.base, 1.0, *CONFIRM).trades]
        mc, tc = mean_t(rets_c)
        dearer = mean_t([x.ret for x in run(h1, st, er, self.base, 1.2, *CONFIRM).trades])[0]
        costly = mean_t([x.ret for x in run(h1, st, er, self.high, 1.0, *CONFIRM).trades])[0]
        rets_f = [x.ret for x in run(self.m5, st, er, self.base, 1.0).trades]
        mf, _ = mean_t(rets_f)
        acct = run(h1, st, replace(self.account, **spec["rules"]), self.base, 1.0,
                   CONFIRM[0], None)

        # $1M in a year: the confirm and final trades replayed at the pace the
        # day-trade limit allows, at the best bet size up to 50%.
        rets_all = rets_c + rets_f
        per_day = len(rets_c) / max(self.confirm_days, 1)
        if self.account.pdt:
            per_day = min(per_day, self.account.pdt_limit / self.account.pdt_window_days)
        n = max(1, round(per_day * 252))
        ma, _ = mean_t(rets_all)
        sd = statistics.stdev(rets_all) if len(rets_all) > 1 else 0.0
        low = ma - 1.96 * sd / math.sqrt(len(rets_all)) if rets_all else 0.0
        p_1m, best_bet, median_end = 0.0, 0.0, 0.0
        if ma > 0:
            k = tb.kelly(rets_all)
            bets = sorted({0.05, 0.10, 0.15, 0.25, 0.50} | ({min(k, 0.5)} if k else set()))
            best = max((tb.project(rets_all, b, n, self.account.start, self.target,
                                   self.account.floor) for b in bets),
                       key=lambda pr: (pr.p_target, pr.median_end))
            p_1m, best_bet, median_end = best.p_target, best.bet, best.median_end
        return {
            "train_n": len(train_rets), "train_avg": mean_t(train_rets)[0],
            "conf_n": len(rets_c), "conf_avg": mc, "conf_t": tc,
            "conf_win": sum(r > 0 for r in rets_c) / len(rets_c) if rets_c else 0.0,
            "dearer_avg": dearer, "costly_avg": costly,
            "final_n": len(rets_f), "final_avg": mf,
            "acct_end": acct.end, "acct_trades": len(acct.trades),
            "acct_drawdown": acct.max_drawdown,
            "all_n": len(rets_all), "all_avg": ma, "all_low": low, "per_year": n,
            "p_1m": p_1m, "best_bet": best_bet, "median_end": median_end,
        }

    def rank(self, spec: dict, p: dict) -> None:
        """Leaderboard: the BOARD strategies with the best average trade on the
        confirm data (at least MIN_TRADES trades there). Each is saved to
        found/best/<id>.json so it can be backtested or traded with --spec."""
        if p["conf_n"] < MIN_TRADES:
            return
        board = self.board
        entry = {"spec": spec, "summary": describe(spec), "result": p}
        board.append(entry)
        board.sort(key=lambda e: e["result"]["conf_avg"], reverse=True)
        dropped = board[BOARD:]
        del board[BOARD:]
        best_dir = os.path.join(self.dir, "best")
        if any(e is entry for e in board):
            with open(os.path.join(best_dir, f"{spec['id']}.json"), "w") as fh:
                json.dump(entry, fh, indent=1)
        for e in dropped:
            path = os.path.join(best_dir, f"{e['spec']['id']}.json")
            if os.path.exists(path):
                os.remove(path)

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
                top = self.board[0]["spec"]["id"] if self.board else None
                stage, info = self.evaluate(spec)
                if self.board and self.board[0]["spec"]["id"] != top:
                    say("  NEW MOST PROFITABLE: " + self.board_line(self.board[0]))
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
        best = ("\n    most profitable so far: " + self.board_line(self.board[0])
                if self.board else "")
        return (f"Tested {s['tested']:,} | trashed {s['tested'] - kept:,} | KEPT {kept}"
                f"{speed}\n    {parts}\n    confirm bar now t >= "
                f"{confirm_bar(s['confirm_tries'] + 1):.2f}{best}")

    def board_line(self, e: dict) -> str:
        r = e["result"]
        return (f"{e['spec']['id']} {r['conf_avg']:+.1%}/trade on unseen data "
                f"({r['conf_n']} trades, t {r['conf_t']:.1f})")

    def board_report(self, top: int = 10) -> str:
        if not self.board:
            return "No strategy has passed training yet."
        rows = [f"Most profitable strategies, by average trade on the unseen 2025-04 .. "
                f"2026-09 data (top {min(top, len(self.board))} of {len(self.board)}):", ""]
        for n, e in enumerate(self.board[:top], 1):
            r = e["result"]
            last = (f"{r['final_avg']:+.1%} ({r['final_n']})" if r["final_n"]
                    else "no trades")
            rows += [
                f"#{n}  {e['spec']['id']}: {e['summary']}",
                f"    training {r['train_avg']:+.1%}/trade ({r['train_n']}) | unseen "
                f"{r['conf_avg']:+.1%} ({r['conf_n']}, {r['conf_win']:.0%} win, t "
                f"{r['conf_t']:.1f}) | last 60 days {last}",
                f"    options 20% dearer {r['dearer_avg']:+.1%} | high costs "
                f"{r['costly_avg']:+.1%} | {tb.money(self.account.start)} from 2025-04 -> "
                f"{tb.money(r['acct_end'])} ({r['acct_trades']} trades, max drawdown "
                f"{r['acct_drawdown']:.0%}) | reach {tb.money(self.target)}: {r['p_1m']:.0%}",
                f"    file: {os.path.relpath(os.path.join(self.dir, 'best', e['spec']['id'] + '.json'))}",
                ""]
        rows.append(f"To beat luck after {self.state['confirm_tries']:,} tries a strategy "
                    f"needs t >= {confirm_bar(self.state['confirm_tries']):.2f} on the unseen "
                    f"data.")
        return "\n".join(rows)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--minutes", type=float, help="stop after this long")
    ap.add_argument("--count", type=int, help="stop after this many strategies")
    ap.add_argument("--seed", type=int, help="repeatable run")
    ap.add_argument("--status", action="store_true", help="show counts and keepers")
    ap.add_argument("--best", type=int, nargs="?", const=10, metavar="N",
                    help="show the N most profitable strategies so far (default 10)")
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
    if o.best:
        print(search.board_report(o.best))
        return 0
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
