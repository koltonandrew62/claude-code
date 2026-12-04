"""Famous mean-reversion rules, translated to long QQQ 0DTE options
(round 6 scorecard, family "meanrev": scripts/eval_famous.py).

Five widely published / widely taught mean-reversion rules, each with its
standard published parameters, translated only where hourly bars or the
owner's rules (long 0DTE calls and puts only, entries 09:45..15:15, flat at
15:45) force it:

* ConnorsRSI2          Connors & Alvarez (2008), 2-period RSI with a 200-day filter
* IBS                  Pagonidis (2013), internal bar strength
* Double7s             Connors & Alvarez (2008), "Double 7's"
* BollingerReversion   Bollinger bands (20, 2) on hourly bars, close back inside
* BigDownDay           "buy the big down day" (> 2% daily move, faded next day)

READ THIS FIRST: the published edges of the four daily rules are measured
close-to-close. The rules buy at the CLOSE of the signal day and are paid
mostly by the overnight gap and the next morning. A 0DTE option bought the
next session can only capture the part of the move between its entry (the
10:30 open on hourly bars, the first hourly open at or after the owner's
09:45 first entry) and the 15:30 flatten. The signal close -> next 10:30
part of the published edge is missed entirely, and the option premium
(theta plus the spread) has to be beaten on top.

Common translation (decided once, before any result was looked at):
* "long" -> buy a 0DTE call, "short" -> buy a 0DTE put. No strike_k, no
  size_frac: none of these rules specifies an option contract, so the
  scorecard's uniform rule (nearest-to-the-money strike that fits) is used.
* Daily rules use only COMPLETED prior days: for a trading day D, the rule's
  state is the one after the close of the last daily row dated before D.
  The daily rows come from the same file the features are built from
  (bot.data.load_daily("QQQ"); tests pass a cut copy via `self.daily`). As
  a consistency guard, a day only trades if that prior close equals the
  feature table's own prior-day close ("pdc"); a missing or stale daily row
  gives no signal.
* Daily signals are put on the bar whose NEXT open is the first one at or
  after the owner's first entry time (09:45), i.e. the 09:30 bar on hourly
  bars, so the option is bought at the 10:30 open. Each option is held to the
  15:30-open flatten (no option take-profit, stop or time stop: none of the
  rules has one). An intraday exit is used only where the rule's own exit
  can be checked intraday (the Bollinger middle band); every daily rule's
  exit is a daily-CLOSE condition, evaluated after the flatten.
* Multi-day rules (RSI(2), Double 7's) hold the published position for
  several days. Translation: a 0DTE option is bought on EVERY session that
  starts with the published system in a position (it entered at or before
  the prior close and its exit has not yet triggered at a close), i.e. one
  intraday option per day of the published holding period.
* Option prices are the engine's Black-Scholes model at the prior day's VXN
  x an IV multiplier (no real option quotes).

RESULT (results/famous_meanrev.json, scenario #10): every rule loses about
as much per trade as buying an at-the-money 0DTE every day at 10:30
(control: -35.7% a trade): RSI(2) -34.1%, IBS -33.4%, Double 7's -33.4%,
Bollinger -36.7%, big down day -29.4%. Every hindsight ceiling is below 1x
(best x0.867, big down day at #1), so no bet size takes $1,450 anywhere near
$10,000,000 (6,897x) with these signals; at #1 / #10 / #20 the owner's rules
end at their 25%-drawdown floors ($1,088 .. $2,111) and the max rules at the
$950 floor. On QQQ itself the signals moved the stock by only a
few hundredths of a percent in the traded direction between 10:30 and 15:30.

Publication facts were checked with web searches on 2026-12-04. The books
and papers themselves could not be opened from this machine (their hosts
were blocked), so rule wordings and figures marked "secondary" come from
summaries of the sources, and anything marked "unverified" could not be
confirmed at all.
"""
from __future__ import annotations

from datetime import time

import numpy as np
import pandas as pd

from ..config import RiskConfig
from ..data import interval_minutes
from ..indicators import rsi
from .base import ExitRules, Strategy

_OWNER = RiskConfig()  # the owner's defaults (the scorecard uses BotConfig())


def _after_open(t: time) -> int:
    """Minutes after 09:30 of a clock time."""
    return (t.hour - 9) * 60 + t.minute - 30


FIRST_ENTRY_MIN = _after_open(_OWNER.first_entry_time)  # 15  (09:45)
LAST_ENTRY_MIN = _after_open(_OWNER.last_entry_time)  # 345 (15:15)


def _interval(f: pd.DataFrame) -> int:
    return interval_minutes(f) if len(f) > 2 else 60


def _entry_ok(f: pd.DataFrame, iv: int) -> np.ndarray:
    """True on bars whose NEXT open falls inside the owner's entry window."""
    nxt = f["min_from_open"].to_numpy() + iv
    return (nxt >= FIRST_ENTRY_MIN) & (nxt <= LAST_ENTRY_MIN)


def _first_entry_bar(f: pd.DataFrame, iv: int) -> np.ndarray:
    """The bar whose next open is the first one at or after 09:45 (09:30 on
    hourly bars -> bought at the 10:30 open)."""
    m = f["min_from_open"].to_numpy()
    return (m + iv >= FIRST_ENTRY_MIN) & (m < FIRST_ENTRY_MIN)


def _hold_to_flatten(use_levels: bool = False) -> ExitRules:
    return ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=use_levels,
                     exit_on_opposite=False)


def _position_state(long_in, long_out, short_in, short_out) -> np.ndarray:
    """Published position after each daily close (+1 long, -1 short, 0 flat).
    Exits are checked first (never on the entry close itself), then entries
    when flat. One position at a time."""
    n = len(long_in)
    out = np.zeros(n, dtype=int)
    s = 0
    for t in range(n):
        if (s == 1 and long_out[t]) or (s == -1 and short_out[t]):
            s = 0
        if s == 0:
            if long_in[t]:
                s = 1
            elif short_in[t]:
                s = -1
        out[t] = s
    return out


# --------------------------------------------------------------------------
class _DailyRule(Strategy):
    """A rule decided on daily closes, traded with one 0DTE option the next
    session (bought at the first allowed open, held to the flatten)."""

    def _setup(self, name: str, params: dict):
        super().__init__(name=name, params=params, exits=_hold_to_flatten())
        self.daily: pd.DataFrame | None = None  # None -> bot.data.load_daily("QQQ")

    def _daily_frame(self) -> pd.DataFrame:
        if self.daily is None:
            from ..data import load_daily

            self.daily = load_daily("QQQ")
        d = self.daily[["open", "high", "low", "close"]].dropna().sort_index()
        return d[~d.index.duplicated(keep="last")]

    def daily_state(self, d: pd.DataFrame) -> np.ndarray:  # pragma: no cover
        """+1 / -1 / 0 after each daily close (only that close and earlier)."""
        raise NotImplementedError

    def daily_table(self) -> pd.DataFrame:
        d = self._daily_frame()
        out = d.copy()
        out["state"] = self.daily_state(d)
        return out

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        d = self.daily_table()
        bar_dates = pd.DatetimeIndex(f["date"])
        pos = d.index.searchsorted(bar_dates, side="left") - 1  # last row dated BEFORE the bar's date
        ok = pos >= 0
        p = np.clip(pos, 0, None)
        state = np.where(ok, d["state"].to_numpy()[p], 0)
        prior_close = np.where(ok, d["close"].to_numpy(float)[p], np.nan)
        same = np.isclose(prior_close, f["pdc"].to_numpy(float), rtol=0.0, atol=1e-6)
        bar = _first_entry_bar(f, _interval(f))
        sig = np.where(bar & same, state, 0).astype(int)
        return pd.DataFrame({"signal": sig}, index=f.index)


# --------------------------------------------------------------------------
class ConnorsRSI2(_DailyRule):
    """famous_rsi2: Connors' 2-period RSI pullback with the 200-day filter.

    SOURCE
        Larry Connors & Cesar Alvarez, "Short Term Trading Strategies That
        Work", TradingMarkets Publishing, 2008 (chapter on the 2-period RSI).
        Threshold wording here also as taught by Connors Research and
        StockCharts ChartSchool ("RSI(2)").

    PUBLISHED RULE (daily bars, S&P 500 / SPY)
        Long:  close > SMA(200) and RSI(2) closes below 10 -> buy on the
               close; exit on the close when the close is above SMA(5).
        Short: close < SMA(200) and RSI(2) closes above 90 -> sell short on
               the close; cover on the close when the close is below SMA(5).
        RSI = Wilder's RSI with a 2-day period. No stop loss.
        Threshold note (secondary): the S&P 500 example in the book is also
        quoted with RSI(2) < 5 / > 95, and StockCharts' scan uses 5 / 95;
        Connors Research's guide calls < 10 "reliably oversold" and > 90
        overbought. This class uses the 10 / 90 thresholds the task names
        (chosen before any result; the 5 / 95 variant was NOT run).

    PUBLISHED PERFORMANCE CLAIM
        Hypothetical, pre-cost tests on S&P 500 / stocks 1995-2007 with
        positive average returns per trade and high win rates (secondary:
        CXO Advisory's review, which notes no data-mining correction and no
        out-of-sample test). Exact chapter figures: unverified. All measured
        close-to-close, overnight included.

    TRANSLATION (chosen once, before any result)
        * SMA(200), SMA(5) and RSI(2) on QQQ daily closes (history since
          1999; RSI = bot.indicators.rsi, Wilder smoothing).
        * The published position is run as a daily state machine (entry on
          the close, exit on a later close). Every session that starts with
          the system long -> buy a 0DTE call at the 10:30 open; short -> a
          0DTE put; held to the 15:30 flatten. The SMA(5) exit is a daily-
          close condition, so it only ends the NEXT days' trading.
        * One position at a time (a long is exited before a short can open).

    SCORECARD (python scripts/eval_famous.py ..., results/famous_meanrev.json)
        famous_rsi2                  trades  136  win 25.7%  avg/trade -34.1% (dev -21.8%, holdout -45.6%)  owner $1,088  max $953  ceiling x0.63 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -22.9% / -34.1% / -42.5% (t -2.64 /
        -4.75 / -7.10); dev -8.1% / -21.8% / -32.4%, holdout -36.9% / -45.6% /
        -52.1%. Ceiling x0.727 / x0.626 / x0.558, all at the smallest
        fraction (1%): below 1x, so no bet size grows the account (6,897x
        needed). Owner's rules end at $1,219 / $1,088 / $1,089 (they stop at
        the 25% drawdown floor by June 2024); max rules at $951 / $953 / $950
        (the $950 floor, in Jan-Apr 2024). $10M never reached.
        At #10: calls 110 trades -25.2% (t -3.03), puts 26 trades -71.4%
        (1 winner). QQQ moved only -0.045% (signed) from the 10:30 entry to
        the 15:30 exit on these days, while the published-style prior close
        -> day close move was +0.142%, of which +0.295% was the overnight gap
        the 0DTE cannot hold. Control (buy an ATM call every day at 10:30):
        -35.7% per trade at #10.
    """

    def __init__(self):
        self._setup("famous_rsi2", {"rsi_n": 2, "buy_below": 10.0, "short_above": 90.0, "trend_sma": 200,
                                    "exit_sma": 5})

    def daily_state(self, d: pd.DataFrame) -> np.ndarray:
        p = self.params
        c = d["close"]
        sma200 = c.rolling(p["trend_sma"], min_periods=p["trend_sma"]).mean()
        sma5 = c.rolling(p["exit_sma"], min_periods=p["exit_sma"]).mean()
        r = rsi(c, p["rsi_n"])
        long_in = ((c > sma200) & (r < p["buy_below"])).to_numpy()
        short_in = ((c < sma200) & (r > p["short_above"])).to_numpy()
        long_out = (c > sma5).to_numpy()
        short_out = (c < sma5).to_numpy()
        return _position_state(long_in, long_out, short_in, short_out)


# --------------------------------------------------------------------------
class IBS(_DailyRule):
    """famous_ibs: internal bar strength (IBS) next-day reversion.

    SOURCE
        Alexander Pagonidis, "The IBS Effect: Mean Reversion in Equity
        ETFs", 2013 (the rule and thresholds confirmed only via secondary
        sources, e.g. the 2023 arXiv paper 2306.12434 that builds on it; the
        paper itself could not be opened).

    PUBLISHED RULE (daily bars, equity ETFs)
        IBS = (close - low) / (high - low) of the day. IBS < 0.2 -> the ETF
        tends to rise the next day (buy on the close, sell on the next
        close); IBS > 0.8 -> it tends to fall the next day (short). The
        effect is reported to be a one-day effect (secondary).

    PUBLISHED PERFORMANCE CLAIM
        Next-day close-to-close returns after IBS < 0.2 above, and after
        IBS > 0.8 below, the average for equity ETFs (secondary). Exact
        figures (and any QQQ-specific number): unverified.

    TRANSLATION (chosen once, before any result)
        * IBS of the prior completed day (daily file high / low / close).
          A day with high == low gives no signal.
        * IBS < 0.2 -> buy a 0DTE call at the 10:30 open the next session;
          IBS > 0.8 -> buy a 0DTE put; held to the 15:30 flatten (one-day
          hold, as published; the published exit is the next close).

    SCORECARD (python scripts/eval_famous.py ..., results/famous_meanrev.json)
        famous_ibs                   trades  337  win 23.4%  avg/trade -33.4% (dev -24.1%, holdout -47.0%)  owner $1,093  max $953  ceiling x0.32 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -21.9% / -33.4% / -42.0% (t -3.13 /
        -5.77 / -8.68); dev -10.4% / -24.1% / -34.5%, holdout -38.8% / -47.0% /
        -53.0%. Ceiling x0.464 / x0.318 / x0.239 (at 1%): no bet size grows
        the account. Owner's rules end at $1,090 / $1,093 / $1,090 (floor hit
        in January 2024 after 4-5 straight losers), max rules at $951 / $953 /
        $950. $10M never reached.
        At #10: calls 119 trades -17.6% (t -1.43), puts 218 trades -42.1%.
        On QQQ itself the signal had no edge here: the published next-day
        close-to-close move averaged +0.006% (signed, 46.9% right), the
        10:30 -> 15:30 part +0.023%.
    """

    def __init__(self):
        self._setup("famous_ibs", {"buy_below": 0.2, "short_above": 0.8})

    def daily_state(self, d: pd.DataFrame) -> np.ndarray:
        rng = (d["high"] - d["low"]).to_numpy(float)
        with np.errstate(invalid="ignore", divide="ignore"):
            ibs = np.where(rng > 0, (d["close"] - d["low"]).to_numpy(float) / rng, np.nan)
        return np.where(ibs < self.params["buy_below"], 1, np.where(ibs > self.params["short_above"], -1, 0))


# --------------------------------------------------------------------------
class Double7s(_DailyRule):
    """famous_double7: Connors' "Double 7's".

    SOURCE
        Larry Connors & Cesar Alvarez, "Short Term Trading Strategies That
        Work", 2008 ("The Double 7's Strategy"); also Connors & David Penn,
        "Three Rules, One Easy Way To Trade ETFs", Stocks & Commodities
        V.27:01, 2009.

    PUBLISHED RULE (daily bars, SPY)
        1. SPY is above its 200-day moving average.
        2. SPY closes at a 7-day low -> buy on the close.
        3. SPY closes at a 7-day high -> sell on the close.
        No stop. The book's version is long-only (secondary sources describe
        it as a buy-side strategy; the book's short side, if any, could not
        be checked). The put side here is the task's MIRROR: close below
        SMA(200) and a 7-day-high close -> short; cover at a 7-day-low close.
        Not from the book.

    PUBLISHED PERFORMANCE CLAIM
        "Picked up 100% of the gains and then some in the SPY since 1993
        while being in the market less than 25% of the time" (secondary
        quote of the book; test to 2007/2008, close-to-close, no costs).

    TRANSLATION (chosen once, before any result)
        * "7-day low" = today's close is the lowest of the last 7 daily
          closes, today included (ties count); "7-day high" likewise with
          the highest. SMA(200) of daily closes.
        * Daily state machine as in ConnorsRSI2: every session that starts
          with the system long -> 0DTE call at the 10:30 open, short (the
          mirror) -> 0DTE put, held to the 15:30 flatten.
        * Because each day's option is independent, the call-side trades
          below are exactly the book's long-only system translated; the
          per-side split is reported (decided before the run) instead of a
          second class.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_meanrev.json)
        famous_double7               trades  350  win 24.6%  avg/trade -33.4% (dev -20.1%, holdout -45.6%)  owner $1,477  max $953  ceiling x0.31 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -22.2% / -33.4% / -42.0% (t -3.88 /
        -7.08 / -10.63); dev -5.8% / -20.1% / -31.0%, holdout -37.1% / -45.6% /
        -52.0%. Ceiling x0.451 / x0.306 / x0.227 (at 1%): no bet size grows
        the account. Owner's rules end at $2,111 / $1,477 / $1,090 (a lucky
        early run to a $2,807 / $1,969 high, then the 25% drawdown floor
        stopped trading in April 2024); max rules at $951 / $953 / $950. $10M
        never reached.
        Per side at #10 (the book's long-only system = the call side): calls
        296 trades -28.4% (t -5.39, ceiling x0.425), mirror puts 54 trades
        -60.7%. QQQ 10:30 -> 15:30 (signed) averaged -0.032%; the
        published-style close-to-close day move +0.033%, its overnight gap
        +0.126%.
    """

    def __init__(self):
        self._setup("famous_double7", {"lookback_days": 7, "trend_sma": 200, "mirror_short": True})

    def daily_state(self, d: pd.DataFrame) -> np.ndarray:
        p = self.params
        c = d["close"]
        n = p["lookback_days"]
        sma200 = c.rolling(p["trend_sma"], min_periods=p["trend_sma"]).mean()
        lo7 = c.rolling(n, min_periods=n).min()
        hi7 = c.rolling(n, min_periods=n).max()
        at_low = (c <= lo7).to_numpy()
        at_high = (c >= hi7).to_numpy()
        long_in = (c > sma200).to_numpy() & at_low
        short_in = (c < sma200).to_numpy() & at_high if p["mirror_short"] else np.zeros(len(c), bool)
        return _position_state(long_in, at_high, short_in, at_low)


# --------------------------------------------------------------------------
class BollingerReversion(Strategy):
    """famous_bb_revert: hourly Bollinger band (20, 2) re-entry reversion.

    SOURCE
        Bands: John Bollinger, "Bollinger on Bollinger Bands", McGraw-Hill,
        2001 (20-period simple moving average, bands 2 population standard
        deviations away). The trading rule (a close back inside the lower
        band after a close below it -> buy, target the middle band; mirror
        for the upper band) is a commonly taught band-reversion setup, not a
        system Bollinger publishes himself (he warns that a band tag is not
        by itself a signal; wording unverified).

    PUBLISHED RULE
        close[t-1] < lower band[t-1] and close[t] > lower band[t] -> buy;
        take profit at the middle band. Mirror: close[t-1] > upper[t-1] and
        close[t] < upper[t] -> sell short; target the middle band. No stop
        in the basic rule.

    PUBLISHED PERFORMANCE CLAIM
        None for this exact rule (no source with figures found).

    TRANSLATION (chosen once, before any result)
        * Hourly bars, bands on hourly closes computed continuously across
          sessions (as on any intraday chart): middle = SMA(20), band =
          middle +- 2 x population s.d. (ddof=0, Bollinger's definition).
        * Signals only on bars whose next open is in the owner's entry
          window (09:30 .. 13:30 bars -> 10:30 .. 14:30 opens); call for the
          lower-band re-entry, put for the upper.
        * "Exit at the middle band": u_target = the middle band's value at
          the signal bar's close (a resting target known at entry; the
          engine fills it when QQQ trades through it). Otherwise held to the
          15:30 flatten ("or the close"). No stop, no option-% exits; an
          opposite signal does not reverse (the target sits between the two
          bands, so it is reached first).
        * A re-entry bar whose close is already at or beyond the middle band
          (one huge hourly bar) is not traded: the rule's target is met at
          the signal itself. (Added after the unit test found such bars,
          before any backtest result was run; it removes a handful of
          signals.)

    SCORECARD (python scripts/eval_famous.py ..., results/famous_meanrev.json)
        famous_bb_revert             trades  206  win 25.2%  avg/trade -36.7% (dev -31.7%, holdout -43.1%)  owner $1,090  max $952  ceiling x0.47 @ 0.01  [#10]
        215 signals, 206 traded (the rest came while a position was open).
        Per trade at #1 / #10 / #20: -28.7% / -36.7% / -42.6% (t -4.56 /
        -7.05 / -9.71); dev -22.4% / -31.7% / -38.5%, holdout -36.6% / -43.1% /
        -47.7%. Ceiling x0.549 / x0.466 / x0.414 (at 1%): no bet size grows
        the account. Owner's rules end at $1,088 / $1,090 / $1,093, max rules
        at $956 / $952 / $951 (both at their floors by early Feb 2024, never
        above the $1,450 start). $10M never reached.
        At #10: calls 100 trades -27.5%, puts 106 trades -45.4%; 23 of 206
        reached the middle-band target, 183 were flattened at 15:30. QQQ
        entry -> exit (signed) averaged +0.036%, 45.6% right.
    """

    def __init__(self):
        super().__init__(name="famous_bb_revert", params={"n": 20, "k": 2.0},
                         exits=_hold_to_flatten(use_levels=True))

    def bands(self, f: pd.DataFrame) -> pd.DataFrame:
        n, k = self.params["n"], self.params["k"]
        c = f["close"]
        mid = c.rolling(n, min_periods=n).mean()
        sd = c.rolling(n, min_periods=n).std(ddof=0)
        return pd.DataFrame({"mid": mid, "upper": mid + k * sd, "lower": mid - k * sd}, index=f.index)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        b = self.bands(f)
        c = f["close"]
        # A re-entry bar that already closes beyond the middle band has met
        # the rule's target at the signal: no trade (see TRANSLATION).
        call = (c.shift(1) < b["lower"].shift(1)) & (c > b["lower"]) & (c < b["mid"])
        put = (c.shift(1) > b["upper"].shift(1)) & (c < b["upper"]) & (c > b["mid"])
        ok = _entry_ok(f, _interval(f))
        sig = np.where(ok & call.to_numpy(), 1, np.where(ok & put.to_numpy(), -1, 0)).astype(int)
        tgt = np.where(sig != 0, b["mid"].to_numpy(float), np.nan)
        return pd.DataFrame({"signal": sig, "u_target": tgt}, index=f.index)


# --------------------------------------------------------------------------
class BigDownDay(_DailyRule):
    """famous_big_down_day: buy the day after a > 2% down day (fade a > 2% up day).

    SOURCE
        Folk / widely taught "buy the dip after a big down day" rule; no
        single canonical publication found. Related published evidence
        (secondary): Connors & Alvarez (2008) argue for buying after down
        days rather than up days; Quantified Strategies' "Day After S&P 500
        (SPY) Is Down" tests buying after ANY down day.

    PUBLISHED RULE (as given for this family)
        QQQ's close-to-close return yesterday < -2% -> buy (call) the next
        day. Mirror: > +2% -> short (put) the next day.

    PUBLISHED PERFORMANCE CLAIM
        No figure for the 2% QQQ rule. Related (secondary): Quantified
        Strategies reports a 7.98% CAGR for buying SPY after any down day
        vs 9.63% buy-and-hold (close-to-close, overnight included).

    TRANSLATION (chosen once, before any result)
        * Return = prior completed day's close / the close before it - 1
          (daily file). Strictly beyond 2%.
        * Call (put) bought at the 10:30 open the next session, held to the
          15:30 flatten (one-day hold; the rule names no exit).

    SCORECARD (python scripts/eval_famous.py ..., results/famous_meanrev.json)
        famous_big_down_day          trades   80  win 26.2%  avg/trade -29.4% (dev -5.3%, holdout -58.8%)  owner $1,213  max $955  ceiling x0.79 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -17.1% / -29.4% / -38.7% (t -1.18 /
        -2.48 / -3.91). The only positive cell of the family is #1 dev
        (+12.1%, 44 trades, t 0.51: not significant); its holdout is -52.7%.
        Ceiling x0.867 / x0.787 / x0.731 (at 1%): below 1x. Owner's rules end
        at $2,053 / $1,213 / $1,105 (high $2,733 at #1, then the drawdown
        floor in Sept 2024); max rules at $951 / $955 / $951. $10M never
        reached.
        At #10: calls (after a > 2% down day) 41 trades -12.2% (t -0.72),
        puts (after a > 2% up day) 39 trades -47.5%. QQQ's published-style
        next-day move averaged +0.016% (signed, 48.8% right).
    """

    def __init__(self):
        self._setup("famous_big_down_day", {"move": 0.02})

    def daily_state(self, d: pd.DataFrame) -> np.ndarray:
        r = d["close"].pct_change().to_numpy(float)
        m = self.params["move"]
        return np.where(r < -m, 1, np.where(r > m, -1, 0))


ALL = (ConnorsRSI2, IBS, Double7s, BollingerReversion, BigDownDay)
