"""Live wiring of premarket high / low (PMH / PML) levels.

A strategy with needs_premarket = True gets pmh / pml / pm_last / pm_bars
columns (bot.premarket) on today's rows, from Schwab extended-hours bars
fetched once per day after 09:30 ET. No network: PMFake extends test_live's
FakeSchwab with extended-hours minute bars and 15-minute history, and a tiny
stand-in strategy replaces the real qqq_15min_0dte (built separately).
"""
from __future__ import annotations

import importlib.util
import logging
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from test_live import (
    HASH, NAN, TODAY, FakeClock, FakeSchwab, Resp, Scripted, buys, et, make_bot, sells,
)

from bot.broker_schwab import ET, SchwabBroker
from bot.config import BotConfig
from bot.live import LiveBot, LiveConfig, premarket_start_for, resolve_interval, resolve_strategy
from bot.premarket import premarket_levels

ROOT = Path(__file__).resolve().parent.parent
PMH, PML = 503.0, 497.0  # premarket extremes set by PMFake (07:00-09:30 window)
EARLY_HIGH = 510.0  # 05:00 bar, only seen when the premarket starts at 04:00


def _ms(t: datetime) -> int:
    return int(t.timestamp() * 1000)


def premarket_candles(day: date, start: datetime, end: datetime, first: str = "07:00") -> list[dict]:
    """Minute candles from `first` ET up to and including `end` (Schwab may
    return the 09:30 candle when asked up to 09:30). Flat at 500 except:
    05:00 high EARLY_HIGH, 07:45 low PML, 08:15 high PMH, 09:29 close 501,
    and a 09:30 regular-session candle whose high (520) must be ignored."""
    h, m = map(int, first.split(":"))
    t = datetime.combine(day, time(h, m), tzinfo=ET)
    stop = datetime.combine(day, time(9, 30), tzinfo=ET)
    out = []
    while t <= stop:
        if start <= t <= end:
            hi, lo, c = 500.2, 499.8, 500.0
            hm = t.strftime("%H:%M")
            if hm == "05:00":
                hi = EARLY_HIGH
            elif hm == "07:45":
                lo = PML
            elif hm == "08:15":
                hi = PMH
            elif hm == "09:29":
                c = 501.0
            elif hm == "09:30":
                hi = 520.0
            out.append({"open": 500.0, "high": hi, "low": lo, "close": c, "volume": 100, "datetime": _ms(t)})
        t += timedelta(minutes=1)
    return out


class PMFake(FakeSchwab):
    """FakeSchwab + 15-minute history + extended-hours minute bars."""

    def __init__(self, clock, *, pm_first="07:00", **kw):
        super().__init__(clock, **kw)
        self.pm_first = pm_first
        self.pm_fail = False
        self.pm_empty = False
        self.ext_calls: list[tuple] = []

    def get_price_history_every_minute(self, symbol, *, start_datetime=None, end_datetime=None,
                                       need_extended_hours_data=None, need_previous_close=None):
        if not need_extended_hours_data:
            return self._candles(1, start_datetime, end_datetime)
        self.ext_calls.append((start_datetime, end_datetime))
        if self.pm_fail:
            return Resp({"errors": ["boom"]}, 500)
        day = start_datetime.astimezone(ET).date()
        rows = [] if self.pm_empty else premarket_candles(day, start_datetime, end_datetime, self.pm_first)
        return Resp({"candles": rows, "symbol": symbol, "empty": not rows})

    def get_price_history_every_fifteen_minutes(self, symbol, *, start_datetime=None, end_datetime=None,
                                                need_extended_hours_data=None, need_previous_close=None):
        assert need_extended_hours_data is False
        return self._candles(15, start_datetime, end_datetime)


class PMStandIn(Scripted):
    """Stand-in for qqq_15min_0dte: scripted signals, but only on rows whose
    pmh / pml are known (like the real strategy), plus optional exit flags."""

    needs_premarket = True
    preferred_interval = 15

    def __init__(self, on=(), sig=1, exit_on=(), exits=None):
        super().__init__(on=on, sig=sig, exits=exits)
        self.exit_on = set(exit_on)
        self.seen: list[pd.DataFrame] = []

    def generate(self, f):
        self.seen.append(f)
        out = super().generate(f)
        known = f["pmh"].notna() & f["pml"].notna() if "pmh" in f else pd.Series(False, index=f.index)
        out["signal"] = np.where(known.to_numpy(), out["signal"], 0)
        hit = np.isin(f.index.strftime("%H:%M"), list(self.exit_on)) & (f.index.date == TODAY)
        out["exit_signal"] = hit
        return out


class BuggyPM(Scripted):
    """needs_premarket, but signals even without levels: the bot must refuse."""

    needs_premarket = True
    preferred_interval = 15


def bot15(tmp_path, fake, clock, strategy, **kw):
    kw.setdefault("merge_history", False)
    return make_bot(tmp_path, fake, clock, strategy=strategy, interval_min=15, **kw)


def run_bars(bot, clock, closes):
    """Step the loop just after each 15-minute bar close in `closes` (HH:MM)."""
    for hm in closes:
        h, m = map(int, hm.split(":"))
        clock.t = et(h, m, 10)
        bot.step(clock())


def journal(bot, event):
    return [r for r in bot.journal.rows if r["event"] == event]


def pm_errors(bot):
    return [r for r in journal(bot, "ERROR") if "premarket" in r["reason"]]


def today_rows(f):
    return f[f.index.date == TODAY]


# ================================================================ bot wiring


def test_levels_injected_and_fetched_once_per_day(tmp_path):
    clock = FakeClock(et(9, 40))
    fake = PMFake(clock)
    strat = PMStandIn(on=("09:30",))
    bot = bot15(tmp_path, fake, clock, strat)
    assert bot.startup()
    assert "premarket=04:00-09:30" in journal(bot, "START")[0]["detail"]
    run_bars(bot, clock, ["09:45", "10:00", "10:15"])

    assert len(fake.ext_calls) == 1  # one fetch, cached for the day
    start, end = fake.ext_calls[0]
    assert start == datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)  # 04:00 EST
    assert end == datetime(2026, 12, 2, 14, 30, tzinfo=timezone.utc)  # 09:30 EST
    assert len(strat.seen) == 3
    for f in strat.seen:
        t = today_rows(f)
        assert (t["pmh"] == PMH).all() and (t["pml"] == PML).all()  # 09:30 high of 520 is not premarket
        assert (t["pm_last"] == 501.0).all() and (t["pm_bars"] == 150).all()  # 07:00-09:29
        assert f.loc[f.index.date != TODAY, "pmh"].isna().all()  # earlier days: NaN, harmless
    lv = journal(bot, "LEVELS")
    assert len(lv) == 1 and "pmh=503.00 pml=497.00" in lv[0]["detail"] and "first=07:00" in lv[0]["detail"]
    assert pm_errors(bot) == []
    assert len(buys(fake)) == 1 and bot.pos is not None  # signal on the 09:30 bar is traded


def test_fetch_failure_journals_one_error_blocks_entries_and_retries(tmp_path):
    clock = FakeClock(et(9, 40))
    fake = PMFake(clock)
    fake.pm_fail = True
    strat = PMStandIn(on=("09:30", "09:45", "10:00"))
    bot = bot15(tmp_path, fake, clock, strat)
    assert bot.startup()
    run_bars(bot, clock, ["09:45", "10:00"])
    assert buys(fake) == []
    assert len(fake.ext_calls) == 2  # retried on the next bar
    errs = pm_errors(bot)
    assert len(errs) == 1 and "premarket fetch failed" in errs[0]["reason"] and "no new entries" in errs[0]["reason"]
    assert today_rows(strat.seen[-1])["pmh"].isna().all()
    assert {"pmh", "pml", "pm_last", "pm_bars"} <= set(strat.seen[-1].columns)

    fake.pm_fail = False  # Schwab recovers: the next bar loads the levels and trades
    run_bars(bot, clock, ["10:15"])
    assert len(fake.ext_calls) == 3 and len(journal(bot, "LEVELS")) == 1
    assert len(pm_errors(bot)) == 1
    assert len(buys(fake)) == 1


def test_empty_premarket_is_an_error_and_no_entry(tmp_path):
    clock = FakeClock(et(9, 40))
    fake = PMFake(clock)
    fake.pm_empty = True
    bot = bot15(tmp_path, fake, clock, PMStandIn(on=("09:30", "09:45")))
    assert bot.startup()
    run_bars(bot, clock, ["09:45", "10:00"])
    errs = pm_errors(bot)
    assert len(errs) == 1 and "no premarket bars" in errs[0]["reason"]
    assert buys(fake) == [] and journal(bot, "LEVELS") == []


def test_exits_still_managed_when_levels_are_missing(tmp_path):
    clock = FakeClock(et(9, 40))
    fake = PMFake(clock)
    fake.pm_fail = True
    bot = bot15(tmp_path, fake, clock, PMStandIn(exit_on=("09:45",)))
    assert bot.startup()
    clock.t = et(9, 45, 1)  # first entry time
    assert bot.try_enter(1, NAN, NAN, clock())
    run_bars(bot, clock, ["09:45", "10:00"])  # the 09:45 bar's exit flag acts at 10:00
    assert len(pm_errors(bot)) == 1
    assert bot.pos is None and len(sells(fake)) == 1
    assert journal(bot, "EXIT")[0]["reason"] == "exit_signal"


def test_strategy_signal_without_levels_is_skipped(tmp_path):
    clock = FakeClock(et(9, 40))
    fake = PMFake(clock)
    fake.pm_fail = True
    bot = bot15(tmp_path, fake, clock, BuggyPM(on=("09:30",)))
    assert bot.startup()
    run_bars(bot, clock, ["09:45"])
    assert buys(fake) == []
    skip = journal(bot, "SKIP")[-1]
    assert "premarket levels unavailable" in skip["reason"]


def test_no_premarket_call_for_other_strategies(tmp_path):
    clock = FakeClock(et(9, 40))
    fake = PMFake(clock)

    class Plain(Scripted):
        def generate(self, f):
            self.cols = list(f.columns)
            return super().generate(f)

    strat = Plain(on=("09:30",))
    bot = bot15(tmp_path, fake, clock, strat)
    assert bot.startup() and bot.needs_premarket is False
    run_bars(bot, clock, ["09:45", "10:00"])
    assert fake.ext_calls == [] and "pmh" not in strat.cols
    assert len(buys(fake)) == 1


def test_levels_are_never_computed_before_the_premarket_ends(tmp_path):
    clock = FakeClock(et(9, 0))
    fake = PMFake(clock)
    bot = bot15(tmp_path, fake, clock, PMStandIn())
    assert bot.startup()
    for t in (et(9, 0), et(9, 29, 59), et(9, 30, 0), et(9, 30, 59)):
        assert bot._premarket(t).empty and bot._pm_missing
    assert fake.ext_calls == [] and pm_errors(bot) == []
    lv = bot._premarket(et(9, 31))  # the 09:29 minute bar has closed
    assert len(fake.ext_calls) == 1 and lv["pmh"].iloc[0] == PMH and bot._pm_missing is None


def test_premarket_start_sensitivity(tmp_path):
    for start, want in ((None, EARLY_HIGH), (time(7, 0), PMH), ("07:00", PMH)):
        clock = FakeClock(et(9, 40))
        fake = PMFake(clock, pm_first="04:00")
        strat = PMStandIn()
        if isinstance(start, str):
            strat.premarket_start = start  # the strategy's own setting
            bot = bot15(tmp_path / "s", fake, clock, strat)
        else:
            bot = bot15(tmp_path / str(start).replace(":", ""), fake, clock, strat, premarket_start=start)
        assert bot.startup()
        lv = bot._premarket(et(9, 45, 10))
        assert lv["pmh"].iloc[0] == want
        assert lv["pm_bars"].iloc[0] == (330 if want == EARLY_HIGH else 150)


def test_premarket_start_params_beat_the_class_attribute(tmp_path):
    """qqq_15min_0dte has a class-wide premarket_start = 04:00; a per-run
    --params '{"premarket_start": "07:00"}' must not be hidden by it."""

    class WithAttr(PMStandIn):
        premarket_start = time(4, 0)

    s = WithAttr()
    s.params = {"premarket_start": "07:00"}
    assert premarket_start_for(s, LiveConfig()) == time(7, 0)
    assert premarket_start_for(s, LiveConfig(premarket_start=time(5, 0))) == time(5, 0)  # LiveConfig first
    s.params = {}
    assert premarket_start_for(s, LiveConfig()) == time(4, 0)
    assert premarket_start_for(Scripted(), LiveConfig()) == time(4, 0)
    s.params = {"premarket_start": "7am"}
    with pytest.raises(ValueError, match="premarket_start"):
        premarket_start_for(s, LiveConfig())

    real = resolve_strategy("qqq_15min_0dte", {"premarket_start": "07:00"})
    clock = FakeClock(et(9, 40))
    bot = bot15(tmp_path, PMFake(clock, pm_first="04:00"), clock, real)
    assert bot.pm_start == time(7, 0)
    assert bot.startup()
    lv = bot._premarket(et(9, 45, 10))
    assert lv["pmh"].iloc[0] == PMH and lv["pm_bars"].iloc[0] == 150  # the 05:00 high is outside 07:00-09:30


def test_merged_history_days_keep_working(tmp_path):
    """With the local 15m cache prepended, only today's rows carry levels."""
    clock = FakeClock(et(9, 40))
    fake = PMFake(clock)
    strat = PMStandIn(on=("09:30",))
    bot = bot15(tmp_path, fake, clock, strat, merge_history=True)
    assert bot.startup()
    run_bars(bot, clock, ["09:45"])
    f = strat.seen[-1]
    assert f.index[0] < pd.Timestamp("2026-11-01", tz="America/New_York")  # cache history present
    assert f.index.is_unique and bot._history_gap is None
    assert f.loc[f.index.date != TODAY, "pmh"].isna().all()
    assert (today_rows(f)["pmh"] == PMH).all()
    assert len(buys(fake)) == 1


# ======================================================= broker: DST and ET


class RecordingClient:
    def __init__(self):
        self.calls = []

    def get_price_history_every_minute(self, symbol, *, start_datetime=None, end_datetime=None,
                                       need_extended_hours_data=None, need_previous_close=None):
        self.calls.append((start_datetime, end_datetime, need_extended_hours_data))
        day = start_datetime.astimezone(ET).date()
        return Resp({"candles": premarket_candles(day, start_datetime, end_datetime, "04:00"), "symbol": symbol})


@pytest.mark.parametrize("day,utc_offset_h", [
    (date(2026, 3, 6), 5),  # Friday before DST starts (EST)
    (date(2026, 3, 9), 4),  # Monday after DST starts (EDT)
    (date(2026, 7, 15), 4),  # summer (EDT)
    (date(2026, 10, 30), 4),  # Friday before DST ends (EDT)
    (date(2026, 11, 2), 5),  # Monday after DST ends (EST)
])
def test_premarket_window_is_dst_safe(day, utc_offset_h):
    client = RecordingClient()
    broker = SchwabBroker(client, HASH, "678")
    # `now` given in UTC; the ET date is what counts
    now = datetime.combine(day, time(9, 45), tzinfo=ET).astimezone(timezone.utc)
    df = broker.premarket_bars("QQQ", now)
    start, end, ext = client.calls[0]
    assert ext is True
    assert start == datetime.combine(day, time(4 + utc_offset_h, 0), tzinfo=timezone.utc)
    assert end == datetime.combine(day, time(9 + utc_offset_h, 30), tzinfo=timezone.utc)
    assert df.index.tz is not None and str(df.index.tz) == "America/New_York"
    assert df.index[0].strftime("%H:%M") == "04:00" and df.index[-1].strftime("%H:%M") == "09:29"
    assert set(df.index.date) == {day}
    lv = premarket_levels(df, bar_minutes=1)
    assert list(lv.index) == [pd.Timestamp(day)]
    assert lv["pmh"].iloc[0] == EARLY_HIGH and lv["pml"].iloc[0] == PML and lv["pm_bars"].iloc[0] == 330


def test_premarket_day_is_the_et_date_late_in_the_evening():
    client = RecordingClient()
    broker = SchwabBroker(client, HASH, "678")
    now = datetime(2026, 7, 16, 1, 0, tzinfo=timezone.utc)  # 21:00 ET on 07-15
    broker.premarket_bars("QQQ", now)
    assert client.calls[0][0] == datetime(2026, 7, 15, 8, 0, tzinfo=timezone.utc)


def test_bot_premarket_guard_in_summer(tmp_path):
    """The 09:30 + 1 minute guard is in ET on an EDT day too."""
    client = RecordingClient()
    broker = SchwabBroker(client, HASH, "678")
    cfg = BotConfig()
    live = LiveConfig(log_dir=tmp_path / "logs", stop_file=tmp_path / "STOP", interval_min=15, merge_history=False)
    bot = LiveBot(broker, PMStandIn(), cfg, live, clock=lambda: et(9, 0), logger=logging.getLogger("qqq_bot.test"))
    bot.day = date(2026, 7, 15)
    assert bot._premarket(datetime(2026, 7, 15, 13, 30, 30, tzinfo=timezone.utc)).empty  # 09:30:30 EDT
    assert client.calls == []
    lv = bot._premarket(datetime(2026, 7, 15, 13, 31, tzinfo=timezone.utc))  # 09:31 EDT
    assert len(client.calls) == 1 and lv["pmh"].iloc[0] == EARLY_HIGH
    assert list(lv.index) == [pd.Timestamp("2026-07-15")]


# ================================================== interval from strategy


def test_resolve_interval():
    assert resolve_interval(None, PMStandIn()) == (15, "strategy preferred_interval")
    assert resolve_interval(None, Scripted()) == (5, "default")
    assert resolve_interval(60, PMStandIn()) == (60, "--interval")

    class Odd(Scripted):
        preferred_interval = 7

    with pytest.raises(ValueError):
        resolve_interval(None, Odd())


def _run_live_module():
    spec = importlib.util.spec_from_file_location("run_live_under_test", ROOT / "scripts" / "run_live.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.mark.parametrize("argv,strategy,want", [
    (["--strategy", "pm"], PMStandIn, 15),
    (["--strategy", "pm", "--interval", "5"], PMStandIn, 5),
    (["--strategy", "plain"], Scripted, 5),
])
def test_run_live_interval_default(monkeypatch, caplog, argv, strategy, want):
    rl = _run_live_module()
    assert rl.build_parser().parse_args(["--strategy", "x"]).interval is None
    seen = {}

    def fake_live_config(**kw):
        seen.update(kw)
        return LiveConfig(**{**kw, "log_dir": Path("unused"), "stop_file": Path("/nonexistent/STOP")})

    def no_settings(env=None):
        raise rl.ConfigError("no settings in tests")

    logger = logging.getLogger("run_live_under_test.log")
    monkeypatch.setattr(rl, "resolve_strategy", lambda name, params=None: strategy())
    monkeypatch.setattr(rl, "LiveConfig", fake_live_config)
    monkeypatch.setattr(rl, "setup_logging", lambda d, v=False: logger)
    monkeypatch.setattr(rl, "load_settings", no_settings)
    with caplog.at_level(logging.INFO, logger="run_live_under_test.log"):
        assert rl.main(argv) == 1  # stops at the (faked) missing Schwab settings, nothing sent
    assert seen["interval_min"] == want
    assert f"on {want}-minute bars" in caplog.text
