"""Live-bot tests against a fake Schwab that replays made-up market days.
Run:  python -m unittest discover -s tests -v"""
import csv
import os
import sys
import tempfile
import unittest
from dataclasses import replace
from datetime import date, datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import engine                                         # noqa: E402
import live                                           # noqa: E402
from pricing import Costs, bs_price                   # noqa: E402
from rules import Rules                               # noqa: E402
from test_bot import Fixed, make_series               # noqa: E402


class FakeSchwab:
    """Replays a Series: the clock moves with sleep(); bars appear once they
    close; option quotes are Black-Scholes mids +/- 2 cents; orders fill
    through the same PaperBook as practice mode."""
    mode = "test"

    def __init__(self, series, cash=1400.0, round_trips=None, iv=0.25):
        self.s, self.iv, self.round_trips = series, iv, round_trips
        self.t = datetime.combine(series.days[0].date, datetime.min.time()) + timedelta(hours=9, minutes=31)
        self.book = live.PaperBook(self.quote, cash)
        self.buys = []

    def now(self):
        return self.t

    def sleep(self, seconds):
        self.t += timedelta(seconds=seconds)

    def bars(self):
        return [b for b in self.s.bars if b.t + timedelta(minutes=5) <= self.t]

    def spot(self):
        cur = [b for b in self.s.bars if b.t <= self.t]
        b = cur[-1]
        return b.o if self.t - b.t < timedelta(minutes=5) else b.c

    def vxn(self):
        return {d.date - timedelta(days=1): self.iv * 100 for d in self.s.days}

    def quote(self, symbol):
        kind, strike = symbol.split("_")
        kind = "call" if kind == "C" else "put"
        m = self.t.hour * 60 + self.t.minute + self.t.second / 60
        mid = bs_price(kind, self.spot(), float(strike), max(0, 960 - m), self.iv)
        return live.Quote(symbol, kind, float(strike), max(0.0, round(mid - 0.02, 2)),
                          round(mid + 0.02, 2))

    def chain(self, kind):
        base = round(self.spot())
        return [self.quote(f"{kind[0].upper()}_{k}") for k in range(base - 20, base + 21)]

    def account(self):
        return live.Account(self.book.cash, self.book.equity(self.quote), self.round_trips)

    def position_qty(self, symbol):
        return self.book.held.get(symbol, 0)

    def buy_limit(self, symbol, qty, price):
        self.buys.append((self.t, symbol, qty, price, self.book.cash))
        return self.book._fill(symbol, qty, "buy", price)

    def sell_limit(self, symbol, qty, price):
        return self.book._fill(symbol, qty, "sell", price)

    def sell_market(self, symbol, qty):
        return self.book._fill(symbol, qty, "sell", None)

    def order(self, oid):
        return self.book.orders[oid]

    def cancel(self, oid):
        pass


def run_days(broker, strategy, rules, log_dir, days):
    trader = live.Trader(broker, strategy, rules, log_dir, say=lambda *a: None)
    for d in days:
        broker.t = datetime.combine(d, datetime.min.time()) + timedelta(hours=9, minutes=30)
        trader.done = False
        end = broker.t.replace(hour=16, minute=0)
        while broker.t < end and not trader.done:
            trader.step()
            broker.sleep(10)
    return trader


def trades_csv(log_dir):
    path = os.path.join(log_dir, "trades.csv")
    if not os.path.exists(path):
        return []
    with open(path) as fh:
        return list(csv.DictReader(fh))


class LiveBot(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def test_one_day_enter_and_flat_by_1545(self):
        s = make_series(days=1, path=lambda d, k: 600 + 0.05 * k)
        b = FakeSchwab(s)
        t = run_days(b, Fixed("call", 10 * 60), replace(Rules(), use_stops=False),
                     self.dir, [s.days[0].date])
        rows = trades_csv(self.dir)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["time"], "10:00")            # first look after 9:55 bar closed
        self.assertIsNone(t.pos)
        self.assertEqual(b.book.held[b.buys[0][1]], 0)        # nothing left open
        self.assertLessEqual(b.t.hour * 60 + b.t.minute, 15 * 60 + 46)

    def test_same_contract_as_the_backtest(self):
        s = make_series(days=4, seed=5)
        r = engine.run(s, Fixed("put", 10 * 60), Rules(), Costs(), iv_mult=1.0)
        b = FakeSchwab(s)
        run_days(b, Fixed("put", 10 * 60), Rules(), self.dir, [d.date for d in s.days])
        live_rows = trades_csv(self.dir)
        self.assertEqual([(t.day.isoformat(), f"{t.strike:g}P") for t in r.trades],
                         [(x["date"], x["contract"]) for x in live_rows])

    def test_spends_only_cash_and_stays_above_floor(self):
        s = make_series(days=6, seed=2)
        b = FakeSchwab(s, cash=1400)
        run_days(b, Fixed("call", 10 * 60), Rules(), self.dir, [d.date for d in s.days])
        self.assertTrue(b.buys)
        for when, sym, qty, px, cash in b.buys:
            self.assertLessEqual(qty * (px * 100 + live.FEE), min(cash, 0.15 * 1400 * 2))
        self.assertGreaterEqual(b.book.cash, 950 - 1e-6)

    def test_no_cash_no_trade(self):
        s = make_series(days=1)
        b = FakeSchwab(s, cash=0.0)
        run_days(b, Fixed("call", 10 * 60), replace(Rules(), floor=0), self.dir, [s.days[0].date])
        self.assertEqual(b.buys, [])

    def test_day_trade_limit(self):
        s = make_series(days=8, seed=4)
        b = FakeSchwab(s, cash=1400)
        rules = replace(Rules(), floor=0)
        run_days(b, Fixed("call", 10 * 60), rules, self.dir, [d.date for d in s.days])
        days = [date.fromisoformat(r["date"]) for r in trades_csv(self.dir)]
        for d in days:
            window = [x for x in days if live.business_days_back(d, 5) < x <= d]
            self.assertLessEqual(len(window), 3)
        self.assertLess(len(days), 8)

    def test_schwab_day_trade_count_also_blocks(self):
        s = make_series(days=1)
        b = FakeSchwab(s, round_trips=3)
        run_days(b, Fixed("call", 10 * 60), Rules(), self.dir, [s.days[0].date])
        self.assertEqual(b.buys, [])

    def test_stop_file_sells_and_quits(self):
        s = make_series(days=1, path=lambda d, k: 600.0 + 0.01 * k)
        b = FakeSchwab(s)
        trader = live.Trader(b, Fixed("call", 10 * 60), replace(Rules(), use_stops=False),
                             self.dir, say=lambda *a: None)
        b.t = b.t.replace(hour=9, minute=30)
        while not trader.pos:
            trader.step()
            b.sleep(10)
        open(os.path.join(self.dir, "STOP"), "w").close()
        trader.step()
        self.assertIsNone(trader.pos)
        self.assertTrue(trader.done)
        self.assertEqual(trades_csv(self.dir)[0]["why_out"], "STOP file")

    def test_restart_keeps_managing_the_position(self):
        s = make_series(days=1, path=lambda d, k: 600.0 + 0.01 * k)
        b = FakeSchwab(s)
        rules = replace(Rules(), use_stops=False)
        t1 = live.Trader(b, Fixed("call", 10 * 60), rules, self.dir, say=lambda *a: None)
        b.t = b.t.replace(hour=9, minute=30)
        while not t1.pos:
            t1.step()
            b.sleep(10)
        t2 = live.Trader(b, Fixed("call", 10 * 60), rules, self.dir, say=lambda *a: None)
        self.assertEqual(t2.pos.symbol, t1.pos.symbol)       # picked up from state.json
        b.t = b.t.replace(hour=15, minute=45)
        t2.step()
        self.assertIsNone(t2.pos)

    def test_trades_csv_reads_in_trade_backtester(self):
        s = make_series(days=3, seed=9)
        b = FakeSchwab(s)
        run_days(b, Fixed("call", 10 * 60), Rules(), self.dir, [d.date for d in s.days])
        sys.path.insert(0, os.path.join(os.path.dirname(HERE), "..", "trade_backtester"))
        import backtest as tb
        with open(os.path.join(self.dir, "trades.csv")) as fh:
            trades, errors = tb.load_trades(fh.read().splitlines())
        self.assertEqual(errors, [])
        rows = trades_csv(self.dir)
        self.assertEqual(len(trades), len(rows))
        for t, r in zip(trades, rows):
            self.assertAlmostEqual(t.net, float(r["pnl"]), places=2)

    def test_calendar(self):
        self.assertTrue(live.early_close_or_holiday(date(2026, 11, 27)))
        self.assertTrue(live.early_close_or_holiday(date(2027, 11, 26)))
        self.assertTrue(live.early_close_or_holiday(date(2026, 12, 24)))
        self.assertFalse(live.early_close_or_holiday(date(2026, 12, 7)))
        self.assertEqual(live.business_days_back(date(2026, 12, 7), 1), date(2026, 12, 4))


if __name__ == "__main__":
    unittest.main()
