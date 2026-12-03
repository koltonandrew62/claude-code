"""CheapMomentum (bot/strategies/cheap_momentum.py): constructor and limits,
output columns, engine-exact labels, affordability of every signal, and no
look-ahead (signals regenerated from truncated data)."""
from __future__ import annotations

import math
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.config import OVERRIDABLE, OVERRIDE_LIMITS, BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.cheap_momentum import CheapMomentum  # noqa: E402

COLS = ["signal", "u_stop", "size_frac", "strike_k"]


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=1)
def _full():
    s = CheapMomentum()
    return s, s.generate(_data()[3])


# ------------------------------------------------------------------ basic API
def test_no_argument_constructor_and_limits():
    s = CheapMomentum()
    assert isinstance(s, Strategy)
    assert s.name == "cheap_momentum"
    ov = s.risk_overrides
    assert ov["sizing_mode"] == "fraction"
    for k, v in ov.items():
        assert k in OVERRIDABLE
        if k in OVERRIDE_LIMITS:
            lo, hi = OVERRIDE_LIMITS[k]
            assert lo <= v <= hi
    # the owner's floor, ramp, daily stop and streak brake are not overridden
    assert not {"daily_max_loss_pct", "max_trades_per_day", "max_open_positions"} & set(ov)
    ex = s.exits
    assert ex.tp_pct is None and ex.sl_pct is None
    assert ex.max_hold_min == 60  # quick exit: one hourly bar
    assert ex.use_underlying_levels and ex.exit_on_opposite


def test_bad_params_are_rejected():
    with pytest.raises(ValueError):
        CheapMomentum({"hold_min": 120})
    with pytest.raises(ValueError):
        CheapMomentum({"k_lo": -1})
    with pytest.raises(ValueError):
        CheapMomentum({"modes": ("sideways",)})


def test_output_columns_are_valid():
    _, sig = _full()
    f = _data()[3]
    assert sig.index.equals(f.index)
    assert set(COLS) <= set(sig.columns)
    assert set(np.unique(sig["signal"])) <= {-1, 0, 1}
    on = sig["signal"].to_numpy() != 0
    assert on.sum() >= 30  # it trades
    frac = sig["size_frac"].to_numpy(float)
    assert np.isfinite(frac).all() and (frac >= 0).all() and (frac <= 0.5).all()
    assert (frac[on] > 0).all() and (frac[~on] == 0).all()
    k = sig["strike_k"]
    assert pd.api.types.is_integer_dtype(k)
    assert ((k[on] >= 0) & (k[on] <= 3)).all()  # at the money .. 3 strikes out of the money
    assert np.isfinite(sig["u_stop"].to_numpy(float)[on]).all()
    # signals only at the close of the 09:30 .. 13:30 bars
    mfo = f["min_from_open"].to_numpy()[on]
    assert set(np.unique(mfo)) <= {0, 60, 120, 180, 240}


def test_stops_match_the_setup():
    """cont: stop at the impulse bar's open (below the close for a call);
    fade: stop past the impulse bar's extreme (its high for a put)."""
    f = _data()[3]
    s, sig = _full()
    T = s.table[s.table["traded"]]
    o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    for _, t in T.iterrows():
        i, d = int(t["i"]), int(t["dir"])
        assert sig["u_stop"].iat[i] == pytest.approx(t["ref"])
        if t["mode"] == "cont":
            assert t["ref"] == pytest.approx(o[i])
            assert np.sign(c[i] - o[i]) == d
        else:
            assert t["ref"] == pytest.approx(h[i] if d < 0 else l[i])
            assert np.sign(c[i] - o[i]) == -d


def test_some_days_have_more_than_one_signal():
    _, sig = _full()
    on = sig[sig["signal"] != 0]
    per_day = on.groupby(on.index.date).size()
    assert (per_day >= 2).any()


# --------------------------------------------------------------- engine labels
def test_labels_are_the_engine_trade():
    """At the label pricing (IV 1.0 x VXN, $0.03 slippage) the engine's ROI on
    each trade equals the strategy's own label for that candidate and strike."""
    from bot.backtest import run_backtest

    bars, daily, vxn, f = _data()
    s, sig = _full()

    class Frozen(CheapMomentum):
        def generate(self, ff):
            return sig.loc[ff.index]

    cfg = BotConfig()
    cfg.execution.iv_multiplier, cfg.execution.slippage = 1.0, 0.03
    tr = run_backtest(bars, daily, vxn, Frozen(), cfg, "2024-01-04", "2026-12-01", features=f).trades
    T = s.table[s.table["traded"]]
    lab = {int(r.i): r[f"roi_k{int(r.strike_k)}"] for _, r in T.iterrows()}
    rows = f.index.get_indexer(pd.DatetimeIndex(tr["entry_time"]) - pd.Timedelta(hours=1))
    checked = 0
    for (_, t), r in zip(tr.iterrows(), rows):
        if t.contracts < 100 and t.reason in ("time", "stop", "flatten", "opposite"):
            assert t.pnl / t.cost == pytest.approx(lab[r], abs=1e-9)
            checked += 1
    assert checked >= 20


# ------------------------------------------------------------- small account
def test_every_signal_is_cheap_and_affordable():
    """Each emitted signal bets the owner's ramp at the paper equity, one
    contract of its strike fits that bet, and premium + 2 fees fit above
    max($950, 75% x paper peak)."""
    from bot.backtest import OptionPricer
    from bot.config import ExecutionConfig

    f = _data()[3]
    s, sig = _full()
    T = s.table[s.table["traded"]]
    assert len(T) >= 30
    rc = s.config.risk
    assert rc.floor_peak_fraction == 0.75 and rc.bet_ramp_min == 0.15
    pr = OptionPricer(ExecutionConfig(iv_multiplier=1.0, slippage=0.03))
    close, iv = f["close"].to_numpy(float), f["vix_prev"].to_numpy(float)
    mod = (f.index.hour * 60 + f.index.minute).to_numpy()
    for _, t in T.iterrows():
        i, call = int(t["i"]), t["dir"] > 0
        K = CheapMomentum._strike(close[i], int(t["strike_k"]), call, s.inc)
        ask = pr.ask(close[i], K, float(16 * 60 - mod[i] - 60), iv[i], call)
        assert s.band[0] <= ask <= s.band[1]
        assert t["bet"] == pytest.approx(rc.bet_ramp(t["paper_equity"]))
        assert ask * 100 + s.fee <= t["bet"] * t["paper_equity"] + 1e-9
        assert ask * 100 + 2 * s.fee <= t["paper_equity"] - max(950.0, 0.75 * t["paper_peak"]) + 1e-9
        # nearest affordable strike: the next strike toward the money did not fit
        if t["strike_k"] > 0:
            K2 = CheapMomentum._strike(close[i], int(t["strike_k"]) - 1, call, s.inc)
            a2 = pr.ask(close[i], K2, float(16 * 60 - mod[i] - 60), iv[i], call)
            assert (a2 * 100 + s.fee > t["bet"] * t["paper_equity"] + 1e-9
                    or a2 * 100 + 2 * s.fee > t["paper_equity"] - max(950.0, 0.75 * t["paper_peak"]) + 1e-9)
        # the gate: its cell's predicted ROI was positive
        assert t[f"mu_k{int(t['strike_k'])}"] > 0
    # at $1,500 the bet is 15% = $225: one contract up to about $2.20
    first = T.iloc[0]
    assert first["paper_equity"] == pytest.approx(1500.0)
    assert (T["strike_k"].between(0, 3)).all()


def test_account_below_the_floor_emits_nothing():
    cfg = BotConfig()
    cfg.risk.starting_equity = 900.0  # below the $950 floor: no room for any trade
    s = CheapMomentum(config=cfg)
    sig = s.generate(_data()[3])
    assert (sig["signal"] == 0).all() and (sig["size_frac"] == 0).all()


def test_account_start_restarts_the_paper_account():
    f = _data()[3]
    s = CheapMomentum({"account_start": "2025-07-01"})
    sig = s.generate(f)
    T = s.table
    after = T[T["date"] >= pd.Timestamp("2025-07-01")]
    assert after["paper_equity"].iloc[0] == pytest.approx(1500.0)
    assert after["paper_peak"].iloc[0] == pytest.approx(1500.0)
    _, full = _full()
    pre = np.asarray(f.index < pd.Timestamp("2025-07-01", tz=f.index.tz))
    np.testing.assert_array_equal(sig["signal"].to_numpy()[pre], full["signal"].to_numpy()[pre])


def test_refuses_non_hourly_bars():
    f = _data()[3].iloc[:400].copy()
    f.index = f.index[0] + pd.to_timedelta(np.arange(len(f)) * 5, unit="min")
    sig = CheapMomentum().generate(f)
    assert (sig["signal"] == 0).all()


def test_engine_settings_come_from_config():
    from datetime import time

    cfg = BotConfig()
    cfg.execution.commission_per_contract, cfg.execution.fees_per_contract = 1.00, 0.05
    cfg.execution.strike_increment = 0.5
    cfg.risk.flatten_time = time(15, 30)
    cfg.risk.first_entry_time, cfg.risk.last_entry_time = time(10, 0), time(15, 0)
    s = CheapMomentum(config=cfg)
    assert s.fee == pytest.approx(1.05)
    assert s.inc == 0.5
    assert s.flat_min == 15 * 60 + 30
    assert (s.entry_min, s.entry_max) == (600, 900)
    assert s.band == (s.risk_overrides["fraction_min_premium"], s.risk_overrides["fraction_max_premium"])
    assert CheapMomentum._strike(100.3, 2, True, 0.5) == pytest.approx(101.0)
    assert CheapMomentum._strike(100.3, 2, False, 0.5) == pytest.approx(99.5)


# --------------------------------------------------------------- no look-ahead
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
        got = CheapMomentum().generate(ft)
        exp = full.iloc[:cut]
        for col in ("signal", "strike_k"):
            np.testing.assert_array_equal(got[col].to_numpy(), exp[col].to_numpy(), err_msg=f"{col} @ cut {cut}")
        for col in ("u_stop", "size_frac"):  # floats: matrix sums of different sizes round differently
            np.testing.assert_allclose(got[col].to_numpy(), exp[col].to_numpy(), rtol=1e-9, atol=1e-12,
                                       err_msg=f"{col} @ cut {cut}")


def test_edge_uses_only_earlier_days():
    """Scrambling every label from one day on leaves the predicted edge of all
    candidates before that day unchanged."""
    f = _data()[3]
    s, _ = _full()
    C = s.table[["i", "date", "grp", "mode", "setup", "dir", "z", "relv", "ref"]].copy()
    roi = s.table[[f"roi_k{k}" for k in s.ks]].to_numpy(float)
    mu = s._edge(C, roi)
    cut = C["date"].iloc[len(C) // 2]
    later = (C["date"] >= cut).to_numpy()
    rng = np.random.default_rng(0)
    roi2 = roi.copy()
    roi2[later] = rng.normal(0.0, 2.0, size=roi2[later].shape)
    mu2 = s._edge(C, roi2)
    np.testing.assert_allclose(mu2[~later], mu[~later], rtol=1e-9, atol=1e-12)
    assert not np.allclose(np.nan_to_num(mu2[later]), np.nan_to_num(mu[later]))
