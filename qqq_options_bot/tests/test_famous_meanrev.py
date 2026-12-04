"""bot/strategies/famous_meanrev.py: constructors, output columns and values,
the published rules recomputed independently, and no look-ahead (signals
regenerated from bars cut at several points, right after signal bars
included, with the daily file cut to the days BEFORE the cut's last session,
must leave every earlier row unchanged)."""
from __future__ import annotations

import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.famous_meanrev import (  # noqa: E402
    ALL,
    IBS,
    BigDownDay,
    BollingerReversion,
    ConnorsRSI2,
    Double7s,
    _DailyRule,
)

DAILY = [c for c in ALL if issubclass(c, _DailyRule)]


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=8)
def _full(cls):
    return cls().generate(_data()[3])


def _prior_day_table(daily: pd.DataFrame, f: pd.DataFrame, col: str) -> np.ndarray:
    """Value of `col` on the last daily row dated before each bar's date."""
    pos = daily.index.searchsorted(pd.DatetimeIndex(f["date"]), side="left") - 1
    return np.where(pos >= 0, daily[col].to_numpy(float)[np.clip(pos, 0, None)], np.nan)


# ------------------------------------------------------------------ basic API
@pytest.mark.parametrize("cls", ALL)
def test_constructor_and_name(cls):
    s = cls()
    assert isinstance(s, Strategy)
    assert s.name.startswith("famous_")
    ex = s.exits
    assert ex.tp_pct is None and ex.sl_pct is None and ex.max_hold_min is None  # no rule has them
    assert ex.trail_activate_pct is None and ex.ratchet_step_usd is None
    assert not ex.exit_on_opposite
    assert ex.use_underlying_levels == (cls is BollingerReversion)
    assert not s.risk_overrides
    assert s.prefer_premium is None and s.prefer_otm_strikes is None


@pytest.mark.parametrize("cls", ALL)
def test_output_columns_and_values(cls):
    f = _data()[3]
    sig = _full(cls)
    assert sig.index.equals(f.index)
    assert list(sig.columns) == (["signal", "u_target"] if cls is BollingerReversion else ["signal"])
    assert "strike_k" not in sig and "size_frac" not in sig  # uniform contract rule
    s = sig["signal"].to_numpy()
    assert set(np.unique(s)) <= {-1, 0, 1}
    on = s != 0
    assert on.sum() >= 50 and (s == 1).any() and (s == -1).any()
    tods = set(np.unique(f["min_from_open"].to_numpy()[on]))
    if cls is BollingerReversion:
        assert tods <= {0, 60, 120, 180, 240}  # entries at the 10:30 .. 14:30 opens
        t = sig["u_target"].to_numpy()
        c = f["close"].to_numpy()
        assert np.isfinite(t[on]).all() and np.isnan(t[~on]).all()
        assert (t[s == 1] > c[s == 1]).all() and (t[s == -1] < c[s == -1]).all()  # middle band between
    else:
        assert tods == {0}  # daily rules: the 09:30 bar only -> bought at the 10:30 open
        per_day = pd.Series(on, index=f.index).groupby(f["date"].to_numpy()).sum()
        assert per_day.max() == 1


# ----------------------------------------------------------- published rules
def _wilder_rsi2(c: np.ndarray) -> np.ndarray:
    out = np.full(len(c), np.nan)
    up = dn = None
    for i in range(1, len(c)):
        ch = c[i] - c[i - 1]
        g, l_ = max(ch, 0.0), max(-ch, 0.0)
        up = g if up is None else up + (g - up) / 2
        dn = l_ if dn is None else dn + (l_ - dn) / 2
        out[i] = 100.0 if dn == 0 else 100 - 100 / (1 + up / dn)
    return out


def _states(entry_l, exit_l, entry_s, exit_s):
    """Independent event loop: hold from an entry close to the exit close."""
    st, cur = [], 0
    for el, xl, es, xs in zip(entry_l, exit_l, entry_s, exit_s):
        if cur == 1:
            cur = 0 if xl else 1
        elif cur == -1:
            cur = 0 if xs else -1
        if cur == 0:
            cur = 1 if el else (-1 if es else 0)
        st.append(cur)
    return np.array(st)


def test_rsi2_rule_recomputed():
    daily = load_daily("QQQ")
    c = daily["close"].to_numpy(float)
    r = _wilder_rsi2(c)
    sma200 = pd.Series(c).rolling(200).mean().to_numpy()
    sma5 = pd.Series(c).rolling(5).mean().to_numpy()
    with np.errstate(invalid="ignore"):
        st = _states((c > sma200) & (r < 10), c > sma5, (c < sma200) & (r > 90), c < sma5)
    s = ConnorsRSI2()
    s.daily = daily
    got = s.daily_table()["state"].to_numpy()
    assert (got[300:] == st[300:]).all()  # past the RSI seed
    f = _data()[3]
    want = np.where(f["min_from_open"].to_numpy() == 0, _prior_day_table(daily.assign(st=st), f, "st"), 0)
    assert (_full(ConnorsRSI2)["signal"].to_numpy() == want).all()


def test_double7_rule_recomputed():
    daily = load_daily("QQQ")
    c = daily["close"].to_numpy(float)
    n = len(c)
    lo7 = np.array([c[max(0, i - 6): i + 1].min() if i >= 6 else np.nan for i in range(n)])
    hi7 = np.array([c[max(0, i - 6): i + 1].max() if i >= 6 else np.nan for i in range(n)])
    sma200 = np.array([c[i - 199: i + 1].mean() if i >= 199 else np.nan for i in range(n)])
    with np.errstate(invalid="ignore"):
        st = _states((c > sma200) & (c <= lo7), c >= hi7, (c < sma200) & (c >= hi7), c <= lo7)
    s = Double7s()
    s.daily = daily
    assert (s.daily_table()["state"].to_numpy() == st).all()


def test_ibs_and_big_down_day_recomputed():
    daily = load_daily("QQQ")
    f = _data()[3]
    first = f["min_from_open"].to_numpy() == 0
    h, l_, c = (_prior_day_table(daily, f, k) for k in ("high", "low", "close"))
    with np.errstate(invalid="ignore", divide="ignore"):
        ibs = (c - l_) / (h - l_)
    want = np.where(first & (ibs < 0.2), 1, np.where(first & (ibs > 0.8), -1, 0))
    assert (_full(IBS)["signal"].to_numpy() == want).all()
    ret = _prior_day_table(daily.assign(r=daily["close"] / daily["close"].shift(1) - 1), f, "r")
    want = np.where(first & (ret < -0.02), 1, np.where(first & (ret > 0.02), -1, 0))
    assert (_full(BigDownDay)["signal"].to_numpy() == want).all()


def test_bollinger_rule_recomputed():
    f = _data()[3]
    c = f["close"].to_numpy(float)
    sig = _full(BollingerReversion)
    m = f["min_from_open"].to_numpy()
    for i in range(20, len(f)):
        w0, w1 = c[i - 20: i], c[i - 19: i + 1]
        lo0, up0 = w0.mean() - 2 * w0.std(), w0.mean() + 2 * w0.std()
        lo1, up1 = w1.mean() - 2 * w1.std(), w1.mean() + 2 * w1.std()
        want = 0
        if m[i] <= 240:
            mid = w1.mean()
            if c[i - 1] < lo0 and lo1 < c[i] < mid:
                want = 1
            elif c[i - 1] > up0 and mid < c[i] < up1:
                want = -1
        assert sig["signal"].iat[i] == want, f.index[i]
        if want:
            assert sig["u_target"].iat[i] == pytest.approx(w1.mean(), rel=1e-12)


def test_stale_daily_file_gives_no_signal():
    """If the daily rows stop (stale file), the prior close no longer matches
    the feature table's own prior-day close and nothing is traded."""
    f = _data()[3]
    daily = load_daily("QQQ")
    stop = pd.Timestamp("2025-03-03")
    for cls in DAILY:
        s = cls()
        s.daily = daily[daily.index < stop]
        sig = s.generate(f)["signal"].to_numpy()
        after = pd.DatetimeIndex(f["date"]) > stop  # sessions whose prior day is missing
        assert (sig[after] == 0).all()
        before = pd.DatetimeIndex(f["date"]) <= stop
        assert (sig[before] == _full(cls)["signal"].to_numpy()[before]).all()


# --------------------------------------------------------------- look-ahead
def _cut_points(sig: pd.Series, f: pd.DataFrame) -> list[int]:
    """Bar counts to keep: ending ON a signal bar, right AFTER one, a later
    signal, a mid-day bar and a session's last bar."""
    on = np.flatnonzero(sig.to_numpy() != 0)
    a = on[len(on) // 3]
    b = on[(4 * len(on)) // 5]
    n = len(f)
    mid = int(0.55 * n)
    while f["min_from_open"].iat[mid] != 120:
        mid += 1
    last = int(0.7 * n)
    while f["date"].iat[last + 1] == f["date"].iat[last]:
        last += 1
    return sorted({a + 1, a + 2, b + 1, b + 2, mid + 1, last + 1})


@pytest.mark.parametrize("cls", ALL)
def test_no_lookahead_truncation(cls):
    bars, daily, vxn, f = _data()
    full = _full(cls)
    cuts = _cut_points(full["signal"], f)
    assert len(cuts) >= 4
    for k in cuts:
        cb = bars.iloc[:k]
        day = pd.Timestamp(cb.index[-1].date())
        fc = build_features(cb, daily[daily.index <= day], vxn, interval_minutes(cb))
        s = cls()
        if isinstance(s, _DailyRule):
            s.daily = daily[daily.index < day]  # only days BEFORE the last session
        got = s.generate(fc)
        exp = full.iloc[:k]
        assert got.index.equals(exp.index)
        pd.testing.assert_frame_equal(got, exp, check_exact=True)
    # the first cut ends exactly on a signal bar, which must survive the cut
    k0 = cuts[0]
    assert full["signal"].iat[k0 - 1] != 0
