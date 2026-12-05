"""bot/strategies/qqq_15min_0dte.py: the PMH/PML poke rules on synthetic
15-minute candles (poke above PMH -> put, below PML -> call, close beyond
the level -> nothing), the entry window, the first-poke / pocket / confirm
variants, stops and targets, NaN or missing levels, the engine's fill at the
next bar's open, and no look-ahead (on synthetic and real data)."""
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
from bot.strategies import REGISTRY  # noqa: E402
from bot.strategies.qqq_15min_0dte import QQQ15Min0DTE  # noqa: E402

ET = "America/New_York"
PMH, PML = 101.0, 99.0


def _day(date: str, bar_min: int = 15, px: float = 100.0, pmh=PMH, pml=PML) -> pd.DataFrame:
    """A flat regular session (09:30-16:00) at `px`, with premarket levels."""
    idx = pd.date_range(f"{date} 09:30", f"{date} 15:59", freq=f"{bar_min}min", tz=ET)
    n = len(idx)
    f = pd.DataFrame({"open": px, "high": px + 0.10, "low": px - 0.10, "close": px, "volume": 1000.0,
                      "vwap": px, "pmh": pmh, "pml": pml}, index=idx)
    return f.astype({"pmh": float, "pml": float}) if n else f


def _bar(f, t: str, o=None, h=None, l=None, c=None, date=None):
    ts = pd.Timestamp(f"{date or f.index[0].date()} {t}", tz=ET)
    for k, v in (("open", o), ("high", h), ("low", l), ("close", c)):
        if v is not None:
            f.loc[ts, k] = v
    return ts


def _sig(f, **params):
    return QQQ15Min0DTE(params).generate(f)


# ------------------------------------------------------------------ basics
def test_registry_and_live_attributes():
    cls = REGISTRY["qqq_15min_0dte"]
    assert cls is QQQ15Min0DTE
    s = cls()
    assert getattr(s, "needs_premarket", False) is True
    assert getattr(s, "preferred_interval", None) == 15
    assert s.params["variant"] == "pocket" and s.params["exit_mode"] == "levels"
    assert s.prefer_otm_strikes == (0, 2) and s.prefer_strict
    assert s.risk_overrides["sizing_mode"] == "fraction"
    assert s.risk_overrides["max_capital_pct"] <= 0.50
    with pytest.raises(ValueError):
        cls({"variant": "nope"})
    with pytest.raises(ValueError):
        cls({"exit_mode": "nope"})


@pytest.mark.parametrize("variant", ["literal", "first", "pocket", "confirm"])
def test_poke_above_pmh_is_put_and_below_pml_is_call(variant):
    f = _day("2026-10-05")
    tp = _bar(f, "10:00", o=100.5, h=101.30, l=100.40, c=100.60)  # wick above PMH, close back below
    tc = _bar(f, "13:00", o=99.5, h=99.60, l=98.70, c=99.40)  # wick below PML, close back above
    f.loc[tp, "vwap"], f.loc[tc, "vwap"] = 100.9, 99.2  # so "confirm" (close vs VWAP) also passes
    s = _sig(f, variant=variant)
    assert s.loc[tp, "signal"] == -1
    assert s.loc[tc, "signal"] == 1
    assert (s["signal"] != 0).sum() == 2
    # stops just beyond the poke candle's extreme
    assert s.loc[tp, "u_stop"] == pytest.approx(101.30 + 0.05)
    assert s.loc[tc, "u_stop"] == pytest.approx(98.70 - 0.05)


def test_close_beyond_level_is_a_breakout_not_a_poke():
    f = _day("2026-10-05")
    _bar(f, "10:00", o=100.8, h=101.50, l=100.70, c=101.20)  # closed above PMH
    _bar(f, "11:00", o=101.0, h=101.05, l=100.90, c=101.00)  # close exactly at PMH: not back inside
    _bar(f, "13:00", o=99.2, h=99.30, l=98.60, c=98.80)  # closed below PML
    for v in ("literal", "first", "pocket", "confirm"):
        assert (_sig(f, variant=v)["signal"] == 0).all(), v


def test_candle_poking_both_levels_is_skipped():
    f = _day("2026-10-05")
    _bar(f, "10:00", o=100.0, h=101.20, l=98.80, c=100.0)
    assert (_sig(f, variant="literal")["signal"] == 0).all()


def test_nan_or_missing_levels_give_no_signal_and_no_crash():
    f = _day("2026-10-05", pmh=np.nan, pml=np.nan)
    _bar(f, "10:00", o=100.5, h=101.30, l=100.40, c=100.60)
    for v in ("literal", "first", "pocket", "confirm"):
        s = _sig(f, variant=v)
        assert (s["signal"] == 0).all() and list(s.index) == list(f.index)
    s = _sig(f.drop(columns=["pmh", "pml"]))
    assert (s["signal"] == 0).all() and len(s) == len(f)
    s = _sig(f.drop(columns=["pmh", "pml"]).iloc[:0])
    assert len(s) == 0 and "signal" in s
    # one day with levels, one without
    g = pd.concat([_day("2026-10-05", pmh=np.nan), _day("2026-10-06")])
    _bar(g, "10:00", o=100.5, h=101.30, l=100.40, c=100.60, date="2026-10-05")
    t2 = _bar(g, "10:00", o=100.5, h=101.30, l=100.40, c=100.60, date="2026-10-06")
    s = _sig(g, variant="literal")
    assert s.index[s["signal"] != 0].tolist() == [t2]


def test_entry_window_on_15m_candles():
    f = _day("2026-10-05")
    t0 = _bar(f, "09:30", o=100.5, h=101.30, l=100.40, c=100.60)  # closes 09:45 -> fills 09:45: allowed
    t1 = _bar(f, "15:00", o=100.5, h=101.30, l=100.40, c=100.60)  # closes 15:15: allowed
    t2 = _bar(f, "15:15", o=100.5, h=101.30, l=100.40, c=100.60)  # closes 15:30: too late
    s = _sig(f, variant="literal")
    assert s.loc[t0, "signal"] == -1 and s.loc[t1, "signal"] == -1 and s.loc[t2, "signal"] == 0


def test_entry_window_on_5m_candles_and_first_poke_counts_untradeable_bars():
    f = _day("2026-10-05", bar_min=5)
    t0 = _bar(f, "09:30", o=100.5, h=101.30, l=100.40, c=100.60)  # closes 09:35: before 09:45
    t1 = _bar(f, "10:00", o=100.5, h=101.30, l=100.40, c=100.60)
    s = _sig(f, variant="literal")
    assert s.loc[t0, "signal"] == 0 and s.loc[t1, "signal"] == -1
    # the first put poke of the day was the untradeable 09:30 one: no "first" trade
    assert (_sig(f, variant="first")["signal"] == 0).all()


def test_first_poke_per_side_per_day():
    f = pd.concat([_day("2026-10-05"), _day("2026-10-06")])
    a = _bar(f, "10:00", o=100.5, h=101.30, l=100.40, c=100.60, date="2026-10-05")
    b = _bar(f, "11:00", o=100.5, h=101.20, l=100.40, c=100.70, date="2026-10-05")
    c = _bar(f, "12:00", o=99.5, h=99.60, l=98.70, c=99.40, date="2026-10-05")
    d = _bar(f, "13:00", o=99.5, h=99.60, l=98.80, c=99.30, date="2026-10-05")
    e = _bar(f, "10:30", o=100.5, h=101.30, l=100.40, c=100.60, date="2026-10-06")
    lit = _sig(f, variant="literal")["signal"]
    fst = _sig(f, variant="first")["signal"]
    assert lit[[a, b, c, d, e]].tolist() == [-1, -1, 1, 1, -1]
    assert fst[[a, b, c, d, e]].tolist() == [-1, 0, 1, 0, -1]
    assert (fst != 0).sum() == 3


def test_pocket_needs_open_inside_range_and_first_sweep_to_be_a_poke():
    # (1) open inside the range, first sweep is a poke -> put
    f = _day("2026-10-05")
    t = _bar(f, "10:00", o=100.5, h=101.30, l=100.40, c=100.60)
    assert _sig(f, variant="pocket").loc[t, "signal"] == -1
    # (2) the session opened above PMH -> no put pocket (first-poke still trades)
    g = _day("2026-10-05", px=101.5)
    t = _bar(g, "10:00", o=101.5, h=101.60, l=100.50, c=100.80)  # not a poke: high above PMH but...
    _bar(g, "10:15", o=100.8, h=101.20, l=100.70, c=100.90)  # ...this one is (close back below)
    s_pk, s_fp = _sig(g, variant="pocket")["signal"], _sig(g, variant="first")["signal"]
    assert (s_pk == 0).all()
    assert (s_fp != 0).sum() == 1
    # (3) open inside, first sweep closes beyond PMH (breakout), later a poke -> no pocket
    h = _day("2026-10-05")
    _bar(h, "10:00", o=100.8, h=101.50, l=100.70, c=101.20)  # breakout (first sweep)
    for t2 in pd.date_range("2026-10-05 10:15", "2026-10-05 10:45", freq="15min", tz=ET):
        h.loc[t2, ["open", "high", "low", "close"]] = [101.2, 101.3, 101.1, 101.2]
    tp = _bar(h, "11:00", o=101.2, h=101.40, l=100.70, c=100.80)  # poke, but not the first sweep
    assert (_sig(h, variant="pocket")["signal"] == 0).all()
    assert _sig(h, variant="first").loc[tp, "signal"] == -1
    # (4) call side: opened below PML -> no call pocket
    k = _day("2026-10-05", px=98.5)
    _bar(k, "10:00", o=98.6, h=99.30, l=98.40, c=99.10)
    assert (_sig(k, variant="pocket")["signal"] == 0).all()


def test_confirm_needs_close_beyond_ema20_or_vwap():
    f = _day("2026-10-05")
    f["vwap"] = 100.0
    t = _bar(f, "12:00", o=100.5, h=101.30, l=100.40, c=100.60)  # close above VWAP 100 and EMA (~100)
    assert _sig(f, variant="first").loc[t, "signal"] == -1
    assert _sig(f, variant="confirm").loc[t, "signal"] == 0
    f["vwap"] = 100.9  # now the close is below VWAP -> confirmed
    assert _sig(f, variant="confirm").loc[t, "signal"] == -1
    # call side mirror
    g = _day("2026-10-05")
    g["vwap"] = 100.0
    t = _bar(g, "12:00", o=99.5, h=99.60, l=98.70, c=99.40)
    assert _sig(g, variant="confirm").loc[t, "signal"] == 0
    g["vwap"] = 99.2
    assert _sig(g, variant="confirm").loc[t, "signal"] == 1


def test_targets_nearest_indicator_on_profit_side_else_two_r():
    # two days so the EMA20 is warmed up on the poke day
    f = pd.concat([_day("2026-10-02", pmh=np.nan, pml=np.nan), _day("2026-10-05")])
    f["vwap"] = 100.20
    t = _bar(f, "12:00", o=100.5, h=101.30, l=100.40, c=100.60, date="2026-10-05")
    s = _sig(f, variant="literal")
    ema = QQQ15Min0DTE().flags(f).loc[t, "ema"]
    assert ema < 100.60
    assert s.loc[t, "u_target"] == pytest.approx(max(ema, 100.20))  # nearer of the two below the close
    # both indicators above the close -> 2 x stop distance
    f["vwap"] = 101.0
    f.loc[f.index < t, ["open", "high", "low", "close"]] = [100.9, 100.95, 100.85, 100.9]
    s = _sig(f, variant="literal")
    fl = QQQ15Min0DTE().flags(f)
    assert fl.loc[t, "ema"] > 100.60
    stop = 101.30 + 0.05
    assert s.loc[t, "u_target"] == pytest.approx(100.60 - 2 * (stop - 100.60))
    # hold mode: same stop, no target; default mode: option exits
    sh = _sig(f, variant="literal", exit_mode="hold")
    assert np.isnan(sh.loc[t, "u_target"]) and sh.loc[t, "u_stop"] == pytest.approx(stop)
    d = QQQ15Min0DTE({"exit_mode": "default"})
    assert d.exits.tp_pct == 0.50 and d.exits.sl_pct == 0.35 and d.exits.max_hold_min == 120
    assert not d.exits.use_underlying_levels
    lv = QQQ15Min0DTE()
    assert lv.exits.tp_pct is None and lv.exits.sl_pct is None and lv.exits.max_hold_min is None
    assert lv.exits.use_underlying_levels


def test_ema20_needs_twenty_candles():
    f = _day("2026-10-05")
    e = QQQ15Min0DTE().flags(f)["ema"]
    assert e.iloc[:19].isna().all() and e.iloc[19:].notna().all()


# ------------------------------------------------------------ look-ahead
def _synthetic_days(n_days=4, seed=7):
    rng = np.random.default_rng(seed)
    days = []
    for i, d in enumerate(pd.bdate_range("2026-10-05", periods=n_days)):
        f = _day(str(d.date()))
        steps = rng.normal(0, 0.35, len(f)).cumsum() + 100.0
        f["open"] = np.r_[100.0, steps[:-1]]
        f["close"] = steps
        f["high"] = np.maximum(f["open"], f["close"]) + rng.uniform(0.05, 0.6, len(f))
        f["low"] = np.minimum(f["open"], f["close"]) - rng.uniform(0.05, 0.6, len(f))
        f.drop(columns="vwap", inplace=True)  # recomputed inside the strategy
        days.append(f)
    return pd.concat(days)


@pytest.mark.parametrize("variant", ["literal", "first", "pocket", "confirm"])
def test_no_lookahead_synthetic(variant):
    f = _synthetic_days()
    full = _sig(f, variant=variant)
    assert (full["signal"] != 0).sum() > 0
    rng = np.random.default_rng(1)
    for cut in (5, 20, 26, 40, 60, 77, len(f) - 1):
        g = f.copy()
        later = g.index[cut:]
        g.loc[later, ["open", "high", "low", "close"]] += rng.normal(0, 2.0, (len(later), 1))
        g.loc[later, "high"] += 3.0
        g.loc[later, "low"] -= 3.0
        for h in (g, f.iloc[:cut]):
            s = _sig(h, variant=variant)
            pd.testing.assert_frame_equal(s.iloc[:cut], full.iloc[:cut])


# ------------------------------------------------------------ engine
def test_engine_fills_put_at_next_open_and_stops_beyond_the_wick():
    f = pd.concat([_day("2026-10-05", px=600.0, pmh=601.0, pml=599.0),
                   _day("2026-10-06", px=600.0, pmh=601.0, pml=599.0)])
    f["vix_prev"] = 0.20
    t = _bar(f, "10:00", o=600.5, h=601.30, l=600.40, c=600.60, date="2026-10-05")
    nxt = t + pd.Timedelta(minutes=15)
    f.loc[nxt, ["open", "high", "low", "close"]] = [600.55, 600.70, 600.40, 600.50]
    t_stop = nxt + pd.Timedelta(minutes=15)
    f.loc[t_stop, ["open", "high", "low", "close"]] = [600.50, 601.50, 600.40, 601.40]  # through u_stop
    strat = QQQ15Min0DTE({"variant": "literal"})
    cfg = BotConfig()
    cfg.risk.starting_equity = 1450.0
    r = run_backtest(f, None, None, strat, cfg, features=f)
    tr = r.trades
    assert len(tr) == 1
    row = tr.iloc[0]
    assert row["direction"] == -1
    assert row["entry_time"] == nxt and row["S_entry"] == pytest.approx(600.55)
    assert row["exit_time"] == t_stop and row["reason"] == "stop"
    assert row["cost"] <= 0.15 * 1450.0 + 1e-9  # owner's ramp: 15% at $1,450
    # strike: at the money or 1-2 strikes out of the money (puts: K <= ceil(S))
    assert 598.0 <= row["strike"] <= 601.0


# ------------------------------------------------------------ real data
@lru_cache(maxsize=1)
def _real():
    from bot.data import load_daily, load_intraday, load_vol_index
    from bot.indicators import build_features
    from bot.premarket import add_premarket_levels, load_extended, premarket_levels

    bars = load_intraday("QQQ", "15m")
    f = build_features(bars, load_daily("QQQ"), load_vol_index("VXN"), 15)
    return add_premarket_levels(f, premarket_levels(load_extended("QQQ", "15m")))


@pytest.mark.parametrize("variant", ["literal", "first", "pocket", "confirm"])
def test_real_15m_rules_by_brute_force_and_no_lookahead(variant):
    f = _real()
    s = _sig(f, variant=variant)
    sig = s["signal"].to_numpy()
    assert (sig != 0).sum() > 0
    for i in np.flatnonzero(sig):
        ts = f.index[i]
        r = f.iloc[i]
        end = (ts + pd.Timedelta(minutes=15)).time()
        assert pd.Timestamp("09:45").time() <= end <= pd.Timestamp("15:15").time()
        if sig[i] < 0:
            assert r["high"] > r["pmh"] and r["close"] < r["pmh"]
            assert s["u_stop"].iloc[i] == pytest.approx(r["high"] + 0.05)
            assert s["u_target"].iloc[i] < r["close"]
        else:
            assert r["low"] < r["pml"] and r["close"] > r["pml"]
            assert s["u_target"].iloc[i] > r["close"]
        day = f[f.index.date == ts.date()]
        before = day[day.index < ts]
        if variant in ("first", "confirm", "pocket"):
            if sig[i] < 0:
                assert not ((before["high"] > before["pmh"]) & (before["close"] < before["pmh"])).any()
            else:
                assert not ((before["low"] < before["pml"]) & (before["close"] > before["pml"])).any()
        if variant == "pocket":
            if sig[i] < 0:
                assert day["open"].iloc[0] < r["pmh"] and not (before["high"] > before["pmh"]).any()
            else:
                assert day["open"].iloc[0] > r["pml"] and not (before["low"] < before["pml"]).any()
    # no look-ahead: features cut after several signal bars give the same earlier rows
    for i in list(np.flatnonzero(sig)[:: max(1, (sig != 0).sum() // 4)]) + [len(f) // 2]:
        cut = int(i) + 1
        pd.testing.assert_frame_equal(_sig(f.iloc[:cut], variant=variant), s.iloc[:cut])
