"""CheapExpectedMove (bot/strategies/cheap_expected_move.py): constructor and
engine overrides, output columns, cheap contracts, engine-exact labels, and
no look-ahead (signals regenerated from truncated data)."""
from __future__ import annotations

import math
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.config import OVERRIDE_LIMITS, OVERRIDABLE, BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.cheap_expected_move import CheapExpectedMove  # noqa: E402

START, END = "2024-01-04", "2026-12-01"


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=1)
def _full():
    s = CheapExpectedMove()
    return s, s.generate(_data()[3])


class _Frozen(CheapExpectedMove):
    def __init__(self, sig):
        super().__init__()
        self._sig = sig

    def generate(self, ff):
        return self._sig.loc[ff.index]


# ------------------------------------------------------------------ API
def test_no_argument_constructor_and_overrides():
    s = CheapExpectedMove()
    assert isinstance(s, Strategy)
    assert s.name == "cheap_expected_move"
    ov = s.risk_overrides
    assert set(ov) <= OVERRIDABLE
    assert ov["sizing_mode"] == "fraction"
    for k, v in ov.items():
        if k in OVERRIDE_LIMITS:
            lo, hi = OVERRIDE_LIMITS[k]
            assert lo <= v <= hi, k
    # the owner's floor and bet ramp are not touched
    assert not {"equity_floor", "floor_peak_fraction", "bet_ramp_min", "bet_ramp_max"} & set(ov)
    assert ov["fraction_max_premium"] == pytest.approx(2.20)  # cheap contracts only
    assert s.prefer_otm_strikes == (0, 3) and s.prefer_strict  # at the money .. 3 out
    ex = s.exits
    assert ex.max_hold_min == 60 and ex.tp_pct is None and ex.sl_pct is None
    assert not ex.use_underlying_levels and not ex.exit_on_opposite


def test_bad_modes_rejected():
    with pytest.raises(ValueError):
        CheapExpectedMove({"modes": ("trend", "breakout")})


def test_engine_settings_come_from_config():
    from datetime import time

    cfg = BotConfig()
    cfg.execution.commission_per_contract, cfg.execution.fees_per_contract = 1.00, 0.05
    cfg.execution.strike_increment = 0.5
    cfg.risk.flatten_time = time(15, 30)
    cfg.risk.first_entry_time, cfg.risk.last_entry_time = time(10, 0), time(15, 0)
    s = CheapExpectedMove(config=cfg)
    assert s.fee == pytest.approx(1.05)
    assert s.inc == 0.5
    assert s.flat_min == 15 * 60 + 30
    assert (s.entry_min, s.entry_max) == (600, 900)


def test_output_columns_are_valid():
    s, sig = _full()
    f = _data()[3]
    assert sig.index.equals(f.index)
    assert {"signal", "size_frac", "strike_k"} <= set(sig.columns)
    assert set(np.unique(sig["signal"])) <= {-1, 0, 1}
    on = sig["signal"].to_numpy() != 0
    assert on.sum() >= 20
    frac = sig["size_frac"].to_numpy(float)
    assert np.isfinite(frac).all() and (frac >= 0).all() and (frac <= 0.5).all()
    assert (frac[on] > 0).all() and (frac[~on] == 0).all()
    assert sig["strike_k"].isna().all()  # the engine picks the strike (rule 8)
    # signals only on the rule-2 signal bars (09:30 .. 13:30 starts)
    assert set(f["min_from_open"].to_numpy()[on]) <= {0, 60, 120, 180, 240}
    # several signals on some days (quick exits recycle the cash)
    per_day = pd.Series(1, index=f.index[on].date).groupby(level=0).sum()
    assert (per_day >= 2).any()


def test_wrong_interval_gives_no_signals():
    bars = load_intraday("QQQ", "5m")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    f5 = build_features(bars, daily, vxn, interval_minutes(bars))
    sig = CheapExpectedMove().generate(f5)
    assert (sig["signal"] == 0).all()


def test_score_is_the_gamma_share():
    """Rule 4: v = 0.5 (h / T) (e^(2x) - 1); 0 when the forecast equals the
    implied move, larger late in the day for the same forecast."""
    s = CheapExpectedMove()
    C = pd.DataFrame({"x": [0.0, 0.2, 0.2, -0.5], "mfo": [0, 0, 240, 120]})
    v = s._score(C)
    assert v[0] == pytest.approx(0.0)
    assert v[1] == pytest.approx(0.5 * (60 / 330) * (math.exp(0.4) - 1))
    assert v[2] == pytest.approx(0.5 * (60 / 90) * (math.exp(0.4) - 1))
    assert v[2] > v[1] > 0 > v[3]


# ------------------------------------------------- cheap contracts in the engine
def test_engine_buys_cheap_contracts():
    """Under the owner's rules (scenario #10 pricing) every fill is inside the
    premium band and between at the money and 3 strikes out of the money."""
    from bot.backtest import run_backtest
    from scripts.target_gauntlet import scenario

    bars, daily, vxn, f = _data()
    _, sig = _full()
    cfg = BotConfig()
    sc = scenario(10)
    cfg.execution.iv_multiplier, cfg.execution.slippage = sc["iv_multiplier"], sc["slippage"]
    tr = run_backtest(bars, daily, vxn, _Frozen(sig), cfg, START, END, features=f).trades
    assert len(tr) >= 10
    assert (tr["entry_px"] <= 2.20 + 1e-9).all() and (tr["entry_px"] >= 0.05 - 1e-9).all()
    S, K, d = tr["S_entry"].to_numpy(), tr["strike"].to_numpy(), tr["direction"].to_numpy()
    otm = np.ceil(np.where(d > 0, K - S, S - K) - 1e-9)  # pick_contract's count, $1 strikes
    assert ((otm >= 0) & (otm <= 3)).all()
    assert set(tr["reason"]) <= {"time", "flatten"}


def test_labels_are_the_engine_trade():
    """At the label pricing (IV 1.0 x VXN, $0.03) and with the account limits
    switched off (so every signal is bought at the $1,500 strike), the
    engine's ROI on each trade equals the strategy's own label."""
    from bot.backtest import run_backtest

    bars, daily, vxn, f = _data()
    s, sig = _full()
    cfg = BotConfig()
    cfg.execution.iv_multiplier, cfg.execution.slippage = 1.0, 0.03
    r = cfg.risk
    r.equity_floor, r.bet_ramp_min, r.account_type = None, None, "none"
    r.daily_max_loss_pct = r.daily_loss_room_share = None
    r.loss_streak_halve = r.loss_streak_stop = None
    tr = run_backtest(bars, daily, vxn, _Frozen(sig), cfg, START, END, features=f).trades
    T = s.table[s.table["traded"]]
    by_row = {int(i): (roi, k) for i, roi, k in zip(T["i"], T["roi"], T["k_label"])}
    rows = f.index.get_indexer(pd.DatetimeIndex(tr["entry_time"]) - pd.Timedelta(hours=1))
    checked = 0
    for (_, t), i in zip(tr.iterrows(), rows):
        roi, k = by_row[int(i)]
        if t.contracts >= 100 or not np.isfinite(roi):
            continue
        base = math.floor(t.S_entry) if t.direction > 0 else math.ceil(t.S_entry)
        assert t.strike == (base + k if t.direction > 0 else base - k)
        assert t.pnl / t.cost == pytest.approx(roi, abs=1e-9)
        checked += 1
    assert checked >= 10


# ------------------------------------------------------------ look-ahead
def test_no_look_ahead_truncation():
    """Regenerating from data cut at 6 points (mid-day cuts and cuts right
    after a signal bar included) leaves every earlier row unchanged."""
    bars, daily, vxn, f = _data()
    _, full = _full()
    n = len(f)
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    cuts = sorted({int(on[len(on) // 4]) + 1, int(on[len(on) // 2]) + 1, int(on[-2]) + 1,
                   n // 3 + 3, (2 * n) // 3 + 5, n - 9})
    assert len(cuts) == 6
    for cut in cuts:
        b = bars.iloc[:cut]
        ft = build_features(b, daily, vxn, interval_minutes(b))
        got = CheapExpectedMove().generate(ft)
        exp = full.iloc[:cut]
        np.testing.assert_array_equal(got["signal"].to_numpy(), exp["signal"].to_numpy(), err_msg=f"signal @ cut {cut}")
        np.testing.assert_allclose(got["size_frac"].to_numpy(), exp["size_frac"].to_numpy(), rtol=0, atol=0,
                                   err_msg=f"size_frac @ cut {cut}")


def test_forecast_ignores_the_future():
    """Changing prices after a bar (same session and later sessions) leaves the
    bar's forecast and score unchanged."""
    bars, daily, vxn, f = _data()
    s = CheapExpectedMove()
    C = s._candidates(f)
    cut = int(C["i"].iloc[len(C) // 2])  # a signal bar
    b2 = bars.copy()
    b2.iloc[cut + 1:, b2.columns.get_indexer(["open", "high", "low", "close"])] *= 1.07
    b2.iloc[cut + 1:, b2.columns.get_indexer(["high"])] *= 1.01
    f2 = build_features(b2, daily, vxn, interval_minutes(b2))
    C2 = CheapExpectedMove()._candidates(f2)
    a = C[C["i"] <= cut].reset_index(drop=True)
    z = C2[C2["i"] <= cut].reset_index(drop=True)
    pd.testing.assert_frame_equal(a[["i", "mode", "dir"]], z[["i", "mode", "dir"]])
    np.testing.assert_allclose(a["x"].to_numpy(), z["x"].to_numpy(), rtol=1e-12)
    np.testing.assert_allclose(a["v"].to_numpy(), z["v"].to_numpy(), rtol=1e-12)
