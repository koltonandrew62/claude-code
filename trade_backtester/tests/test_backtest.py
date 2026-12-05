"""Tests for backtest.py. Run:  python -m unittest discover -s tests -v"""
import io
import math
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import backtest as bt  # noqa: E402

SAMPLE = os.path.join(os.path.dirname(HERE), "examples", "sample_trades.txt")


def run(argv, lines=None):
    o = bt.parse_args(argv)
    out = io.StringIO()
    bt.run_once(o, bt.read_input(o) if lines is None else lines, out)
    return out.getvalue()


class ParseLine(unittest.TestCase):
    def test_option_trade_with_fees(self):
        t = bt.parse_line("2026-12-01 10:35 QQQ 663C 2 2.00 3.10")
        self.assertEqual((t.date, t.time, t.symbol, t.contract, t.kind),
                         ("2026-12-01", "10:35", "QQQ", "663C", "call"))
        self.assertEqual((t.qty, t.entry, t.exit, t.side), (2, 2.0, 3.1, 1))
        self.assertAlmostEqual(t.fees, 2.60)          # 0.65 x 2 contracts x 2
        self.assertAlmostEqual(t.net, 217.40)         # 1.10 x 200 - 2.60
        self.assertAlmostEqual(t.cost, 400.0)
        self.assertAlmostEqual(t.ret, 217.40 / 400)

    def test_expired_worthless_has_no_closing_fee(self):
        t = bt.parse_line("QQQ 664C 2 1.10 0")
        self.assertAlmostEqual(t.fees, 1.30)
        self.assertAlmostEqual(t.net, -221.30)

    def test_written_out_contract_and_qty_forms(self):
        for line in ("QQQ 663 call x2 2.00 3.10", "QQQ 663c 2x @2.00 -> 3.10",
                     "qqq 663 calls 2 $2.00 $3.10", "QQQ,663C,2,2.00,3.10"):
            t = bt.parse_line(line)
            self.assertEqual((t.symbol, t.contract, t.kind, t.qty),
                             ("QQQ", "663C", "call", 2), line)
            self.assertAlmostEqual(t.net, 217.40, msg=line)
        self.assertEqual(bt.parse_line("QQQ 650.5 put 1.00 2.00").contract,
                         "650.5P")

    def test_qty_defaults_to_one(self):
        t = bt.parse_line("663C 2.00 3.10")
        self.assertEqual(t.qty, 1)
        self.assertAlmostEqual(t.net, 110 - 1.30)

    def test_short(self):
        for line in ("QQQ 663C -1 1.80 0.90", "short QQQ 663C 1.80 0.90"):
            t = bt.parse_line(line)
            self.assertEqual((t.side, t.qty), (-1, 1), line)
            self.assertAlmostEqual(t.net, 90 - 1.30, msg=line)

    def test_stock(self):
        t = bt.parse_line("AAPL 50 shares 231.50 233.10")
        self.assertEqual((t.kind, t.qty, t.fees), ("stock", 50, 0.0))
        self.assertAlmostEqual(t.net, 80.0)

    def test_fee_override(self):
        self.assertAlmostEqual(bt.parse_line("QQQ 663C 2 2.00 3.10 fee=0").net,
                               220.0)
        self.assertAlmostEqual(
            bt.parse_line("QQQ 663C 2 2.00 3.10", fee_per_contract=0).net, 220.0)

    def test_percent_and_dollar_only(self):
        self.assertAlmostEqual(bt.parse_line("+45%").ret, 0.45)
        self.assertAlmostEqual(bt.parse_line("12/01 -30.5%").ret, -0.305)
        for line in ("$-80", "-$80"):
            t = bt.parse_line(line)
            self.assertEqual((t.kind, t.net, t.ret), ("pnl", -80.0, None))
        self.assertEqual(bt.parse_line("+$150").net, 150.0)

    def test_dates(self):
        self.assertEqual(bt.parse_line("12/01/26 663C 1 2").date, "2026-12-01")
        self.assertEqual(bt.parse_line("12/1/2026 663C 1 2").date, "2026-12-01")
        t = bt.parse_line("12/1 663C 1 2")
        self.assertEqual((t.date, t.day), ("12/01", None))

    def test_notes_are_ignored(self):
        t = bt.parse_line("QQQ breakout retest 663C 2 2.00 3.10 # good one")
        self.assertEqual((t.symbol, t.qty), ("QQQ", 2))

    def test_errors(self):
        bad = {
            "QQQ 663 2 2.00 3.10": "too many numbers",
            "QQQ 663C 2.00": "need an entry and an exit",
            "150": "need an entry and an exit",
            "12/32 663C 2.00 3.10": "not a real date",
            "2026-02-30 663C 2.00 3.10": "not a real date",
            "663C 0 2.00 3.10": "quantity is 0",
            "663C x2 3 2.00 3.10": "quantity twice",
            "663C 2.5 2.00 3.10": "first is the quantity",
            "+45% 2.00": "goes alone",
            "663C 2 2.00 3.10 ???": "don't know",
        }
        for line, reason in bad.items():
            with self.assertRaises(bt.TradeError, msg=line) as cm:
                bt.parse_line(line)
            self.assertIn(reason, str(cm.exception), line)


class LoadTrades(unittest.TestCase):
    def test_csv_header_below_title_lines(self):
        lines = ["Trade journal export", "",
                 "Date,Symbol,Strike,Type,Qty,Buy Price,Sell Price,Fees",
                 "12/01/2026,QQQ,663,C,2,2.00,3.10,",
                 "12/02/2026,QQQ,661,PUT,1,1.60,2.25,0"]
        trades, errors = bt.load_trades(lines)
        self.assertEqual(errors, [])
        self.assertEqual([(t.contract, t.kind) for t in trades],
                         [("663C", "call"), ("661P", "put")])
        self.assertAlmostEqual(trades[0].net, 217.40)
        self.assertAlmostEqual(trades[1].net, 65.0)

    def test_csv_return_and_pnl_columns(self):
        trades, errors = bt.load_trades(
            ["date,return %,p/l", "2026-12-01,45,", "2026-12-02,,(80.00)",
             "2026-12-03,,"])
        self.assertAlmostEqual(trades[0].ret, 0.45)
        self.assertEqual(trades[1].net, -80.0)
        self.assertEqual(len(errors), 1)
        self.assertIn("line 4", errors[0])

    def test_tab_separated(self):
        trades, _ = bt.load_trades(["entry\texit\tqty", "2.00\t3.10\t2"])
        self.assertAlmostEqual(trades[0].net, 217.40)

    def test_newest_first_export_is_sorted_oldest_first(self):
        lines = ["2026-12-02 9:45 663C 1 2", "2026-12-01 2:30pm 663C 1 3",
                 "2026-12-01 10:00 663C 1 4"]
        trades, _ = bt.load_trades(lines)
        self.assertEqual([t.exit for t in trades], [4, 3, 2])

    def test_no_sort_without_full_dates(self):
        trades, _ = bt.load_trades(["12/02 663C 1 2", "12/01 663C 1 3"])
        self.assertEqual([t.exit for t in trades], [2, 3])

    def test_comments_blanks_and_errors_collected(self):
        trades, errors = bt.load_trades(["# note", "", "663C 1 2", "oops 1"])
        self.assertEqual(len(trades), 1)
        self.assertEqual(len(errors), 1)
        self.assertTrue(errors[0].startswith("line 4"))


class Stats(unittest.TestCase):
    def setUp(self):
        with open(SAMPLE) as fh:
            self.trades, _ = bt.load_trades(fh.read().splitlines())

    def test_summary_matches_hand_math(self):
        s = bt.summarize(self.trades)
        self.assertEqual((s.n, s.wins, s.losses), (11, 6, 5))
        self.assertAlmostEqual(s.net, 297.70)
        self.assertAlmostEqual(s.fees, 27.30)
        won = 157.4 + 221.1 + 208.7 + 127.4 + 83.7 + 191.1
        lost = 112.6 + 172.6 + 221.3 + 72.6 + 112.6
        self.assertAlmostEqual(s.profit_factor, won / lost)
        self.assertAlmostEqual(s.avg_win, won / 6)
        self.assertAlmostEqual(s.avg_loss, -lost / 5)
        self.assertEqual((s.win_streak, s.loss_streak), (2, 2))
        days = {d: round(v, 2) for d, v, _ in s.days}
        self.assertEqual(days["2026-11-30"], 265.90)
        self.assertEqual(days["2026-12-02"], -93.90)

    def test_replay(self):
        r = bt.replay(self.trades, 2000, 950)
        self.assertAlmostEqual(r.curve[-1], 2297.70)
        self.assertAlmostEqual(r.high, 2474.60)
        self.assertAlmostEqual(r.max_drawdown, (2474.60 - 2106.60) / 2474.60)
        self.assertIsNone(r.floor_trade)
        self.assertEqual(r.too_big, [])

    def test_replay_floor_and_too_big(self):
        trades = [bt.parse_line("663C 5 3.00 0")]           # $1,500 at risk
        r = bt.replay(trades, 1000, 950)
        self.assertEqual((r.floor_trade, r.too_big), (1, [1]))

    def test_all_wins(self):
        s = bt.summarize([bt.parse_line("663C 1 2 3"), bt.parse_line("+10%")])
        self.assertTrue(math.isinf(s.profit_factor))


class Projection(unittest.TestCase):
    def test_kelly_textbook_case(self):
        # +100% or -50% with even odds: growth-optimal bet is 50%.
        self.assertEqual(bt.kelly([1.0, -0.5]), 0.50)
        self.assertIsNone(bt.kelly([-0.2, 0.1]))             # loses on average
        self.assertEqual(bt.kelly([0.5, 0.2]), 1.0)          # never loses

    def test_growth_per_trade(self):
        g = bt.growth_per_trade([1.0, -0.5], 0.5)
        self.assertAlmostEqual(g, (math.log(1.5) + math.log(0.75)) / 2)
        self.assertEqual(bt.growth_per_trade([-1.0], 1.0), -math.inf)

    def test_required_growth_in_report(self):
        out = run([SAMPLE])
        need = (1_000_000 / 2000) ** (1 / round(11 / 5 * 252)) - 1
        self.assertIn(f"{need * 100:+.2f}% account growth on EVERY trade", out)

    def check_both_engines(self, rets, bet, n, **want):
        for numpy in (True, False):
            if numpy and bt.np is None:
                continue
            p = bt.project(rets, bet, n, 2000, 1_000_000, 950, sims=300,
                           use_numpy=numpy)
            for field, value in want.items():
                self.assertAlmostEqual(getattr(p, field), value, places=6,
                                       msg=f"{field} numpy={numpy}")

    def test_sure_winner_reaches_goal(self):
        end = 2000 * 1.5 ** 20                    # $6.65 million
        self.check_both_engines([1.0], 0.5, 20, p_target=1.0, p_floor=0.0,
                                median_end=end, median_drawdown=0.0)

    def test_sure_loser_hits_floor(self):
        self.check_both_engines([-1.0], 1.0, 50, p_target=0.0, p_floor=1.0,
                                median_end=0.0, median_drawdown=1.0)
        # 50% bets losing 20% each: 2000 -> 1800 -> 1620 ... floor on trade 7
        self.check_both_engines([-0.2], 0.5, 50, p_floor=1.0,
                                median_end=2000 * 0.9 ** 8)

    def test_engines_agree_and_repeat(self):
        rets = [0.6, -0.4, 0.3, -0.5, 1.2, -0.3]
        a = bt.project(rets, 0.15, 150, 2000, 1e6, 950, sims=4000, seed=1,
                       use_numpy=False)
        self.assertEqual(a, bt.project(rets, 0.15, 150, 2000, 1e6, 950,
                                       sims=4000, seed=1, use_numpy=False))
        if bt.np is None:
            return
        b = bt.project(rets, 0.15, 150, 2000, 1e6, 950, sims=4000, seed=1)
        self.assertAlmostEqual(a.p_floor, b.p_floor, delta=0.04)
        self.assertAlmostEqual(a.median_end / b.median_end, 1, delta=0.15)
        self.assertAlmostEqual(a.median_drawdown, b.median_drawdown, delta=0.04)


class Report(unittest.TestCase):
    def test_sample_report(self):
        out = run([SAMPLE])
        for text in ("TRADES (11 trades, 5 days", "Net P&L          +$297.70",
                     "Win rate         54.5%", "End $2,298", "Verdict",
                     "(Kelly)"):
            self.assertIn(text, out)

    def test_small_sample_is_not_proven(self):
        out = run([SAMPLE, "--per-day", "50"])
        self.assertIn("Verdict   NOT PROVEN. 11 trades can't tell", out)
        self.assertNotIn("Low end", out)

    def test_large_consistent_sample_gets_a_real_verdict(self):
        lines = ["+50%", "-20%"] * 100            # 200 trades, +15% average
        out = run(["--per-day", "2"], lines=lines)
        self.assertNotIn("NOT PROVEN", out)
        self.assertNotIn("Under 100 trades", out)
        self.assertIn("Verdict   ONLY IF THE NEXT 504 TRADES MATCH THESE", out)
        self.assertIn("Low end   If the true average is only", out)

    def test_losing_trades_verdict(self):
        out = run(["-t", "663C 1 2 1", "-t", "663C 1 2 1.5", "-t", "-30%"])
        self.assertIn("NO. These trades lose money on average", out)

    def test_minus_sign_trade_on_command_line(self):
        out = run(["--no-projection", "-t", "-30%", "-t", "+45%"])
        self.assertIn("TRADES (2 trades)", out)

    def test_one_trade_and_no_trades(self):
        self.assertIn("Needs at least 2 trades", run(["-t", "663C 1 2 3"]))
        self.assertIn("No trades to test", run([], lines=["# nothing"]))

    def test_csv_out(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "out.csv")
            run([SAMPLE, "--no-projection", "--out", path])
            with open(path) as fh:
                rows = fh.read().splitlines()
        self.assertEqual(len(rows), 12)
        self.assertTrue(rows[-1].endswith(",2297.7"))

    def test_bad_flags(self):
        for argv in (["--floor", "2500"], ["--bets", "0"], ["--target", "100"],
                     ["--bets", "ten"], ["--watch"]):
            with self.assertRaises(SystemExit, msg=argv):
                with open(os.devnull, "w") as null:
                    old, sys.stderr = sys.stderr, null
                    try:
                        bt.parse_args(argv)
                    finally:
                        sys.stderr = old


if __name__ == "__main__":
    unittest.main()
