"""Famous retail technical-analysis setups, traded as QQQ 0DTE long options.

Family "ta" of the famous-strategy scorecard (scripts/eval_famous.py). Each
class implements one widely taught setup with its standard published
parameters, translated to the only 3-year intraday data we have: QQQ hourly
bars (09:30, 10:30, ..., 15:30; the 15:30 bar is half an hour long).

Translation rules shared by every class (chosen once, before any result):

* Indicators run on the CONTINUOUS hourly series (overnight gaps included),
  as on a standard 1-hour chart. Session VWAP is the feature table's VWAP:
  typical price (H+L+C)/3 x volume of the hourly bars, reset every session
  (retail charts build it from 1-minute bars; we only have hourly bars).
* Bullish signal -> buy a 0DTE CALL, bearish -> buy a 0DTE PUT (the owner
  trades only long calls and puts). The contract is the scorecard's uniform
  rule (nearest-to-the-money strike that fits); no strike_k / size_frac,
  because none of these setups names a contract.
* A signal at bar i's close fills at bar i+1's open (engine), so only
  signals at the 09:30 .. 13:30 closes can enter (10:30 .. 14:30 opens);
  every position is sold at the 15:30 open (owner's 15:45 flatten). This
  is the "or the close" exit of every setup.
* No option-price stop, target or time stop unless the source has one: the
  default ExitRules (+50% / -35% / 120 min) are switched off.
* Warm-up: no signals until every rolling window is full and every EMA has
  run for 2x its span (the weight left on the arbitrary first value is then
  below 2%). With data starting 2024-01-04 this matters only for the EMA200
  (400 hourly bars, so the MACD classes start trading in late March 2024).
* Every value in row i uses bars <= i only (rolling windows, forward EMA
  recursions, the session-cumulative VWAP, fractal pivots confirmed 2 bars
  later). tests/test_famous_ta.py regenerates signals from truncated bars.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..indicators import true_range
from .base import ExitRules, Strategy

# Hold until the setup's own exit or the 15:30 flatten; no %-based exits.
_SETUP_EXITS = dict(tp_pct=None, sl_pct=None, max_hold_min=None, trail_activate_pct=None,
                    trail_giveback_pct=None, ratchet_step_usd=None)


# --------------------------------------------------------------- helpers
def _sma(s: pd.Series, n: int) -> pd.Series:
    return s.rolling(n, min_periods=n).mean()


def _ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=n, adjust=False).mean()


def _rma(x: np.ndarray, n: int) -> np.ndarray:
    """Wilder's moving average as in Pine's ta.rma: seeded with the SMA of
    the first n values, then rma = (x + (n-1) * rma_prev) / n."""
    out = np.full(len(x), np.nan)
    if len(x) < n:
        return out
    out[n - 1] = x[:n].mean()
    a = 1.0 / n
    for i in range(n, len(x)):
        out[i] = a * x[i] + (1 - a) * out[i - 1]
    return out


def _linreg_end(y: pd.Series, n: int) -> pd.Series:
    """Pine linreg(y, n, 0): the value at the newest bar of the least-squares
    line through the last n values (x = 0 .. n-1). Written as a fixed linear
    combination of lagged values so each row depends only on its window."""
    xm = (n - 1) / 2.0
    sxx = float(((np.arange(n) - xm) ** 2).sum())
    w = 1.0 / n + (np.arange(n) - xm) * xm / sxx  # weight of x = k (k = n-1 is the newest)
    v = y.to_numpy(float)
    acc = np.zeros(len(v))
    for k in range(n):
        lag = n - 1 - k
        sh = np.full(len(v), np.nan)
        sh[lag:] = v[: len(v) - lag] if lag else v
        acc = acc + w[k] * sh
    return pd.Series(acc, index=y.index)


def _cross_up(a: pd.Series, b: pd.Series) -> pd.Series:
    return (a > b) & (a.shift(1) <= b.shift(1))


def _cross_dn(a: pd.Series, b: pd.Series) -> pd.Series:
    return (a < b) & (a.shift(1) >= b.shift(1))


def _warm(f: pd.DataFrame, n: int) -> np.ndarray:
    return np.arange(len(f)) >= n


def _out(f: pd.DataFrame, call, put, exit_call=None, exit_put=None, **extra) -> pd.DataFrame:
    call = np.asarray(call, bool)
    put = np.asarray(put, bool)
    sig = np.where(call & ~put, 1, np.where(put & ~call, -1, 0)).astype(int)
    z = np.zeros(len(f), bool)
    d = {"signal": sig,
         "exit_call": z if exit_call is None else np.asarray(exit_call, bool),
         "exit_put": z if exit_put is None else np.asarray(exit_put, bool)}
    d.update(extra)
    return pd.DataFrame(d, index=f.index)


# ------------------------------------------------------- (a) TTM Squeeze
class TTMSqueeze(Strategy):
    """TTM Squeeze, traded on the hourly chart.

    SOURCE: John F. Carter, "Mastering the Trade" (McGraw-Hill, 2006; 2nd ed.
    2012), chapter 11 "The Squeeze". Histogram formula: the open-source
    replica "Squeeze Momentum Indicator [LazyBear]" (TradingView, 2014),
    because Carter's own TTM histogram is proprietary (LazyBear notes Carter
    uses a simple momentum; the linreg form is the one retail traders use).

    PUBLISHED RULE: Bollinger Bands (20, 2.0 SD) inside Keltner Channels
    (20, 1.5 x ATR) = squeeze ON (red dot). The squeeze FIRES on the first
    bar the bands are no longer inside (first green dot after one or more
    red dots). Trade in the direction of the momentum histogram:
    linreg(close - avg(avg(highest high 20, lowest low 20), SMA20 close),
    20, 0); above zero -> long, below zero -> short. Exit (Carter, as
    relayed by secondary sources; the book text itself was not available):
    when the histogram declines two bars in a row (second "dark" bar), or
    at the close.

    PUBLISHED PERFORMANCE CLAIM: none found (no win rate or backtest from
    Carter could be confirmed) - unverified.

    TRANSLATION (chosen a priori):
    * Bollinger SD is the population SD (Bollinger's and Pine's default).
    * Keltner midline = SMA20 of close (same as the BB basis, as in the
      LazyBear replica); ATR = 20-bar simple mean of the true range.
    * Fire at bar i = squeeze ON at bar i-1 and OFF at bar i. No minimum
      number of red dots (StockCharts/Barchart: "one or more").
    * Long -> 0DTE call, short -> 0DTE put; histogram exactly 0 -> no trade.
    * Exit: a call is sold at the next open after hist[i] < hist[i-1] <
      hist[i-2]; a put after hist[i] > hist[i-1] > hist[i-2]. The rule is
      read off the histogram as charted, so the signal bar can count as the
      first of the two bars. Otherwise held to the 15:30 flatten.
    * An opposite fire while holding reverses the position.

    SCORECARD (#10, 2024-01-04 .. 2026-12-01; see results/famous_ta.json):
      trades 64, win 31.2%, avg/trade -21.6% (dev -29.5% n=42,
      holdout -6.6% n=22), median -48.8%, t -1.68;
      ceiling x0.868 (best fraction 0.01 = the smallest tried: every
      fraction loses; needed x6,897); owner rules $1,450 -> $1,088.12
      (7 trades, high $1,450.00); max allowed $1,450 -> $953.40
      (6 trades). Reached $10M: no.
      #1 cheap: avg/trade -9.8% (dev -19.8%, holdout 9.4%), ceiling x0.935.
      #20 expensive: avg/trade -30.3% (dev -36.5%, holdout -18.5%), ceiling x0.821.
    """

    def __init__(self, params: dict | None = None):
        p = {"bb_len": 20, "bb_mult": 2.0, "kc_len": 20, "kc_mult": 1.5, "mom_len": 20}
        p.update(params or {})
        super().__init__(name="famous_ttm_squeeze", params=p,
                         exits=ExitRules(**_SETUP_EXITS, use_underlying_levels=False, exit_on_opposite=True))

    def indicators(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        c = f["close"]
        n = p["bb_len"]
        basis = _sma(c, n)
        sd = c.rolling(n, min_periods=n).std(ddof=0)
        bb_up, bb_lo = basis + p["bb_mult"] * sd, basis - p["bb_mult"] * sd
        m = p["kc_len"]
        kc_mid = _sma(c, m)
        rng = _sma(true_range(f), m)
        kc_up, kc_lo = kc_mid + p["kc_mult"] * rng, kc_mid - p["kc_mult"] * rng
        on = (bb_lo > kc_lo) & (bb_up < kc_up)
        L = p["mom_len"]
        mid = ((f["high"].rolling(m, min_periods=m).max() + f["low"].rolling(m, min_periods=m).min()) / 2 + kc_mid) / 2
        hist = _linreg_end(c - mid, L)
        return pd.DataFrame({"squeeze_on": on, "hist": hist}, index=f.index)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        ind = self.indicators(f)
        on, h = ind["squeeze_on"], ind["hist"]
        warm = _warm(f, max(self.params["bb_len"], self.params["kc_len"]) + self.params["mom_len"])
        fire = on.shift(1, fill_value=False).astype(bool) & ~on & h.notna() & warm
        call = fire & (h > 0)
        put = fire & (h < 0)
        exit_call = (h < h.shift(1)) & (h.shift(1) < h.shift(2))
        exit_put = (h > h.shift(1)) & (h.shift(1) > h.shift(2))
        return _out(f, call, put, exit_call, exit_put)


# ------------------------------------------------------- (b) Supertrend
class Supertrend(Strategy):
    """Supertrend (10, 3) flips, stop-and-reverse.

    SOURCE: Olivier Seban (credited as the creator by TradingView's and
    TA-Lib's documentation; original publication year unverified). Formula
    as in TradingView's built-in ta.supertrend (the version retail traders
    use).

    PUBLISHED RULE: ATR period 10, multiplier 3. Basic bands = (H+L)/2 +/-
    3 x ATR; the final lower band only rises and the final upper band only
    falls unless the previous close broke it; the trend turns up when the
    close crosses above the final upper band and down when it closes below
    the final lower band. Flip up -> buy, flip down -> sell; always in.

    PUBLISHED PERFORMANCE CLAIM: none found - unverified.

    TRANSLATION (chosen a priori):
    * ATR = Wilder's RMA of the true range seeded with an SMA (Pine ta.atr).
    * First bar with an ATR starts in a down trend (as Pine does); no signal
      during the warm-up (2 x 10 bars).
    * Flip up -> 0DTE call, flip down -> 0DTE put; the opposite flip sells
      the open option and buys the other side (exit_on_opposite). A flip
      only counts on the bar it happens (no entry later in an old trend),
      so flips at the 14:30/15:30 closes or overnight are not traded.
    * Held until the opposite flip or the 15:30 flatten.

    SCORECARD (#10, 2024-01-04 .. 2026-12-01; see results/famous_ta.json):
      trades 161, win 25.5%, avg/trade -22.4% (dev -5.6% n=83,
      holdout -40.3% n=78), median -60.9%, t -2.41;
      ceiling x0.689 (best fraction 0.01 = the smallest tried: every
      fraction loses; needed x6,897); owner rules $1,450 -> $1,358.96
      (12 trades, high $1,809.76); max allowed $1,450 -> $952.56
      (1 trades). Reached $10M: no.
      #1 cheap: avg/trade -9.0% (dev 11.9%, holdout -31.2%), ceiling x0.851.
      #20 expensive: avg/trade -32.4% (dev -18.7%, holdout -47.1%), ceiling x0.588.
    """

    def __init__(self, params: dict | None = None):
        p = {"atr_len": 10, "mult": 3.0}
        p.update(params or {})
        super().__init__(name="famous_supertrend", params=p,
                         exits=ExitRules(**_SETUP_EXITS, use_underlying_levels=False, exit_on_opposite=True))

    def trend(self, f: pd.DataFrame) -> np.ndarray:
        n, mult = self.params["atr_len"], self.params["mult"]
        h, l, c = (f[k].to_numpy(float) for k in ("high", "low", "close"))
        atr = _rma(true_range(f).to_numpy(float), n)
        hl2 = (h + l) / 2
        bu, bl = hl2 + mult * atr, hl2 - mult * atr
        N = len(f)
        fu, fl = np.full(N, np.nan), np.full(N, np.nan)
        tr = np.zeros(N, int)  # +1 up, -1 down, 0 = no ATR yet
        for i in range(N):
            if np.isnan(atr[i]):
                continue
            if i == 0 or np.isnan(fu[i - 1]):
                fu[i], fl[i], tr[i] = bu[i], bl[i], -1
                continue
            fl[i] = bl[i] if (bl[i] > fl[i - 1] or c[i - 1] < fl[i - 1]) else fl[i - 1]
            fu[i] = bu[i] if (bu[i] < fu[i - 1] or c[i - 1] > fu[i - 1]) else fu[i - 1]
            if tr[i - 1] == -1:
                tr[i] = 1 if c[i] > fu[i] else -1
            else:
                tr[i] = -1 if c[i] < fl[i] else 1
        return tr

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        t = self.trend(f)
        prev = np.concatenate([[0], t[:-1]])
        warm = _warm(f, 2 * self.params["atr_len"])
        call = (t == 1) & (prev == -1) & warm
        put = (t == -1) & (prev == 1) & warm
        return _out(f, call, put)


# ------------------------------------- (c) EMA 9 / EMA 21 cross + VWAP
class EmaCrossVwap(Strategy):
    """EMA 9 / EMA 21 crossover with a session-VWAP filter.

    SOURCE: no single author; a staple of retail day-trading courses and
    community scripts, e.g. TradingView "SPX EMA 9/21 VWAP Strategy" (buys
    calls when EMA 9 crosses above EMA 21 with price above VWAP, puts on the
    mirror). Year unverified.

    PUBLISHED RULE: call when EMA9 crosses above EMA21 and price is above
    session VWAP; put when EMA9 crosses below EMA21 and price is below VWAP;
    exit on the reverse cross (the SPX script also lists a stop on a close
    across VWAP; not used here, the family rule is the reverse cross).

    PUBLISHED PERFORMANCE CLAIM: none found - unverified.

    TRANSLATION (chosen a priori):
    * EMAs on the continuous hourly closes (pandas ewm, adjust=False, as in
      the feature table's ema_fast/ema_slow); cross at bar i = EMA9 above
      EMA21 at i and not above at i-1 (mirror for down).
    * "Price above VWAP" = the signal bar's close above the session VWAP.
      The community scripts use 1- to 5-minute charts; we only have hourly.
    * Exit: a call is sold at the next open after EMA9 crosses below EMA21,
      a put after it crosses above (whatever VWAP says); if that reverse
      cross also passes the VWAP filter the position is reversed.
    * Warm-up 2 x 21 bars.

    SCORECARD (#10, 2024-01-04 .. 2026-12-01; see results/famous_ta.json):
      trades 146, win 26.7%, avg/trade -27.6% (dev -18.3% n=77,
      holdout -37.9% n=69), median -51.8%, t -4.06;
      ceiling x0.665 (best fraction 0.01 = the smallest tried: every
      fraction loses; needed x6,897); owner rules $1,450 -> $1,188.88
      (14 trades, high $1,583.84); max allowed $1,450 -> $950.52
      (11 trades). Reached $10M: no.
      #1 cheap: avg/trade -17.1% (dev -5.6%, holdout -29.9%), ceiling x0.774.
      #20 expensive: avg/trade -35.3% (dev -27.7%, holdout -43.8%), ceiling x0.595.
    """

    def __init__(self, params: dict | None = None):
        p = {"fast": 9, "slow": 21}
        p.update(params or {})
        super().__init__(name="famous_ema9_21_vwap", params=p,
                         exits=ExitRules(**_SETUP_EXITS, use_underlying_levels=False, exit_on_opposite=True))

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        c = f["close"]
        fast, slow = _ema(c, self.params["fast"]), _ema(c, self.params["slow"])
        up, dn = _cross_up(fast, slow), _cross_dn(fast, slow)
        warm = _warm(f, 2 * self.params["slow"])
        call = up & (c > f["vwap"]) & warm
        put = dn & (c < f["vwap"]) & warm
        return _out(f, call, put, exit_call=dn, exit_put=up)


# ------------------------------------------- (d) MACD + 200 EMA (2 exits)
class _MacdBase(Strategy):
    def macd(self, f: pd.DataFrame):
        p = self.params
        c = f["close"]
        line = _ema(c, p["fast"]) - _ema(c, p["slow"])
        sig = _ema(line, p["signal"])
        trend = _ema(c, p["trend"])
        return line, sig, trend

    def entries(self, f: pd.DataFrame):
        line, sig, trend = self.macd(f)
        c = f["close"]
        warm = _warm(f, 2 * self.params["trend"])
        call = _cross_up(line, sig) & (line < 0) & (c > trend) & warm
        put = _cross_dn(line, sig) & (line > 0) & (c < trend) & warm
        return call, put, line, sig


class Macd200(_MacdBase):
    """MACD (12, 26, 9) signal-line cross with the 200 EMA trend filter;
    exit on the opposite cross (the family's assigned exit).

    SOURCE: MACD by Gerald Appel (1970s; "Technical Analysis: Power Tools
    for Active Investors", 2005). The "MACD + 200 EMA" setup was made
    famous by the YouTube channel Trading Rush ("BEST MACD Trading Strategy
    [86% Win Rate]", c. 2019-2020; title and year from secondary sources,
    the video itself was not checked).

    PUBLISHED RULE: long when the MACD line crosses above its signal line
    BELOW the zero line and price is above the 200 EMA; short when it
    crosses below the signal line ABOVE zero and price is below the 200 EMA.
    This class exits on the opposite MACD/signal cross. Trading Rush itself
    uses a price stop at the pullback low and a 1.5 x risk target; that
    exit is tested separately in Macd200Rush (the one allowed alternative).

    PUBLISHED PERFORMANCE CLAIM: "86% win rate" (video title) - unverified;
    no 100-trade log found. Third-party tests cited online report losses
    (e.g. "loses on Nasdaq 100"); Trading Rush's own signals script quotes
    ~53-58% win rates over 100 forex trades at 1.5R - also unverified.

    TRANSLATION (chosen a priori):
    * EMAs on the continuous hourly closes; MACD = EMA12 - EMA26, signal =
      EMA9 of MACD, trend = EMA200 of close (pandas ewm, adjust=False).
    * "Below zero" = the MACD line < 0 on the cross bar; "price above the
      200 EMA" = that bar's close > EMA200 (mirror for puts).
    * Long -> 0DTE call, short -> 0DTE put. Exit: a call is sold at the next
      open after MACD crosses below its signal line (any level, no filter),
      a put after it crosses above; else held to the 15:30 flatten.
    * Warm-up 2 x 200 hourly bars: first possible signal late March 2024.

    SCORECARD (#10, 2024-01-04 .. 2026-12-01; see results/famous_ta.json):
      trades 53, win 20.8%, avg/trade -37.1% (dev -22.8% n=27,
      holdout -52.0% n=26), median -63.1%, t -3.46;
      ceiling x0.82 (best fraction 0.01 = the smallest tried: every
      fraction loses; needed x6,897); owner rules $1,450 -> $1,110.04
      (11 trades, high $1,478.92); max allowed $1,450 -> $952.48
      (5 trades). Reached $10M: no.
      #1 cheap: avg/trade -28.6% (dev -11.3%, holdout -46.6%), ceiling x0.857.
      #20 expensive: avg/trade -43.5% (dev -31.5%, holdout -55.9%), ceiling x0.793.
    """

    def __init__(self, params: dict | None = None):
        p = {"fast": 12, "slow": 26, "signal": 9, "trend": 200}
        p.update(params or {})
        super().__init__(name="famous_macd_200ema", params=p,
                         exits=ExitRules(**_SETUP_EXITS, use_underlying_levels=False, exit_on_opposite=True))

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        call, put, line, sig = self.entries(f)
        return _out(f, call, put, exit_call=_cross_dn(line, sig), exit_put=_cross_up(line, sig))


class Macd200Rush(_MacdBase):
    """MACD + 200 EMA with Trading Rush's published exit: stop at the
    pullback (swing) low, target 1.5 x the risk, on QQQ price levels.

    SOURCE: as Macd200 (Trading Rush, "BEST MACD Trading Strategy [86% Win
    Rate]"). This is the ONE alternative translation of (d): the assigned
    exit (opposite cross) is not the exit the famous version teaches.

    PUBLISHED RULE: same entries as Macd200. Stop loss just below the most
    recent swing low of the pullback (above the swing high for shorts);
    take profit at 1.5 times the distance to the stop. Secondary sources
    differ (1 x ATR stop, breakeven moves, 3R targets); the swing-low stop
    with a 1.5R target is the version most often quoted.

    PUBLISHED PERFORMANCE CLAIM: "86% win rate" - unverified (see Macd200).

    TRANSLATION (chosen a priori):
    * Entry reference = the signal bar's close (Trading Rush enters at the
      close of the crossover candle; we fill at the next open).
    * Swing low = the most recent confirmed fractal pivot low (feature
      swing_low: a low with 2 higher lows on each side, known 2 bars later)
      or, if lower, the lowest low of the last 3 bars (a pivot that cannot
      be confirmed yet). Stop = that level; risk R = close - stop; target =
      close + 1.5 R. Mirror with swing highs for puts. R <= 0 -> no trade.
    * Exits are QQQ price levels (u_stop / u_target, checked inside every
      bar, stop first if both are touched); no opposite-signal exit; else
      held to the 15:30 flatten (0DTE cannot be held for the target).

    SCORECARD (#10, 2024-01-04 .. 2026-12-01; see results/famous_ta.json):
      trades 52, win 17.3%, avg/trade -41.8% (dev -31.2% n=26,
      holdout -52.4% n=26), median -65.2%, t -4.12;
      ceiling x0.803 (best fraction 0.01 = the smallest tried: every
      fraction loses; needed x6,897); owner rules $1,450 -> $1,089.40
      (10 trades, high $1,450.00); max allowed $1,450 -> $950.48
      (5 trades). Reached $10M: no.
      #1 cheap: avg/trade -34.4% (dev -22.0%, holdout -46.8%), ceiling x0.834.
      #20 expensive: avg/trade -47.4% (dev -38.4%, holdout -56.5%), ceiling x0.78.
    """

    def __init__(self, params: dict | None = None):
        p = {"fast": 12, "slow": 26, "signal": 9, "trend": 200, "rr": 1.5, "recent_bars": 3}
        p.update(params or {})
        super().__init__(name="famous_macd_200ema_rush", params=p,
                         exits=ExitRules(**_SETUP_EXITS, use_underlying_levels=True, exit_on_opposite=False))

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        call, put, _, _ = self.entries(f)
        k = self.params["recent_bars"]
        c = f["close"]
        lo = f["low"].rolling(k, min_periods=1).min()
        hi = f["high"].rolling(k, min_periods=1).max()
        stop_c = np.fmin(f["swing_low"].to_numpy(float), lo.to_numpy(float))
        stop_p = np.fmax(f["swing_high"].to_numpy(float), hi.to_numpy(float))
        risk_c = c.to_numpy(float) - stop_c
        risk_p = stop_p - c.to_numpy(float)
        call = call.to_numpy(bool) & (risk_c > 0)
        put = put.to_numpy(bool) & (risk_p > 0)
        rr = self.params["rr"]
        cc = c.to_numpy(float)
        u_stop = np.where(call, stop_c, np.where(put, stop_p, np.nan))
        u_target = np.where(call, cc + rr * risk_c, np.where(put, cc - rr * risk_p, np.nan))
        return _out(f, call, put, u_stop=u_stop, u_target=u_target)


# ------------------------------------------- (e) VWAP reclaim / rejection
class VwapReclaim(Strategy):
    """VWAP reclaim (long) / VWAP rejection (short), stop-and-reverse.

    SOURCE: no single author; a standard retail intraday setup (e.g.
    Pineify "VWAP reclaim strategy", daytradingtoolkit.com, many TradingView
    "VWAP Reclaim" scripts). Year unverified.

    PUBLISHED RULE: after a close below session VWAP, the first bar that
    closes back above VWAP -> long; after a close above, the first close
    below -> short. Exit when price closes back across VWAP.

    PUBLISHED PERFORMANCE CLAIM: none found - unverified.

    TRANSLATION (chosen a priori):
    * Hourly closes against the hourly-bar session VWAP. "After a close
      below" = the previous hourly close in the SAME session was below its
      VWAP (VWAP restarts each session), so the 09:30 bar cannot signal and
      the first possible entry is the 11:30 open.
    * Reclaim -> 0DTE call, rejection -> 0DTE put. Exit: a call is sold at
      the next open after a close below VWAP, a put after a close above.
      That close is itself the opposite setup, so the position reverses.
      No other filters (slope, volume, retest) - the plain cross is the
      setup as most often taught.

    SCORECARD (#10, 2024-01-04 .. 2026-12-01; see results/famous_ta.json):
      trades 738, win 16.3%, avg/trade -28.3% (dev -26.3% n=432,
      holdout -31.2% n=306), median -48.6%, t -8.17;
      ceiling x0.119 (best fraction 0.01 = the smallest tried: every
      fraction loses; needed x6,897); owner rules $1,450 -> $1,116.68
      (9 trades, high $1,484.20); max allowed $1,450 -> $951.52
      (8 trades). Reached $10M: no.
      #1 cheap: avg/trade -21.6% (dev -18.7%, holdout -25.7%), ceiling x0.194.
      #20 expensive: avg/trade -33.2% (dev -31.8%, holdout -35.3%), ceiling x0.084.
    """

    def __init__(self, params: dict | None = None):
        super().__init__(name="famous_vwap_reclaim", params=dict(params or {}),
                         exits=ExitRules(**_SETUP_EXITS, use_underlying_levels=False, exit_on_opposite=True))

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        c, v = f["close"], f["vwap"]
        above, below = c > v, c < v
        same = pd.Series(f.index.date, index=f.index)
        same = same.eq(same.shift(1))
        call = above & below.shift(1, fill_value=False).astype(bool) & same
        put = below & above.shift(1, fill_value=False).astype(bool) & same
        return _out(f, call, put, exit_call=below, exit_put=above)


ALL = (TTMSqueeze, Supertrend, EmaCrossVwap, Macd200, Macd200Rush, VwapReclaim)
