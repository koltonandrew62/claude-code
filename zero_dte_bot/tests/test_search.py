"""Tests for generator.py and search.py.  Run:  python -m unittest discover -s tests -v"""
import json
import os
import random
import sys
import tempfile
import unittest
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import data                                                    # noqa: E402
import generator as g                                          # noqa: E402
import search                                                  # noqa: E402
from rules import Rules                                        # noqa: E402
from strategies import add_indicators                          # noqa: E402
from test_bot import make_series                               # noqa: E402


class Generator(unittest.TestCase):
    def test_specs_are_valid_and_repeatable(self):
        a = [g.random_spec(random.Random(5), f"x{n}") for n in range(3)]
        b = [g.random_spec(random.Random(5), f"x{n}") for n in range(3)]
        self.assertEqual(a, b)
        rnd = random.Random(1)
        for n in range(500):
            spec = g.random_spec(rnd, str(n))
            lo, hi = spec["window"]
            self.assertTrue(600 <= lo <= hi <= 900, spec)
            self.assertTrue(1 <= len(spec["conditions"]) <= 3)
            for name, *p in spec["conditions"]:
                self.assertIn(name, g.CONDITIONS)
                self.assertEqual(len(p), 1 if g.CONDITIONS[name] else 0)
            Rules(**spec["rules"])                       # valid rule settings
            self.assertTrue(g.describe(spec))
            json.loads(json.dumps(spec))                 # saves as JSON

    def test_conditions_on_a_rising_day(self):
        s = make_series(days=2, path=lambda d, k: 600 + 0.3 * k + (30 if d.day > 5 else 0))
        i = s.days[1].first + 40                         # 12:50 on a strong up day
        for cond in (["vwap_side"], ["ema_side"], ["from_open", 0.25], ["near_extreme", 0.1],
                     ["rsi_strong", 70], ["or_break", 30], ["or_break", 60], ["pd_break"]):
            self.assertTrue(g.check(cond, s, i, True), cond)
            self.assertFalse(g.check(cond, s, i, False), cond)
        s.days[1].open = s.days[1].prev_close * 1.01     # a 1% gap up
        self.assertTrue(g.check(["gap", 0.008], s, i, True))
        self.assertFalse(g.check(["gap", 0.008], s, i, False))
        s.days[1].open = s.days[1].prev_close * 0.99
        self.assertTrue(g.check(["gap", 0.008], s, i, False))

    def test_opening_range_not_known_until_it_ends(self):
        s = make_series(days=1)
        for i, b in enumerate(s.bars):
            ends = b.minute + 5
            self.assertEqual(s.or_hi[30][i] is None, ends <= 600, b.t)
            self.assertEqual(s.or_hi[60][i] is None, ends <= 630, b.t)

    def test_generated_strategies_never_look_ahead(self):
        full = make_series(days=5, seed=11)
        vxn = {d.date - timedelta(days=k): 25.0 for d in full.days for k in range(2)}
        rnd = random.Random(3)
        specs = [g.random_spec(rnd, str(n)) for n in range(40)]
        for i in range(60, len(full.bars) - 1, 4):
            cut = add_indicators(data.Series("QQQ", 5, full.bars[:i + 1]).build_days(vxn))
            for spec in specs:
                st = g.GeneratedStrategy(spec)
                a, b = st.signal(full, i), st.signal(cut, i)
                self.assertEqual((a.kind, a.reason) if a else None,
                                 (b.kind, b.reason) if b else None, (spec, i))

    def test_saved_spec_loads_back_the_same(self):
        spec = g.random_spec(random.Random(9), "keep-me")
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "k.json")
            with open(path, "w") as fh:
                json.dump({"spec": spec}, fh)
            st, rules = g.load_spec(path)
        self.assertEqual((st.spec, rules), (spec, spec["rules"]))


class SearchBot(unittest.TestCase):
    def test_confirm_bar_rises_with_tries(self):
        self.assertAlmostEqual(search.confirm_bar(1), 1.645, places=3)
        bars = [search.confirm_bar(n) for n in (1, 10, 100, 1000, 100_000)]
        self.assertEqual(bars, sorted(bars))
        self.assertGreater(search.confirm_bar(100_000), 4.8)

    def test_counts_carry_over_between_runs(self):
        s = make_series(days=3)
        with tempfile.TemporaryDirectory() as d:
            a = search.Search(Rules(), state_dir=d, h1=s, m5=s)
            a.run(None, 7, seed=1, say=lambda *x: None)
            b = search.Search(Rules(), state_dir=d, h1=s, m5=s)
            self.assertEqual(b.state["tested"], 7)
            b.run(None, 5, seed=2, say=lambda *x: None)
            self.assertEqual(b.state["tested"], 12)
            self.assertEqual(sum(b.state["stages"].values()), 12)
            self.assertEqual(b.state["runs"], 2)

    def test_leaderboard_keeps_the_most_profitable(self):
        s = make_series(days=3)
        rnd = random.Random(2)

        def fake(avg, n=50):
            return {"conf_avg": avg, "conf_n": n, "conf_t": 1.0, "conf_win": 0.5,
                    "train_avg": 0.01, "train_n": 50, "final_avg": 0.0, "final_n": 0,
                    "dearer_avg": 0.0, "costly_avg": 0.0, "acct_end": 1400.0,
                    "acct_trades": 0, "acct_drawdown": 0.0, "p_1m": 0.0}

        with tempfile.TemporaryDirectory() as d:
            sb = search.Search(Rules(), state_dir=d, h1=s, m5=s)
            avgs = [rnd.uniform(-0.4, 0.1) for _ in range(search.BOARD + 15)]
            for n, avg in enumerate(avgs):
                sb.rank(g.random_spec(rnd, f"s{n}"), fake(avg))
            sb.rank(g.random_spec(rnd, "lucky"), fake(5.0, n=search.MIN_TRADES - 1))
            got = [e["result"]["conf_avg"] for e in sb.board]
            self.assertEqual(got, sorted(avgs, reverse=True)[:search.BOARD])
            files = sorted(os.listdir(os.path.join(d, "best")))
            self.assertEqual(files, sorted(e["spec"]["id"] + ".json" for e in sb.board))
            st, _ = g.load_spec(os.path.join(d, "best", files[0]))   # loads with --spec
            self.assertTrue(st.summary)
            sb.save()
            again = search.Search(Rules(), state_dir=d, h1=s, m5=s)
            self.assertEqual(again.board, sb.board)
            self.assertIn(sb.board[0]["spec"]["id"], again.board_report())

    def test_random_walk_market_never_produces_a_keeper(self):
        # A market with no pattern at all, covering the search's date ranges.
        rnd = random.Random(4)
        bars, vxn = [], {}
        d, price = date(2024, 1, 2), 500.0
        while d <= date(2026, 12, 4):
            vxn[d] = 22.0
            if d.weekday() < 5:
                for k in range(7):                       # hourly: 9:30 .. 15:30
                    t = data.datetime.combine(d, data.datetime.min.time()) + \
                        timedelta(minutes=570 + 60 * k)
                    o, c = price, price * (1 + rnd.gauss(0, 0.004))
                    bars.append(data.Bar(t, o, max(o, c) * 1.001, min(o, c) * 0.999, c, 1e6))
                    price = c
            d += timedelta(days=1)
        h1 = add_indicators(data.Series("QQQ", 60, bars).build_days(vxn))
        m5 = make_series(days=20, seed=4)
        with tempfile.TemporaryDirectory() as tmp:
            sb = search.Search(Rules(), state_dir=tmp, h1=h1, m5=m5)
            sb.run(None, 60, seed=8, say=lambda *x: None)
            self.assertEqual(sb.state["stages"]["KEPT"], 0)
            self.assertEqual(os.listdir(os.path.join(tmp, "keepers")), [])
            self.assertGreater(sb.state["stages"]["training"], 0)


if __name__ == "__main__":
    unittest.main()
