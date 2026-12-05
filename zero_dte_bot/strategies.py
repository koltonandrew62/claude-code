"""0DTE strategies: when to buy a call or a put.

Every strategy here uses fixed, commonly taught settings chosen BEFORE any
backtest was run. None was tuned to make the results look better. A strategy
sees only bars that have closed (bar i and earlier), and the backtester
checks that with a look-ahead test.

A strategy returns a Signal at the close of a bar; the trade is entered at
the next bar's open. Signal.invalid(series, j) is checked at every later bar
close: when it returns True the idea is dead (or has worked) and the trade is
closed. The common exits in rules.py (stop, target, trailing stop, flat by
15:45) apply on top.
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass
from typing import Callable

from data import Series

OPEN = 9 * 60 + 30


@dataclass
class Signal:
    kind: str                                    # "call" or "put"
    reason: str
    invalid: Callable[[Series, int], bool] = lambda s, j: False


# ------------------------------------------------------------- indicators --
def add_indicators(s: Series) -> Series:
    """Session VWAP, EMA 9/21 of closes, and each day's expected move."""
    n = len(s.bars)
    s.vwap = [0.0] * n
    s.ema9 = [0.0] * n
    s.ema21 = [0.0] * n
    e9 = e21 = None
    for d in s.days:
        pv = vol = 0.0
        for i in range(d.first, d.last + 1):
            b = s.bars[i]
            w = b.v if b.v > 0 else 1.0
            pv += (b.h + b.l + b.c) / 3 * w
            vol += w
            s.vwap[i] = pv / vol
    for i, b in enumerate(s.bars):
        e9 = b.c if e9 is None else e9 + (b.c - e9) * 2 / 10
        e21 = b.c if e21 is None else e21 + (b.c - e21) * 2 / 22
        s.ema9[i], s.ema21[i] = e9, e21
    _add_more_indicators(s)
    return s


def _add_more_indicators(s: Series) -> None:
    """RSI 14 and ATR 14 (Wilder), the day's high/low so far, and the opening
    range (30 and 60 minutes), which is None until the range is complete.
    Every value at bar i uses bars up to i only."""
    n = len(s.bars)
    s.rsi, s.atr = [50.0] * n, [0.0] * n
    s.day_hi, s.day_lo = [0.0] * n, [0.0] * n
    s.or_hi = {30: [None] * n, 60: [None] * n}
    s.or_lo = {30: [None] * n, 60: [None] * n}
    gain = loss = atr = None
    for i, b in enumerate(s.bars):
        if i:
            prev = s.bars[i - 1].c
            ch = b.c - prev
            tr = max(b.h - b.l, abs(b.h - prev), abs(b.l - prev))
            if gain is None:
                gain, loss, atr = max(ch, 0), max(-ch, 0), tr
            else:
                gain = (gain * 13 + max(ch, 0)) / 14
                loss = (loss * 13 + max(-ch, 0)) / 14
                atr = (atr * 13 + tr) / 14
            s.rsi[i] = 100.0 if loss == 0 else 100 - 100 / (1 + gain / loss)
            s.atr[i] = atr
        else:
            s.atr[i] = b.h - b.l
    for d in s.days:
        hi, lo = -math.inf, math.inf
        for i in range(d.first, d.last + 1):
            b = s.bars[i]
            hi, lo = max(hi, b.h), min(lo, b.l)
            s.day_hi[i], s.day_lo[i] = hi, lo
        for m in (30, 60):
            span = max(m, s.minutes)                     # hourly bars: first bar
            rng = [s.bars[k] for k in range(d.first, d.last + 1)
                   if s.bars[k].minute < OPEN + span]
            if not rng:
                continue
            r_hi, r_lo = max(b.h for b in rng), min(b.l for b in rng)
            for i in range(d.first, d.last + 1):
                if end_minute(s, i) > OPEN + span:
                    s.or_hi[m][i], s.or_lo[m][i] = r_hi, r_lo


def expected_move(s: Series, i: int) -> float:
    """One standard deviation of a full day's move, in dollars, from VXN."""
    d = s.day_of(i)
    return d.open * (d.iv or 0.0) / math.sqrt(252)


def end_minute(s: Series, i: int) -> int:
    return s.bars[i].minute + s.minutes


def _first_bar_ending_at_or_after(s: Series, i: int, minute: int) -> bool:
    """True for the one bar of the day that first closes at/after `minute`."""
    d = s.day_of(i)
    return end_minute(s, i) >= minute and (i == d.first or end_minute(s, i - 1) < minute)


# --------------------------------------------------------------- strategies --
class Strategy:
    name = ""
    summary = ""

    def signal(self, s: Series, i: int) -> Signal | None:
        raise NotImplementedError


class OpeningRangeBreakout(Strategy):
    name = "orb"
    summary = ("Opening range breakout: high/low of the first 30 minutes (first "
               "hour on hourly bars). First close above = call, below = put. "
               "Out if price closes back past the middle of the range.")

    def signal(self, s, i):
        d = s.day_of(i)
        or_end = OPEN + (30 if s.minutes <= 15 else 60)
        if end_minute(s, i) <= or_end:
            return None
        rng = [b for b in s.bars[d.first:i] if b.minute < or_end]
        hi, lo = max(b.h for b in rng), min(b.l for b in rng)
        mid = (hi + lo) / 2
        before = [b.c for b in s.bars[d.first:i] if b.minute >= or_end]
        if any(c > hi or c < lo for c in before):
            return None                              # only the first break
        c = s.bars[i].c
        if c > hi:
            return Signal("call", f"closed above opening range {hi:.2f}",
                          lambda s, j: s.bars[j].c < mid)
        if c < lo:
            return Signal("put", f"closed below opening range {lo:.2f}",
                          lambda s, j: s.bars[j].c > mid)
        return None


class VwapTrend(Strategy):
    name = "vwap_trend"
    summary = ("VWAP reclaim/rejection with the day's trend: a close back above "
               "VWAP while above the day's open = call; back below VWAP while "
               "below the open = put. Out on a close back across VWAP.")

    def signal(self, s, i):
        d = s.day_of(i)
        if i == d.first or not 10 * 60 <= end_minute(s, i) <= 14 * 60 + 30:
            return None
        c, pc = s.bars[i].c, s.bars[i - 1].c
        v, pv = s.vwap[i], s.vwap[i - 1]
        if pc <= pv and c > v and c > d.open:
            return Signal("call", "reclaimed VWAP above the open",
                          lambda s, j: s.bars[j].c < s.vwap[j])
        if pc >= pv and c < v and c < d.open:
            return Signal("put", "lost VWAP below the open",
                          lambda s, j: s.bars[j].c > s.vwap[j])
        return None


class PriorDayBreakout(Strategy):
    name = "pdh_pdl"
    summary = ("Prior-day high/low breakout: first close above yesterday's high "
               "(after opening below it) = call; below yesterday's low = put. "
               "Out on a close back inside.")

    def signal(self, s, i):
        d = s.day_of(i)
        if d.prev_high is None or not 10 * 60 <= end_minute(s, i) <= 14 * 60:
            return None
        before = [b.c for b in s.bars[d.first:i]]
        c = s.bars[i].c
        if d.open < d.prev_high < c and all(x <= d.prev_high for x in before):
            lvl = d.prev_high
            return Signal("call", f"broke yesterday's high {lvl:.2f}",
                          lambda s, j: s.bars[j].c < lvl)
        if d.open > d.prev_low > c and all(x >= d.prev_low for x in before):
            lvl = d.prev_low
            return Signal("put", f"broke yesterday's low {lvl:.2f}",
                          lambda s, j: s.bars[j].c > lvl)
        return None


class PowerHour(Strategy):
    name = "power_hour"
    summary = ("Trend into the close: at 14:30, if price is above VWAP and at "
               "least a quarter of a normal day's move above the open = call; "
               "the mirror = put. Out on a close back across VWAP.")

    def signal(self, s, i):
        d = s.day_of(i)
        if not _first_bar_ending_at_or_after(s, i, 14 * 60 + 30):
            return None
        c, v, em = s.bars[i].c, s.vwap[i], expected_move(s, i)
        if em <= 0:
            return None                              # no volatility number: stand down
        if c > v and c - d.open > 0.25 * em:
            return Signal("call", "up-trend into power hour",
                          lambda s, j: s.bars[j].c < s.vwap[j])
        if c < v and d.open - c > 0.25 * em:
            return Signal("put", "down-trend into power hour",
                          lambda s, j: s.bars[j].c > s.vwap[j])
        return None


class GapAndGo(Strategy):
    name = "gap_go"
    summary = ("Gap and go: open at least 0.3% away from yesterday's close, and "
               "the first 15 minutes (first hour on hourly bars) keep going the "
               "gap's way = trade with the gap. Out on a close back past the open.")

    def signal(self, s, i):
        d = s.day_of(i)
        if d.prev_close is None:
            return None
        if not _first_bar_ending_at_or_after(s, i, OPEN + (15 if s.minutes <= 15 else 60)):
            return None
        gap = d.open / d.prev_close - 1
        c = s.bars[i].c
        if gap >= 0.003 and c > d.open:
            return Signal("call", f"gap up {gap:.1%} holding",
                          lambda s, j: s.bars[j].c < d.open)
        if gap <= -0.003 and c < d.open:
            return Signal("put", f"gap down {gap:.1%} holding",
                          lambda s, j: s.bars[j].c > d.open)
        return None


class EmaCross(Strategy):
    name = "ema_cross"
    summary = ("EMA 9/21 cross with VWAP: 9 crosses above 21 while price is "
               "above VWAP = call; the mirror = put. Out when they cross back.")

    def signal(self, s, i):
        d = s.day_of(i)
        if i == d.first or not 10 * 60 <= end_minute(s, i) <= 14 * 60 + 30:
            return None
        up_now, up_before = s.ema9[i] > s.ema21[i], s.ema9[i - 1] > s.ema21[i - 1]
        c, v = s.bars[i].c, s.vwap[i]
        if up_now and not up_before and c > v:
            return Signal("call", "EMA 9 crossed above 21",
                          lambda s, j: s.ema9[j] < s.ema21[j])
        if not up_now and up_before and c < v:
            return Signal("put", "EMA 9 crossed below 21",
                          lambda s, j: s.ema9[j] > s.ema21[j])
        return None


class TrendDay(Strategy):
    name = "trend_day"
    summary = ("Trend day: by 11:30 price has moved at least half a normal "
               "day's move from the open and is on the same side of VWAP = "
               "trade that way. Out on a close back across VWAP.")

    def signal(self, s, i):
        d = s.day_of(i)
        if not _first_bar_ending_at_or_after(s, i, 11 * 60 + 30):
            return None
        c, v, em = s.bars[i].c, s.vwap[i], expected_move(s, i)
        if em <= 0:
            return None
        if c - d.open >= 0.5 * em and c > v:
            return Signal("call", "trend day up",
                          lambda s, j: s.bars[j].c < s.vwap[j])
        if d.open - c >= 0.5 * em and c < v:
            return Signal("put", "trend day down",
                          lambda s, j: s.bars[j].c > s.vwap[j])
        return None


class VwapFade(Strategy):
    name = "vwap_fade"
    summary = ("Mean reversion: price stretched more than half a normal day's "
               "move away from VWAP = buy the other way. Out when price gets "
               "back to VWAP, or stretches another quarter move.")

    def signal(self, s, i):
        d = s.day_of(i)
        if not 10 * 60 + 30 <= end_minute(s, i) <= 15 * 60:
            return None
        c, v, em = s.bars[i].c, s.vwap[i], expected_move(s, i)
        if em <= 0:
            return None
        if c > v + 0.5 * em:
            stop = c + 0.25 * em
            return Signal("put", "stretched above VWAP",
                          lambda s, j: s.bars[j].c <= s.vwap[j] or s.bars[j].c >= stop)
        if c < v - 0.5 * em:
            stop = c - 0.25 * em
            return Signal("call", "stretched below VWAP",
                          lambda s, j: s.bars[j].c >= s.vwap[j] or s.bars[j].c <= stop)
        return None


class CoinFlip(Strategy):
    name = "coin_flip"
    summary = ("BASELINE, not a strategy: a call or a put at random at 10:30. "
               "Shows what trading with no edge looks like.")

    def signal(self, s, i):
        if not _first_bar_ending_at_or_after(s, i, 10 * 60 + 30):
            return None
        d = s.day_of(i)
        heads = random.Random(d.date.toordinal()).random() < 0.5   # same every run
        return Signal("call" if heads else "put", "coin flip")


STRATEGIES: dict[str, Strategy] = {
    st.name: st for st in (OpeningRangeBreakout(), VwapTrend(), PriorDayBreakout(),
                           PowerHour(), GapAndGo(), EmaCross(), TrendDay(), VwapFade(),
                           CoinFlip())
}
