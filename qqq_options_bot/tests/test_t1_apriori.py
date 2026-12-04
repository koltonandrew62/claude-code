"""T1APriori (bot/strategies/t1_apriori.py): constructor and settings, valid
outputs, the room/strike rules, the paper account against the engine, the
15% drawdown cap, account restarts, and no look-ahead (signals regenerated
from data cut at 6 points, and from data altered after a day D)."""
from __future__ import annotations

import math
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.backtest import OptionPricer, apply_overrides, run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.t1_apriori import T1APriori, early_close  # noqa: E402

COLS = ["signal", "u_stop", "size_frac", "strike_k"]
START, END = "2024-01-04", "2026-12-01"


@lru_cache(maxsize=1)
def _data():
    bars = load_intraday("QQQ", "1h")
    daily, vxn = load_daily("QQQ"), load_vol_index("VXN")
    return bars, daily, vxn, build_features(bars, daily, vxn, interval_minutes(bars))


def _cfg(equity: float = 1450.0, iv: float | None = None, slip: float | None = None) -> BotConfig:
    """The scorecard's owner config (--owner-floor 0.85) at a given start."""
    c = BotConfig()
    c.risk.account_type = "cash"
    c.risk.starting_equity = equity
    c.risk.floor_peak_fraction = 0.85
    for k, v in {"sizing_mode": "fraction", "risk_fraction": 0.5, "max_capital_pct": 0.5,
                 "fraction_min_premium": 0.05, "fraction_max_premium": 20.0}.items():
        setattr(c.risk, k, v)
    if iv is not None:
        c.execution.iv_multiplier = iv
    if slip is not None:
        c.execution.slippage = slip
    return c


def _make(equity: float = 1450.0, **params) -> T1APriori:
    return T1APriori({"account_start": START, **params}, config=_cfg(equity))


@lru_cache(maxsize=None)
def _full(equity: float = 1450.0):
    s = _make(equity)
    return s, s.generate(_data()[3])


class _Fixed(T1APriori):
    """The strategy with frozen signals (so the engine does not regenerate)."""

    def __init__(self, inner: T1APriori, sig: pd.DataFrame):
        super().__init__(inner.params, config=inner.config)
        self._sig = sig

    def generate(self, f):
        return self._sig.loc[f.index]


# ------------------------------------------------------------ settings
def test_no_argument_constructor_and_settings():
    s = T1APriori()
    assert isinstance(s, Strategy) and s.name == "t1_apriori"
    assert "account_start" in s.params  # the scorecard restarts the paper account at --start
    ex = s.exits
    assert ex.use_underlying_levels and ex.exit_on_opposite
    assert ex.tp_pct is None and ex.sl_pct is None and ex.max_hold_min is None
    apply_overrides(BotConfig(), s).validate()  # every override allowed and in range
    assert s.signal_bars() == (0, 60, 120, 180, 240)  # entries 10:30 .. 14:30
    # the strategy's own 15% budget applies even under the default 25% floor
    assert s.paper_config().risk.floor_peak_fraction == pytest.approx(0.85)
    c = BotConfig()
    c.risk.floor_peak_fraction = 0.9  # a tighter configured floor wins
    assert T1APriori(config=c).paper_config().risk.floor_peak_fraction == pytest.approx(0.9)
    pc = s.paper_config()
    assert (pc.execution.iv_multiplier, pc.execution.slippage) == (1.0, 0.03)
    with pytest.raises(ValueError):
        T1APriori({"room_share": 1.5})


def test_early_close_calendar_matches_data():
    """The paper account's 13:00 closes come from the calendar; they agree
    with the data on every day except one feed gap (2026-01-30, two bars)."""
    f = _data()[3]
    mod = f.index.hour * 60 + f.index.minute
    last = pd.Series(mod, index=f.index.date).groupby(level=0).max()
    data_early = {d for d, m in last.items() if m < 15 * 60}
    cal_early = {d for d in last.index if early_close(d)}
    assert cal_early <= data_early
    assert data_early - cal_early == {pd.Timestamp("2026-01-30").date()}
    assert len(cal_early) == 7


# ------------------------------------------------------------- outputs
@pytest.mark.parametrize("equity", [1450.0, 25000.0])
def test_output_columns_are_valid(equity):
    s, sig = _full(equity)
    f = _data()[3]
    assert sig.index.equals(f.index)
    assert set(COLS) <= set(sig.columns)
    assert set(np.unique(sig["signal"])) <= {-1, 0, 1}
    on = sig["signal"].to_numpy() != 0
    assert on.sum() >= 100
    frac = sig["size_frac"].to_numpy(float)
    assert np.isfinite(frac).all() and (frac >= 0).all()
    assert (frac <= 0.25 * 0.15 + 1e-12).all()  # a quarter of a 15% room at most
    assert (frac[~on] == 0).all()
    k = sig["strike_k"]
    assert pd.api.types.is_integer_dtype(k)
    assert ((k >= -25) & (k <= 0)).all() and (k[~on] == 0).all()  # never out of the money
    us = sig["u_stop"].to_numpy(float)
    np.testing.assert_array_equal(us[on], f["open"].to_numpy(float)[on])  # the impulse bar's open
    assert np.isnan(us[~on]).all()
    # rules 2-4 at every signal
    z = s._z(f, 60)
    rel = s._relvol(f)
    assert (np.abs(z[on]) >= 1.0).all() and (rel[on] >= 1.0).all()
    assert (np.sign(z[on]) == sig["signal"].to_numpy()[on]).all()
    assert np.isin(f["min_from_open"].to_numpy()[on], s.signal_bars()).all()
    assert len(s.table) == on.sum()


def test_1450_account_affords_nothing_and_says_so():
    """At $1,450 under the 15% floor, a quarter of the $217.50 room ($54.38)
    buys no strike at or in the money: no signal is affordable, every one
    is emitted at the stop-level strike with size_frac = bet / equity."""
    s, sig = _full(1450.0)
    t = s.table
    assert not t["affordable"].any()
    assert np.allclose(t["bet"], 0.25 * (1450.0 - 0.85 * 1450.0))
    np.testing.assert_array_equal(t["strike_k"], t["k_stop_level"])
    assert np.allclose(t["size_frac"], t["bet"] / t["paper_equity"])


def test_room_and_strike_rules():
    """Rule 7: bet = room / 4. Rule 8: the chosen strike's one-contract worst
    case fits the bet, it lies between the stop-level strike and k = 0, and
    the next deeper strike would not have fit."""
    s, _ = _full(25000.0)
    f = _data()[3]
    t = s.table
    assert np.allclose(t["bet"], 0.25 * t["room"].clip(lower=0))
    assert np.allclose(t["room"], t["paper_equity"] - np.maximum(950.0, 0.85 * t["paper_high"]))
    a = t[t["affordable"]]
    assert len(a) >= 50
    fee = s.fee
    assert (a["ask_est"] * 100 + 2 * fee <= a["bet"] + 1e-9).all()
    assert ((a["strike_k"] >= a["k_stop_level"]) & (a["strike_k"] <= 0)).all()
    pr = OptionPricer(s.paper_config().execution)
    c, iv = f["close"].to_numpy(float), f["vix_prev"].to_numpy(float)
    mod = (f.index.hour * 60 + f.index.minute).to_numpy()
    checked = 0
    for r in a.itertuples():
        if r.strike_k == r.k_stop_level:
            continue
        call = r.dir > 0
        S = c[r.i]
        base = math.floor(S) if call else math.ceil(S)
        kd = r.strike_k - 1
        K = base + kd if call else base - kd
        cmin = 13 * 60 if early_close(f.index[r.i].date()) else 16 * 60
        m = max(cmin - (mod[r.i] + 60), 0)
        ask = pr.ask(S, K, m, iv[r.i], call)
        assert ask * 100 + 2 * fee > r.bet or ask > 20.0
        checked += 1
    assert checked >= 10
    u = t[~t["affordable"] & (t["bet"] > 0)]
    np.testing.assert_array_equal(u["strike_k"], u["k_stop_level"])


# ------------------------------------------------- paper account = engine
def test_paper_account_is_the_engine():
    """At the paper's pricing (1.0 x VXN, $0.03) the engine's trades equal the
    paper account's trade for trade (entry, strike, contracts, P&L)."""
    bars, daily, vxn, f = _data()
    s = _make(100000.0)
    sig = s.generate(f)
    tr = run_backtest(bars, daily, vxn, _Fixed(s, sig), s.paper_config(), START, END, features=f).trades
    pt = s.paper_trades
    assert len(tr) == len(pt) >= 100
    for col in ("entry_time", "exit_time", "strike", "contracts", "reason"):
        assert (tr[col].to_numpy() == pt[col].to_numpy()).all(), col
    np.testing.assert_allclose(tr["pnl"].to_numpy(float), pt["pnl"].to_numpy(float), atol=1e-6)


def test_engine_drawdown_stays_within_15pct_when_trading():
    """The owner run (85% floor) of an account large enough to trade (#10
    pricing): neither the trade-by-trade nor the daily drawdown passes -15%."""
    bars, daily, vxn, f = _data()
    s, sig = _full(25000.0)
    r = run_backtest(bars, daily, vxn, _Fixed(s, sig), _cfg(25000.0, iv=0.8421, slip=0.0195), START, END, features=f)
    assert r.metrics["trades"] >= 50
    assert r.metrics["max_drawdown_trades_pct"] >= -15.5
    eq = r.equity
    assert float((eq / eq.cummax() - 1).min() * 100) >= -15.5


def test_account_start_restarts_the_paper_account():
    f = _data()[3]
    s = T1APriori({"account_start": [START, "2025-09-02"]}, config=_cfg(25000.0))
    s.generate(f)
    t = s.table
    first = t[pd.DatetimeIndex(t["time"]).tz_localize(None) >= pd.Timestamp("2025-09-02")].iloc[0]
    assert first["paper_high"] == pytest.approx(25000.0) and first["paper_equity"] == pytest.approx(25000.0)
    one, _ = _full(25000.0)
    before = pd.DatetimeIndex(t["time"]).tz_localize(None) < pd.Timestamp("2025-09-02")
    pd.testing.assert_frame_equal(t[before].reset_index(drop=True), one.table[before].reset_index(drop=True))


def test_version_1_record():
    """Version 1 (no strike bound, unaffordable signals not emitted), kept for
    the record: at $1,450 it buys out-of-the-money strikes, then freezes."""
    f = _data()[3]
    s = _make(1450.0, shallowest_k=None, emit_unaffordable=False)
    sig = s.generate(f)
    k = sig["strike_k"].to_numpy()[sig["size_frac"].to_numpy() > 0]
    assert len(k) >= 5 and (k > 0).all()
    assert (sig["size_frac"].to_numpy()[sig.index >= pd.Timestamp("2024-07-01", tz=f.index.tz)] == 0).all()


# ---------------------------------------------------------- no look-ahead
def _compare(got: pd.DataFrame, exp: pd.DataFrame, msg: str) -> None:
    for col in ("signal", "strike_k"):
        np.testing.assert_array_equal(got[col].to_numpy(), exp[col].to_numpy(), err_msg=f"{col} {msg}")
    for col in ("u_stop", "size_frac"):
        np.testing.assert_allclose(got[col].to_numpy(float), exp[col].to_numpy(float), rtol=1e-12, atol=1e-12,
                                   err_msg=f"{col} {msg}")


def test_no_look_ahead_truncation():
    """Regenerating from data cut at 6 points (three cuts right after a signal
    bar the paper account traded, mid-day cuts, a late cut) leaves every row
    before the cut unchanged."""
    bars, daily, vxn, f = _data()
    s, full = _full(25000.0)
    n = len(f)
    t = s.table
    traded = t[t["affordable"]]["i"].to_numpy()
    cuts = sorted({int(traded[5]) + 1, int(traded[len(traded) // 2]) + 1, int(traded[-2]) + 1,
                   n // 3 + 3, (2 * n) // 3 + 5, n - 9})
    assert len(cuts) == 6
    for cut in cuts:
        b = bars.iloc[:cut]
        ft = build_features(b, daily, vxn, interval_minutes(b))
        got = _make(25000.0).generate(ft)
        _compare(got, full.iloc[:cut], f"@ cut {cut}")
    # and the scorecard's $1,450 account at two of the cuts
    _, full_small = _full(1450.0)
    for cut in cuts[:2]:
        b = bars.iloc[:cut]
        got = _make(1450.0).generate(build_features(b, daily, vxn, interval_minutes(b)))
        _compare(got, full_small.iloc[:cut], f"($1,450) @ cut {cut}")


def _alter_after(bars: pd.DataFrame, daily: pd.DataFrame, vxn: pd.Series, day: pd.Timestamp, seed: int):
    """Copies of the data with everything dated after `day` changed: hourly
    prices follow a different random path, volumes are rescaled, daily QQQ
    and VXN are changed."""
    rng = np.random.default_rng(seed)
    b = bars.copy()
    b["volume"] = b["volume"].astype(float)
    after = b.index.tz_localize(None).normalize() > day
    m = int(after.sum())
    path = np.exp(np.cumsum(rng.normal(0.0, 0.004, m)))
    for col in ("open", "high", "low", "close"):
        b.loc[after, col] = b.loc[after, col].to_numpy(float) * path
    b.loc[after, "volume"] = b.loc[after, "volume"].to_numpy(float) * rng.uniform(0.3, 3.0, m)
    d = daily.copy()
    di = pd.DatetimeIndex(d.index)
    da = (di.tz_localize(None) if di.tz is not None else di).normalize() > day
    for col in ("open", "high", "low", "close"):
        if col in d:
            d.loc[da, col] = d.loc[da, col].to_numpy(float) * 1.07
    v = vxn.copy()
    vi = pd.DatetimeIndex(v.index)
    va = (vi.tz_localize(None) if vi.tz is not None else vi).normalize() > day
    v.loc[va] = v.loc[va].to_numpy(float) * rng.uniform(0.6, 1.6, int(va.sum()))
    return b, d, v


@pytest.mark.parametrize("day,seed", [("2024-07-17", 1), ("2025-08-29", 2)])
def test_choices_for_day_d_ignore_data_after_d(day, seed):
    """Every choice for day D (signal, strike, size, stop and the paper state
    behind them) is unchanged when all data after D is altered; 2025-08-29 is
    the last dev day, so the holdout cannot reach back into dev decisions."""
    bars, daily, vxn, f = _data()
    D = pd.Timestamp(day)
    s, full = _full(25000.0)
    b, d, v = _alter_after(bars, daily, vxn, D, seed)
    fa = build_features(b, d, v, interval_minutes(b))
    s2 = _make(25000.0)
    got = s2.generate(fa)
    upto = f.index.tz_localize(None).normalize() <= D
    assert (fa.loc[~upto, "close"].to_numpy() != f.loc[~upto, "close"].to_numpy()).any()  # data really changed
    _compare(got[upto], full[upto], f"<= {day}")
    # the test has teeth: decisions after D do change
    assert not (np.array_equal(got.loc[~upto, "signal"].to_numpy(), full.loc[~upto, "signal"].to_numpy())
                and np.allclose(got.loc[~upto, "size_frac"].to_numpy(), full.loc[~upto, "size_frac"].to_numpy()))
    keep = pd.DatetimeIndex(s.table["time"]).tz_localize(None).normalize() <= D
    keep2 = pd.DatetimeIndex(s2.table["time"]).tz_localize(None).normalize() <= D
    assert keep.sum() >= 20
    pd.testing.assert_frame_equal(s.table[keep].reset_index(drop=True), s2.table[keep2].reset_index(drop=True))
