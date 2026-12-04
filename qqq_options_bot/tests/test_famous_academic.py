"""bot/strategies/famous_academic.py: constructors, output columns and values,
the published rules recomputed by brute force, and no look-ahead (signals
regenerated from bars cut at several points, right after signal bars
included, must leave every earlier row unchanged)."""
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
from bot.strategies.famous_academic import (  # noqa: E402
    ALL,
    MarketIntradayMomentum,
    NoiseAreaMomentum,
    OpeningRangeBreakout,
)

COLS = {
    NoiseAreaMomentum: ["signal", "exit_call", "exit_put"],
    MarketIntradayMomentum: ["signal"],
    OpeningRangeBreakout: ["signal", "u_stop", "u_target"],
}


@lru_cache(maxsize=2)
def _data(interval: str = "1h"):
    bars = load_intraday("QQQ", interval)
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=8)
def _full(cls, interval: str = "1h"):
    return cls().generate(_data(interval)[3])


# ------------------------------------------------------------------ basic API
@pytest.mark.parametrize("cls", ALL)
def test_constructor_and_name(cls):
    s = cls()
    assert isinstance(s, Strategy)
    assert s.name.startswith("famous_")
    ex = s.exits
    assert ex.tp_pct is None and ex.sl_pct is None and ex.max_hold_min is None  # none of the papers has them
    assert not s.risk_overrides


@pytest.mark.parametrize("cls", ALL)
def test_output_columns_and_values(cls):
    f = _data()[3]
    sig = _full(cls)
    assert sig.index.equals(f.index)
    assert list(sig.columns) == COLS[cls]
    assert "strike_k" not in sig and "size_frac" not in sig  # uniform contract rule
    s = sig["signal"].to_numpy()
    assert set(np.unique(s)) <= {-1, 0, 1}
    on = s != 0
    assert on.sum() >= 300 and (s == 1).any() and (s == -1).any()
    # entries only at the 10:30 .. 14:30 opens (signal bars 09:30 .. 13:30)
    assert set(np.unique(f["min_from_open"].to_numpy()[on])) <= {0, 60, 120, 180, 240}
    for col in ("exit_call", "exit_put"):
        if col in sig:
            assert sig[col].dtype == bool
    if "u_stop" in sig:
        assert np.isfinite(sig["u_stop"].to_numpy()[on]).all() and np.isnan(sig["u_stop"].to_numpy()[~on]).all()
        assert np.isfinite(sig["u_target"].to_numpy()[on]).all()


# ----------------------------------------------------------- published rules
def test_noise_area_sigma_and_bands_by_brute_force():
    f = _data()[3]
    b = NoiseAreaMomentum.bands(f)
    days = np.array(sorted(set(f["date"])))
    rng = np.random.default_rng(0)
    checked = 0
    for i in rng.choice(np.arange(200, len(f)), 25, replace=False):
        d, t = f["date"].iat[i], f["min_from_open"].iat[i]
        vals = []
        for x in days[days < d][::-1]:
            day = f[f["date"] == x]
            row = day[day["min_from_open"] == t]
            if len(row):
                vals.append(abs(row["close"].iat[0] / day["open"].iat[0] - 1))
            if len(vals) == 14:
                break
        sigma = np.mean(vals)
        assert b["sigma"].iat[i] == pytest.approx(sigma, rel=1e-12)
        op = f[f["date"] == d]["open"].iat[0]
        pdc = f["pdc"].iat[i]
        assert b["ub"].iat[i] == pytest.approx(max(op, pdc) * (1 + sigma), rel=1e-12)
        assert b["lb"].iat[i] == pytest.approx(min(op, pdc) * (1 - sigma), rel=1e-12)
        c, vw = f["close"].iat[i], f["vwap"].iat[i]
        exp = 1 if (c > b["ub"].iat[i] and c > vw) else (-1 if (c < b["lb"].iat[i] and c < vw) else 0)
        assert b["state"].iat[i] == exp
        checked += 1
    assert checked == 25
    # the first 14 sessions have no sigma, so no signal
    first14 = f["date"] < days[14]
    assert np.isnan(b["sigma"].to_numpy()[first14.to_numpy()]).all()
    assert (_full(NoiseAreaMomentum)["signal"].to_numpy()[first14.to_numpy()] == 0).all()


def test_noise_area_signal_and_exits_follow_the_state():
    f = _data()[3]
    sig = _full(NoiseAreaMomentum)
    st = NoiseAreaMomentum.bands(f)["state"].to_numpy()
    ok = f["min_from_open"].isin([0, 60, 120, 180, 240]).to_numpy()
    np.testing.assert_array_equal(sig["signal"].to_numpy(), np.where(ok, st, 0))
    np.testing.assert_array_equal(sig["exit_call"].to_numpy(), st != 1)
    np.testing.assert_array_equal(sig["exit_put"].to_numpy(), st != -1)


def test_market_intraday_momentum_is_the_sign_of_the_first_hour():
    f = _data()[3]
    sig = _full(MarketIntradayMomentum)
    on = sig["signal"] != 0
    assert set(f["min_from_open"][on]) == {240}  # 13:30 bar -> 14:30 open
    per_day = sig[on].groupby(f["date"][on]).size()
    assert per_day.max() == 1
    first = f[f["min_from_open"] == 0].set_index("date")
    r1 = first["close"] / first["pdc"] - 1
    at = f["min_from_open"] == 240
    exp = np.sign(r1.reindex(f["date"][at]).fillna(0)).to_numpy().astype(int)
    np.testing.assert_array_equal(sig["signal"][at].to_numpy(), exp)


def test_orb_hourly_first_candle_rule():
    f = _data()[3]
    sig = _full(OpeningRangeBreakout)
    first = (f["min_from_open"] == 0).to_numpy()
    o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    d = np.sign(c - o)
    np.testing.assert_array_equal(sig["signal"].to_numpy(), np.where(first, d, 0).astype(int))
    on = sig["signal"].to_numpy() != 0
    stop = np.where(d > 0, l, h)
    np.testing.assert_allclose(sig["u_stop"].to_numpy()[on], stop[on])
    np.testing.assert_allclose(sig["u_target"].to_numpy()[on], (c + d * 10 * np.abs(c - stop))[on])


def test_orb_5m_enters_at_0945_unless_the_trade_is_already_over():
    f = _data("5m")[3]
    sig = _full(OpeningRangeBreakout, "5m")
    on = sig["signal"].to_numpy() != 0
    assert on.sum() >= 30
    assert set(f.index[on].time) == {pd.Timestamp("09:40").time()}  # fills at the 09:45 open
    o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    for d0 in f["date"].unique():
        ii = np.flatnonzero((f["date"] == d0).to_numpy())
        i0, i2 = ii[0], ii[2]
        d = np.sign(c[i0] - o[i0])
        stop = l[i0] if d > 0 else h[i0]
        tgt = c[i0] + d * 10 * abs(c[i0] - stop)
        lo, hi = l[ii[1]:i2 + 1].min(), h[ii[1]:i2 + 1].max()
        over = (lo <= stop or hi >= tgt) if d > 0 else (hi >= stop or lo <= tgt)
        exp = 0 if (d == 0 or over) else int(d)
        assert sig["signal"].iat[i2] == exp
        if exp:
            assert sig["u_stop"].iat[i2] == pytest.approx(stop) and sig["u_target"].iat[i2] == pytest.approx(tgt)


# --------------------------------------------------------------- no look-ahead
def _check_truncation(cls, interval: str, n_mid: int):
    bars, daily, vxn, f = _data(interval)
    full = _full(cls, interval)
    n = len(f)
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    cuts = {int(on[len(on) // 4]) + 1, int(on[len(on) // 2]) + 1, int(on[-2]) + 1}  # right after signal bars
    cuts |= {n // n_mid + 3, (2 * n) // 3 + 1, n - 4}  # mid-day cuts
    cuts = sorted(c for c in cuts if 20 < c < n)
    assert len(cuts) >= 4
    for cut in cuts:
        b = bars.iloc[:cut]
        got = cls().generate(build_features(b, daily, vxn, interval_minutes(b)))
        exp = full.iloc[:cut]
        assert got.index.equals(exp.index)
        for col in exp.columns:
            g, e = got[col].to_numpy(), exp[col].to_numpy()
            if e.dtype.kind == "f":
                np.testing.assert_allclose(g, e, rtol=1e-12, equal_nan=True, err_msg=f"{col} @ cut {cut}")
            else:
                np.testing.assert_array_equal(g, e, err_msg=f"{col} @ cut {cut}")


@pytest.mark.parametrize("cls", ALL)
def test_no_look_ahead_truncation_hourly(cls):
    _check_truncation(cls, "1h", 3)


def test_no_look_ahead_truncation_orb_5m():
    _check_truncation(OpeningRangeBreakout, "5m", 2)
