"""Famous academic intraday strategies, translated to long QQQ 0DTE options
(round 6 scorecard, family "academic": scripts/eval_famous.py).

Three published research strategies, each implemented with its published
rule and parameters, translated only where hourly bars or the owner's rules
(long 0DTE calls/puts only, entries 09:45..15:15, flat at 15:45) force it:

* NoiseAreaMomentum      Zarattini, Aziz & Barbon (2024), "Beat the Market"
* MarketIntradayMomentum Gao, Han, Li & Zhou (2018, JFE), "Market Intraday Momentum"
* OpeningRangeBreakout   Zarattini, Barbon & Aziz (2023), "Can Day Trading Really Be Profitable?"

Common translation (decided before any result was looked at):
* "long" -> buy a 0DTE call, "short" -> buy a 0DTE put. The papers trade
  the ETF itself (with leverage); a long option has a premium to beat, so the
  papers' per-trade edge on the underlying is NOT the edge here.
* The papers' position sizing (volatility targeting / 1% risk with a 4x
  leverage cap) is not used: the scorecard sizes every strategy the same way
  (nearest-to-the-money strike that fits a fraction of equity). No strike_k,
  no size_frac: none of the papers specifies an option contract.
* Every signal is read at a bar's close and fills at the next bar's open
  (engine rule). Signals are only emitted on bars whose next open is inside
  the owner's entry window (RiskConfig.first_entry_time .. last_entry_time,
  09:45 .. 15:15): on hourly bars that is the 09:30 .. 13:30 bars, i.e.
  entries at the 10:30 .. 14:30 opens.
* Everything is flat at the owner's 15:45 flatten (the 15:30 open on hourly
  bars), not at the 16:00 close the papers use.
* Option prices are the engine's Black-Scholes model at the prior day's VXN
  x an IV multiplier (no real option quotes).

Publication facts below were checked with web searches on 2026-12-04; the
papers' PDFs could not be opened from this machine (the hosts were blocked),
so figures marked "secondary" come from summaries of the papers and figures
marked "unverified" could not be confirmed at all.
"""
from __future__ import annotations

from datetime import time

import numpy as np
import pandas as pd

from ..config import RiskConfig
from ..data import interval_minutes
from .base import ExitRules, Strategy

_OWNER = RiskConfig()  # the owner's defaults (the scorecard uses BotConfig())


def _after_open(t: time) -> int:
    """Minutes after 09:30 of a clock time."""
    return (t.hour - 9) * 60 + t.minute - 30


FIRST_ENTRY_MIN = _after_open(_OWNER.first_entry_time)  # 15  (09:45)
LAST_ENTRY_MIN = _after_open(_OWNER.last_entry_time)  # 345 (15:15)


def _entry_ok(f: pd.DataFrame, iv: int) -> np.ndarray:
    """True on bars whose NEXT open falls inside the owner's entry window."""
    nxt = f["min_from_open"].to_numpy() + iv
    return (nxt >= FIRST_ENTRY_MIN) & (nxt <= LAST_ENTRY_MIN)


def _hold_to_flatten(use_levels: bool = False, opposite: bool = False) -> ExitRules:
    return ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=use_levels,
                     exit_on_opposite=opposite)


# --------------------------------------------------------------------------
class NoiseAreaMomentum(Strategy):
    """famous_noise_area: the "noise area" intraday momentum strategy.

    SOURCE
        Carlo Zarattini, Andrew Aziz, Andrea Barbon, "Beat the Market: An
        Effective Intraday Momentum Strategy for S&P500 ETF (SPY)", Swiss
        Finance Institute Research Paper 24-97, 2024 (first version
        2024-05-10).

    PUBLISHED RULE (SPY, 1-minute data)
        For each minute-of-day t, sigma(t) = average over the previous 14
        sessions of |close at t / that day's 09:30 open - 1|.
            UB(t) = max(today's open, prior close) x (1 + sigma(t))
            LB(t) = min(today's open, prior close) x (1 - sigma(t))
        Positions are only re-evaluated every 30 minutes (HH:00 and HH:30).
        At a check: price above UB -> long, below LB -> short. Trailing stop:
        a long exits when price is below max(UB, VWAP), a short when above
        min(LB, VWAP). Everything is closed at the 16:00 close. The authors'
        published code sets the exposure at each check time to +1 if
        close > UB and close > VWAP, -1 if close < LB and close < VWAP, else
        0 (from memory of the paper's code appendix: unverified here), which
        is the entry rule and the trailing stop combined; this class uses
        exactly that state rule. Sizing in the paper: volatility target
        (2% daily) with at most 4x leverage (not used, see module notes).

    PUBLISHED PERFORMANCE CLAIM
        2007 .. early 2024: total return 1,985% net of costs, annualized
        19.6%, Sharpe ratio 1.33 (confirmed in search snippets quoting the
        abstract). On SPY itself, with leverage up to 4x - not on options.

    TRANSLATION (chosen once, before any result)
        * Check times = hourly bar closes (10:30, 11:30, ... 14:30) instead
          of every 30 minutes; sigma(t) is computed per hourly bar (grouped
          by the bar's start time) from |bar close / day open - 1| over the
          previous 14 sessions that have that bar (half-day sessions simply
          lack the late bars).
        * Prior close = the prior day's daily close ("pdc"); day open = the
          09:30 bar's open; VWAP = the engine's cumulative hourly typical-
          price VWAP (the paper's VWAP is built from 1-minute bars).
        * State +1 -> signal +1 (buy a call) on bars whose next open is in
          the entry window; state -1 -> signal -1 (buy a put). An open call
          is closed at the next open whenever the state is not +1
          (exit_call), an open put whenever it is not -1 (exit_put); a flip
          from +1 to -1 closes the call and buys a put at the same open
          (exit_on_opposite). A stopped-out side can re-enter at a later
          check, as in the paper.
        * No option take-profit / stop / time stop: the paper has none.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_academic.json)
        famous_noise_area            trades  396  win 24.7%  avg/trade -11.4% (dev -6.7%, holdout -17.3%)  owner $1,088  max $956  ceiling x0.62 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -1.2% / -11.4% / -18.9% (t -0.18 / -2.08 /
        -4.21). Only #1 dev is positive (+5.3%, t 0.48, not significant); its
        holdout is -9.4%. Ceiling x0.92 / x0.62 / x0.47: below 1x, so no
        fraction of equity grows the account (6,897x needed). Owner's rules end
        at $1,202 / $1,088 / $1,089, max rules at $955 / $956 / $951 (both stop
        at their floors in Feb 2024); $10M never reached.
    """

    LOOKBACK = 14  # sessions (published)

    def __init__(self):
        super().__init__(name="famous_noise_area", params={"lookback_sessions": self.LOOKBACK},
                         exits=_hold_to_flatten(use_levels=False, opposite=True))

    @classmethod
    def bands(cls, f: pd.DataFrame) -> pd.DataFrame:
        """sigma, UB, LB and the paper's state (+1/-1/0) for every bar."""
        date = f["date"]
        day_open = f["open"].groupby(date).transform("first")
        move = (f["close"] / day_open - 1).abs()
        tod = f["min_from_open"]
        piv = pd.Series(move.to_numpy(), index=pd.MultiIndex.from_arrays([date.to_numpy(), tod.to_numpy()])).unstack()
        hist = {}
        for col in piv.columns:
            s = piv[col].dropna()
            m = s.rolling(cls.LOOKBACK, min_periods=cls.LOOKBACK).mean()
            # value for date D = mean of the last 14 observations dated before D
            hist[col] = m.reindex(piv.index).ffill().shift(1)
        sig_tbl = pd.DataFrame(hist, index=piv.index)
        try:  # keep NaN cells (pandas >= 2.1)
            look = sig_tbl.stack(future_stack=True)
        except TypeError:  # older pandas
            look = sig_tbl.stack(dropna=False)
        sigma = look.reindex(pd.MultiIndex.from_arrays([date.to_numpy(), tod.to_numpy()])).to_numpy(float)
        pdc = f["pdc"].to_numpy(float)
        op = day_open.to_numpy(float)
        ub = np.maximum(op, pdc) * (1 + sigma)
        lb = np.minimum(op, pdc) * (1 - sigma)
        c, vw = f["close"].to_numpy(float), f["vwap"].to_numpy(float)
        with np.errstate(invalid="ignore"):
            state = np.where((c > ub) & (c > vw), 1, np.where((c < lb) & (c < vw), -1, 0))
        return pd.DataFrame({"sigma": sigma, "ub": ub, "lb": lb, "state": state.astype(int)}, index=f.index)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        b = self.bands(f)
        st = b["state"].to_numpy()
        sig = np.where(_entry_ok(f, iv), st, 0).astype(int)
        return pd.DataFrame({"signal": sig, "exit_call": st != 1, "exit_put": st != -1}, index=f.index)


# --------------------------------------------------------------------------
class MarketIntradayMomentum(Strategy):
    """famous_market_intraday_mom: first-half-hour return predicts the close.

    SOURCE
        Lei Gao, Yufeng Han, Sophia Zhengzi Li, Guofu Zhou, "Market Intraday
        Momentum", Journal of Financial Economics 129(2), 394-414, 2018.

    PUBLISHED RULE (SPY, 1993-2013, 30-minute returns)
        r1 = return from the PRIOR day's close to 10:00 (overnight included);
        r12 = return 15:00-15:30. Timing strategy: at 15:30 go long the
        market if r1 > 0, short if r1 < 0, close at 16:00 (the last half
        hour, r13). A second rule trades only when r1 and r12 agree.

    PUBLISHED PERFORMANCE CLAIM
        Predictive R^2 of r1 for r13 = 1.6%, 2.6% with r12 added (confirmed
        in search snippets of the abstract/working paper). Strategy return:
        about 6.34% a year trading on r1 alone (working-paper version,
        1999-2012, per an Alpha Architect summary: secondary); the JFE
        table's annual return and Sharpe ratio are unverified.

    TRANSLATION (chosen once, before any result)
        * r1 = close of the first bar whose close is at or after 10:00 /
          prior daily close - 1: on hourly bars the 09:30 bar, i.e. prior
          close -> 10:30 (one hour instead of the paper's half hour).
        * The last half hour (15:30-16:00) cannot be held: the owner is flat
          at 15:45 and on hourly bars the latest entry the window allows is
          the 14:30 open, so the trade is the sign of r1 held from the 14:30
          open to the 15:30 open (the hour BEFORE the paper's window). On
          half-day sessions there is no 14:30 bar and no trade.
        * r12 (15:00-15:30) is only known at 15:30, when the owner is
          already flat, so the r1-and-r12 rule cannot be traded; only the
          r1 rule is implemented. r1 == 0 -> no trade.
        * No stop, no target: held to the flatten, as in the paper.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_academic.json)
        famous_market_intraday_mom   trades  721  win 18.0%  avg/trade -34.1% (dev -31.9%, holdout -37.0%)  owner $1,090  max $954  ceiling x0.09 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -28.4% / -34.1% / -38.1% (t -11.4 / -16.8 /
        -22.7): about as bad as buying an at-the-money option at 10:30 every
        day. Ceiling x0.13 / x0.09 / x0.06. Owner's rules end at $1,090 /
        $1,090 / $1,091, max rules at $954 / $954 / $951 (floors hit in the
        first two weeks of Jan 2024); $10M never reached.
    """

    def __init__(self):
        super().__init__(name="famous_market_intraday_mom", params={"r1_end": "10:00 (first bar closing at/after)"},
                         exits=_hold_to_flatten())

    @staticmethod
    def r1(f: pd.DataFrame, iv: int) -> pd.Series:
        """Prior close -> end of the first bar closing at or after 10:00,
        carried forward within the day from that bar on (NaN before it)."""
        mfo = f["min_from_open"]
        end = mfo + iv
        first_at_10 = (end >= 30) & ((end - iv) < 30)
        r = (f["close"] / f["pdc"] - 1).where(first_at_10)
        return r.groupby(f["date"]).ffill()

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        entry_open = (LAST_ENTRY_MIN // iv) * iv  # latest open in the window: 300 (14:30) on 1h bars
        at = (f["min_from_open"].to_numpy() + iv) == entry_open
        r = self.r1(f, iv).to_numpy(float)
        d = np.sign(np.nan_to_num(r, nan=0.0)).astype(int)
        return pd.DataFrame({"signal": np.where(at, d, 0).astype(int)}, index=f.index)


# --------------------------------------------------------------------------
class OpeningRangeBreakout(Strategy):
    """famous_orb: the Zarattini-Aziz opening range breakout (first candle).

    SOURCE
        Carlo Zarattini, Andrea Barbon, Andrew Aziz, "Can Day Trading Really
        Be Profitable? Evidence of Sustainable Long-term Profits from Opening
        Range Breakout (ORB) Day Trading Strategy vs. Benchmark Investing",
        SSRN 4416622 / SFI Research Paper, 2023 (QQQ and TQQQ, 2016-2023).

    PUBLISHED RULE (QQQ, 5-minute bars)
        First 5-minute candle closes up -> long at the open of the second
        candle (09:35); closes down -> short; doji (open == close) -> no
        trade. Stop at the first candle's low (long) / high (short). Profit
        target 10R, R = entry - stop. Otherwise exit at the 16:00 close. One
        trade a day. Sizing: risk 1% of equity per trade, at most 4x
        leverage (not used, see module notes).

    PUBLISHED PERFORMANCE CLAIM
        5-minute ORB on TQQQ: +1,484% from 2016 to 2023 vs +169% for buying
        and holding QQQ (search snippets quoting the paper). On QQQ itself:
        about 33.2% CAGR vs 14.9% (Jan 2016-Feb 2023, 1,795 trades, no
        slippage; CXO Advisory summary: secondary) and +676% (QuantInsti
        summary: secondary/unverified). The 10R target is from a secondary
        summary.

    TRANSLATION (chosen once, before any result)
        * Hourly bars: the first candle is the first 60-minute bar (09:30-
          10:30); up -> buy a call, down -> buy a put, at the 10:30 open.
        * u_stop = the first candle's low (call) / high (put); u_target =
          first candle close +/- 10 x |close - stop|. The engine fills at
          the next open, which is not known at the signal; the first
          candle's close (= the next bar's open up to a tick in continuous
          trading) stands in for the entry price in R.
        * Otherwise held to the owner's flatten (15:30 open on hourly bars).
          No option take-profit / stop.
        * On bars shorter than the owner's 09:45 first entry (the true
          5-minute version), the signal is moved to the first bar whose next
          open is at or after 09:45 (the 09:40 bar -> 09:45 open) with the
          SAME stop and target, i.e. the published trade joined late; if the
          stop or the target was already touched in between, the published
          trade is over and there is no trade that day.

    SCORECARD (python scripts/eval_famous.py ..., results/famous_academic.json)
        famous_orb                   trades  728  win 23.9%  avg/trade -22.8% (dev -17.0%, holdout -30.3%)  owner $1,119  max $952  ceiling x0.18 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -12.8% / -22.8% / -30.1% (t -3.1 / -6.7 /
        -10.7). Ceiling x0.38 / x0.18 / x0.11. Owner's rules end at $1,277 /
        $1,119 / $1,088, max rules at $953 / $952 / $950; $10M never reached.
        TRUE 5-MINUTE VERSION (evaluate(..., start="2026-09-08",
        end="2026-12-01", interval="5m"), results/famous_academic_orb_5m.json;
        60 sessions, entry at the 09:45 open, 17 days skipped because the
        first candle's stop was hit before 09:45):
        famous_orb                   trades   43  win 20.9%  avg/trade -9.3% (dev None%, holdout -9.3%)  owner $1,090  max $951  ceiling x0.96 @ 0.01  [#10]
        Per trade at #1 / #10 / #20: -0.0% / -9.3% / -16.1% (t -0.0 / -0.57 /
        -1.2); ceiling x0.996 / x0.96 / x0.93. Only about 3 months of data.
    """

    TARGET_R = 10.0  # published

    def __init__(self):
        super().__init__(name="famous_orb", params={"target_r": self.TARGET_R, "first_candle": "first bar"},
                         exits=_hold_to_flatten(use_levels=True))

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        iv = interval_minutes(f)
        date = f["date"]
        mfo = f["min_from_open"]
        first = mfo == 0
        o, h, l, c = (f[k] for k in ("open", "high", "low", "close"))
        d = np.sign(c - o).where(first)
        stop = pd.Series(np.where(d > 0, l, np.where(d < 0, h, np.nan)), index=f.index).where(first)
        ref = c.where(first)
        tgt = ref + d * self.TARGET_R * (ref - stop).abs()
        d, stop, tgt = (s.groupby(date).ffill() for s in (d, stop, tgt))
        # bar that may enter: first bar whose next open is at/after the owner's first entry time
        j = max(0, -(-(FIRST_ENTRY_MIN - iv) // iv)) * iv  # 0 on 1h bars, 10 (09:40 bar) on 5m bars
        at = (mfo == j).to_numpy()
        # published trade already over between the first candle and the entry bar?
        between = (mfo > 0) & (mfo <= j)
        lo = l.where(between).groupby(date).cummin()
        hi = h.where(between).groupby(date).cummax()
        dv, sv, tv = d.to_numpy(float), stop.to_numpy(float), tgt.to_numpy(float)
        lov, hiv = lo.to_numpy(float), hi.to_numpy(float)
        with np.errstate(invalid="ignore"):
            hit_long = (lov <= sv) | (hiv >= tv)
            hit_short = (hiv >= sv) | (lov <= tv)
        hit = np.where(dv > 0, hit_long, np.where(dv < 0, hit_short, False))
        hit = np.where(np.isnan(lov) & np.isnan(hiv), False, hit)  # no bars in between (1h)
        go = at & np.isfinite(dv) & (dv != 0) & ~hit
        sig = np.where(go, dv, 0).astype(int)
        return pd.DataFrame({"signal": sig, "u_stop": np.where(go, sv, np.nan), "u_target": np.where(go, tv, np.nan)},
                            index=f.index)


ALL = (NoiseAreaMomentum, MarketIntradayMomentum, OpeningRangeBreakout)
