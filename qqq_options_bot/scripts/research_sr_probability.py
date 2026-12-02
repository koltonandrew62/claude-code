"""Research script for the sr_probability strategy. Reproduces every number
in results/sr_probability.json.

    cd qqq_options_bot && python scripts/research_sr_probability.py [--train-only]

Protocol
--------
* TRAIN = 2024-01-04..2025-06-30, TEST = 2025-07-01..2026-12-01 (1h bars).
* Diagnosis of the sr_trend baseline and the event study that set the
  strategy's direction rule use TRAIN data only (plus pre-2024 daily bars for
  an out-of-period check of the direction rule).
* Parameters are chosen on TRAIN only with one grid of 36 combinations
  (hold x stop distance x target mode x EV threshold), each run with a cash
  account at iv_multiplier 1.0 and 0.7. Score = mean over the two IVs of
  log(final / start equity). The pick is the best plateau score (average of a
  combination and its one-step neighbours), not the single best point.
* TEST is then run once with the chosen parameters and reported as-is, with
  the full period and the 5-minute check (2026-09-08..2026-12-01), at
  iv_multiplier 1.0 and 0.7, account "cash" (headline) and "none".
* Features are built on the full data set and start/end are passed to
  run_backtest so indicators are warmed up.
* The strategy's EV gate prices options with the same ExecutionConfig as the
  engine (as a live bot would see the real quotes).
"""
from __future__ import annotations

import argparse
import itertools
import json
import math
import sys
import time
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from bot.backtest import OptionPricer, run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features, daily_levels, nearest_levels  # noqa: E402
from bot.strategies.base import ExitRules, Strategy  # noqa: E402
from bot.strategies.sr_probability import DEFAULTS, SRProbability  # noqa: E402
from bot.strategies.sr_trend import SRTrend  # noqa: E402

TRAIN = ("2024-01-04", "2025-06-30")
TEST = ("2025-07-01", "2026-12-01")
FULL = ("2024-01-04", "2026-12-01")
CHECK5 = ("2026-09-08", "2026-12-01")
START_EQ = 1500.0
OUT = ROOT / "results" / "sr_probability.json"
METRIC_KEYS = [
    "avg_yearly_return_pct", "yearly_return_pct", "cagr_pct", "total_return_pct", "max_drawdown_pct",
    "sharpe", "trades", "win_rate_pct", "profit_factor", "avg_win", "avg_loss", "final_equity",
    "avg_trades_per_active_day", "max_trades_in_a_day", "exit_reasons", "tiers_used", "trading_days",
]

# The grid (36 combinations). Everything else stays at DEFAULTS.
GRID = {
    "hold_min": [60, 120, 240],
    "stop_atr": [0.25, 0.75],
    "target": ["level", "none"],
    "min_ev": [-9.0, 0.10, 0.30],  # -9 = gate off
}
IVS = (1.0, 0.7)


def make_cfg(account: str = "cash", iv: float = 1.0, equity: float = START_EQ, cap: float | None = None) -> BotConfig:
    cfg = BotConfig()
    cfg.risk.account_type = account
    cfg.risk.starting_equity = equity
    cfg.execution.iv_multiplier = iv
    if cap is not None:
        cfg.risk.max_capital_pct = cap
    return cfg


def metrics(res) -> dict:
    return {k: res.metrics.get(k) for k in METRIC_KEYS}


def log_growth(res) -> float:
    fe = res.metrics.get("final_equity", START_EQ)
    return math.log(max(fe, 1.0) / START_EQ)


class Data:
    def __init__(self):
        self.daily = load_daily("QQQ")
        self.vol = load_vol_index("VXN")
        self.bars = {iv: load_intraday("QQQ", iv) for iv in ("1h", "5m")}
        self.feat = {k: build_features(b, self.daily, self.vol, interval_minutes(b)) for k, b in self.bars.items()}

    def run(self, strat_or_params, interval="1h", account="cash", iv=1.0, span=TRAIN, equity=START_EQ, cap=None,
            features=None):
        cfg = make_cfg(account, iv, equity, cap)
        if isinstance(strat_or_params, Strategy):
            strat = strat_or_params
        else:
            strat = SRProbability(strat_or_params, exe=cfg.execution)
        f = features if features is not None else self.feat[interval]
        return run_backtest(self.bars[interval], self.daily, self.vol, strat, cfg, span[0], span[1], features=f)


# ----------------------------------------------------------------- diagnosis
class _Mask(Strategy):
    """Research helper: fixed boolean call/put masks, fixed exits."""

    def __init__(self, call, put, exits, tiers):
        super().__init__(name="mask", exits=exits, tier_order=tiers)
        self.c, self.p = np.asarray(call, bool), np.asarray(put, bool)

    def generate(self, f):
        out = pd.DataFrame(index=f.index)
        out["signal"] = np.where(self.c, 1, np.where(self.p, -1, 0))
        return out


def per_trade(D: Data, call, put, hold, iv, tiers=("atm", "mid", "low", "cheap"), span=TRAIN):
    """Per-trade economics with no account limits (huge equity, no cap, no broker rule)."""
    ex = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=hold, use_underlying_levels=False, exit_on_opposite=False)
    f = D.feat["1h"]
    s = _Mask(pd.Series(call, index=f.index).fillna(False), pd.Series(put, index=f.index).fillna(False), ex, tiers)
    r = D.run(s, "1h", "none", iv, span, equity=1e7, cap=1.0)
    t = r.trades
    if len(t) == 0:
        return {"n": 0}
    ret = t.pnl / t.cost
    dS = (t.S_exit - t.S_entry) * t.direction / t.S_entry * 1e4
    return {"n": int(len(t)), "mean_ret_on_premium": round(float(ret.mean()), 3),
            "median_ret": round(float(ret.median()), 3), "win_rate": round(float((ret > 0).mean()), 3),
            "mean_qqq_move_bp": round(float(dS.mean()), 1)}


def diagnose(D: Data) -> dict:
    out = {}
    # 1) the baseline as shipped
    for acct in ("cash", "none"):
        r = D.run(SRTrend(), "1h", acct, 1.0, FULL)
        out[f"sr_trend_full_{acct}_iv10"] = metrics(r)
    r = D.run(SRTrend(), "1h", "cash", 1.0, TRAIN)
    out["sr_trend_train_cash_iv10"] = metrics(r)
    t = D.run(SRTrend(), "1h", "cash", 1.0, FULL).trades
    t["otm"] = (t.strike - t.S_entry) * t.direction
    out["sr_trend_trade_profile"] = {
        "mean_strikes_otm": round(float(t.otm.mean()), 2),
        "stopped_out": int((t.reason == "stop").sum()),
        "stopped_out_while_qqq_moved_in_favour": int(((t.reason == "stop") & ((t.S_exit - t.S_entry) * t.direction > 0)).sum()),
        "mean_qqq_move_bp_on_stops": round(float((((t.S_exit - t.S_entry) * t.direction / t.S_entry * 1e4)[t.reason == "stop"]).mean()), 1),
    }
    # 2) cost of carry: buy every day at a fixed time, hold to the flatten (no stops), TRAIN
    f = D.feat["1h"]
    hm = f.index.hour * 60 + f.index.minute
    carry = {}
    for iv in IVS:
        for tiers in (("atm",), ("cheap",)):
            for d in (1, -1):
                m = pd.Series(hm == 570, index=f.index)
                none = pd.Series(False, index=f.index)
                res = per_trade(D, m if d > 0 else none, m if d < 0 else none, None, iv, tiers)
                carry[f"iv{iv}_{tiers[0]}_{'call' if d > 0 else 'put'}_10:30_to_flatten"] = res
    out["carry_buy_at_1030_hold_to_1530_train"] = carry
    # 3) realized intraday vol vs VXN (TRAIN)
    tr = f[f.index < pd.Timestamp(TRAIN[1], tz=f.index.tz) + pd.Timedelta(days=1)]
    lr = np.log(tr.close / tr.open)
    day = pd.DataFrame({"rv": (lr ** 2).groupby(tr.date).sum(), "vxn": tr.vix_prev.groupby(tr.date).first()})
    out["train_intraday_realized_vol_over_vxn"] = round(float(np.sqrt(day.rv.mean() * 252) / day.vxn.mean()), 3)
    # 4) event study: next-hour option P&L after bullish / bearish S/R reactions, by daily regime (TRAIN)
    c, o, atr = f.close, f.open, f.atr
    ok = (hm >= 570) & (hm <= 810)
    lv = nearest_levels(f)
    bull = (((f.low - lv.support) <= 0.5 * atr) & (c > o) & (c > lv.support))
    bear = (((lv.resistance - f.high) <= 0.5 * atr) & (c < o) & (c < lv.resistance))
    for L in ["pdh", "pdl", "pdc", "pivot", "r1", "s1", "orh", "orl", "vwap", "swing_high", "swing_low"]:
        bull |= ((f.low < f[L]) & (c > f[L]) & (c > o)) | ((c > f[L]) & (c.shift(1) <= f[L].shift(1)) & (c > o))
        bear |= ((f.high > f[L]) & (c < f[L]) & (c < o)) | ((c < f[L]) & (c.shift(1) >= f[L].shift(1)) & (c < o))
    bull, bear = bull.fillna(False) & ok, bear.fillna(False) & ok
    none = pd.Series(False, index=f.index)
    regimes = {"daily_up(db>=1)": f.daily_bias >= 1, "daily_flat(db=0)": f.daily_bias == 0,
               "daily_down(db<=-1)": f.daily_bias <= -1}
    ev = {}
    for name, rg in regimes.items():
        for side, mc, mp in (("call_after_bullish_SR", bull & rg, none), ("put_after_bearish_SR", none, bear & rg)):
            ev[f"{side} | {name}"] = {f"iv{iv}": per_trade(D, mc, mp, 60, iv) for iv in IVS}
    halves = {"2024H1": ("2024-01-04", "2024-06-30"), "2024H2": ("2024-07-01", "2024-12-31"),
              "2025H1": ("2025-01-01", "2025-06-30")}
    for hname, span in halves.items():
        ev[f"call_after_bullish_SR | daily_down | {hname}"] = {
            f"iv{iv}": per_trade(D, bull & regimes["daily_down(db<=-1)"], none, 60, iv, span=span) for iv in IVS}
    out["event_study_train_1h_hold"] = ev
    # 5) the direction rule on pre-2024 daily bars (out of period): open-to-close on daily_bias<=-1 days
    d = D.daily.join(daily_levels(D.daily))
    d["db"] = np.sign(d.pdc - d.d_ema20) + np.sign(d.d_ema20 - d.d_ema50)
    d["oc_bp"] = (d.close / d.open - 1) * 1e4
    hist = {}
    for era, (s, e) in {"2000-2009": ("2000", "2009-12-31"), "2010-2019": ("2010", "2019-12-31"),
                        "2020-2023": ("2020", "2023-12-31")}.items():
        y = d.loc[s:e].dropna(subset=["d_ema50"])
        for k, m in {"db<=-1": y.db <= -1, "db>=1": y.db >= 1}.items():
            z = y.oc_bp[m]
            hist[f"{era} {k}"] = {"days": int(len(z)), "mean_open_to_close_bp": round(float(z.mean()), 1),
                                  "t": round(float(z.mean() / z.std() * np.sqrt(len(z))), 2)}
    out["daily_pre2024_open_to_close_by_daily_bias"] = hist
    return out


# ---------------------------------------------------------------------- grid
def grid_combos():
    keys = list(GRID)
    return keys, [dict(zip(keys, v)) for v in itertools.product(*GRID.values())]


def neighbours(combo: dict, keys) -> list[dict]:
    out = []
    for k in keys:
        vals = GRID[k]
        i = vals.index(combo[k])
        for j in (i - 1, i + 1):
            if 0 <= j < len(vals):
                n = dict(combo)
                n[k] = vals[j]
                out.append(n)
    return out


def key_of(c: dict) -> str:
    return json.dumps(c, sort_keys=True)


def run_grid(D: Data) -> tuple[dict, list]:
    keys, combos = grid_combos()
    rows = []
    for c in combos:
        row = {"params": c}
        for iv in IVS:
            r = D.run(c, "1h", "cash", iv, TRAIN)
            m = r.metrics
            row[f"iv{iv}"] = {"avg_yearly_return_pct": m.get("avg_yearly_return_pct"), "final_equity": m.get("final_equity"),
                              "max_drawdown_pct": m.get("max_drawdown_pct"), "trades": m.get("trades"),
                              "win_rate_pct": m.get("win_rate_pct"), "profit_factor": m.get("profit_factor"),
                              "log_growth": round(log_growth(r), 4)}
        row["score"] = round(float(np.mean([row[f"iv{iv}"]["log_growth"] for iv in IVS])), 4)
        rows.append(row)
        print(f"  {c} -> score {row['score']:+.3f} | iv1.0 {row['iv1.0']['avg_yearly_return_pct']}% "
              f"n={row['iv1.0']['trades']} | iv0.7 {row['iv0.7']['avg_yearly_return_pct']}% n={row['iv0.7']['trades']}",
              flush=True)
    by = {key_of(r["params"]): r for r in rows}
    for r in rows:
        nb = [by[key_of(n)]["score"] for n in neighbours(r["params"], keys)]
        r["plateau"] = round(float(np.mean([r["score"]] + nb)), 4)
    best = max(rows, key=lambda r: (r["plateau"], r["score"]))
    return best, rows


# --------------------------------------------------------------- evaluations
def iv_stress_features(D: Data, interval: str) -> pd.DataFrame:
    """Stress test: IV that reacts to realized volatility.

    The engine prices every bar of a day with yesterday's VXN, while real 0DTE
    IV is repriced intraday. Here vix_prev is replaced by
    max(VXN_prev, trailing 14-hour Parkinson realized vol / 0.7), so the
    engine's IV at multiplier 0.7 is never below recent realized vol.
    """
    f = D.feat[interval].copy()
    iv_min = interval_minutes(D.bars[interval])
    pk = (np.log(f.high / f.low) ** 2) / (4 * math.log(2))
    nb = max(int(round(840 / iv_min)), 3)
    rv_ann = np.sqrt(pk.rolling(nb, min_periods=3).mean() / iv_min * 390 * 252)
    f["vix_prev"] = np.maximum(f["vix_prev"], (rv_ann / 0.7).fillna(0))
    return f


def trade_rows(t: pd.DataFrame) -> list[dict]:
    rows = []
    for _, x in t.iterrows():
        rows.append({"entry": str(x.entry_time), "exit": str(x.exit_time), "side": "call" if x.direction > 0 else "put",
                     "strike": x.strike, "strikes_otm": round(float((x.strike - x.S_entry) * x.direction), 2),
                     "contracts": int(x.contracts), "tier": x.tier, "entry_px": x.entry_px, "exit_px": x.exit_px,
                     "pnl": round(float(x.pnl), 2), "reason": x.reason, "qqq_entry": round(float(x.S_entry), 2),
                     "qqq_at_exit_bar_extreme": round(float(x.S_exit), 2)})
    return rows


def day_report(D: Data, params: dict, day: str) -> dict:
    """What the strategy did on one day, why, and what it would have done with the EV gate off."""
    out = {}
    for interval in ("1h", "5m"):
        for iv in IVS:
            out[f"{interval}_iv{iv}"] = trade_rows(D.run(params, interval, "cash", iv, (day, day)).trades)
            # signal rows of that day with the gate's numbers (gate off to show every setup)
            cfg = make_cfg(iv=iv)
            sig = SRProbability({**params, "min_ev": -9.0}, exe=cfg.execution).generate(D.feat[interval])
            fd = D.feat[interval].date == pd.Timestamp(day)
            rows = sig[fd & (sig.signal != 0)]
            out[f"{interval}_iv{iv}_setups"] = [
                {"signal_bar": str(ts), "ev": round(float(r.ev), 3), "p_target": round(float(r.p_target), 3),
                 "u_target": round(float(r.u_target), 2), "u_stop": round(float(r.u_stop), 2),
                 "passes_gate": bool(r.ev >= params["min_ev"])} for ts, r in rows.head(8).iterrows()]
            out[f"{interval}_iv{iv}_gate_off_what_if"] = trade_rows(
                D.run({**params, "min_ev": -9.0}, interval, "cash", iv, (day, day)).trades)
    f = D.feat["1h"]
    fd = f[f.date == pd.Timestamp(day)]
    out["context"] = {"daily_bias": float(fd.daily_bias.iloc[0]) if len(fd) else None,
                      "vxn_prev": float(fd.vix_prev.iloc[0]) if len(fd) else None}
    return out


def pricer_check() -> dict:
    """The strategy's vectorized quotes must equal backtest.OptionPricer."""
    rng = np.random.default_rng(0)
    worst = 0.0
    for iv in IVS:
        cfg = make_cfg(iv=iv)
        s = SRProbability(exe=cfg.execution)
        pr = OptionPricer(cfg.execution)
        for _ in range(300):
            S = rng.uniform(400, 700)
            K = round(S + rng.uniform(-8, 8))
            mins = rng.uniform(1, 380)
            vx = rng.uniform(0.12, 0.6)
            call = bool(rng.integers(0, 2))
            b1 = pr.bid(S, K, mins, vx, call)
            b2 = float(s._quote(np.array([S]), K, np.array([mins]), vx, call, "bid")[0])
            a1 = pr.ask(S, K, mins, vx, call)
            a2 = float(s._quote(np.array([S]), K, np.array([mins]), vx, call, "ask")[0])
            worst = max(worst, abs(b1 - b2), abs(a1 - a2))
    return {"max_abs_diff_dollars": worst}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-only", action="store_true")
    a = ap.parse_args()
    t0 = time.time()
    D = Data()
    report: dict = {"strategy": "sr_probability"}
    print("pricer check ...", flush=True)
    report["pricer_check"] = pricer_check()
    print(report["pricer_check"], flush=True)
    print("diagnosis (TRAIN / baseline) ...", flush=True)
    report["diagnosis"] = diagnose(D)
    print(json.dumps(report["diagnosis"]["sr_trend_trade_profile"]), flush=True)
    print("grid on TRAIN ...", flush=True)
    best, rows = run_grid(D)
    params = {**DEFAULTS, **best["params"]}
    report["selection"] = {
        "objective": "mean over iv_multiplier {1.0, 0.7} of log(final_equity/1500) on TRAIN, cash account; "
                     "pick = best plateau (mean of the point and its one-step neighbours)",
        "grid": GRID, "n_combinations": len(rows), "chosen_grid_point": best["params"],
        "chosen_score": best["score"], "chosen_plateau": best["plateau"], "rows": rows,
    }
    report["chosen"] = {"params": params,
                        "exits": asdict(SRProbability(params).exits),
                        "tier_order": list(SRProbability(params).tier_order)}
    print("chosen:", best["params"], "score", best["score"], "plateau", best["plateau"], flush=True)
    res = {}
    res["train_cash_iv10"] = metrics(D.run(params, "1h", "cash", 1.0, TRAIN))
    res["train_cash_iv07"] = metrics(D.run(params, "1h", "cash", 0.7, TRAIN))
    if not a.train_only:
        print("TEST (run once) / FULL / 5m ...", flush=True)
        for span_name, span in (("test", TEST), ("full", FULL)):
            for acct in ("cash", "none"):
                for iv in IVS:
                    res[f"{span_name}_{acct}_iv{str(iv).replace('.', '')}"] = metrics(D.run(params, "1h", acct, iv, span))
        for acct in ("cash", "none"):
            for iv in IVS:
                res[f"check_5m_{acct}_iv{str(iv).replace('.', '')}"] = metrics(D.run(params, "5m", acct, iv, CHECK5))
        # same 60 days on 1h bars, for comparison with the 5m check
        for iv in IVS:
            res[f"check_1h_same_days_cash_iv{str(iv).replace('.', '')}"] = metrics(D.run(params, "1h", "cash", iv, CHECK5))
        # stress: IV reacts to realized vol (see iv_stress_features)
        for span_name, span in (("train", TRAIN), ("test", TEST)):
            for iv in IVS:
                res[f"stress_ivfloor_{span_name}_cash_iv{str(iv).replace('.', '')}"] = metrics(
                    D.run(params, "1h", "cash", iv, span, features=iv_stress_features(D, "1h")))
        # margin account (PDT: 3 day trades / 5 days) for reference
        res["test_margin_iv10"] = metrics(D.run(params, "1h", "margin", 1.0, TEST))
        report["day_2026_12_01"] = day_report(D, params, "2026-12-01")
        # TEST trade lists (reported, not used for any choice)
        report["test_trades"] = {f"cash_iv{iv}": trade_rows(D.run(params, "1h", "cash", iv, TEST).trades) for iv in IVS}
    report["results"] = res
    report["runtime_sec"] = round(time.time() - t0, 1)
    OUT.parent.mkdir(exist_ok=True)
    if not a.train_only:
        OUT.write_text(json.dumps(report, indent=2, default=str))
        print(f"wrote {OUT}")
    else:
        print(json.dumps(res, indent=1, default=str))
    for k, v in res.items():
        print(f"{k:38s} avg/yr {v.get('avg_yearly_return_pct')}  dd {v.get('max_drawdown_pct')}  n {v.get('trades')} "
              f" win {v.get('win_rate_pct')}  pf {v.get('profit_factor')}  final {v.get('final_equity')}")


if __name__ == "__main__":
    main()
