"""Live history merge: the local caches are prepended to the bars fetched
from Schwab (fresh rows win), and a gap between them blocks new entries."""
from __future__ import annotations

import shutil
from datetime import date

import pandas as pd

from test_live import FakeClock, FakeSchwab, Scripted, buys, et, make_bot

from bot.data import DATA_DIR
from bot.live import merge_history


def _frame(days, val):
    idx = pd.DatetimeIndex([pd.Timestamp(d) for d in days])
    return pd.DataFrame({"close": [val] * len(idx)}, index=idx)


def test_merge_fresh_wins_and_dedupes():
    cache = _frame(["2026-11-27", "2026-11-30", "2026-12-01"], 1.0)
    fresh = _frame(["2026-12-01", "2026-12-02"], 2.0)
    m, gap = merge_history(cache, fresh, date(2026, 12, 2))
    assert gap is None
    assert list(m.index.strftime("%m-%d")) == ["11-27", "11-30", "12-01", "12-02"]
    assert m.loc["2026-12-01", "close"] == 2.0 and m.index.is_unique


def test_merge_reports_a_gap_but_not_a_holiday():
    cache = _frame(["2026-11-20"], 1.0)
    fresh = _frame(["2026-11-30", "2026-12-01"], 2.0)
    m, gap = merge_history(cache, fresh, date(2026, 12, 2))
    assert gap and "2026-11-23" in gap and len(m) == 3
    # Thanksgiving (Thu 11-26) is not a session: Wed -> Fri is no gap
    sessions = pd.DatetimeIndex(["2026-11-25", "2026-11-27"])
    _, gap = merge_history(_frame(["2026-11-25"], 1.0), _frame(["2026-11-27"], 2.0), date(2026, 11, 27), sessions)
    assert gap is None
    _, gap = merge_history(None, fresh, date(2026, 12, 2))
    assert gap == "no local history cache"


class Recorder(Scripted):
    def generate(self, f):
        self.seen = f
        return super().generate(f)


def _stale_cache(tmp_path, end="2026-11-20"):
    d = tmp_path / "data"
    d.mkdir()
    for name in ("QQQ_1d", "VXN_1d"):
        shutil.copy(DATA_DIR / f"{name}.csv.gz", d / f"{name}.csv.gz")
    raw = pd.read_csv(DATA_DIR / "QQQ_5m.csv.gz")
    raw = raw[raw.iloc[:, 0].astype(str).str[:10] <= end]
    raw.to_csv(d / "QQQ_5m.csv.gz", index=False)
    return d


def _run_bar(bot, clock):
    assert bot.startup()
    clock.t = et(10, 5, 10)
    bot.step(clock())


def test_strategy_sees_cache_plus_fetched_history(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    strat = Recorder(on=("10:00",))
    bot = make_bot(tmp_path, fake, clock, strategy=strat)
    _run_bar(bot, clock)
    assert strat.seen.index[0] < pd.Timestamp("2026-11-01", tz="America/New_York")  # cache history
    assert strat.seen.index.is_unique
    assert len(buys(fake)) == 1 and bot._history_gap is None


def test_history_gap_blocks_entries(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock, strategy=Scripted(on=("10:00",)), data_dir=_stale_cache(tmp_path))
    _run_bar(bot, clock)
    assert buys(fake) == []
    assert bot._history_gap and "intraday history gap" in bot._history_gap
    assert any(r["event"] == "ERROR" and "history gap" in r["reason"] for r in bot.journal.rows)
    assert "history incomplete" in [r for r in bot.journal.rows if r["event"] == "SKIP"][-1]["reason"]


def test_merge_can_be_turned_off(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    strat = Recorder(on=("10:00",))
    bot = make_bot(tmp_path, fake, clock, strategy=strat, data_dir=_stale_cache(tmp_path), merge_history=False)
    _run_bar(bot, clock)
    assert strat.seen.index[0] >= pd.Timestamp("2026-11-28", tz="America/New_York")
    assert len(buys(fake)) == 1
