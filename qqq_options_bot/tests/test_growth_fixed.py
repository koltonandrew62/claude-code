"""GrowthFixed (bot/strategies/growth_fixed.py): constructor, output columns,
engine-exact labels, and no look-ahead (signals regenerated from truncated
data)."""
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
from bot.strategies.growth_fixed import GrowthFixed  # noqa: E402

COLS = ["signal", "u_stop", "size_frac", "strike_k"]


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=1)
def _full():
    s = GrowthFixed()
    return s, s.generate(_data()[3])


def test_no_argument_constructor_and_limits():
    s = GrowthFixed()
    assert isinstance(s, Strategy)
    assert s.name == "growth_fixed"
    ov = s.risk_overrides
    assert ov["sizing_mode"] == "fraction"
    assert 0 < ov["risk_fraction"] <= 0.5 and 0 < ov["max_capital_pct"] <= 0.5
    assert s.exits.use_underlying_levels  # the impulse-open stop


def test_output_columns_are_valid():
    _, sig = _full()
    f = _data()[3]
    assert sig.index.equals(f.index)
    assert set(COLS) <= set(sig.columns)
    assert set(np.unique(sig["signal"])) <= {-1, 0, 1}
    on = sig["signal"].to_numpy() != 0
    assert on.sum() >= 20  # it trades
    frac = sig["size_frac"].to_numpy(float)
    assert np.isfinite(frac).all() and (frac >= 0).all() and (frac <= 0.5).all()
    assert (frac[on] > 0).all() and (frac[~on] == 0).all()
    k = sig["strike_k"]
    assert pd.api.types.is_integer_dtype(k)
    assert ((k >= -25) & (k <= 0)).all()
    assert (k[on] < 0).all()  # in the money
    assert np.isfinite(sig["u_stop"].to_numpy(float)[on]).all()
    # the stop is the impulse bar's open: below the close for calls, above for puts
    c, us, d = f["close"].to_numpy()[on], sig["u_stop"].to_numpy()[on], sig["signal"].to_numpy()[on]
    assert (np.sign(c - us) == d).all()


def test_labels_are_the_engine_trade():
    """At the label pricing (IV 1.0 x VXN, $0.03) the engine's ROI on each trade
    equals the strategy's own label for that candidate and strike."""
    from bot.backtest import run_backtest
    from bot.config import BotConfig

    bars, daily, vxn, f = _data()
    s, sig = _full()

    class Frozen(GrowthFixed):
        def generate(self, ff):
            return sig.loc[ff.index]

    cfg = BotConfig()
    cfg.execution.iv_multiplier, cfg.execution.slippage = 1.0, 0.03
    tr = run_backtest(bars, daily, vxn, Frozen(), cfg, "2024-01-04", "2026-12-01", features=f).trades
    T = s.table
    lab = s._labels(f, T, [T["strike_k"].to_numpy()], 60)[0]
    by_row = dict(zip(T["i"].to_numpy(), lab))
    rows = f.index.get_indexer(pd.DatetimeIndex(tr["entry_time"]) - pd.Timedelta(hours=1))
    checked = 0
    for (_, t), r in zip(tr.iterrows(), rows):
        if t.contracts < 100 and t.reason in ("flatten", "stop"):
            assert t.pnl / t.cost == pytest.approx(by_row[r], abs=1e-9)
            checked += 1
    assert checked >= 20


def test_no_look_ahead_truncation():
    """Regenerating from data cut at 6 points (mid-day cuts and cuts right after
    a signal bar included) leaves every earlier row unchanged."""
    bars, daily, vxn, f = _data()
    _, full = _full()
    n = len(f)
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    cuts = sorted({int(on[len(on) // 4]) + 1, int(on[len(on) // 2]) + 1, int(on[-3]) + 1,
                   n // 3 + 3, (2 * n) // 3 + 5, n - 9})
    assert len(cuts) == 6
    for cut in cuts:
        b = bars.iloc[:cut]
        ft = build_features(b, daily, vxn, interval_minutes(b))
        got = GrowthFixed().generate(ft)
        exp = full.iloc[:cut]
        for col in ("signal", "strike_k"):
            np.testing.assert_array_equal(got[col].to_numpy(), exp[col].to_numpy(), err_msg=f"{col} @ cut {cut}")
        for col in ("u_stop", "size_frac"):  # floats: matrix sums of different sizes round differently
            np.testing.assert_allclose(got[col].to_numpy(), exp[col].to_numpy(), rtol=1e-9, atol=1e-12,
                                       err_msg=f"{col} @ cut {cut}")
