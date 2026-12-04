"""Famous calendar, event and lotto plays, translated to long QQQ 0DTE options
(round 6 scorecard, family "calendar": scripts/eval_famous.py).

Five well-known calendar / event / opening-gap plays, each implemented with
its published or commonly taught rule, translated only where hourly bars or
the owner's rules (long 0DTE calls/puts only, entries 09:45..15:15, flat at
15:45) force it:

* PreFomcDrift     Lucca & Moench (2015, Journal of Finance), "The Pre-FOMC Announcement Drift"
* TurnOfTheMonth   Ariel (1987); Lakonishok & Smidt (1988); McConnell & Xu (2008)
* PowerHourLotto   popular retail 0DTE play (no published source)
* GapAndGo         classic day-trading setup (retail day-trading education)
* GapFill          classic opening-gap fade (retail day-trading education)

Common translation (decided before any result was looked at):
* "long" / bullish -> buy a 0DTE call, "short" / bearish -> buy a 0DTE put.
  The sources describe the index or the stock itself; a long option has a
  premium to beat, so any published edge on the underlying is NOT the edge
  here.
* Every signal is read at a bar's close and fills at the next bar's open
  (engine rule). On hourly bars (09:30, 10:30, ... 15:30) the earliest
  entry is the 10:30 open (signal on the 09:30 bar) and the latest is the
  14:30 open (signal on the 13:30 bar); everything is flat at the owner's
  15:45 flatten = the 15:30 open on hourly bars (11:30 open on 13:00
  half days), not at the 16:00 close.
* Contracts: the scorecard's uniform rule (nearest-to-the-money strike that
  fits the bet) for every class except PowerHourLotto, whose rule IS the
  contract choice (cheap out-of-the-money lotto: strike_k = 2). No class sets
  size_frac.
* Option prices are the engine's Black-Scholes model at the prior day's VXN
  x an IV multiplier (no real option quotes).
* No option take-profit / stop / time stop unless the rule has one.

Calendars (FOMC dates, exchange holidays) are hard-coded / rule-based and
known in advance; nothing here learns them from the bars. Daily data is used
only through the engine's prior-day columns (pdc = prior daily close).

Publication facts below were checked with web searches on 2026-12-04; the
primary PDFs and federalreserve.gov could not be opened from this machine
(the hosts were blocked), so figures marked "secondary" come from search
snippets / summaries and figures marked "unverified" could not be confirmed.

SCORECARD SUMMARY (scenario #10, results/famous_calendar.json): every class
loses money per trade on the option, in dev and holdout alike, except the
gap fill's dev half (+5.8%, t 0.59, reversed to -22.7% in the holdout). No
hindsight ceiling exceeds x1.001 (6,897x is needed for $1,450 -> $10M);
no owner or max run gets anywhere near $10M.
"""
from __future__ import annotations

from datetime import date, timedelta
from functools import lru_cache

import numpy as np
import pandas as pd
from dateutil.easter import easter

from ..data import interval_minutes
from .base import ExitRules, Strategy


def _hold(use_levels: bool = False) -> ExitRules:
    """Held to the flatten unless a u_stop / u_target / exit column says otherwise."""
    return ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=use_levels,
                     exit_on_opposite=False)


def _next_open_is(f: pd.DataFrame, iv: int, minute_after_open: int) -> np.ndarray:
    """True on the bar whose NEXT open is `minute_after_open` minutes after 09:30."""
    return (f["min_from_open"].to_numpy() + iv) == minute_after_open


ENTRY_1030 = 60  # 10:30 open
ENTRY_1430 = 300  # 14:30 open
EXIT_1330 = 240  # 13:30 open


# ----------------------------------------------------------------- calendars
# Scheduled FOMC policy-statement dates (statement at 14:00 ET on the second
# day of each two-day meeting; 2024-11-07 was a Thursday because of the
# election). Sources (web searches 2026-12-04; federalreserve.gov itself was
# blocked from this machine, so these are search snippets of Fed pages):
#   2024: Fed press release of 2023-06-23 (tentative 2024 schedule) and the
#         Fed's 2024 annual-report minutes; NAFCU summary.
#   2025: Fed press release of 2024-08-09 (tentative 2025 schedule); ABA
#         Banking Journal summary.
#   2026: Fed calendar page (fomccalendars.htm), Fed press releases dated
#         2026-03-18, 2026-04-29, 2026-07-29 and minutes dated 2026-01-28,
#         2026-03-18, 2026-07-29; Kiplinger / Yahoo Finance calendars.
#         2026-09-16 and 2026-10-28 statements appear in secondary snippets.
# No unscheduled (inter-meeting) announcements are included: the paper's
# drift is for SCHEDULED meetings, whose dates are published a year ahead.
FOMC_STATEMENT_DATES: tuple[date, ...] = tuple(
    date.fromisoformat(s)
    for s in (
        "2024-01-31", "2024-03-20", "2024-05-01", "2024-06-12",
        "2024-07-31", "2024-09-18", "2024-11-07", "2024-12-18",
        "2025-01-29", "2025-03-19", "2025-05-07", "2025-06-18",
        "2025-07-30", "2025-09-17", "2025-10-29", "2025-12-10",
        "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17",
        "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
    )
)

# Exchange closures that are not regular holidays, each announced days in
# advance: 2025-01-09 national day of mourning for President Carter (NYSE /
# Nasdaq closure announced in late December 2024).
SPECIAL_CLOSURES: frozenset[date] = frozenset({date(2025, 1, 9)})


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    """n-th (1-based) weekday (Mon=0) of a month; n = -1 for the last one."""
    if n > 0:
        d = date(year, month, 1)
        d = d + timedelta(days=(weekday - d.weekday()) % 7)
        return d + timedelta(weeks=n - 1)
    nxt = date(year + (month == 12), month % 12 + 1, 1)
    d = nxt - timedelta(days=1)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def _observed(d: date, saturday_to_friday: bool = True) -> date | None:
    if d.weekday() == 5:
        return d - timedelta(days=1) if saturday_to_friday else None
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


@lru_cache(maxsize=None)
def nyse_holidays(year: int) -> frozenset[date]:
    """NYSE full-day holidays of a year by the exchange's published rules
    (valid from 2022, when Juneteenth was added), plus SPECIAL_CLOSURES.
    New Year's Day on a Saturday is not observed on the Friday before."""
    h = {
        _observed(date(year, 1, 1), saturday_to_friday=False),
        _nth_weekday(year, 1, 0, 3),  # Martin Luther King Jr. Day
        _nth_weekday(year, 2, 0, 3),  # Washington's Birthday
        easter(year) - timedelta(days=2),  # Good Friday
        _nth_weekday(year, 5, 0, -1),  # Memorial Day
        _observed(date(year, 6, 19)) if year >= 2022 else None,  # Juneteenth
        _observed(date(year, 7, 4)),
        _nth_weekday(year, 9, 0, 1),  # Labor Day
        _nth_weekday(year, 11, 3, 4),  # Thanksgiving
        _observed(date(year, 12, 25)),
    }
    h.discard(None)
    h |= {d for d in SPECIAL_CLOSURES if d.year == year}
    return frozenset(h)


@lru_cache(maxsize=None)
def month_sessions(year: int, month: int) -> tuple[date, ...]:
    """Trading sessions of a calendar month (weekdays minus NYSE holidays)."""
    days = pd.bdate_range(date(year, month, 1), periods=31)
    days = [d.date() for d in days if d.month == month]
    hol = nyse_holidays(year)
    return tuple(d for d in days if d not in hol)


def turn_of_month_day(d: date) -> int:
    """Lakonishok-Smidt TOM label of a session: -1 = last trading day of the
    month, +1..+3 = first three trading days, 0 = any other day (or not a
    session). Uses only the exchange calendar, never the bars."""
    s = month_sessions(d.year, d.month)
    if d not in s:
        return 0
    i = s.index(d)
    if i == len(s) - 1:
        return -1
    if i < 3:
        return i + 1
    return 0


# --------------------------------------------------------------------------
class PreFomcDrift(Strategy):
    """famous_pre_fomc: the pre-FOMC announcement drift.

    SOURCE
        David O. Lucca, Emanuel Moench, "The Pre-FOMC Announcement Drift",
        Journal of Finance 70(1), 329-371, 2015 (NY Fed Staff Report 512,
        2011, revised 2013).

    PUBLISHED RULE
        Stocks rise in the 24 hours before SCHEDULED FOMC announcements:
        be long the S&P 500 from 14:00 ET on the day before a scheduled
        announcement until just before the 14:00 statement (the paper's
        intraday window; the exact window is from memory: unverified), flat
        otherwise.

    PUBLISHED PERFORMANCE CLAIM
        Since 1994 the S&P 500 rose on average 49 basis points in the 24
        hours before scheduled FOMC announcements (authors' 2012 Boston Fed
        slides and a CEPR/VoxEU column: secondary); this pre-FOMC return
        accounts for about 80% of annual realized U.S. excess stock returns
        since 1994 (NY Fed Staff Report 512 abstract: secondary). No such
        drift before 1980. Later evidence: Kurov, Wolfe & Gilbert, "The
        disappearing pre-FOMC announcement drift" (sample to 2019), find it
        substantially weaker since 2016 (search snippet: secondary).

    TRANSLATION (chosen once, before any result)
        * Overnight holding is impossible with 0DTE and with the owner's
          15:45 flatten, so only the announcement-day part of the window is
          traded: on every scheduled FOMC statement day (FOMC_STATEMENT_DATES,
          hard-coded from the Fed's published calendar), buy a call at the
          10:30 open (signal on the 09:30 bar) and close it at the 13:30 open
          (exit_signal on the bar whose next open is 13:30), i.e. 30 minutes
          before the 14:00 statement, as the paper's window ends before it.
          The 09:30-10:30 hour of the drift is missed (first entry 10:30 on
          hourly bars).
        * QQQ instead of the S&P 500 (the owner trades QQQ).
        * No stop, no target.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_calendar.json)
        famous_pre_fomc              trades   23  win 8.7%  avg/trade -42.6% (dev -39.6%, holdout -46.5%)  owner $1,102  max $951  ceiling x0.91 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -43.0% / -42.6% / -42.3% (t -8.1 / -9.71 /
        -11.54); holdout 0 wins in 10 at every scenario. Ceiling x0.906 /
        x0.906 / x0.907 at the smallest fraction (0.01): every bet size loses.
        Owner's rules end at $1,114 / $1,102 / $1,094 (25% floor reached after
        6-8 trades, last trade in 2024), max rules at $955 / $951 / $953; $10M
        never reached. QQQ itself FELL on average 0.08% from 10:30 to 13:30 on
        these 23 days (up on 7): no drift in this window in 2024-2026, and the
        option premium added the rest of the loss.
    """

    def __init__(self):
        super().__init__(name="famous_pre_fomc",
                         params={"days": "scheduled FOMC statement days", "entry": "10:30", "exit": "13:30"},
                         exits=_hold())

    @staticmethod
    def is_fomc_day(f: pd.DataFrame) -> np.ndarray:
        dates = set(FOMC_STATEMENT_DATES)
        return np.array([d.date() in dates for d in pd.DatetimeIndex(f["date"])], bool)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        day = self.is_fomc_day(f)
        sig = np.where(day & _next_open_is(f, iv, ENTRY_1030), 1, 0).astype(int)
        ex = day & _next_open_is(f, iv, EXIT_1330)
        return pd.DataFrame({"signal": sig, "exit_signal": ex}, index=f.index)


# --------------------------------------------------------------------------
class TurnOfTheMonth(Strategy):
    """famous_turn_of_month: the turn-of-the-month effect.

    SOURCE
        Robert A. Ariel, "A Monthly Effect in Stock Returns", Journal of
        Financial Economics 18(1), 161-174, 1987.
        Josef Lakonishok, Seymour Smidt, "Are Seasonal Anomalies Real? A
        Ninety-Year Perspective", Review of Financial Studies 1(4),
        403-425, 1988.
        John J. McConnell, Wei Xu, "Equity Returns at the Turn of the
        Month", Financial Analysts Journal 64(2), 49-64, 2008.

    PUBLISHED RULE
        Hold stocks over the turn of the month: the last trading day of a
        month and the first three trading days of the next (Lakonishok &
        Smidt's -1..+3 window, used by McConnell & Xu), flat otherwise.
        (Ariel's version: the last day of the prior month through the first
        half of the month.)

    PUBLISHED PERFORMANCE CLAIM
        Lakonishok & Smidt: DJIA 1897-1986, the turn of the month accounts
        for almost all of the Dow's positive return (secondary); their
        four-day figure (about 0.47% vs about 0.06% for an average four-day
        span) is from memory and could not be confirmed (unverified).
        McConnell & Xu: U.S. 1926-2005, "investors received no reward for
        bearing market risk except at turns of the month" (abstract, search
        snippet: secondary); the effect persists 1987-2005 and is not
        confined to small stocks (secondary); present in 30 of 35 countries
        (from memory: unverified). Ariel: positive mean returns only from
        the last day of the prior month through the first half of the
        month (from memory: unverified). Later work reports the effect has
        weakened ("The disappearing turn-of-month effect", Finance Research
        Letters, 2025: title only, secondary).

    TRANSLATION (chosen once, before any result)
        * The papers hold close-to-close over four days; 0DTE cannot be held
          overnight, so each TOM day is its own intraday trade: buy a call
          at the 10:30 open (signal on the 09:30 bar) on every TOM day
          (-1, +1, +2, +3), held to the owner's flatten (15:30 open). The
          overnight returns, where much of the effect may sit, are not
          captured.
        * Which day is the last / first trading day of a month comes from
          the exchange calendar (weekdays minus NYSE holidays by rule, plus
          announced special closures; nyse_holidays / month_sessions), known
          in advance, never from the bars. Half-day sessions are sessions.
        * QQQ instead of the DJIA / CRSP index. No stop, no target.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_calendar.json)
        famous_turn_of_month         trades  137  win 29.9%  avg/trade -23.3% (dev -16.0%, holdout -32.7%)  owner $1,090  max $951  ceiling x0.72 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -10.2% / -23.3% / -33.2% (t -1.09 / -3.01 /
        -5.14); dev -1.2% / -16.0% / -27.2%, holdout -21.8% / -32.7% / -41.0%.
        Ceiling x0.862 / x0.723 / x0.631 (fraction 0.01). Owner's rules end at
        $1,368 / $1,090 / $1,092, max rules at $951 / $951 / $953; $10M never
        reached. QQQ itself rose on average +0.08% from 10:30 to 15:30 on TOM
        days (up on 61%): the effect is visible on the underlying but far too
        small to pay an at-the-money 0DTE's decay and spread. 138 signal days,
        137 trades: 2026-01-30 has only two hourly bars in the data (no entry)
        and 2026-02-02 is missing from the intraday data.
    """

    WINDOW = (-1, 1, 2, 3)  # published (Lakonishok & Smidt)

    def __init__(self):
        super().__init__(name="famous_turn_of_month", params={"tom_days": list(self.WINDOW), "entry": "10:30"},
                         exits=_hold())

    @classmethod
    def is_tom_day(cls, f: pd.DataFrame) -> np.ndarray:
        lab = {d: turn_of_month_day(d) for d in set(pd.DatetimeIndex(f["date"]).date)}
        return np.array([lab[d] in cls.WINDOW for d in pd.DatetimeIndex(f["date"]).date], bool)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        sig = np.where(self.is_tom_day(f) & _next_open_is(f, iv, ENTRY_1030), 1, 0).astype(int)
        return pd.DataFrame({"signal": sig}, index=f.index)


# --------------------------------------------------------------------------
class PowerHourLotto(Strategy):
    """famous_power_hour_lotto: the retail "power hour" 0DTE lotto.

    SOURCE
        No academic or single published source: a popular retail 0DTE play
        (social media, TradingView ideas, 0DTE guides). Rule as given in
        the round-6 task: late in the day, buy cheap out-of-the-money 0DTE
        contracts in the direction of the day's move and hold into the
        close ("lotto").

    PUBLISHED RULE
        At 14:30 ET (the close of the 13:30-14:30 hour): QQQ up on the day
        (vs today's open) -> buy an out-of-the-money call; down -> an
        out-of-the-money put; hold to the close.

    PUBLISHED PERFORMANCE CLAIM
        None found. Searches turned up no backtest of an OTM power-hour lotto
        on SPY/QQQ; secondary sources describe lottery-style 0DTE buys as
        having a very low win rate and most retail 0DTE accounts as having
        negative expectancy (secondary).

    TRANSLATION (chosen once, before any result)
        * Day's move = close of the bar ending at 14:30 (the 13:30 bar on
          hourly data) / the day's first open (the 09:30 bar's open) - 1;
          > 0 -> call, < 0 -> put, == 0 -> no trade. Entry at the 14:30
          open, the latest the owner's window allows on hourly bars.
        * Contract: strike_k = 2, two strikes out of the money (the engine's
          count: 0 = first strike at/in the money, 1 = first strike out of
          the money). The rule specifies the cheap OTM contract, so this is
          the one class that sets the strike. No size_frac.
        * Held to the owner's flatten (15:30 open), not the 16:00 close: the
          real "power hour" (15:00-16:00) is mostly unavailable. No trade on
          13:00 half days (no 13:30 bar). No stop, no target.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_calendar.json)
        famous_power_hour_lotto      trades  721  win 11.8%  avg/trade -50.3% (dev -51.0%, holdout -49.5%)  owner $1,101  max $954  ceiling x0.03 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -43.4% / -50.3% / -54.1% (t -8.14 / -13.19 /
        -18.86), median -81.9% / -76.7% / -72.6%, win 14.3% / 11.8% / 9.7%
        (720 trades at #20). Ceiling x0.04 / x0.025 / x0.02: even 1% bets lose
        96-98% of the account over the 3 years. Owner's rules end at $1,088 /
        $1,101 / $1,088 (floor hit within the first 2-3 trades), max rules at
        $950 / $954 / $957; $10M never reached. The day's direction at 14:30
        called the next hour right 50.5% of the time (a coin flip).
    """

    STRIKE_K = 2

    def __init__(self):
        super().__init__(name="famous_power_hour_lotto",
                         params={"strike_k": self.STRIKE_K, "signal_bar_close": "14:30", "entry": "14:30"},
                         exits=_hold())

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        day_open = f["open"].groupby(f["date"]).transform("first").to_numpy(float)
        move = f["close"].to_numpy(float) / day_open - 1
        at = _next_open_is(f, iv, ENTRY_1430)
        sig = np.where(at, np.sign(move), 0).astype(int)
        k = np.where(sig != 0, float(self.STRIKE_K), np.nan)
        return pd.DataFrame({"signal": sig, "strike_k": k}, index=f.index)


# --------------------------------------------------------------------------
def _first_hour(f: pd.DataFrame, iv: int) -> pd.DataFrame:
    """Opening gap and the first hour's open/high/low/close, carried on the
    bar whose close ends the first hour (NaN on every other bar)."""
    date_ = f["date"]
    mfo = f["min_from_open"]
    in_h = mfo < ENTRY_1030
    o = f["open"].groupby(date_).transform("first")
    h = f["high"].where(in_h).groupby(date_).cummax()
    l = f["low"].where(in_h).groupby(date_).cummin()
    end = _next_open_is(f, iv, ENTRY_1030)
    gap = o / f["pdc"] - 1
    out = pd.DataFrame({"gap": gap, "open": o, "high": h, "low": l, "close": f["close"]}, index=f.index)
    out.loc[~end] = np.nan
    return out


GAP_MIN = 0.005  # "gaps more than 0.5%"


class GapAndGo(Strategy):
    """famous_gap_and_go: trade with a large opening gap that keeps going.

    SOURCE
        Classic day-trading setup taught by retail educators (no academic
        source): e.g. Benzinga "Simple Gap and Go", TradeZella "Gap and Go
        Strategy", StockCharts ChartSchool "Gap Trading Strategies", Warrior
        Trading (small caps). Gap threshold and first-candle rule as given in
        the round-6 task.

    PUBLISHED RULE (commonly taught)
        A stock gaps up (down) at the open; if the first candle keeps going
        in the gap's direction, go long (short) with the gap; stop at the
        first candle's low (high). Guides use 1- or 5-minute candles and
        give no standard gap threshold and no standard profit target
        (secondary: web search summaries).

    PUBLISHED PERFORMANCE CLAIM
        None found (educational material, no backtests).

    TRANSLATION (chosen once, before any result)
        * Gap = today's first open (09:30 bar's open) / prior daily close
          (pdc) - 1; trade only if |gap| > 0.5% (task's threshold).
        * First candle = the first hourly bar (09:30-10:30). "Closes further
          in the gap's direction" = its close is beyond its own open in the
          gap's direction (gap up: close > open; gap down: close < open).
        * Gap up -> buy a call at the 10:30 open, u_stop = first bar's low;
          gap down -> buy a put, u_stop = first bar's high.
        * No profit target (the guides give none consistently): held to the
          owner's flatten (15:30 open) unless the stop is hit.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_calendar.json)
        famous_gap_and_go            trades  151  win 27.2%  avg/trade -17.6% (dev -13.3%, holdout -21.9%)  owner $1,132  max $953  ceiling x0.76 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -5.8% / -17.6% / -26.2% (t -0.64 / -2.44 /
        -4.46); dev +0.5% / -13.3% / -23.2%, holdout -12.0% / -21.9% / -29.2%.
        Ceiling x0.908 / x0.762 / x0.67 (fraction 0.01). Owner's rules end at
        $1,089 / $1,132 / $1,092, max rules at $953 / $953 / $951; $10M never
        reached. 46 of 151 trades stopped at the first bar's extreme; QQQ
        moved +0.02% on average in the trade's direction (no continuation).
        152 signals, 151 trades (2026-01-30: two bars only in the data).
    """

    def __init__(self):
        super().__init__(name="famous_gap_and_go", params={"gap_min": GAP_MIN, "first_candle": "first hour"},
                         exits=_hold(use_levels=True))

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        fh = _first_hour(f, iv)
        g, o, h, l, c = (fh[k].to_numpy(float) for k in ("gap", "open", "high", "low", "close"))
        with np.errstate(invalid="ignore"):
            up = (g > GAP_MIN) & (c > o)
            dn = (g < -GAP_MIN) & (c < o)
        sig = np.where(up, 1, np.where(dn, -1, 0)).astype(int)
        stop = np.where(up, l, np.where(dn, h, np.nan))
        return pd.DataFrame({"signal": sig, "u_stop": stop}, index=f.index)


class GapFill(Strategy):
    """famous_gap_fill: fade a large opening gap back to the prior close.

    SOURCE
        Classic opening-gap fade taught by retail educators (no academic
        source): e.g. The Right Trader "Gap Trading Strategy" / "Gap Fade
        Strategy", Trade-Ideas "Gap Fill Trading Strategy", StockCharts
        ChartSchool. Gap threshold as given in the round-6 task.

    PUBLISHED RULE (commonly taught)
        Fade an opening gap only after the first bar rejects the open (it
        closes back through the open, toward the prior close); stop beyond
        that bar's extreme; target = the prior session's close (the gap
        fill); otherwise exit at the session close (The Right Trader,
        15-minute first bar: secondary, search summary).

    PUBLISHED PERFORMANCE CLAIM
        None found (educational material, no backtests).

    TRANSLATION (chosen once, before any result)
        * Gap = today's first open / prior daily close (pdc) - 1; trade only
          if |gap| > 0.5% (task's threshold).
        * First bar = the first hourly bar (09:30-10:30). Gap up and the bar
          closes below its open -> buy a put at the 10:30 open; gap down and
          the bar closes above its open -> buy a call.
        * u_target = pdc (the fill); u_stop = the first bar's high (put) /
          low (call).
        * If the first bar already reached the prior close (gap up: low <=
          pdc; gap down: high >= pdc), the gap is filled and the published
          trade is over before it can be entered: no trade.
        * Otherwise held to the owner's flatten (15:30 open).

    SCORECARD (python scripts/eval_famous.py ..., results/famous_calendar.json)
        famous_gap_fill              trades  123  win 40.7%  avg/trade -9.0% (dev 5.8%, holdout -22.7%)  owner $1,467  max $951  ceiling x0.89 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: +0.4% / -9.0% / -15.9% (t 0.06 / -1.45 /
        -3.01); dev +19.4% / +5.8% / -4.1% (t 1.64 / 0.59 / -0.50, not
        significant), holdout -17.1% / -22.7% / -26.8% (t -1.91 / -3.04 /
        -4.17): the dev edge did not survive. Ceiling x1.001 (fraction 0.01,
        21,627 years to $10M) / x0.892 / x0.82. Owner's rules end at $2,330
        (high $3,105) / $1,467 (high $1,954) / $1,149, max rules at $953 /
        $951 / $950 (50% bets hit the $950 floor in early 2024); $10M never
        reached. Exits at #10: 46 targets (gap filled), 38 stops, 39 flatten.
    """

    def __init__(self):
        super().__init__(name="famous_gap_fill", params={"gap_min": GAP_MIN, "first_candle": "first hour"},
                         exits=_hold(use_levels=True))

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        fh = _first_hour(f, iv)
        g, o, h, l, c = (fh[k].to_numpy(float) for k in ("gap", "open", "high", "low", "close"))
        pdc = f["pdc"].to_numpy(float)
        with np.errstate(invalid="ignore"):
            put = (g > GAP_MIN) & (c < o) & (l > pdc)
            call = (g < -GAP_MIN) & (c > o) & (h < pdc)
        sig = np.where(call, 1, np.where(put, -1, 0)).astype(int)
        on = sig != 0
        stop = np.where(call, l, np.where(put, h, np.nan))
        tgt = np.where(on, pdc, np.nan)
        return pd.DataFrame({"signal": sig, "u_stop": stop, "u_target": tgt}, index=f.index)


ALL = (PreFomcDrift, TurnOfTheMonth, PowerHourLotto, GapAndGo, GapFill)
