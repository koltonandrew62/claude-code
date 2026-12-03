"""CheapLevels (bot/strategies/cheap_levels.py): constructor and limits, output
columns, engine-exact labels, cheap contracts under the owner's rules, the
walk-forward gate, and no look-ahead (signals regenerated from truncated
data)."""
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
from bot.strategies.cheap_levels import CheapLevels  # noqa: E402

COLS = ["signal", "u_stop", "size_frac", "strike_k", "u_target"]


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=1)
def _full():
    s = CheapLevels()
    return s, s.generate(_data()[3])


# ------------------------------------------------------------------ API
def test_no_argument_constructor_and_limits():
    s = CheapLevels()
    assert isinstance(s, Strategy)
    assert s.name == "cheap_levels"
    ov = s.risk_overrides
    assert set(ov) <= OVERRIDABLE
    for k, v in ov.items():
        if k in OVERRIDE_LIMITS:
            lo, hi = OVERRIDE_LIMITS[k]
            assert lo <= v <= hi, k
    assert ov["sizing_mode"] == "fraction"
    assert ov["risk_fraction"] == ov["max_capital_pct"] == s.params["bet"] == 0.10
    # rule 7: max premium = what 10% of $1,500 buys (one contract + fee)
    assert ov["fraction_max_premium"] == pytest.approx(1.49)
    assert 1.49 * 100 + s.fee <= 0.10 * 1500 < 1.50 * 100 + s.fee
    assert s.prefer_otm_strikes == (0, 2) and s.prefer_strict
    ex = s.exits
    assert ex.max_hold_min == 60 and ex.use_underlying_levels
    assert ex.tp_pct is None and ex.sl_pct is None and not ex.exit_on_opposite
    with pytest.raises(ValueError):
        CheapLevels({"stop_mode": "nope"})


def test_engine_settings_come_from_config():
    from datetime import time

    cfg = BotConfig()
    cfg.execution.commission_per_contract, cfg.execution.fees_per_contract = 1.00, 0.05
    cfg.execution.strike_increment = 0.5
    cfg.risk.flatten_time = time(15, 30)
    cfg.risk.first_entry_time, cfg.risk.last_entry_time = time(10, 0), time(15, 0)
    cfg.risk.starting_equity = 3000.0
    s = CheapLevels(config=cfg)
    assert s.fee == pytest.approx(1.05)
    assert s.inc == 0.5
    assert s.flat_min == 15 * 60 + 30
    assert (s.entry_min, s.entry_max) == (600, 900)
    assert s.band[1] == pytest.approx(math.floor(0.10 * 3000 - 1.05) / 100)
    assert s.band == (s.risk_overrides["fraction_min_premium"], s.risk_overrides["fraction_max_premium"])
    assert CheapLevels._strike(100.3, 2, True, 0.5) == pytest.approx(101.0)
    assert CheapLevels._strike(100.3, 2, False, 0.5) == pytest.approx(99.5)


def test_output_columns_are_valid():
    s, sig = _full()
    f = _data()[3]
    assert sig.index.equals(f.index)
    assert set(COLS) <= set(sig.columns)
    assert set(np.unique(sig["signal"])) <= {-1, 0, 1}
    on = sig["signal"].to_numpy() != 0
    dev = np.asarray(f.index <= pd.Timestamp("2025-08-29 23:59", tz=f.index.tz))
    assert (on & dev).sum() >= 30  # design period: on pace for the owner's 50-trade target
    frac = sig["size_frac"].to_numpy(float)
    assert (frac[on] == 0.10).all() and (frac[~on] == 0).all()
    assert sig["strike_k"].isna().all()  # the engine picks the cheap strike (rule 7)
    us = sig["u_stop"].to_numpy(float)
    assert np.isfinite(us[on]).all() and np.isnan(us[~on]).all()
    # the stop is on the losing side of the signal bar's close
    c, d = f["close"].to_numpy()[on], sig["signal"].to_numpy()[on]
    assert (np.sign(c - us[on]) == d).all()
    # signals only from 09:30-13:30 bars (fills 10:30-14:30)
    assert set(np.unique(f["min_from_open"].to_numpy()[on])) <= {0, 60, 120, 180, 240}
    # several trades on some days
    per_day = pd.Series(1, index=f.index[on].date).groupby(level=0).sum()
    assert (per_day >= 2).any()


def test_refuses_non_hourly_bars():
    f = _data()[3].iloc[:400].copy()
    f.index = f.index[0] + pd.to_timedelta(np.arange(len(f)) * 5, unit="min")
    assert (CheapLevels().generate(f)["signal"] == 0).all()


# ------------------------------------------------------- no look-ahead
def test_no_look_ahead_truncation():
    """Regenerating from data cut at 7 points (right after signal bars, mid-day
    and in the later period) leaves every earlier row unchanged."""
    bars, daily, vxn, f = _data()
    _, full = _full()
    n = len(f)
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    cuts = sorted({int(on[len(on) // 4]) + 1, int(on[len(on) // 2]) + 1, int(on[-3]) + 1, int(on[-1]) + 1,
                   n // 3 + 3, (2 * n) // 3 + 5, n - 9})
    assert len(cuts) == 7
    for cut in cuts:
        b = bars.iloc[:cut]
        ft = build_features(b, daily, vxn, interval_minutes(b))
        got = CheapLevels().generate(ft)
        exp = full.iloc[:cut]
        np.testing.assert_array_equal(got["signal"].to_numpy(), exp["signal"].to_numpy(), err_msg=f"signal @ {cut}")
        for col in ("u_stop", "size_frac"):
            np.testing.assert_allclose(got[col].to_numpy(), exp[col].to_numpy(), rtol=1e-12, atol=1e-12,
                                       err_msg=f"{col} @ cut {cut}")


def test_gate_uses_only_earlier_days():
    """Changing every label from day D on leaves the gate's predictions for
    days up to D unchanged, and the first days (fewer than min_pool labels)
    are never traded."""
    s, _ = _full()
    C = s.table
    roi = C["roi"].to_numpy(float)
    days = np.sort(C["date"].unique())
    D = days[len(days) // 2]
    mu0, mv0, _ = s._predict(C, roi)
    roi2 = np.where(C["date"].to_numpy() >= D, -roi * 3 + 1, roi)
    mu1, mv1, _ = s._predict(C, roi2)
    upto = C["date"].to_numpy() <= D
    np.testing.assert_allclose(mu0[upto], mu1[upto], rtol=1e-12, atol=1e-12)
    np.testing.assert_allclose(mv0[upto], mv1[upto], rtol=1e-12, atol=1e-12)
    later = C["date"].to_numpy() > D
    assert np.nanmax(np.abs(mu0[later] - mu1[later])) > 1e-6
    # cold start: nothing trades before min_pool labels exist on earlier days
    lab = C[np.isfinite(roi)].groupby("date").size().cumsum().shift(1, fill_value=0)
    cold = lab[lab < s.params["min_pool"]].index
    assert not C[C["date"].isin(cold)]["traded"].any()


def test_losing_setups_are_switched_off():
    """The gate passes a candidate only if mean - gate_z x s.d. > 0, and a
    family whose earlier labels lose on average is mostly shut."""
    s, _ = _full()
    C = s.table
    T = C[C["traded"]]
    assert (T["mu"] - s.params["gate_z"] * np.sqrt(T["mv"]) > 0).all()
    assert T["can_enter"].all()
    # one signal per bar
    assert not T["i"].duplicated().any()
    fams = [x[0] for x in s.params["families"]]
    dev = C[C["date"] <= pd.Timestamp("2025-08-29")]
    rate = dev.groupby("fam").agg(m=("roi", "mean"), tr=("traded", "mean"))
    for fi, row in rate.iterrows():
        if row["m"] < -0.1:
            assert row["tr"] < 0.05, fams[fi]


# --------------------------------------------- labels = the engine trade
def test_labels_are_the_engine_trade():
    """At the label pricing (IV 1.0 x VXN, $0.03) every engine trade that bought
    the label's strike has ROI = the strategy's label for that candidate."""
    from bot.backtest import run_backtest

    bars, daily, vxn, f = _data()
    s, sig = _full()

    class Frozen(CheapLevels):
        def generate(self, ff):
            return sig.loc[ff.index]

    cfg = BotConfig()
    cfg.execution.iv_multiplier, cfg.execution.slippage = 1.0, 0.03
    tr = run_backtest(bars, daily, vxn, Frozen(), cfg, "2024-01-04", "2025-08-29", features=f).trades
    T = s.table[s.table["traded"]].set_index("i")
    rows = f.index.get_indexer(pd.DatetimeIndex(tr["entry_time"]) - pd.Timedelta(hours=1))
    o = f["open"].to_numpy(float)
    checked = 0
    for (_, t), r in zip(tr.iterrows(), rows):
        c = T.loc[r]
        assert c["dir"] == t.direction
        if c["k_label"] < 0:
            continue
        K = CheapLevels._strike(o[r + 1], int(c["k_label"]), t.direction > 0, 1.0)
        if t.strike == K and t.contracts < 100 and t.reason in ("time", "stop", "flatten"):
            assert t.pnl / t.cost == pytest.approx(c["roi"], abs=1e-9)
            checked += 1
    assert checked >= 20


def test_label_strike_is_nearest_in_band():
    """Rule 7: the label's strike is the nearest one to the money among k = 0..2
    whose ask is inside the premium band (what the engine buys at $1,500)."""
    from bot.backtest import OptionPricer
    from bot.config import ExecutionConfig

    s, _ = _full()
    f = _data()[3]
    A = s._arrays(f, 60)
    pr = OptionPricer(ExecutionConfig(iv_multiplier=1.0, slippage=0.03))
    C = s.table[s.table["entry_ok"]].head(300)
    for _, c in C.iterrows():
        e, call = int(c["i"]) + 1, c["dir"] > 0
        S, m = A["o"][e], float(A["cmin"][e] - A["mod"][e])
        inband = []
        for k in range(3):
            K = CheapLevels._strike(S, k, call, 1.0)
            a = pr.ask(S, K, m, A["iv"][e], call)
            if s.band[0] <= a <= s.band[1]:
                inband.append((abs(K - S), k))
        assert c["k_label"] == (min(inband)[1] if inband else -1)


# ---------------------------------------- the owner's rules in the engine
def test_engine_buys_cheap_contracts_under_owner_rules():
    """Scenario #10 (eval_cheap), design period: $1,500 cash account, 25%
    drawdown floor, bet ramp. Every trade pays at most the band's premium for
    a strike 0-2 out of the money; 30+ trades, some days with two."""
    from bot.backtest import run_backtest
    from scripts.eval_cheap import _cfg

    bars, daily, vxn, f = _data()
    s, sig = _full()

    class Frozen(CheapLevels):
        def generate(self, ff):
            return sig.loc[ff.index]

    cfg = _cfg(10)
    assert cfg.risk.floor_peak_fraction == 0.75 and cfg.risk.bet_ramp_min == 0.15
    r = run_backtest(bars, daily, vxn, Frozen(), cfg, "2024-01-04", "2025-08-29", features=f)
    tr = r.trades
    assert len(tr) >= 30
    assert (tr["entry_px"] <= s.band[1] + 1e-9).all() and (tr["entry_px"] >= s.band[0] - 1e-9).all()
    S = tr["S_entry"].to_numpy()
    d = tr["direction"].to_numpy()
    otm = np.ceil(np.where(d > 0, tr["strike"] - S, S - tr["strike"]) - 1e-9)
    assert ((otm >= 0) & (otm <= 2)).all()
    per_day = pd.DatetimeIndex(tr["entry_time"]).date
    assert pd.Series(1, index=per_day).groupby(level=0).sum().max() >= 2
    # never below the owner's floor
    eq = r.equity
    assert (eq >= 0.75 * eq.cummax().clip(lower=1500.0) - 1e-6).all()
