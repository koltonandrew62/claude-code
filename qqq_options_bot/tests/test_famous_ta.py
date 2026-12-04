"""Famous TA setups (bot/strategies/famous_ta.py): constructors, valid output
columns and values, rule spot checks, and no look-ahead for every class
(signals regenerated from bars cut at several points, features rebuilt with
bot.indicators.build_features on the cut bars; every earlier row must match).
"""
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
from bot.strategies.famous_ta import (  # noqa: E402
    ALL, EmaCrossVwap, Macd200, Macd200Rush, Supertrend, TTMSqueeze, VwapReclaim, _linreg_end)


@lru_cache(maxsize=1)
def _raw():
    return load_intraday("QQQ", "1h"), load_daily("QQQ"), load_vol_index("VXN")


@lru_cache(maxsize=None)
def _feat(n: int | None = None) -> pd.DataFrame:
    bars, daily, vxn = _raw()
    b = bars if n is None else bars.iloc[:n]
    return build_features(b, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=None)
def _full(cls):
    return cls().generate(_feat())


IDS = [c.__name__ for c in ALL]


# ------------------------------------------------------------------ basic API
@pytest.mark.parametrize("cls", ALL, ids=IDS)
def test_constructor_and_exits(cls):
    s = cls()
    assert isinstance(s, Strategy)
    assert s.name.startswith("famous_")
    ex = s.exits
    # no %-of-premium exits, time stop or trailing: none of the setups has one
    assert ex.tp_pct is None and ex.sl_pct is None and ex.max_hold_min is None
    assert ex.trail_activate_pct is None and ex.ratchet_step_usd is None
    assert ex.use_underlying_levels == (cls is Macd200Rush)
    assert not s.risk_overrides and s.prefer_premium is None and s.prefer_otm_strikes is None


def test_names_are_unique():
    assert len({c().name for c in ALL}) == len(ALL)


@pytest.mark.parametrize("cls", ALL, ids=IDS)
def test_output_columns_are_valid(cls):
    f, sig = _feat(), _full(cls)
    assert sig.index.equals(f.index)
    assert {"signal", "exit_call", "exit_put"} <= set(sig.columns)
    # the scorecard's uniform contract rule applies: no strike or size choice
    assert not {"strike_k", "size_frac"} & set(sig.columns)
    assert pd.api.types.is_integer_dtype(sig["signal"])
    assert set(np.unique(sig["signal"])) == {-1, 0, 1}
    assert sig["exit_call"].dtype == bool and sig["exit_put"].dtype == bool
    on = sig["signal"].to_numpy() != 0
    assert on.sum() >= 40  # every setup trades over three years
    if cls is Macd200Rush:
        c = f["close"].to_numpy()
        st, tg, s = sig["u_stop"].to_numpy(), sig["u_target"].to_numpy(), sig["signal"].to_numpy()
        assert np.isnan(st[~on]).all() and np.isnan(tg[~on]).all()
        up, dn = s == 1, s == -1
        assert (st[up] < c[up]).all() and (tg[up] > c[up]).all()
        assert (st[dn] > c[dn]).all() and (tg[dn] < c[dn]).all()
        np.testing.assert_allclose(np.abs(tg[on] - c[on]), 1.5 * np.abs(c[on] - st[on]), rtol=1e-9)


# ------------------------------------------------------------- rule checks
def test_linreg_matches_least_squares():
    y = _feat()["close"].iloc[:300]
    ref = y.rolling(20).apply(lambda w: np.polyval(np.polyfit(np.arange(20), w, 1), 19), raw=True)
    np.testing.assert_allclose(_linreg_end(y, 20).to_numpy(), ref.to_numpy(), atol=1e-8)


def test_ttm_fires_only_out_of_a_squeeze_with_histogram_sign():
    s, f = TTMSqueeze(), _feat()
    ind, sig = s.indicators(f), _full(TTMSqueeze)
    on = ind["squeeze_on"].to_numpy()
    k = np.flatnonzero(sig["signal"].to_numpy())
    assert (on[k - 1] & ~on[k]).all()
    assert (np.sign(ind["hist"].to_numpy()[k]) == sig["signal"].to_numpy()[k]).all()


def test_supertrend_flips_alternate():
    s = _full(Supertrend)["signal"].to_numpy()
    seq = s[s != 0]
    assert (seq[1:] != seq[:-1]).all()  # up flip, down flip, up flip ...


def test_ema_vwap_filter_and_exits():
    f, sig = _feat(), _full(EmaCrossVwap)
    s = sig["signal"].to_numpy()
    c, vw = f["close"].to_numpy(), f["vwap"].to_numpy()
    assert (c[s == 1] > vw[s == 1]).all() and (c[s == -1] < vw[s == -1]).all()
    assert not (sig["exit_call"] & sig["exit_put"]).any()


def test_macd_filters():
    f, sig = _feat(), _full(Macd200)
    line, sg, trend = Macd200().macd(f)
    s = sig["signal"].to_numpy()
    up, dn = s == 1, s == -1
    assert (line.to_numpy()[up] < 0).all() and (f["close"].to_numpy()[up] > trend.to_numpy()[up]).all()
    assert (line.to_numpy()[dn] > 0).all() and (f["close"].to_numpy()[dn] < trend.to_numpy()[dn]).all()
    assert not s[:400].any()  # EMA200 warm-up
    assert (_full(Macd200Rush)["signal"].to_numpy() != 0).sum() <= (s != 0).sum()


def test_vwap_reclaim_needs_a_prior_bar_in_the_session():
    f, sig = _feat(), _full(VwapReclaim)
    s = sig["signal"].to_numpy()
    assert not s[f["bar_in_day"].to_numpy() == 0].any()


# ------------------------------------------------------------ no look-ahead
def _cuts(cls) -> list[int]:
    n = len(_feat())
    cuts = [int(n * 0.3), int(n * 0.55), int(n * 0.8)]
    on = np.flatnonzero(_full(cls)["signal"].to_numpy())
    # right after a signal bar: the signal bar is the last row of the cut
    # (8 of them spread over the data, where a peek at the next bar shows)
    for q in range(1, 9):
        cuts.append(int(on[(q * len(on)) // 9]) + 1)
    return sorted(set(cuts))


@pytest.mark.parametrize("cls", ALL, ids=IDS)
def test_no_lookahead_truncation(cls):
    full = _full(cls)
    cuts = _cuts(cls)
    assert len(cuts) >= 4
    for n in cuts:
        part = cls().generate(_feat(n))
        pd.testing.assert_frame_equal(part, full.iloc[:n], check_exact=True, obj=f"{cls.__name__} cut at {n}")
    # the signal bars at the end of the cuts are reproduced
    assert any(full["signal"].iloc[n - 1] != 0 for n in cuts)
