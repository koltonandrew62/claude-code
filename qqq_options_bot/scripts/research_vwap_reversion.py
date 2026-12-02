"""Research script for the vwap_reversion strategy. Reproduces every number
in results/vwap_reversion.json.

    cd qqq_options_bot && python scripts/research_vwap_reversion.py

Protocol
--------
* TRAIN = 2024-01-04..2025-06-30, TEST = 2025-07-01..2026-12-01 (1h bars).
* The diagnosis (does price revert to VWAP at all? which filters help?) uses
  TRAIN only. Per-trade diagnostics are run with a huge account and no daily
  loss stop, so every trade gets its tier's fixed contract count and the
  return per trade (pnl / cost) is not distorted by account size.
* Parameters are chosen on TRAIN only with one grid of 48 combinations
  (stretch x level requirement x range-day filter x rejection candle x time
  stop), each run with a cash account at iv_multiplier 1.0 and 0.7.
  Score = mean over the two IVs of log(final / start equity). A combination
  needs >= MIN_TRADES trades on TRAIN at iv 1.0 to be eligible (otherwise
  "never trade" wins). The pick is the best plateau score (mean of the
  combination and its eligible one-step neighbours), not the best point.
* TEST is then run once with the chosen parameters and reported as-is,
  together with the full period and the 5-minute check
  (2026-09-08..2026-12-01), at iv_multiplier 1.0 and 0.7, account "cash"
  (headline) and "none". The 5-minute data lies inside TEST, so nothing is
  tuned on it; it is only used to show how results depend on bar size.
* Features are built on the full data set and start/end are passed to
  run_backtest so indicators are warmed up.
"""
from __future__ import annotations

import itertools
import json
import math
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import interval_minutes, load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.base import ExitRules, Strategy  # noqa: E402
from bot.strategies.vwap_reversion import DEFAULT_EXITS, DEFAULTS, VWAPReversion  # noqa: E402

TRAIN = ("2024-01-04", "2025-06-30")
TEST = ("2025-07-01", "2026-12-01")
FULL = ("2024-01-04", "2026-12-01")
CHECK5 = ("2026-09-08", "2026-12-01")
START_EQ = 1500.0
MIN_TRADES = 20
IVS = (1.0, 0.7)
OUT = ROOT / "results" / "vwap_reversion.json"
METRIC_KEYS = [
    "avg_yearly_return_pct", "yearly_return_pct", "cagr_pct", "total_return_pct", "max_drawdown_pct",
    "sharpe", "trades", "win_rate_pct", "profit_factor", "avg_win", "avg_loss", "final_equity",
    "avg_trades_per_active_day", "max_trades_in_a_day", "exit_reasons", "tiers_used", "trading_days",
]

RANGE_OFF = dict(srng_max=99.0, eff_max=1.1, gap_max=99.0)
RANGE_ON = dict(srng_max=DEFAULTS["srng_max"], eff_max=DEFAULTS["eff_max"], gap_max=DEFAULTS["gap_max"])
# Wide-open version of the signal used by the diagnosis: any VWAP stretch.
LOOSE = dict(level_atr=None, z_min=0, rsi_lo=100, rsi_hi=0, rej_min=0.0, onset_only=False, **RANGE_OFF)

GRID = {
    "stretch_min": [0.15, 0.25, 0.35],
    "level_atr": [None, 0.10],
    "range_filter": ["off", "on"],
    "rej_min": [0.0, 0.33],
    "hold_min": [60, 120],
}


def make_cfg(account="cash", iv=1.0, equity=START_EQ, per_trade=False, cap=None) -> BotConfig:
    cfg = BotConfig()
    if cap is not None:
        cfg.risk.max_capital_pct = cap
    cfg.risk.account_type = account
    cfg.risk.starting_equity = equity
    cfg.execution.iv_multiplier = iv
    if per_trade:  # diagnostic: fixed tier sizes, no cap / loss stop binding
        cfg.risk.account_type = "none"
        cfg.risk.starting_equity = 1e7
        cfg.risk.daily_max_loss_pct = None
    return cfg


def combo_to_strategy(c: dict) -> VWAPReversion:
    params = {k: v for k, v in c.items() if k not in ("range_filter", "hold_min")}
    params.update(RANGE_ON if c.get("range_filter", "on") == "on" else RANGE_OFF)
    exits = ExitRules(**{**DEFAULT_EXITS, "max_hold_min": c.get("hold_min", DEFAULT_EXITS["max_hold_min"])})
    return VWAPReversion(params, exits)


def metrics(res) -> dict:
    return {k: res.metrics.get(k) for k in METRIC_KEYS}


def log_growth(res) -> float:
    fe = res.metrics.get("final_equity", START_EQ)
    return math.log(max(fe, 1.0) / START_EQ)


class Data:
    def __init__(self):
        self.daily = load_daily("QQQ")
        self.vol = load_vol_index("VXN")
        self.bars = {k: load_intraday("QQQ", k) for k in ("1h", "5m")}
        self.feat = {k: build_features(b, self.daily, self.vol, interval_minutes(b)) for k, b in self.bars.items()}

    def run(self, strat: Strategy, interval="1h", span=TRAIN, account="cash", iv=1.0, per_trade=False, cap=None):
        cfg = make_cfg(account, iv, per_trade=per_trade, cap=cap)
        return run_backtest(self.bars[interval], self.daily, self.vol, strat, cfg, span[0], span[1],
                            features=self.feat[interval])


def per_trade(res) -> dict:
    t = res.trades
    if len(t) == 0:
        return {"n": 0}
    ret = t["pnl"] / t["cost"]
    days = pd.DatetimeIndex(t["entry_time"]).normalize().nunique()
    return {
        "n": int(len(t)),
        "mean_ret_on_premium": round(float(ret.mean()), 3),
        "median_ret_on_premium": round(float(ret.median()), 3),
        "win_rate": round(float((ret > 0).mean()), 3),
        "mean_qqq_move_in_trade_direction_usd": round(float(((t["S_exit"] - t["S_entry"]) * t["direction"]).mean()), 3),
        "trades_per_active_day": round(len(t) / max(days, 1), 2),
        "mean_usd_out_of_the_money": round(float(np.where(t["direction"] > 0, t["strike"] - t["S_entry"],
                                                          t["S_entry"] - t["strike"]).mean()), 2),
        "mean_entry_premium": round(float(t["entry_px"].mean()), 2),
        "exit_reasons": t["reason"].value_counts().to_dict(),
        "tiers": t["tier"].value_counts().to_dict(),
    }


# --------------------------------------------------------------- causality
def causality_check(data: Data) -> dict:
    """Signals on row i must not change when later bars are removed, both when
    only the feature table is truncated and when features are rebuilt from
    truncated bars."""
    out = {}
    s = VWAPReversion()
    for k in ("1h", "5m"):
        f = data.feat[k]
        full = s.generate(f)
        ok = True
        cuts = np.linspace(len(f) * 0.3, len(f) - 2, 6).astype(int)
        for cut in cuts:
            part = s.generate(f.iloc[:cut])
            a = full.iloc[:cut]
            ok &= bool((a["signal"].to_numpy() == part["signal"].to_numpy()).all())
            ok &= bool(np.allclose(a["u_target"].to_numpy(), part["u_target"].to_numpy(), equal_nan=True))
            bars = data.bars[k].iloc[:cut]
            f2 = build_features(bars, data.daily, data.vol, interval_minutes(data.bars[k]))
            part2 = s.generate(f2)
            ok &= bool((a["signal"].to_numpy() == part2["signal"].to_numpy()).all())
        out[k] = ok
    return out


# --------------------------------------------------------------- diagnosis
def event_study(data: Data, interval: str, span, hold_min: int) -> dict:
    """Forward QQQ move (in prior-day ATRs) after a close stretched from VWAP,
    in the FADE direction: + means price reverted toward VWAP. Entry at the
    next bar's open, exit `hold_min` later (or at the flatten bar)."""
    F = data.feat[interval]
    im = interval_minutes(data.bars[interval])
    tz = F.index.tz
    f = F[(F.index >= pd.Timestamp(span[0], tz=tz)) & (F.index < pd.Timestamp(span[1], tz=tz) + pd.Timedelta(days=1))]
    mod = pd.Series(f.index.hour * 60 + f.index.minute, index=f.index)
    same = f["date"].shift(-1) == f["date"]
    elig = same & (mod.shift(-1) >= 585) & (mod.shift(-1) <= 915)
    k = max(1, hold_min // im)
    fo = f["open"].shift(-1)
    fl = f[mod + im > 945].groupby("date")["open"].first()
    flm = f["date"].map(fl)
    ex = f["open"].shift(-1 - k)
    okx = (f["date"].shift(-1 - k) == f["date"]) & (mod.shift(-1 - k) + im <= 945)
    exit_px = ex.where(okx, flm)
    st = (f["close"] - f["vwap"]) / f["d_atr14"]
    fav = -np.sign(st) * (exit_px - fo) / f["d_atr14"]
    X = pd.DataFrame({"st": st, "fav": fav})[elig].dropna()
    rows = {}
    for lo, hi in [(0.0, 0.15), (0.15, 0.25), (0.25, 0.4), (0.4, 9.0)]:
        S = X[(X.st.abs() >= lo) & (X.st.abs() < hi)]
        rows[f"|stretch| {lo}-{hi} ATR"] = {
            "n": int(len(S)),
            "mean_fade_move_atr": round(float(S.fav.mean()), 4) if len(S) else None,
            "share_reverting": round(float((S.fav > 0).mean()), 3) if len(S) else None,
        }
    return rows


def diagnosis(data: Data) -> dict:
    out = {"event_study_train_1h_hold60": event_study(data, "1h", TRAIN, 60)}
    variants = {
        "any stretch >= 0.15 ATR": dict(LOOSE, stretch_min=0.15),
        "any stretch >= 0.25 ATR": dict(LOOSE, stretch_min=0.25),
        "any stretch >= 0.40 ATR": dict(LOOSE, stretch_min=0.40),
        "0.25 + S/R level": dict(LOOSE, stretch_min=0.25, level_atr=0.10),
        "0.25 + rejection candle": dict(LOOSE, stretch_min=0.25, rej_min=0.5),
        "0.25 + z_vwap >= 1": dict(LOOSE, stretch_min=0.25, z_min=1.0),
        "0.25 + RSI 45/55": dict(LOOSE, stretch_min=0.25, rsi_lo=45, rsi_hi=55),
        "0.25 + range-day filter": dict(LOOSE, stretch_min=0.25, **RANGE_ON),
        "0.25 + VWAP crossed earlier today": dict(LOOSE, stretch_min=0.25, need_cross=True),
        "0.25 calls only": dict(LOOSE, stretch_min=0.25, direction="calls"),
        "0.25 puts only": dict(LOOSE, stretch_min=0.25, direction="puts"),
    }
    rows = {}
    for name, prm in variants.items():
        rows[name] = {f"iv{iv}": per_trade(data.run(VWAPReversion(prm), "1h", TRAIN, iv=iv, per_trade=True))
                      for iv in IVS}
    rows["0.25, cheapest tier first"] = {
        f"iv{iv}": per_trade(data.run(VWAPReversion(dict(LOOSE, stretch_min=0.25),
                                                    tier_order=("cheap", "low", "mid", "atm")),
                                      "1h", TRAIN, iv=iv, per_trade=True))
        for iv in IVS}
    out["per_trade_train_1h"] = rows
    return out


# --------------------------------------------------------------- selection
def select(data: Data) -> dict:
    keys = list(GRID)
    combos = [dict(zip(keys, v)) for v in itertools.product(*GRID.values())]
    rows = []
    for c in combos:
        s = combo_to_strategy(c)
        r = {}
        for iv in IVS:
            res = data.run(s, "1h", TRAIN, "cash", iv)
            r[iv] = (log_growth(res), int(res.metrics.get("trades", 0)), res.metrics.get("final_equity"))
        rows.append({**c, "score": float(np.mean([r[iv][0] for iv in IVS])),
                     "trades_iv10": r[1.0][1], "trades_iv07": r[0.7][1],
                     "fe_iv10": r[1.0][2], "fe_iv07": r[0.7][2]})
    df = pd.DataFrame(rows)
    df["eligible"] = df["trades_iv10"] >= MIN_TRADES

    def neighbours(i):
        me = df.loc[i]
        out = []
        for j, other in df.iterrows():
            if j == i:
                continue
            diff = [k for k in keys if other[k] != me[k] and not (pd.isna(other[k]) and pd.isna(me[k]))]
            if len(diff) != 1:
                continue
            k = diff[0]
            vals = GRID[k]
            a = vals.index(None if pd.isna(me[k]) else me[k])
            b = vals.index(None if pd.isna(other[k]) else other[k])
            if abs(a - b) == 1:
                out.append(j)
        return out

    plateau = []
    for i in df.index:
        if not df.loc[i, "eligible"]:
            plateau.append(np.nan)
            continue
        nb = [j for j in neighbours(i) if df.loc[j, "eligible"]]
        plateau.append(float(np.mean([df.loc[i, "score"]] + [df.loc[j, "score"] for j in nb])))
    df["plateau"] = plateau
    best = df[df["eligible"]].sort_values("plateau", ascending=False)
    pick = best.iloc[0]
    chosen = {k: (None if (k == "level_atr" and pd.isna(pick[k])) else pick[k]) for k in keys}
    for k in ("stretch_min", "rej_min"):
        chosen[k] = float(chosen[k])
    chosen["hold_min"] = int(chosen["hold_min"])
    if chosen["level_atr"] is not None:
        chosen["level_atr"] = float(chosen["level_atr"])
    table = df.copy()
    table["level_atr"] = table["level_atr"].astype(object).where(table["level_atr"].notna(), None)
    return {
        "n_combinations": len(combos),
        "n_eligible": int(df["eligible"].sum()),
        "n_eligible_with_positive_score": int(((df["score"] > 0) & df["eligible"]).sum()),
        "n_any_positive_score": int((df["score"] > 0).sum()),
        "chosen": chosen,
        "chosen_score": round(float(pick["score"]), 4),
        "chosen_plateau": round(float(pick["plateau"]), 4),
        "best_point": best.sort_values("score", ascending=False).iloc[0][keys + ["score", "trades_iv10"]].to_dict(),
        "top10_by_plateau": json.loads(best.head(10).to_json(orient="records")),
        "all": json.loads(table.round(4).to_json(orient="records")),
    }


# --------------------------------------------------------------- evaluation
def evaluate(data: Data, chosen: dict) -> dict:
    s = combo_to_strategy(chosen)
    res = {}
    for name, span, interval in [("train", TRAIN, "1h"), ("test", TEST, "1h"), ("full", FULL, "1h"),
                                 ("check_5m", CHECK5, "5m"), ("check_window_1h", CHECK5, "1h")]:
        for acct in ("cash", "none"):
            for iv in IVS:
                r = data.run(s, interval, span, acct, iv)
                res[f"{name}_{acct}_iv{str(iv).replace('.', '')}"] = metrics(r)
    pt = {}
    for name, span, interval in [("train_1h", TRAIN, "1h"), ("test_1h", TEST, "1h"),
                                 ("check_5m", CHECK5, "5m"), ("check_window_1h", CHECK5, "1h")]:
        pt[name] = {f"iv{iv}": per_trade(data.run(s, interval, span, iv=iv, per_trade=True)) for iv in IVS}
    return {"results": res, "per_trade_fixed_size": pt}


def bar_size_study(data: Data, chosen: dict) -> dict:
    """Post-selection only: does the fade signal itself revert on 5m bars?"""
    out = {
        "event_study_1h_check_window_hold60": event_study(data, "1h", CHECK5, 60),
        "event_study_5m_check_window_hold60": event_study(data, "5m", CHECK5, 60),
        "event_study_5m_check_window_hold15": event_study(data, "5m", CHECK5, 15),
        "event_study_1h_test_hold60": event_study(data, "1h", TEST, 60),
    }
    s = combo_to_strategy(chosen)
    for k in ("1h", "5m"):
        f = data.feat[k]
        sig = s.generate(f)
        tz = f.index.tz
        m = (f.index >= pd.Timestamp(CHECK5[0], tz=tz)) & (f.index < pd.Timestamp(CHECK5[1], tz=tz) + pd.Timedelta(days=1))
        out[f"signals_in_check_window_{k}"] = int((sig.loc[m, "signal"] != 0).sum())
    return out


def cap_diagnostic(data: Data, chosen: dict) -> dict:
    """NOT the owner's rules: with $1,500 and the 20% cap the 'atm' tier can
    only buy options up to $2.99, so the $1.50-$5.50 one-contract band is cut
    off at $2.99. This re-runs the chosen parameters with the cap raised so
    that one $5.50 contract fits (5.50*100 + 0.68 = $550.68 = 36.7% of
    $1,500). Diagnostic only; nothing is chosen from it."""
    cap = math.ceil((5.50 * 100 + 0.68) / START_EQ * 1000) / 1000
    s = combo_to_strategy(chosen)
    out = {"max_capital_pct": cap}
    for name, span, interval in [("train", TRAIN, "1h"), ("test", TEST, "1h"), ("check_5m", CHECK5, "5m")]:
        for iv in IVS:
            out[f"{name}_cash_iv{str(iv).replace('.', '')}"] = metrics(data.run(s, interval, span, "cash", iv, cap=cap))
    return out


def provenance() -> dict:
    import hashlib
    import subprocess
    out = {}
    try:
        out["git_head"] = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True,
                                         text=True).stdout.strip()
    except OSError:
        out["git_head"] = None
    for name in ("backtest.py", "config.py", "sizing.py", "risk.py", "indicators.py", "options_math.py"):
        out[f"sha256_{name}"] = hashlib.sha256((ROOT / "bot" / name).read_bytes()).hexdigest()[:16]
    return out


def day_trades(data: Data, chosen: dict, day="2026-12-01") -> dict:
    s = combo_to_strategy(chosen)
    out = {}
    for k in ("1h", "5m"):
        r = data.run(s, k, (day, day), "cash", 0.7)
        t = r.trades
        out[k] = [] if len(t) == 0 else json.loads(t.assign(
            entry_time=t["entry_time"].astype(str), exit_time=t["exit_time"].astype(str)).round(3).to_json(orient="records"))
    return out


def _clean(o):
    """JSON-safe: NaN / inf -> None, numpy scalars -> Python."""
    if isinstance(o, dict):
        return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (float, np.floating)):
        return None if not math.isfinite(float(o)) else float(o)
    if isinstance(o, np.bool_):
        return bool(o)
    return o


def main() -> None:
    t0 = time.time()
    data = Data()
    out = {
        "strategy": "vwap_reversion",
        "class": "bot.strategies.vwap_reversion:VWAPReversion",
        "protocol": __doc__.split("Protocol")[1].strip(),
        "engine_provenance": provenance(),
        "causality_truncation_check_passed": causality_check(data),
    }
    print("causality", out["causality_truncation_check_passed"], flush=True)
    out["diagnosis_train"] = diagnosis(data)
    print("diagnosis done", round(time.time() - t0, 1), flush=True)
    sel = select(data)
    out["selection"] = {k: v for k, v in sel.items()}
    chosen = sel["chosen"]
    print("chosen", chosen, sel["chosen_score"], sel["chosen_plateau"], flush=True)
    default_combo = {"stretch_min": DEFAULTS["stretch_min"], "level_atr": DEFAULTS["level_atr"],
                     "range_filter": "on" if DEFAULTS["srng_max"] < 50 else "off",
                     "rej_min": DEFAULTS["rej_min"], "hold_min": DEFAULT_EXITS["max_hold_min"]}
    out["chosen_equals_strategy_class_defaults"] = default_combo == chosen
    out["params_chosen_full"] = {"params": combo_to_strategy(chosen).params,
                                 "exits": combo_to_strategy(chosen).exits.__dict__,
                                 "tier_order": list(combo_to_strategy(chosen).tier_order)}
    ev = evaluate(data, chosen)
    out.update(ev)
    out["bar_size_study"] = bar_size_study(data, chosen)
    out["day_2026_12_01_cash_iv07"] = day_trades(data, chosen)
    out["diagnostic_cap_allows_one_5_50_contract"] = cap_diagnostic(data, chosen)
    test = ev["results"]["test_cash_iv10"]
    out["meets_66pct_on_test"] = bool((test.get("avg_yearly_return_pct") or -1e9) >= 66
                                      and (test.get("cagr_pct") or -1e9) >= 66)
    out["meets_66pct_on_test_iv07"] = bool((ev["results"]["test_cash_iv07"].get("avg_yearly_return_pct") or -1e9) >= 66)
    out["runtime_sec"] = round(time.time() - t0, 1)
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(_clean(out), indent=1, default=str))
    for k in ("train_cash_iv10", "train_cash_iv07", "test_cash_iv10", "test_cash_iv07", "full_cash_iv10",
              "check_5m_cash_iv10", "check_5m_cash_iv07", "check_window_1h_cash_iv10"):
        m = ev["results"][k]
        print(f"{k:28s} avgY={m['avg_yearly_return_pct']} cagr={m['cagr_pct']} dd={m['max_drawdown_pct']} "
              f"n={m['trades']} wr={m['win_rate_pct']} pf={m['profit_factor']} fe={m['final_equity']}")
    print("wrote", OUT, "in", out["runtime_sec"], "s")


if __name__ == "__main__":
    main()
