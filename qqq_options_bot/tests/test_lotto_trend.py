"""LottoTrend (bot/strategies/lotto_trend.py): constructor and contract,
parameter checks, every signal obeys the rulebook, engine fills inside the
premium band and the 12:30-14:30 window, and no look-ahead (signals
regenerated from truncated data)."""
from __future__ import annotations

import sys
from datetime import time
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.lotto_trend import YEAR_MIN, LottoTrend  # noqa: E402


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=1)
def _full():
    return LottoTrend().generate(_data()[3])


# ------------------------------------------------------------------ basic API
def test_constructor_and_contract():
    s = LottoTrend()
    assert isinstance(s, Strategy) and s.name == "lotto_trend"
    assert s.prefer_premium == (0.03, 0.05) and s.prefer_strict and s.prefer_otm_strikes is None
    ex = s.exits
    assert ex.tp_pct is None and ex.sl_pct is None and ex.max_hold_min is None
    assert not ex.use_underlying_levels and not ex.exit_on_opposite
    assert s.risk_overrides == {}  # the owner's floor and limits are untouched
    t = s.lotto_tier()
    assert (t.name, t.min_premium, t.max_premium, t.contracts) == ("lotto", 0.03, 0.05, 5)
    t = LottoTrend({"band": (0.10, 0.20), "contracts": 3}).lotto_tier()
    assert (t.min_premium, t.max_premium, t.contracts) == (0.10, 0.20, 3)


@pytest.mark.parametrize("bad", [{"nope": 1}, {"z_min": 0}, {"sides": 2}, {"band": (0.05, 0.03)},
                                 {"contracts": 0}, {"win_start": 300, "win_end": 180}, {"min_loc": 0.3}])
def test_bad_params_are_rejected(bad):
    with pytest.raises(ValueError):
        LottoTrend(bad)


# ------------------------------------------------------------ the rulebook
def test_every_signal_follows_the_rules():
    f = _data()[3]
    sig = _full()
    assert sig.index.equals(f.index)
    s = sig["signal"].to_numpy()
    assert set(np.unique(s)) <= {-1, 0, 1}
    on = s != 0
    assert on.sum() >= 20  # it does trade
    # at most one signal a day
    per_day = pd.Series(on, index=f.index).groupby(np.asarray(f.index.date)).sum()
    assert per_day.max() <= 1
    g = f[on]
    d = s[on]
    close_min = g["min_from_open"].to_numpy() + 60
    assert ((close_min >= 180) & (close_min <= 300)).all()  # decided 12:30-14:30
    day_open = f["open"].groupby(np.asarray(f.index.date)).transform("first")[on].to_numpy()
    z = np.log(g["close"].to_numpy() / day_open) / (g["vix_prev"].to_numpy() * np.sqrt(close_min / YEAR_MIN))
    np.testing.assert_allclose(z, sig["move_z"].to_numpy()[on], rtol=1e-9)
    assert (z * d >= 1.5 - 1e-12).all()
    loc = ((g["close"] - g["sess_low"]) / (g["sess_high"] - g["sess_low"])).to_numpy()
    assert ((d > 0) & (loc >= 0.75) | (d < 0) & (loc <= 0.25)).all()
    assert ((d > 0) & (g["close"] > g["vwap"]) | (d < 0) & (g["close"] < g["vwap"])).all()
    assert (sig["relv"].to_numpy()[on] >= 1.0).all()


def test_engine_buys_the_band_in_the_window():
    bars, daily, vxn, f = _data()
    s = LottoTrend()
    c = BotConfig()
    c.tiers = (s.lotto_tier(),)
    c.risk.starting_equity = 1450.0
    c.risk.max_capital_pct = 0.50
    r = run_backtest(bars, daily, vxn, s, c, "2024-01-04", "2025-08-29", features=f)
    t = r.trades
    assert len(t) >= 1
    assert (t["entry_px"].between(0.03, 0.05)).all()
    assert (t["contracts"] <= 5).all()
    assert set(pd.DatetimeIndex(t["entry_time"]).time) <= {time(12, 30), time(13, 30), time(14, 30)}
    assert (r.equity >= 950.0 - 1e-6).all()  # the owner's floor holds


# --------------------------------------------------------------- no look-ahead
def test_no_look_ahead_truncation():
    """Regenerating from data cut at 6 points (right after signal bars and
    mid-day cuts included) leaves every earlier row unchanged."""
    bars, daily, vxn, f = _data()
    full = _full()
    n = len(f)
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    noon = np.flatnonzero(f.index.time == time(12, 30))
    cuts = sorted({int(on[len(on) // 4]) + 1, int(on[len(on) // 2]) + 1, int(on[-2]) + 1,
                   int(noon[len(noon) // 3]) + 1, int(noon[(2 * len(noon)) // 3]), n - 9})
    assert len(cuts) == 6
    for cut in cuts:
        b = bars.iloc[:cut]
        got = LottoTrend().generate(build_features(b, daily, vxn, interval_minutes(b)))
        exp = full.iloc[:cut]
        np.testing.assert_array_equal(got["signal"].to_numpy(), exp["signal"].to_numpy(), err_msg=f"signal @ cut {cut}")
        for col in ("move_z", "relv"):
            np.testing.assert_allclose(got[col].to_numpy(), exp[col].to_numpy(), rtol=1e-9, atol=1e-12,
                                       equal_nan=True, err_msg=f"{col} @ cut {cut}")
