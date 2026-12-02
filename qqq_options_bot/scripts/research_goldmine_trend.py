"""Research script for the goldmine_trend strategy. Reproduces every number
in results/goldmine_trend.json.

    cd qqq_options_bot && python scripts/research_goldmine_trend.py

Protocol
--------
* TRAIN = 2024-01-04..2025-06-30, TEST = 2025-07-01..2026-12-01 (1h bars).
* Parameters are chosen on TRAIN only, in two small grids (48 + 12 = 60
  combinations), scored by the mean of log(final / start equity) over
  iv_multiplier 1.0 and 0.7 with a cash account. The pick is the best
  "plateau" score (average of a combination and its one-step neighbours),
  not the single best point.
* TEST is then run once with the chosen parameters and reported as-is,
  together with the full period and the 5-minute check
  (2026-09-08..2026-12-01), at iv_multiplier 1.0 and 0.7, account "cash"
  (headline) and "none".
* `--train-only` runs just the TRAIN grids (no TEST numbers are produced).
* Features are built on the full data set and start/end are passed to
  run_backtest, so indicators are warmed up.
"""
from __future__ import annotations

import itertools
import json
import math
import sys
import time
from copy import deepcopy
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import ExitRules  # noqa: E402
from bot.strategies.goldmine_trend import GoldmineTrend  # noqa: E402

TRAIN = ("2024-01-04", "2025-06-30")
TEST = ("2025-07-01", "2026-12-01")
FULL = ("2024-01-04", "2026-12-01")
CHECK5 = ("2026-09-08", "2026-12-01")
START_EQ = 1500.0
METRIC_KEYS = [
    "avg_yearly_return_pct", "yearly_return_pct", "cagr_pct", "total_return_pct", "max_drawdown_pct",
    "sharpe", "trades", "win_rate_pct", "profit_factor", "avg_win", "avg_loss", "final_equity",
    "exit_reasons", "tiers_used", "trading_days",
]


def make_cfg(account: str = "cash", iv: float = 1.0, max_capital_pct: float | None = None) -> BotConfig:
    cfg = BotConfig()
    cfg.risk.account_type = account
    cfg.execution.iv_multiplier = iv
    if max_capital_pct is not None:
        cfg.risk.max_capital_pct = max_capital_pct
    return cfg


# Everything the grids do not vary is pinned here, so the research stays
# reproducible even if the strategy's DEFAULTS change later.
BASE_PARAMS = dict(
    win_start=30, win_end=150, min_move_z=0.40, min_loc=0.60, vwap_buf_atr=0.0, need_pdc=True,
    gap_filter=False, gap_max=0.003, daily_filter=False, vix_min=0.0, vix_max=9.0, sides=0,
    fail_buf_atr=0.0, stop_at_extreme=False, max_signals_per_day=1,
)
BASE_EXITS = dict(
    tp_pct=None, sl_pct=0.50, max_hold_min=None, use_underlying_levels=True, exit_on_opposite=False,
    trail_activate_pct=0.50, trail_giveback_pct=0.35,
)
TIER_ORDER = ("atm", "mid", "low", "cheap")


def make_exits(**kw) -> ExitRules:
    e = dict(BASE_EXITS)
    e.update(kw)
    return ExitRules(**e)


def slim(m: dict) -> dict:
    return {k: m.get(k) for k in METRIC_KEYS}


def per_trade(trades: pd.DataFrame) -> dict:
    if len(trades) == 0:
        return {"n": 0}
    r = trades["pnl"] / trades["cost"]
    return {
        "n": int(len(trades)),
        "mean_return_on_premium": round(float(r.mean()), 3),
        "median_return_on_premium": round(float(r.median()), 3),
        "best_return_on_premium": round(float(r.max()), 3),
        "calls": int((trades["direction"] > 0).sum()),
        "puts": int((trades["direction"] < 0).sum()),
        "avg_entry_px": round(float(trades["entry_px"].mean()), 2),
    }


def main() -> None:
    t0 = time.time()
    daily = load_daily("QQQ")
    vxn = load_vol_index("VXN")
    bars1 = load_intraday("QQQ", "1h")
    bars5 = load_intraday("QQQ", "5m")
    f1 = build_features(bars1, daily, vxn, interval_minutes(bars1))
    f5 = build_features(bars5, daily, vxn, interval_minutes(bars5))

    def bt(params, exits=None, account="cash", iv=1.0, period=TRAIN, five=False, cap=None):
        strat = GoldmineTrend({**BASE_PARAMS, **params}, exits, TIER_ORDER)
        b, f = (bars5, f5) if five else (bars1, f1)
        return run_backtest(b, daily, vxn, strat, make_cfg(account, iv, cap), period[0], period[1], features=f)

    def score_of(params, exits):
        vals, detail = [], {}
        for iv in (1.0, 0.7):
            r = bt(params, exits, "cash", iv, TRAIN)
            fe = r.metrics.get("final_equity", START_EQ)
            vals.append(math.log(max(fe, 1.0) / START_EQ))
            detail[f"cagr_iv{iv}"] = r.metrics.get("cagr_pct")
            detail[f"final_iv{iv}"] = fe
            detail[f"trades_iv{iv}"] = r.metrics.get("trades")
        return float(np.mean(vals)), detail

    # ------------------------------------------------------------------
    # Causality check: signals on truncated data == signals on full data.
    # ------------------------------------------------------------------
    causal_ok = True
    probe = GoldmineTrend({**BASE_PARAMS, "sides": 0})
    full_sig = probe.generate(f1)
    for cut in ["2024-06-12 11:30", "2025-03-03 10:30", "2025-04-07 12:30", "2026-12-01 11:30"]:
        bsub = bars1[bars1.index <= pd.Timestamp(cut, tz=bars1.index.tz)]
        s2 = probe.generate(build_features(bsub, daily, vxn, 60))
        a = full_sig.loc[s2.index]
        for col in ("signal", "exit_call", "exit_put"):
            causal_ok &= bool((a[col].to_numpy() == s2[col].to_numpy()).all())

    # ------------------------------------------------------------------
    # Stage 1 grid on TRAIN (48 combinations)
    # ------------------------------------------------------------------
    g1_axes = {
        "sides": [0, -1],
        "min_move_z": [0.30, 0.45, 0.60],
        "min_loc": [0.60, 0.80],
        "gap_filter": [False, True],
        "sl_pct": [0.35, 0.50],
    }
    rows = []
    for sides, mz, loc, gap, sl in itertools.product(*g1_axes.values()):
        params = {"sides": sides, "min_move_z": mz, "min_loc": loc, "gap_filter": gap}
        exits = make_exits(sl_pct=sl)
        s, det = score_of(params, exits)
        rows.append({"sides": sides, "min_move_z": mz, "min_loc": loc, "gap_filter": gap, "sl_pct": sl,
                     "score": round(s, 4), **det})
    g1 = pd.DataFrame(rows)

    def plateau(df: pd.DataFrame, axes: dict, fixed_same: tuple = ()) -> pd.Series:
        """Average score of each point and its one-step neighbours on every axis."""
        idx = {k: {v: i for i, v in enumerate(vals)} for k, vals in axes.items()}
        out = []
        for _, r in df.iterrows():
            nb = [r["score"]]
            for _, q in df.iterrows():
                if any(q[k] != r[k] for k in fixed_same):
                    continue
                diffs = [abs(idx[k][q[k]] - idx[k][r[k]]) for k in axes if k not in fixed_same]
                if sum(diffs) == 1:
                    nb.append(q["score"])
            out.append(float(np.mean(nb)))
        return pd.Series(out, index=df.index)

    g1["plateau"] = plateau(g1, g1_axes, fixed_same=("sides",)).round(4)
    best1 = g1.sort_values(["plateau", "score"], ascending=False).iloc[0]

    # ------------------------------------------------------------------
    # Stage 2 grid on TRAIN: trailing stop (12 combinations)
    # ------------------------------------------------------------------
    base_params = {
        "sides": int(best1["sides"]), "min_move_z": float(best1["min_move_z"]),
        "min_loc": float(best1["min_loc"]), "gap_filter": bool(best1["gap_filter"]),
    }
    base_sl = float(best1["sl_pct"])
    g2_axes = {"trail_activate_pct": [0.3, 0.5, 0.8, 1.2], "trail_giveback_pct": [0.25, 0.35, 0.5]}
    rows = []
    for ta, tg in itertools.product(*g2_axes.values()):
        s, det = score_of(base_params, make_exits(sl_pct=base_sl, trail_activate_pct=ta, trail_giveback_pct=tg))
        rows.append({"trail_activate_pct": ta, "trail_giveback_pct": tg, "score": round(s, 4), **det})
    g2 = pd.DataFrame(rows)
    g2["plateau"] = plateau(g2, g2_axes).round(4)
    best2 = g2.sort_values(["plateau", "score"], ascending=False).iloc[0]

    if "--train-only" in sys.argv:
        pd.set_option("display.width", 220)
        print(g1.sort_values("plateau", ascending=False).to_string())
        print(g2.sort_values("plateau", ascending=False).to_string())
        print("causality check passed:", causal_ok)
        return

    chosen_params = {**BASE_PARAMS, **base_params}
    chosen_exits = make_exits(sl_pct=base_sl, trail_activate_pct=float(best2["trail_activate_pct"]),
                              trail_giveback_pct=float(best2["trail_giveback_pct"]))

    # ------------------------------------------------------------------
    # Final runs with the chosen parameters (TEST is run once, here).
    # ------------------------------------------------------------------
    runs = {}
    trades_out = {}
    equity_out = {}
    for label, period, five in [("train", TRAIN, False), ("test", TEST, False), ("full", FULL, False),
                                ("check_5m", CHECK5, True)]:
        for account in ("cash", "none"):
            for iv in (1.0, 0.7):
                r = bt(chosen_params, chosen_exits, account, iv, period, five)
                key = f"{label}_{account}_iv{iv:.1f}".replace(".", "")
                runs[key] = {**slim(r.metrics), "per_trade": per_trade(r.trades)}
                trades_out[key] = r.trades
                equity_out[key] = r.equity

    # The TEST months inside the continuous full-period run (the account
    # arrives at 2025-07-01 with TRAIN's profits, so the 20% cap is larger).
    test_segment = {}
    for iv in ("10", "07"):
        eq = equity_out[f"full_cash_iv{iv}"]
        a = float(eq[eq.index < pd.Timestamp(TEST[0])].iloc[-1])
        b = float(eq.iloc[-1])
        yrs = ((eq.index[-1] - pd.Timestamp(TEST[0])).days + 1) / 365.25
        tt = trades_out[f"full_cash_iv{iv}"]
        tt = tt[pd.DatetimeIndex(tt["entry_time"]).tz_localize(None) >= pd.Timestamp(TEST[0])]
        test_segment[f"iv{iv}"] = {
            "equity_2025_06_30": round(a, 2), "equity_2026_12_01": round(b, 2),
            "segment_return_pct": round((b / a - 1) * 100, 1),
            "annualized_pct": round(((b / a) ** (1 / yrs) - 1) * 100, 1),
            "trades": int(len(tt)), "win_rate_pct": round(float((tt["pnl"] > 0).mean()) * 100, 1) if len(tt) else None,
        }

    # Same window as the 5m check, but on 1h bars (resolution comparison).
    for iv in (1.0, 0.7):
        r = bt(chosen_params, chosen_exits, "cash", iv, CHECK5, False)
        key = f"check_window_on_1h_cash_iv{iv:.1f}".replace(".", "")
        runs[key] = {**slim(r.metrics), "per_trade": per_trade(r.trades)}

    # Owner's note: one contract may cost up to $5.50. Under the 20% cap a
    # $1,500 account can only pay about $2.99, so this variant lifts the cap
    # just enough for one $5.50 contract (0.37 x $1,500 = $555). It is NOT
    # the default rule set; reported for comparison only.
    variant = {}
    for label, period, five in [("train", TRAIN, False), ("test", TEST, False), ("full", FULL, False),
                                ("check_5m", CHECK5, True)]:
        for iv in (1.0, 0.7):
            r = bt(chosen_params, chosen_exits, "cash", iv, period, five, cap=0.37)
            variant[f"{label}_cash_iv{iv:.1f}".replace(".", "")] = {**slim(r.metrics), "per_trade": per_trade(r.trades)}

    # ------------------------------------------------------------------
    # 2026-12-01 (owner's example) on 5m and 1h bars
    # ------------------------------------------------------------------
    def day_report(trades: pd.DataFrame, day: str) -> list[dict]:
        if len(trades) == 0:
            return []
        t = trades[pd.DatetimeIndex(trades["entry_time"]).strftime("%Y-%m-%d") == day]
        out = []
        for _, x in t.iterrows():
            out.append({
                "side": "CALL" if x["direction"] > 0 else "PUT",
                "entry_time": str(x["entry_time"]), "strike": float(x["strike"]),
                "entry_px": float(x["entry_px"]), "QQQ_at_entry": round(float(x["S_entry"]), 2),
                "exit_time": str(x["exit_time"]), "exit_px": float(x["exit_px"]),
                "QQQ_at_exit": round(float(x["S_exit"]), 2), "pnl": round(float(x["pnl"]), 2),
                "reason": x["reason"], "tier": x["tier"], "contracts": int(x["contracts"]),
            })
        return out

    day = "2026-12-01"
    dec1 = {
        "chosen_5m_cash_iv10": day_report(trades_out["check_5m_cash_iv10"], day),
        "chosen_5m_cash_iv07": day_report(trades_out["check_5m_cash_iv07"], day),
        "chosen_1h_cash_iv10": day_report(trades_out["full_cash_iv10"], day),
        "chosen_1h_cash_iv07": day_report(trades_out["full_cash_iv07"], day),
    }
    # Detector readings on that day (5m bars, decision window)
    gx = GoldmineTrend(chosen_params, chosen_exits, TIER_ORDER)
    x5 = gx.features(f5)
    dd = f5.index.strftime("%Y-%m-%d") == day
    win = dd & (x5["bar_end_min"] >= chosen_params["win_start"]) & (x5["bar_end_min"] <= chosen_params["win_end"])
    readings = pd.DataFrame({
        "close": f5.loc[win, "close"].round(2), "vwap": f5.loc[win, "vwap"].round(2),
        "move_z": x5.loc[win, "move_z"].round(2), "loc": x5.loc[win, "loc"].round(2),
        "above_pdc": f5.loc[win, "close"] > f5.loc[win, "pdc"],
    })
    dec1["detector_readings_5m_every_15min"] = {
        str(k.time()): v for k, v in readings.iloc[::3].to_dict(orient="index").items()
    }
    # What the call side of the same detector (sides=0) would have done.
    both = {**chosen_params, "sides": 0}
    for iv in (1.0, 0.7):
        r = bt(both, chosen_exits, "cash", iv, CHECK5, True)
        dec1[f"both_sides_variant_5m_cash_iv{iv:.1f}".replace(".", "")] = day_report(r.trades, day)
        r = bt(both, chosen_exits, "cash", iv, CHECK5, True, cap=0.37)
        dec1[f"both_sides_variant_cap037_5m_cash_iv{iv:.1f}".replace(".", "")] = day_report(r.trades, day)

    # The owner's own fill: a 663 call bought for about $2.00 near QQQ 660
    # around 10:15. What does the engine's pricer say, and what IV does a
    # $2.00 price imply relative to the prior-day VXN?
    from bot.backtest import CLOSE_MIN, OptionPricer
    from bot.config import ExecutionConfig
    from bot.options_math import implied_vol, years_to_expiry

    owner = {}
    vxn_prev = float(f5.loc[dd, "vix_prev"].iloc[0])
    for tstr in ("10:15", "10:20"):
        ts = pd.Timestamp(f"{day} {tstr}", tz=f5.index.tz)
        S = float(f5.loc[ts, "open"])
        mleft = CLOSE_MIN - (ts.hour * 60 + ts.minute)
        iv_impl = implied_vol(2.00, S, 663.0, years_to_expiry(mleft), 0.04, True)
        row = {"QQQ_open": round(S, 2), "vxn_prev": vxn_prev,
               "iv_implied_by_2.00": round(iv_impl, 4) if iv_impl else None,
               "implied_multiplier": round(iv_impl / vxn_prev, 2) if iv_impl else None}
        for mult in (1.0, 0.7):
            pr = OptionPricer(ExecutionConfig(iv_multiplier=mult))
            row[f"model_ask_663C_iv{mult}"] = pr.ask(S, 663.0, mleft, vxn_prev, True)
        owner[tstr] = row
    for tstr in ("14:00", "15:00", "15:40"):
        ts = pd.Timestamp(f"{day} {tstr}", tz=f5.index.tz)
        S = float(f5.loc[ts, "open"])
        mleft = CLOSE_MIN - (ts.hour * 60 + ts.minute)
        owner[tstr] = {"QQQ_open": round(S, 2), **{
            f"model_bid_663C_iv{m}": OptionPricer(ExecutionConfig(iv_multiplier=m)).bid(S, 663.0, mleft, vxn_prev, True)
            for m in (1.0, 0.7)}}
    dec1["owner_663C_model_check"] = owner

    # ------------------------------------------------------------------
    # Detector quality: how many trend days did it flag, in the right way?
    # (trend day: |open->close| >= 1% and close in the outer 20% of the range)
    # ------------------------------------------------------------------
    def detector_quality(period, params):
        sig = GoldmineTrend(params, chosen_exits, TIER_ORDER).generate(f1)
        m = (f1.index >= pd.Timestamp(period[0], tz=f1.index.tz)) & (
            f1.index < pd.Timestamp(period[1], tz=f1.index.tz) + pd.Timedelta(days=1))
        f, s = f1[m], sig[m]
        grp = f.groupby("date")
        dayt = pd.DataFrame({"o": grp["open"].first(), "c": grp["close"].last(), "h": grp["high"].max(),
                             "l": grp["low"].min()})
        dayt["oc"] = dayt["c"] / dayt["o"] - 1
        dayt["loc"] = (dayt["c"] - dayt["l"]) / (dayt["h"] - dayt["l"])
        up = (dayt["oc"] >= 0.01) & (dayt["loc"] >= 0.8)
        dn = (dayt["oc"] <= -0.01) & (dayt["loc"] <= 0.2)
        flag = s["signal"].groupby(f["date"]).apply(lambda z: int(z[z != 0].iloc[0]) if (z != 0).any() else 0)
        return {
            "days": int(len(dayt)), "trend_up_days": int(up.sum()), "trend_down_days": int(dn.sum()),
            "days_flagged": int((flag != 0).sum()),
            "flagged_put_on_trend_down_day": int(((flag < 0) & dn).sum()),
            "flagged_call_on_trend_up_day": int(((flag > 0) & up).sum()),
            "flagged_wrong_way": int((((flag < 0) & (dayt["oc"] > 0)) | ((flag > 0) & (dayt["oc"] < 0))).sum()),
        }

    quality = {"train": detector_quality(TRAIN, chosen_params), "test": detector_quality(TEST, chosen_params)}

    out = {
        "strategy": "goldmine_trend",
        "chosen": {"params": chosen_params, "exits": chosen_exits.__dict__, "tier_order": list(TIER_ORDER)},
        "selection": {
            "objective": "mean over iv_multiplier {1.0, 0.7} of log(final_equity/1500) on TRAIN, cash account; "
                         "pick = best plateau (mean of point and one-step neighbours)",
            "stage1_axes": g1_axes, "stage1_best": best1.to_dict(),
            "stage2_axes": g2_axes, "stage2_best": best2.to_dict(),
            "combinations": int(len(g1) + len(g2)),
            "stage1_grid": g1.sort_values("plateau", ascending=False).to_dict(orient="records"),
            "stage2_grid": g2.sort_values("plateau", ascending=False).to_dict(orient="records"),
        },
        "results": runs,
        "test_months_inside_full_run": test_segment,
        "trades": {k: trades_out[k][["entry_time", "exit_time", "direction", "strike", "tier", "entry_px", "exit_px",
                                     "pnl", "reason", "S_entry", "S_exit"]].round(2).to_dict(orient="records")
                   for k in ("test_cash_iv10", "test_cash_iv07", "check_5m_cash_iv10", "check_5m_cash_iv07")},
        "variant_cap_allows_one_5_50_contract": variant,
        "dec_1_2026": dec1,
        "detector_quality": quality,
        "causality_truncation_check_passed": bool(causal_ok),
        "chosen_equals_strategy_class_defaults": bool(
            GoldmineTrend().params == chosen_params and GoldmineTrend().exits == chosen_exits),
        "bot_config_used": make_cfg().to_dict(),
        "runtime_s": round(time.time() - t0, 1),
    }
    res_dir = ROOT / "results"
    res_dir.mkdir(exist_ok=True)
    (res_dir / "goldmine_trend.json").write_text(json.dumps(out, indent=2, default=str))

    pd.set_option("display.width", 220)
    print("stage 1 top 10 by plateau:\n", g1.sort_values("plateau", ascending=False).head(10).to_string())
    print("stage 2:\n", g2.sort_values("plateau", ascending=False).to_string())
    print("chosen params:", base_params, "exits:", chosen_exits)
    for k, v in runs.items():
        print(f"{k:24s} avgY={v['avg_yearly_return_pct']} yearly={v['yearly_return_pct']} cagr={v['cagr_pct']} "
              f"dd={v['max_drawdown_pct']} n={v['trades']} win={v['win_rate_pct']} pf={v['profit_factor']} "
              f"final={v['final_equity']} pt={v['per_trade']}")
    for k, v in variant.items():
        print(f"cap0.37 {k:16s} avgY={v['avg_yearly_return_pct']} cagr={v['cagr_pct']} dd={v['max_drawdown_pct']} "
              f"n={v['trades']} pf={v['profit_factor']} final={v['final_equity']}")
    print(json.dumps(dec1, indent=1, default=str))
    print(json.dumps(quality, indent=1))
    print("TEST months inside the full run:", json.dumps(test_segment))
    print("causality check passed:", causal_ok, " runtime", round(time.time() - t0, 1), "s")


if __name__ == "__main__":
    main()
