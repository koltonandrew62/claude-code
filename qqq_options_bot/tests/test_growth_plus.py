"""GrowthPlus (bot/strategies/growth_plus.py): constructor, default behaviour
identical to GrowthFixed, output columns, engine-exact labels, independence and
cold start of the added setups, and no look-ahead (signals regenerated from
truncated data with every added setup on)."""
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
from bot.strategies.growth_plus import ADDED_SETUPS, GrowthPlus  # noqa: E402

COLS = ["signal", "u_stop", "size_frac", "strike_k"]
ALL = {"added": ADDED_SETUPS}


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


@lru_cache(maxsize=1)
def _full_all():
    s = GrowthPlus(ALL)
    return s, s.generate(_data()[3])


def test_no_argument_constructor_and_limits():
    s = GrowthPlus()
    assert isinstance(s, Strategy)
    assert s.name == "growth_plus"
    assert s.params["added"] == ()
    ov = s.risk_overrides
    assert ov["sizing_mode"] == "fraction"
    assert 0 < ov["risk_fraction"] <= 0.5 and 0 < ov["max_capital_pct"] <= 0.5
    assert s.exits.use_underlying_levels  # each setup's thesis stop
    with pytest.raises(ValueError):
        GrowthPlus({"added": ("no_such_setup",)})


@pytest.mark.xfail(strict=True, reason=(
    "GrowthFixed gained the small-account strike rule (its RULEBOOK rule 10); "
    "GrowthPlus is a frozen older copy without it, so their signals now differ by design"))
def test_default_is_growth_fixed():
    """No added setup improved the expensive-price result, so the default must
    behave exactly like GrowthFixed."""
    f = _data()[3]
    a, b = GrowthFixed().generate(f), GrowthPlus().generate(f)
    assert b.index.equals(a.index)
    for col in COLS:
        np.testing.assert_array_equal(b[col].to_numpy(), a[col].to_numpy(), err_msg=col)


def test_output_columns_are_valid_with_all_setups():
    s, sig = _full_all()
    f = _data()[3]
    assert sig.index.equals(f.index)
    assert set(COLS) <= set(sig.columns)
    assert set(np.unique(sig["signal"])) <= {-1, 0, 1}
    on = sig["signal"].to_numpy() != 0
    assert on.sum() >= 20
    frac = sig["size_frac"].to_numpy(float)
    assert np.isfinite(frac).all() and (frac >= 0).all() and (frac <= 0.5).all()
    assert (frac[on] > 0).all() and (frac[~on] == 0).all()
    k = sig["strike_k"]
    assert pd.api.types.is_integer_dtype(k)
    assert ((k >= -25) & (k <= 0)).all()
    assert np.isfinite(sig["u_stop"].to_numpy(float)[on]).all()
    # every thesis stop (impulse open, today's open, yesterday's close) is on
    # the losing side of the signal bar's close
    c, us, d = f["close"].to_numpy()[on], sig["u_stop"].to_numpy()[on], sig["signal"].to_numpy()[on]
    assert (np.sign(c - us) == d).all()
    # one traded candidate per signal row, and every added setup produced candidates
    T = s.table
    assert T.loc[T["traded"], "i"].is_unique
    assert set(T.loc[T["traded"], "i"]) == set(np.flatnonzero(on))
    assert set(ADDED_SETUPS) <= set(T["setup"])


def test_added_setups_do_not_change_impulse_decisions():
    """Each added setup is its own group: the impulse families' bets, strikes
    and edge estimates are the same with or without them."""
    s, _ = _full_all()
    base = GrowthPlus()
    base.generate(_data()[3])
    cols = ["i", "dir", "bet", "strike_k", "mu"]
    a = base.table[cols].reset_index(drop=True)
    b = s.table[s.table["setup"].isin(["mid", "late"])][cols].reset_index(drop=True)
    pd.testing.assert_frame_equal(a, b)


def test_added_setups_cold_start():
    """An added setup never bets before it has prior_n labelled candidates of
    its own dated before the day."""
    s, _ = _full_all()
    T = s.table
    n0 = s.params["prior_n"]
    for name in ADDED_SETUPS:
        G = T[T["setup"] == name]
        for d in G.loc[G["bet"] > 0, "date"].unique():
            assert (G["date"] < d).sum() >= n0, (name, d)


def test_labels_are_the_engine_trade():
    """At the label pricing (IV 1.0 x VXN, $0.03) the engine's ROI on each trade
    equals the strategy's own label for the traded candidate, for every setup."""
    from bot.backtest import run_backtest
    from bot.config import BotConfig

    bars, daily, vxn, f = _data()
    s, sig = _full_all()

    class Frozen(GrowthPlus):
        def generate(self, ff):
            return sig.loc[ff.index]

    cfg = BotConfig()
    cfg.execution.iv_multiplier, cfg.execution.slippage = 1.0, 0.03
    # GrowthPlus (frozen older copy) predates the 25% floor and bet ramp: test
    # its label/engine match under the rules it was built for
    cfg.risk.floor_peak_fraction, cfg.risk.bet_ramp_min = 0.5, None
    tr = run_backtest(bars, daily, vxn, Frozen(ALL), cfg, "2024-01-04", "2026-12-01", features=f).trades
    T = s.table[s.table["traded"]]
    lab = s._labels(f, T, [T["strike_k"].to_numpy()], 60)[0]
    by_row = dict(zip(T["i"].to_numpy(), lab))
    setup_of = dict(zip(T["i"].to_numpy(), T["setup"].to_numpy()))
    rows = f.index.get_indexer(pd.DatetimeIndex(tr["entry_time"]) - pd.Timedelta(hours=1))
    checked, setups = 0, set()
    for (_, t), r in zip(tr.iterrows(), rows):
        if t.contracts < 100 and t.reason in ("flatten", "stop"):
            assert t.pnl / t.cost == pytest.approx(by_row[r], abs=1e-9)
            checked += 1
            setups.add(setup_of[r])
    assert checked >= 20
    assert setups - {"mid", "late"}  # at least one added setup's trade was checked


def test_no_look_ahead_truncation():
    """Regenerating from data cut at 6 points (cuts right after an added
    setup's signal bar and mid-day cuts included) leaves every earlier row
    unchanged."""
    bars, daily, vxn, f = _data()
    s, full = _full_all()
    n = len(f)
    T = s.table[s.table["traded"]]
    added_rows = np.sort(T.loc[~T["setup"].isin(["mid", "late"]), "i"].to_numpy())
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    cuts = sorted({int(added_rows[len(added_rows) // 3]) + 1, int(added_rows[-2]) + 1,
                   int(on[len(on) // 2]) + 1, n // 3 + 3, (2 * n) // 3 + 5, n - 9})
    assert len(cuts) == 6
    for cut in cuts:
        b = bars.iloc[:cut]
        ft = build_features(b, daily, vxn, interval_minutes(b))
        got = GrowthPlus(ALL).generate(ft)
        exp = full.iloc[:cut]
        for col in ("signal", "strike_k"):
            np.testing.assert_array_equal(got[col].to_numpy(), exp[col].to_numpy(), err_msg=f"{col} @ cut {cut}")
        for col in ("u_stop", "size_frac"):  # floats: matrix sums of different sizes round differently
            np.testing.assert_allclose(got[col].to_numpy(), exp[col].to_numpy(), rtol=1e-9, atol=1e-12,
                                       err_msg=f"{col} @ cut {cut}")
