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


def _research():
    """The rules before the owner's 25% drawdown floor and bet ramp (floor
    at 50% of the high, Kelly sizing): many more trades, so the mechanics
    (labels, rule 10, account_start) can be checked on a big sample."""
    from bot.config import BotConfig

    cfg = BotConfig()
    cfg.risk.floor_peak_fraction, cfg.risk.bet_ramp_min = 0.5, None
    return cfg


@lru_cache(maxsize=1)
def _full_research():
    s = GrowthFixed(config=_research())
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
    s, sig = _full_research()

    class Frozen(GrowthFixed):
        def generate(self, ff):
            return sig.loc[ff.index]

    cfg = _research()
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


# ------------------------------------------------ engine settings from config
def test_engine_settings_come_from_config():
    from datetime import time

    from bot.config import BotConfig

    cfg = BotConfig()
    cfg.execution.commission_per_contract, cfg.execution.fees_per_contract = 1.00, 0.05
    cfg.execution.strike_increment = 0.5
    cfg.risk.flatten_time = time(15, 30)
    cfg.risk.first_entry_time, cfg.risk.last_entry_time = time(10, 0), time(15, 0)
    s = GrowthFixed(config=cfg)
    assert s.fee == pytest.approx(1.05)
    assert s.inc == 0.5
    assert s.flat_min == 15 * 60 + 30
    assert (s.entry_min, s.entry_max) == (600, 900)
    # one premium band for the engine overrides and the labels
    assert s.band == (s.risk_overrides["fraction_min_premium"], s.risk_overrides["fraction_max_premium"])
    d = GrowthFixed()
    assert d.fee == pytest.approx(0.68) and d.inc == 1.0 and d.flat_min == 945
    assert (d.entry_min, d.entry_max) == (585, 915)
    # the strike grid follows strike_increment like backtest.pick_contract
    assert GrowthFixed._strike(100.3, -2, True, 0.5) == pytest.approx(99.0)
    assert GrowthFixed._strike(100.3, -2, False, 0.5) == pytest.approx(101.5)


def test_fee_and_flatten_change_the_labels():
    """Labels read the fee and the flatten time from the config."""
    from datetime import time

    from bot.config import BotConfig

    f = _data()[3]
    s0, _ = _full()
    T = s0.table
    k = [T["strike_k"].to_numpy()]
    base = s0._labels(f, T, k, 60)[0]
    cfg = BotConfig()
    cfg.execution.commission_per_contract = 5.0
    hi_fee = GrowthFixed(config=cfg)._labels(f, T, k, 60)[0]
    ok = np.isfinite(base) & np.isfinite(hi_fee)
    assert ok.sum() > 20 and (hi_fee[ok] < base[ok]).all()
    cfg2 = BotConfig()
    cfg2.risk.flatten_time = time(14, 30)
    early = GrowthFixed(config=cfg2)._labels(f, T, k, 60)[0]
    both = np.isfinite(base) & np.isfinite(early)
    assert (np.abs(early[both] - base[both]) > 1e-12).any()


# ------------------------------------------------------- small-account rule
def test_every_signal_buys_one_contract_within_the_floor():
    """Owner's rules: each emitted signal bets the ramp's share of the paper
    equity (15% at $1,500 -> 25% at $10,000), one contract of that buys its
    strike, and premium + 2 fees fit above max($950, 75% x paper peak)."""
    from bot.backtest import OptionPricer
    from bot.config import ExecutionConfig

    f = _data()[3]
    s, sig = _full()
    T = s.table[s.table["traded"]]
    assert len(T) >= 10
    rc = s.config.risk
    assert rc.floor_peak_fraction == 0.75 and rc.bet_ramp_min == 0.15
    pr = OptionPricer(ExecutionConfig(iv_multiplier=1.0, slippage=0.03))
    close, iv = f["close"].to_numpy(float), f["vix_prev"].to_numpy(float)
    mod = (f.index.hour * 60 + f.index.minute).to_numpy()
    for _, t in T.iterrows():
        i, call = int(t["i"]), t["dir"] > 0
        K = GrowthFixed._strike(close[i], int(t["strike_k"]), call, s.inc)
        ask = pr.ask(close[i], K, float(16 * 60 - mod[i] - 60), iv[i], call)
        assert s.band[0] <= ask <= s.band[1]
        assert t["bet"] == pytest.approx(rc.bet_ramp(t["paper_equity"]))
        assert 0.15 - 1e-12 <= t["bet"] <= 0.25 + 1e-12
        assert ask * 100 + s.fee <= t["bet"] * t["paper_equity"] + 1e-9
        assert ask * 100 + 2 * s.fee <= t["paper_equity"] - max(950.0, 0.75 * t["paper_peak"]) + 1e-9
        assert t["strike_k"] >= t["k_model"]  # never deeper than the model's depth
    # signals with a bet but no affordable strike are dropped, never emitted tiny
    on = sig["signal"].to_numpy() != 0
    assert on.sum() == len(T)


def test_account_below_the_floor_emits_nothing():
    from bot.config import BotConfig

    cfg = BotConfig()
    cfg.risk.starting_equity = 900.0  # below the $950 floor: no room for any trade
    s = GrowthFixed(config=cfg)
    sig = s.generate(_data()[3])
    assert (sig["signal"] == 0).all() and (sig["size_frac"] == 0).all()
    assert (s.table["bet_model"] > 0).any()  # the model wanted to trade


def test_small_account_still_trades_after_mid_2025():
    """The judge's defect: a $1,500 account picked strikes it could not buy and
    stopped trading. The paper account now steps toward the money instead.
    (Research rules; under the owner's 25% floor the account stops once it
    is ~25% below its high, by design.)"""
    s, sig = _full_research()
    on = sig.index[sig["signal"].to_numpy() != 0]
    assert (on >= pd.Timestamp("2025-07-01", tz=on.tz)).sum() >= 3


def test_refuses_non_hourly_bars():
    f = _data()[3].iloc[:400].copy()
    f.index = f.index[0] + pd.to_timedelta(np.arange(len(f)) * 5, unit="min")
    sig = GrowthFixed().generate(f)
    assert (sig["signal"] == 0).all()


def test_registered_as_growth():
    from bot.strategies import REGISTRY

    assert REGISTRY["growth"] is GrowthFixed
    assert REGISTRY["growth_fixed"] is GrowthFixed


def test_account_start_restarts_the_paper_account():
    """A $1,500 account opened mid-2025: the paper account restarts at
    starting_equity that day, so strikes are sized for $1,500, not for the
    paper account grown since 2024 (which made late starts never trade)."""
    f = _data()[3]
    s = GrowthFixed({"account_start": "2025-07-01"}, config=_research())
    sig = s.generate(f)
    T = s.table
    after = T[T["date"] >= pd.Timestamp("2025-07-01")]
    assert after["paper_equity"].iloc[0] == pytest.approx(1500.0)
    assert after["paper_peak"].iloc[0] == pytest.approx(1500.0)
    assert after["traded"].sum() >= 1
    # before the start nothing changes
    _, full = _full_research()
    pre = np.asarray(f.index < pd.Timestamp("2025-07-01", tz=f.index.tz))
    np.testing.assert_array_equal(sig["signal"].to_numpy()[pre], full["signal"].to_numpy()[pre])


def test_account_start_list_restarts_on_each_date_and_late_month_is_affordable():
    """account_start may be a list (the gauntlet passes every month start): the
    paper account restarts at starting_equity on the first candidate day >= each
    date. A backtest of one late month with account_start = its first day only
    emits signals a $1,500 account can buy (the default paper account has grown
    since 2024 and picks strikes $1,500 cannot afford, so the engine skips them)."""
    from bot.backtest import OptionPricer, run_backtest
    from bot.config import BotConfig, ExecutionConfig

    bars, daily, vxn, f = _data()
    starts = ["2026-09-01", "2026-10-01"]
    s = GrowthFixed({"account_start": starts}, config=_research())
    s.generate(f)
    T = s.table
    for d in starts:
        first = T[T["date"] >= pd.Timestamp(d)].iloc[0]
        assert first["paper_equity"] == pytest.approx(1500.0)
        assert first["paper_peak"] == pytest.approx(1500.0)
    # one date == a one-element list
    s1 = GrowthFixed({"account_start": "2026-10-01"}, config=_research())
    r1 = run_backtest(bars, daily, vxn, s1, _research(), "2026-10-01", "2026-10-31", features=f)
    s2 = GrowthFixed({"account_start": ["2026-10-01"]}, config=_research())
    s2.generate(f)
    np.testing.assert_array_equal(s1.table["bet"].to_numpy(), s2.table["bet"].to_numpy())
    # every signal emitted in the month: one contract fits bet x $1,500
    pr = OptionPricer(ExecutionConfig(iv_multiplier=1.0, slippage=0.03))
    close, iv = f["close"].to_numpy(float), f["vix_prev"].to_numpy(float)
    mod = (f.index.hour * 60 + f.index.minute).to_numpy()
    M = s1.table[(s1.table["date"] >= pd.Timestamp("2026-10-01")) & s1.table["traded"]]
    assert len(M) >= 1
    for _, t in M.iterrows():
        i, call = int(t["i"]), t["dir"] > 0
        K = GrowthFixed._strike(close[i], int(t["strike_k"]), call, s1.inc)
        ask = pr.ask(close[i], K, float(16 * 60 - mod[i] - 60), iv[i], call)
        assert ask * 100 + s1.fee <= t["bet"] * 1500.0 + 1e-9
    assert int(r1.metrics.get("trades", 0)) >= 1
    # the default (data-start) paper account has grown well past $1,500 by then
    s0, _ = _full_research()
    late = s0.table[s0.table["date"] >= pd.Timestamp("2026-10-01")]
    assert late["paper_equity"].iloc[0] > 1500.0


def test_scripts_pass_account_start_and_config(monkeypatch):
    """scripts/run_backtest.py builds GrowthFixed with account_start = --start and
    the run's config (--equity); the gauntlet restarts the paper account at its
    equity on every month start it runs, then restores the strategy."""
    from scripts import gauntlet
    from scripts import run_backtest as rb

    seen = {}

    def fake_run_backtest(bars, daily, vxn, strat, cfg, start, end, **kw):
        seen.update(strat=strat, cfg=cfg, start=start)

        class R:
            metrics: dict = {}

        return R()

    monkeypatch.setattr(rb, "run_backtest", fake_run_backtest)
    monkeypatch.setattr(sys, "argv", ["run_backtest", "--strategy", "growth", "--start", "2026-10-01",
                                      "--end", "2026-10-31", "--equity", "2000"])
    rb.main()
    st = seen["strat"]
    assert isinstance(st, GrowthFixed)
    assert st.params["account_start"] == "2026-10-01"
    assert st.config is seen["cfg"] and st.config.risk.starting_equity == 2000.0

    calls = []

    class Rec(GrowthFixed):
        def generate(self, ff):
            calls.append((list(self.params["account_start"]), self.config.risk.starting_equity))
            return super().generate(ff)

    g = Rec()
    gauntlet.run_gauntlet(g, split="holdout", equity=1500.0)
    months = [m.start_time.strftime("%Y-%m-%d") for m in pd.period_range("2025-09", "2026-11", freq="M")]
    assert calls == [(months, 1500.0)]
    T = g.table
    for d in months:
        day = T[T["date"] >= pd.Timestamp(d)]
        if len(day):
            assert day["paper_equity"].iloc[0] == pytest.approx(1500.0)
    assert g.params["account_start"] is None  # restored


def test_kelly_sizing_is_capped_by_the_ramp_like_the_engine():
    """sizing="kelly": the engine caps size_frac at the bet ramp, so rule 10
    must size strikes with the same cap (else it emits signals the engine
    cannot buy)."""
    s = GrowthFixed({"sizing": "kelly"})
    s.generate(_data()[3])
    T = s.table[s.table["traded"]]
    rc = s.config.risk
    assert len(T) >= 1
    for _, t in T.iterrows():
        assert t["bet"] <= rc.bet_ramp(t["paper_equity"]) + 1e-12
        assert t["bet"] <= t["bet_model"] + 1e-12
