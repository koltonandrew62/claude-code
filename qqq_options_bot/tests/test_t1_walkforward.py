"""T1WalkForward (bot/strategies/t1_walkforward.py): constructor, valid
outputs, engine-exact labels, the paper account's floor, the 15% drawdown
cap in the engine, and no look-ahead (signals regenerated from truncated
data; walk-forward choices for day D unchanged when data after D change).

At the scorecard's $1,450 the strategy makes no trades under the 85% floor
(nothing with an edge fits the $217.50 of room), so the mechanics are
checked with a $25,000 paper account under the same 85% floor."""
from __future__ import annotations

import sys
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
from bot.strategies.t1_walkforward import T1WalkForward, half_day  # noqa: E402

COLS = ["signal", "u_stop", "size_frac", "strike_k", "exit_call", "exit_put"]
BIG = 25_000.0


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


def _cfg(equity: float = BIG, floor: float = 0.85) -> BotConfig:
    c = BotConfig()
    c.risk.starting_equity = equity
    c.risk.floor_peak_fraction = floor
    c.risk.sizing_mode, c.risk.risk_fraction, c.risk.max_capital_pct = "fraction", 0.5, 0.5
    c.risk.fraction_min_premium, c.risk.fraction_max_premium = 0.05, 20.0
    return c


@lru_cache(maxsize=1)
def _big():
    s = T1WalkForward(config=_cfg())
    return s, s.generate(_data()[3])


def _same(a: pd.DataFrame, b: pd.DataFrame, n: int) -> None:
    for c in COLS:
        x, y = a[c].to_numpy()[:n], b[c].to_numpy()[:n]
        if x.dtype.kind == "f":
            assert np.array_equal(np.isnan(x), np.isnan(y)), c
            assert np.allclose(np.nan_to_num(x), np.nan_to_num(y), rtol=0, atol=1e-12), c
        else:
            assert np.array_equal(x, y), c


def test_no_argument_constructor_and_limits():
    s = T1WalkForward()
    assert isinstance(s, Strategy) and s.name == "t1_walkforward"
    assert s.params["account_start"] is None
    assert s.floor_frac == pytest.approx(0.85)  # 15% cap even when the config's floor is 75%
    ov = s.risk_overrides
    assert ov["sizing_mode"] == "fraction" and 0 < ov["risk_fraction"] <= 0.5 and 0 < ov["max_capital_pct"] <= 0.5
    assert s.exits.use_underlying_levels and not s.exits.exit_on_opposite
    assert s.exits.tp_pct is None and s.exits.sl_pct is None and s.exits.max_hold_min is None


def test_output_columns_are_valid():
    f = _data()[3]
    for s, sig in ((T1WalkForward(), T1WalkForward().generate(f)), _big()):
        assert sig.index.equals(f.index)
        assert set(COLS) <= set(sig.columns)
        assert set(np.unique(sig["signal"])) <= {-1, 0, 1}
        on = sig["signal"].to_numpy() != 0
        frac = sig["size_frac"].to_numpy(float)
        assert np.isfinite(frac).all() and (frac >= 0).all() and (frac <= 0.5).all()
        assert (frac[on] > 0).all() and (frac[~on] == 0).all()
        k = sig["strike_k"]
        assert pd.api.types.is_integer_dtype(k) and ((k >= -25) & (k <= 79)).all()
        ust = sig["u_stop"].to_numpy(float)
        assert np.isfinite(ust[on]).all() and np.isnan(ust[~on]).all()
        assert np.allclose(ust[on], f["open"].to_numpy(float)[on])  # the impulse bar's open
        assert sig["exit_call"].dtype == bool and sig["exit_put"].dtype == bool
        assert not (sig["exit_call"] & sig["exit_put"]).any()
        # calls on up bars, puts on down bars; signal bars 09:30 .. 13:30 only
        d = np.sign(f["close"] - f["open"]).to_numpy()
        assert (sig["signal"].to_numpy()[on] == d[on]).all()
        assert set(f["min_from_open"].to_numpy()[on]) <= set(s.params["slots"])
    _, sig = _big()
    assert (sig["signal"] != 0).sum() >= 20  # the mechanics below are exercised


def test_every_signal_fits_its_bet_and_the_room():
    s, _ = _big()
    T = s.table
    E = T[T["traded"]]
    fee = s.fee
    assert (E["ask_est"] * 100 + fee <= E["bet"] + 1e-6).all()  # one contract fits the bet
    assert (E["ask_est"] * 100 + 2 * fee <= E["room"] + 1e-6).all()  # and the room above the floor
    assert (E["bet"] <= E["phi"] * E["room"] + 1e-6).all()  # the bet is a share of the room
    assert (E["score"] > 0).all()  # every trade has a positive one-standard-error edge
    assert set(E["phi"]) <= set(s.params["bet_grid"])
    assert set(E["depth"]) <= set(s.params["depth_grid"])


def test_paper_account_never_breaks_its_floor():
    s, _ = _big()
    T = s.table
    eq, pk = T["paper_equity"].to_numpy(float), T["paper_peak"].to_numpy(float)
    assert (eq >= 0.85 * pk - 1e-6).all()
    assert (eq <= pk + 1e-6).all()


def test_labels_are_the_engine_trade():
    """Every engine trade at the label pricing returns exactly the label of the
    depth the strategy chose (same strike, entry, stop, exit flag, flatten)."""
    s, sig = _big()
    bars, daily, vxn, f = _data()

    class _F(Strategy):
        def __init__(self):
            super().__init__(name="x", params={}, exits=s.exits, tier_order=s.tier_order)

        def generate(self, ff):
            return sig.loc[ff.index]

    c = BotConfig()
    c.risk.starting_equity, c.risk.equity_floor = 1e6, None
    c.risk.sizing_mode, c.risk.risk_fraction, c.risk.max_capital_pct = "fraction", 0.01, 0.01
    c.risk.fraction_min_premium, c.risk.fraction_max_premium = 0.05, 20.0
    c.risk.bet_ramp_min = c.risk.daily_max_loss_pct = c.risk.daily_loss_room_share = None
    c.risk.loss_streak_halve = c.risk.loss_streak_stop = None
    c.execution.iv_multiplier, c.execution.slippage = 1.0, 0.03
    tr = run_backtest(bars, daily, vxn, _F(), c, features=f).trades
    T = s.table.set_index("i")
    pos = {t: n for n, t in enumerate(f.index)}
    checked = 0
    for _, t in tr.iterrows():
        i = pos[t["entry_time"]] - 1
        assert i in T.index and T.at[i, "traded"]
        lab = T.at[i, "roi"]
        if not np.isfinite(lab) or t["contracts"] > c.execution.impact_free_contracts:
            continue
        assert t["pnl"] / t["cost"] == pytest.approx(lab, abs=1e-9)
        checked += 1
    assert checked >= 20


def test_engine_drawdown_stays_within_15pct():
    s, sig = _big()
    bars, daily, vxn, f = _data()

    class _F(Strategy):
        def __init__(self):
            super().__init__(name="x", params={}, exits=s.exits, tier_order=s.tier_order)

        def generate(self, ff):
            return sig.loc[ff.index]

    for iv, slip in ((0.858, 0.0195), (1.0, 0.03)):
        c = _cfg()
        c.execution.iv_multiplier, c.execution.slippage = iv, slip
        r = run_backtest(bars, daily, vxn, _F(), c, features=f)
        assert r.metrics["trades"] >= 10
        eq = r.equity
        assert r.metrics["max_drawdown_trades_pct"] >= -15.5
        assert (eq / eq.cummax() - 1).min() * 100 >= -15.5


def test_no_look_ahead_truncation():
    """Signals regenerated from bars cut at a point equal the full-data
    signals up to that point: cuts right after signal bars, mid-day and at a
    day's end."""
    s, full = _big()
    f = _data()[3]
    on = np.flatnonzero(full["signal"].to_numpy() != 0)
    assert len(on) >= 6
    cuts = [int(on[2]), int(on[len(on) // 2]), int(on[-3]),  # right after signal bars
            int(on[len(on) // 3]) - 1,  # the bar before a signal bar
            int(np.flatnonzero(f["min_from_open"].to_numpy() == 120)[400]),  # mid-day
            int(np.flatnonzero(f["min_from_open"].to_numpy() == 360)[500])]  # a session's last bar
    for cut in cuts:
        g = f.iloc[: cut + 1]
        part = T1WalkForward(config=_cfg()).generate(g)
        _same(full, part, cut + 1)


def test_choices_for_day_d_ignore_later_data():
    """Walk-forward choices for day D, and every signal before D, are the same
    when the bars from D on are altered."""
    s, full = _big()
    f = _data()[3]
    days = s.choices["days"]
    D = days[len(days) * 2 // 3]
    q = int(np.searchsorted(days, D))
    g = f.copy()
    g["volume"] = g["volume"].astype(float)
    after = g.index >= pd.Timestamp(D, tz=g.index.tz)
    rng = np.random.default_rng(7)
    k = np.exp(rng.normal(0, 0.004, after.sum()).cumsum())
    for col in ("open", "high", "low", "close"):
        g.loc[after, col] = g.loc[after, col].to_numpy(float) * k
    g.loc[after, "volume"] = g.loc[after, "volume"].to_numpy(float) * rng.uniform(0.3, 3.0, after.sum())
    s2 = T1WalkForward(config=_cfg())
    sig2 = s2.generate(g)
    a, b = s.choices, s2.choices
    for key in ("t_sel", "v_sel"):
        assert np.array_equal(a[key][:, : q + 1], b[key][:, : q + 1]), key
    for key in ("score", "phi", "pair"):
        x, y = a[key][:, : q + 1], b[key][:, : q + 1]
        assert np.array_equal(np.isfinite(x), np.isfinite(y)), key
        assert np.allclose(np.where(np.isfinite(x), x, 0), np.where(np.isfinite(y), y, 0), atol=1e-12), key
    n_before = int((~after).sum())
    _same(full, sig2, n_before)
    # and the alteration does reach the later choices (the test would catch a leak)
    assert not (np.array_equal(a["t_sel"], b["t_sel"]) and np.array_equal(a["v_sel"], b["v_sel"])
                and np.allclose(np.where(np.isfinite(a["pair"]), a["pair"], 0),
                                np.where(np.isfinite(b["pair"]), b["pair"], 0)))


def test_half_days_match_the_data():
    f = _data()[3]
    mod = f.index.hour * 60 + f.index.minute
    last = pd.Series(mod, index=f.index.date).groupby(level=0).max()
    for d, m in last.items():
        if half_day(d):
            assert m < 15 * 60, d  # the engine sees an early close
        elif m < 15 * 60:
            assert (f.index.date == d).sum() < 3, d  # only a data gap (2026-01-30) is short otherwise
    # never a candidate on a half day
    s, _ = _big()
    assert not any(half_day(d.date()) for d in s.table["date"])


def test_account_start_restarts_the_paper_account():
    f = _data()[3]
    start = "2025-09-02"
    s = T1WalkForward({"account_start": start}, config=_cfg())
    s.generate(f)
    T = s.table
    first = T[T["date"] >= pd.Timestamp(start)].iloc[0]
    assert first["paper_equity"] == BIG and first["paper_peak"] == BIG
    # the walk-forward choices do not depend on the paper account
    s0, _ = _big()
    assert np.array_equal(s.choices["t_sel"], s0.choices["t_sel"])


def test_refuses_non_hourly_bars():
    f = _data()[3]
    g = f.iloc[:300].copy()
    g.index = g.index[0] + pd.to_timedelta(np.arange(len(g)) * 5, unit="min")
    sig = T1WalkForward().generate(g)
    assert (sig["signal"] == 0).all()


def test_scorecard_passes_account_start_and_its_config():
    import scripts.eval_famous as ef

    old = ef.OWNER_FLOOR
    try:
        ef.OWNER_FLOOR = 0.85
        ef._START_FOR_LOAD[0] = "2025-09-02"
        s = ef._load("bot.strategies.t1_walkforward:T1WalkForward", None)
        assert s.params["account_start"] == "2025-09-02"
        assert s.config.risk.starting_equity == ef.START_EQUITY
        assert s.config.risk.floor_peak_fraction == pytest.approx(0.85)
    finally:
        ef.OWNER_FLOOR = old
        ef._START_FOR_LOAD[0] = ef.START
