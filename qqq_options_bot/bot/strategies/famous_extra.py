"""Famous strategies the four round-6 families did not cover, translated to
long QQQ 0DTE options (round 6 scorecard, family "extra":
scripts/eval_famous.py). Added by the final critic.

* VwapTrend   Zarattini & Aziz (2023), "Volume Weighted Average Price (VWAP):
              The Holy Grail for Day Trading Systems" -- a published,
              parameter-free intraday rule tested on QQQ itself, with one of
              the largest published claims for QQQ day trading (+671%).
              famous_ta.VwapReclaim is NOT this rule: it enters only on a
              cross of VWAP and never on the first bar, so it never holds a
              trend day on which price stays on one side of VWAP; this rule
              is always in the market from the first decision.
* PreHoliday  Ariel (1990), "High Stock Returns before Holidays" -- the
              classic pre-holiday calendar anomaly, which Ariel also found
              in HOURLY returns ("high returns throughout the day"), so an
              intraday translation is fair.

Common translation (decided before any result was looked at):
* "long" / bullish -> buy a 0DTE call, "short" / bearish -> buy a 0DTE put.
  The sources trade the index / ETF itself; a long option has a premium to
  beat, so a published edge on the underlying is not the edge here.
* Signals are read at a bar's close and fill at the next bar's open (engine
  rule). On hourly bars (09:30 ... 15:30) the first entry is the 10:30 open
  and everything is flat at the owner's 15:45 flatten = the 15:30 open.
* Contracts: the scorecard's uniform rule (nearest-to-the-money strike that
  fits the bet). No class sets strike_k or size_frac.
* Option prices: the engine's Black-Scholes at the prior day's VXN x an IV
  multiplier (no real option quotes).
* No parameters were searched; both rules have no free parameters.

Publication facts were checked with web searches on 2026-12-04. The paper
pages (concretumgroup.com, bearbulltraders.com) could not be opened from this
machine (hosts outside the session's network), so figures marked "secondary"
come from search-result snippets and replication write-ups.
"""
from __future__ import annotations

from datetime import date, timedelta
from functools import lru_cache

import numpy as np
import pandas as pd

from ..data import interval_minutes
from .base import ExitRules, Strategy
from .famous_calendar import nyse_holidays


# --------------------------------------------------------------------------
class VwapTrend(Strategy):
    """famous_vwap_trend: Zarattini & Aziz's VWAP trend-following day trade.

    SOURCE
        Carlo Zarattini, Andrew Aziz, "Volume Weighted Average Price (VWAP):
        The Holy Grail for Day Trading Systems", SSRN working paper 4631351,
        2023 (Concretum Group / Bear Bull Traders).

    PUBLISHED RULE (secondary: search snippets of the authors' summary and a
    QuantConnect reproduction that says it follows the paper; the PDF was not
    opened)
        Trade QQQ (or TQQQ) on 1-minute bars. Go long when a 1-minute candle
        closes above the session VWAP, go short when it closes below; reverse
        on every cross; flat one minute before the close (no overnight risk).
        100% of equity per trade, commission $0.0005 per share. (A one-minute
        wait after the open is mentioned in a forum post about the paper's
        section 3.5: unverified.)

    PUBLISHED PERFORMANCE CLAIM
        QQQ, January 2018 - September 2023: $25,000 -> $192,656 net of
        commissions (+671%) vs +126% for buy-and-hold QQQ (authors' summary:
        secondary); Sharpe about 2.1 vs 0.7 and maximum drawdown 9.4% vs 37%
        (authors' newsletter: secondary, unverified against the paper). TQQQ:
        $25,000 -> about $2.09M (secondary). Independent QuantConnect
        replications reportedly found far lower numbers (secondary).

    TRANSLATION (chosen once, before any result)
        * Hourly bars instead of 1-minute bars (only hourly data covers
          2024-2026). The state is read at every hourly close: +1 if the
          close is above the engine's session VWAP, -1 if below; an exact
          tie keeps the previous state of the same session (0 if none).
        * VWAP is the engine's feature: cumulative (typical price x volume) /
          volume of the session's HOURLY bars, not 1-minute bars. On the first
          bar it equals that bar's typical price (H+L+C)/3, so the first
          decision (09:30 close) is "close above / below the first hour's
          typical price" -- a forced artifact of hourly data.
        * +1 = hold a 0DTE call, -1 = hold a 0DTE put. The state is emitted
          on every bar (signal = state), so the engine enters whenever it is
          flat and reverses at the next open when the state flips
          (exit_on_opposite). No option stop / target / time stop.
        * First entry at the 10:30 open (paper: right after the open); flat at
          the 15:30 open (owner's 15:45 flatten; paper: 15:59).
        * Position size: the scorecard's uniform sizing, not 100% of equity.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_extra.json)
        famous_vwap_trend            trades 1466  win 18.1%  avg/trade -23.6% (dev -22.3%, holdout -25.4%)  owner $1,322  max $953  ceiling x0.03 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -16.6% / -23.6% / -30.4% (t -5.94 /
        -10.47 / -16.05); median -46.1% / -44.8% / -45.4%. Dev -14.7% / -22.3%
        / -27.8% (846 trades), holdout -19.3% / -25.4% / -33.9% (620 trades).
        Ceiling x0.081 / x0.030 / x0.011 at the smallest fraction (0.01);
        holdout-only x0.295 / x0.203 / x0.120: every bet size loses. Owner's
        rules end at $1,421 / $1,322 / $1,088 (25% floor hit by 2024-01-19,
        13-16 trades), max rules at $953 / $953 / $950; $10M never reached.
        About 2 trades a day (874 reversals, 592 flattens). On QQQ itself the
        traded windows earn +0.006% per trade in the signal's direction (t
        0.38; right 38.9% of the time), and the rule held 10:30-15:30 at 1x with
        no costs makes +0.011% a day (t 0.39, x1.06 over 729 days): the
        published VWAP trend edge is not present on hourly QQQ 2024-2026, so
        the option premium is pure cost.
    """

    def __init__(self):
        super().__init__(
            name="famous_vwap_trend",
            params={"bars": "hourly", "rule": "close above session VWAP -> call, below -> put, reverse on cross"},
            exits=ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=False,
                            exit_on_opposite=True),
        )

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        raw = np.sign(f["close"].to_numpy(float) - f["vwap"].to_numpy(float))
        raw = np.where(np.isfinite(raw), raw, 0.0)
        s = pd.Series(np.where(raw != 0, raw, np.nan), index=f.index)
        # A tie keeps the session's previous state (forward fill within the day only).
        state = s.groupby(pd.DatetimeIndex(f["date"]).date).ffill().fillna(0).astype(int)
        return pd.DataFrame({"signal": state.to_numpy()}, index=f.index)


# --------------------------------------------------------------------------
@lru_cache(maxsize=None)
def pre_holiday_sessions(year: int) -> frozenset[date]:
    """Last trading session before each NYSE full-day holiday / announced
    closure whose date falls in `year` (exchange calendar only, never bars).
    A holiday right after a weekend gives the Friday before it."""
    out = set()
    hol = set(nyse_holidays(year - 1)) | set(nyse_holidays(year)) | set(nyse_holidays(year + 1))
    for h in nyse_holidays(year):
        d = h - timedelta(days=1)
        while d.weekday() >= 5 or d in hol:
            d -= timedelta(days=1)
        out.add(d)
    return frozenset(out)


class PreHoliday(Strategy):
    """famous_pre_holiday: the pre-holiday effect.

    SOURCE
        Robert A. Ariel, "High Stock Returns before Holidays: Existence and
        Evidence on Possible Causes", Journal of Finance 45(5), 1611-1626,
        1990. Related: Lakonishok & Smidt (1988), "Are Seasonal Anomalies
        Real? A Ninety-Year Perspective", Review of Financial Studies.

    PUBLISHED RULE
        Hold the market on the trading day before each exchange holiday
        closing (prior close to pre-holiday close), flat otherwise.

    PUBLISHED PERFORMANCE CLAIM
        U.S. stocks 1963-1982: pre-holiday mean returns were nine to fourteen
        times the mean return of the other days, and over one third of the
        market portfolio's total return was earned on the about eight
        pre-holiday trading days a year; hourly returns were high throughout
        the pre-holiday day; the effect held in a 1983-86 post-test (Ariel's
        abstract via IDEAS/RePEc: secondary). Later evidence: Ko & Yang
        (Critical Finance Review, 2024) find that for 1983-2019 the effect
        survives only among small firms and is insignificant for large firms,
        especially after 1990 (abstract snippet: secondary).

    TRANSLATION (chosen once, before any result)
        * 0DTE cannot hold the overnight part (prior close -> open), so the
          trade is the pre-holiday session itself: buy a call at the 10:30
          open (signal on the 09:30 bar) and hold it to the owner's flatten
          (15:30 open; earlier on 13:00 half days such as July 3 / Dec 24).
          Ariel reports high returns throughout the pre-holiday day, so the
          intraday window is part of the published effect.
        * Holidays: NYSE full-day holidays by the exchange's rules plus
          announced special closures (famous_calendar.nyse_holidays, which
          includes the 2025-01-09 closure, announced in December 2024). The
          pre-holiday session is the last weekday before the holiday that is
          not itself a holiday; e.g. the Friday before a Monday holiday, the
          Wednesday before Thanksgiving. Known in advance, never from bars.
        * QQQ instead of the CRSP index (the owner trades QQQ; Ko & Yang's
          large-firm result suggests QQQ is the harder case). No stop, no
          target.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_extra.json)
        famous_pre_holiday           trades   29  win 20.7%  avg/trade -27.8% (dev -37.6%, holdout -13.8%)  owner $1,089  max $952  ceiling x0.92 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -17.7% / -27.8% / -35.5% (t -0.89 / -1.68
        / -2.53); median -40.1% / -46.8% / -51.9%. Dev -30.1% / -37.6% / -43.4%
        (17 trades), holdout -0.0% / -13.8% / -24.4% (12 trades; the
        scorecard counts the 2025-08-29 trade as holdout). Ceiling x0.949 /
        x0.922 / x0.901 (fraction 0.01); holdout-only x0.999 / x0.983 / x0.971.
        Owner's rules end at $1,090 / $1,089 / $1,089 (floor hit by
        2024-08-30), max rules at $952 / $952 / $951; $10M never reached. QQQ
        itself rose from 10:30 to 15:30 on 69% of these days, +0.151% on
        average (t 1.02, 29 days): the effect is visible, but an at-the-money
        0DTE needs roughly +0.25% (#1) to +0.42% (#10) just to break even.
        Without its best 3 trades (+359%, +95%, +50%) the mean at #10 is
        -50.4%. Only 29 trades: no conclusion either way about the effect
        itself, but it cannot compound $1,450 toward $10M.
    """

    def __init__(self):
        super().__init__(name="famous_pre_holiday",
                         params={"days": "last session before each NYSE holiday", "entry": "10:30"},
                         exits=ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=False,
                                         exit_on_opposite=False))

    @staticmethod
    def is_pre_holiday(f: pd.DataFrame) -> np.ndarray:
        days = pd.DatetimeIndex(f["date"]).date
        # A holiday early in January (New Year's Day) has its pre-holiday session in December.
        lab = {d: d in pre_holiday_sessions(d.year) or d in pre_holiday_sessions(d.year + 1) for d in set(days)}
        return np.array([lab[d] for d in days], bool)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        first_entry_bar = (f["min_from_open"].to_numpy() + iv) == 60  # next open is 10:30
        sig = np.where(self.is_pre_holiday(f) & first_entry_bar, 1, 0).astype(int)
        return pd.DataFrame({"signal": sig}, index=f.index)


ALL = (VwapTrend, PreHoliday)
