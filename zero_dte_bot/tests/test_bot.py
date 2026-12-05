"""Tests for the 0DTE backtester. Run:  python -m unittest discover -s tests -v

Uses made-up price data, so no download is needed."""
import math
import os
import random
import sys
import unittest
from dataclasses import replace
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import data                                           # noqa: E402
import engine                                         # noqa: E402
from pricing import Costs, bs_price, strike_for       # noqa: E402
from rules import Rules                               # noqa: E402
from strategies import (STRATEGIES, Signal, Strategy,  # noqa: E402
                        add_indicators, end_minute)


def make_series(days=30, seed=1, minutes=5, start=600.0, iv=25.0, path=None):
    """`days` trading days of QQQ-like bars: a random walk, or `path(day, k)`
    giving the close of bar k. VXN is `iv` on every calendar day."""
    rnd = random.Random(seed)
    bars, vxn = [], {}
    d = date(2026, 1, 5)
    price = start
    made = 0
    while made < days:
        vxn[d - timedelta(days=1)] = iv
        vxn[d] = iv
        if d.weekday() < 5:
            for k in range(390 // minutes):
                t = datetime.combine(d, datetime.min.time()) + timedelta(minutes=570 + k * minutes)
                o = price
                c = path(d, k) if path else o * (1 + rnd.gauss(0, 0.0015))
                bars.append(data.Bar(t, o, max(o, c) + 0.05, min(o, c) - 0.05, c, 1000))
                price = c
            made += 1
        d += timedelta(days=1)
    return add_indicators(data.Series("QQQ", minutes, bars).build_days(vxn))


class Fixed(Strategy):
    """Buys `kind` at the bar ending at `minute` every day."""
    name = "fixed"

    def __init__(self, kind="call", minute=10 * 60, invalid=None):
        self.kind, self.minute, self.inv = kind, minute, invalid

    def signal(self, s, i):
        if end_minute(s, i) == self.minute:
            return Signal(self.kind, "test", self.inv or (lambda s, j: False))
        return None


ROOMY = Rules(start=100_000, floor=0, bet_pct=0.01, pdt=False)


class Pricing(unittest.TestCase):
    def test_put_call_parity_and_expiry(self):
        c = bs_price("call", 600, 603, 120, 0.25)
        p = bs_price("put", 600, 603, 120, 0.25)
        self.assertAlmostEqual(c - p, 600 - 603, places=6)
        self.assertEqual(bs_price("call", 605, 600, 0, 0.25), 5)
        self.assertEqual(bs_price("put", 605, 600, 0, 0.25), 0)

    def test_value_falls_with_time_and_rises_with_iv(self):
        self.assertGreater(bs_price("call", 600, 601, 300, 0.2),
                           bs_price("call", 600, 601, 60, 0.2))
        self.assertGreater(bs_price("put", 600, 599, 300, 0.3),
                           bs_price("put", 600, 599, 300, 0.2))

    def test_strikes(self):
        self.assertEqual(strike_for("call", 600.4, 0), 600)
        self.assertEqual(strike_for("call", 600.4, 1), 601)
        self.assertEqual(strike_for("call", 600.6, 1), 601)
        self.assertEqual(strike_for("call", 600.6, 3), 603)
        self.assertEqual(strike_for("put", 600.6, 1), 600)
        self.assertEqual(strike_for("put", 600.4, 1), 600)
        self.assertEqual(strike_for("put", 600.4, 2), 599)

    def test_fills_round_against_you(self):
        c = Costs(min_spread=0.02, spread_pct=0.0, slippage=0.01)
        self.assertEqual(c.buy_price(2.001), 2.03)
        self.assertEqual(c.sell_price(2.009), 1.98)
        self.assertEqual(c.sell_price(0.01), 0.0)


class RulesTest(unittest.TestCase):
    def test_budget(self):
        r = Rules(start=1400, bet_pct=0.15, floor=950)
        self.assertAlmostEqual(r.budget(1400, 1400, 1400), 210)
        self.assertAlmostEqual(r.budget(1100, 1100, 1400), 150)   # floor room
        self.assertAlmostEqual(r.budget(1400, 100, 1400), 100)    # cash only
        self.assertEqual(r.budget(940, 940, 1400), 0)

    def test_rising_floor(self):
        r = Rules(start=1400, floor=950, floor_pct_of_high=0.75)
        self.assertEqual(r.floor_for(1400), 1050)
        self.assertEqual(r.floor_for(1000), 950)

    def test_pdt(self):
        r = Rules()
        self.assertFalse(r.pdt_blocked(1400, 2))
        self.assertTrue(r.pdt_blocked(1400, 3))
        self.assertFalse(r.pdt_blocked(25_000, 3))
        self.assertFalse(replace(r, pdt=False).pdt_blocked(1400, 9))

    def test_never_margin(self):
        with self.assertRaises(ValueError):
            Rules(no_margin=False)
        with self.assertRaises(ValueError):
            Rules(bet_pct=0.6)                      # over the 50% cap


class Data(unittest.TestCase):
    def test_eastern_time(self):
        # 2026-03-09 (after DST start): 14:30 UTC = 10:30 EDT
        self.assertEqual(data.utc_to_eastern(datetime(2026, 3, 9, 14, 30).replace(
            tzinfo=data.timezone.utc).timestamp()).hour, 10)
        # 2026-03-06 (before): 14:30 UTC = 09:30 EST
        self.assertEqual(data.utc_to_eastern(datetime(2026, 3, 6, 14, 30).replace(
            tzinfo=data.timezone.utc).timestamp()).hour, 9)

    def test_days_half_days_and_gaps(self):
        s = make_series(days=3)
        self.assertTrue(all(d.tradable for d in s.days))
        self.assertEqual(s.days[1].prev_close, s.bars[s.days[0].last].c)
        self.assertAlmostEqual(s.days[1].iv, 0.25)
        bars = [b for b in s.bars if not (b.t.date() == s.days[1].date and b.minute >= 13 * 60)]
        s2 = data.Series("QQQ", 5, bars).build_days()
        self.assertEqual((s2.days[1].close_minute, s2.days[1].tradable), (13 * 60, False))
        self.assertIsNone(s2.days[2].prev_close)     # no levels from a short day
        bars = [b for b in s.bars if not (b.t.date() == s.days[2].date and b.minute == 11 * 60)]
        self.assertFalse(data.Series("QQQ", 5, bars).build_days().days[2].tradable)


class Engine(unittest.TestCase):
    def rising(self):
        return make_series(days=2, path=lambda d, k: 600 + 0.2 * k)

    def test_enters_next_bar_open_and_exits_at_target(self):
        s = self.rising()
        r = engine.run(s, Fixed("call", 10 * 60), ROOMY, Costs())
        t = r.trades[0]
        self.assertEqual(t.entry_time, "10:00")                 # bar after the 9:55 bar
        signal_bar = next(b for b in s.bars if b.t.strftime("%H:%M") == "10:00")
        self.assertEqual(t.entry_spot, signal_bar.o)
        self.assertIn(t.exit_reason, ("target", "target (gap)"))
        self.assertGreater(t.net, 0)

    def test_flat_by_1545_without_stops(self):
        s = self.rising()
        r = engine.run(s, Fixed("call", 10 * 60), replace(ROOMY, use_stops=False))
        self.assertEqual({(t.exit_time, t.exit_reason) for t in r.trades},
                         {("15:45", "time")})

    def test_stop_and_strategy_exit(self):
        falling = make_series(days=1, path=lambda d, k: 600 - 0.1 * k)
        r = engine.run(falling, Fixed("call", 10 * 60), ROOMY)
        self.assertEqual(r.trades[0].exit_reason, "stop")
        self.assertLess(r.trades[0].net, 0)
        r = engine.run(falling, Fixed("call", 10 * 60, invalid=lambda s, j: True), ROOMY)
        self.assertEqual(r.trades[0].exit_reason, "strategy exit")

    def test_stop_wins_when_both_hit_in_one_bar(self):
        def path(d, k):
            return 600.0 if k < 7 else 600.0
        s = make_series(days=1, path=path)
        for i, b in enumerate(s.bars):                   # one wild bar after entry
            if b.t.strftime("%H:%M") == "10:30":
                s.bars[i] = data.Bar(b.t, b.o, b.o + 30, b.o - 30, b.o, b.v)
        r = engine.run(s, Fixed("call", 10 * 60), ROOMY)
        self.assertEqual((r.trades[0].exit_reason, r.trades[0].exit_time), ("stop", "10:35"))

    def test_pdt_allows_three_day_trades_in_five_days(self):
        s = make_series(days=10)
        r = engine.run(s, Fixed("call", 10 * 60), replace(ROOMY, start=10_000, bet_pct=0.2, pdt=True))
        days = [t.day for t in r.trades]
        idx = {d.date: n for n, d in enumerate(s.days)}
        for a in days:
            self.assertLessEqual(sum(1 for b in days if 0 <= idx[a] - idx[b] < 5), 3)
        self.assertGreaterEqual(len(days), 6)
        self.assertGreater(r.skipped["pdt"], 0)
        big = engine.run(s, Fixed("call", 10 * 60),
                         replace(ROOMY, start=100_000, bet_pct=0.05, pdt=True))
        self.assertEqual((big.skipped["pdt"], len(big.trades)), (0, 10))   # $25k+: no limit

    def test_never_spends_more_than_the_bet_or_breaks_the_floor(self):
        s = make_series(days=25, seed=3)
        rules = Rules(start=1400, bet_pct=0.15, floor=950)
        r = engine.run(s, Fixed("put", 10 * 60), rules)
        equity = 1400.0
        for t in r.trades:
            self.assertLessEqual(t.cost + 0.65 * t.qty, 0.15 * equity + 1e-6)
            self.assertGreaterEqual(equity - (t.cost + 0.65 * t.qty * 2), 950 - 1e-6)
            equity = t.equity_after
        self.assertGreaterEqual(r.end, 950 - 1e-6)

    def test_one_trade_a_day(self):
        s = make_series(days=3)

        class Always(Strategy):
            name = "always"

            def signal(self, s, i):
                return Signal("call", "x", lambda s, j: True)
        r = engine.run(s, Always(), ROOMY)
        self.assertEqual(len(r.trades), len({t.day for t in r.trades}))


class NoLookAhead(unittest.TestCase):
    def test_signals_never_change_when_future_bars_are_removed(self):
        full = make_series(days=6, seed=7)
        for name, st in STRATEGIES.items():
            for i in range(80, len(full.bars) - 1, 3):
                cut = data.Series("QQQ", 5, full.bars[:i + 1])
                cut.build_days({d.date - timedelta(days=1): 25.0 for d in full.days}
                               | {d.date: 25.0 for d in full.days})
                add_indicators(cut)
                a, b = st.signal(full, i), st.signal(cut, i)
                self.assertEqual((a.kind, a.reason) if a else None,
                                 (b.kind, b.reason) if b else None, f"{name} bar {i}")


if __name__ == "__main__":
    unittest.main()
