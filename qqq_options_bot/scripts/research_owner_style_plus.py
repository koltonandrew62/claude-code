"""Research + validation for owner_style_plus (reproduces every reported number).

    python scripts/research_owner_style_plus.py            # full run (~5-10 min, 3 processes)

Protocol
--------
* TRAIN = 2024-01-04..2025-06-30, TEST = 2025-07-01..2026-12-01 (1h bars).
* Every free choice is made on TRAIN only, at iv_multiplier 1.0 AND 0.7.
  Score = mean over the two IVs of the total P&L of trading ONE contract per
  signal with the owner's rules except the capital cap (account "none",
  very large equity). Why not the $1,500 cash account's final equity: with
  the 20% cap a $1.50 contract needs >= $757 of equity, so every losing
  combination stalls at ~$700-750 and the cash score cannot rank them. The
  cash-account TRAIN result of every combination is still logged. A
  combination must make at least MIN_TRADES trades at each IV to be eligible
  (otherwise "never trade" wins).
* Stage 1a: stop before the first +$50 (5 modes) x {no gates, all gates}.
* Stage 1b: gate ablation at the chosen stop (no gates, each gate alone,
  all gates, all-but-one) -> which gates help on TRAIN.
* Stage 2: one-at-a-time sweeps of the chosen gates' thresholds; each value
  is scored by the mean of itself and its neighbours (plateau, not peak).
* Stage 3: strict 1-3 OTM preference vs. falling back to the nearest strike
  priced $1.50-$5.50 (still one contract).
* Then TEST is run once with the chosen parameters and reported as-is,
  plus the full period and the 5m check, at IV x1.0 and x0.7, cash and none.
"""
from __future__ import annotations

import json
import math
import sys
import time
from multiprocessing import Pool
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.indicators import build_features  # noqa: E402
from bot.strategies.owner_style_plus import DEFAULTS, SETUP_NAMES, OwnerStylePlus  # noqa: E402

TRAIN = ("2024-01-04", "2025-06-30")
TEST = ("2025-07-01", "2026-12-01")
FULL = ("2024-01-04", "2026-12-01")
CHECK5 = ("2026-09-08", "2026-12-01")
IVS = (1.0, 0.7)
MIN_TRADES = 20
OUT = ROOT / "results" / "owner_style_plus.json"

DAILY = load_daily("QQQ")
VOL = load_vol_index("VXN")
BARS = {"1h": load_intraday("QQQ", "1h")}
FEATS = {"1h": build_features(BARS["1h"], DAILY, VOL, 60)}

GATES_OFF = dict(dir_gate=False, prob_gate=False, stat_gate=False, ev_gate=False)
GATES_ON = dict(dir_gate=True, prob_gate=True, stat_gate=True, ev_gate=True)
GATE_KEYS = ["dir_gate", "prob_gate", "stat_gate", "ev_gate"]


NOTES = {
    "contract_preference": "prefer_premium=(1.50, 5.50), prefer_otm_strikes=(1, 3), one contract. The workflow text "
    "said (1.50, 2.50); the owner's own request in this run was 'the bot can trade up to 5.50 per contract, just only "
    "one contract at 1.50-5.50', so 5.50 is the upper bound. The 20% capital cap still limits the premium to about "
    "equity*0.2/100 (about $2.99 at $1,500). RiskConfig.scale_with_equity stays off (one contract).",
    "stop_before_first_50": "Chosen on TRAIN (stage 1a): option stop at -40% (sl_pct=0.40). Alternatives tried: none, "
    "-30%, intrabar QQQ level stop, bar-close QQQ level stop.",
    "engine_issues": [
        "bot/backtest.py run_backtest: when several stops trigger in one bar it fills at min(stop_fills). A falling "
        "price reaches the HIGHEST stop first, so with the $50 ratchet (or a trailing stop) plus sl_pct/u_stop the "
        "ratchet's break-even/locked stop is ignored whenever the lower stop is also touched in that bar; trades are "
        "labelled 'ratchet' but exit at the lower stop. Each fill is already min(level, bid_open), so the fix is "
        "max(stop_fills). See engine_min_of_stops_check in evaluation for the dollar impact on this strategy.",
        "Early-close sessions (2024-07-03, 2024-11-29, 2024-12-24, 2025-07-03, 2025-11-28, 2025-12-24, 2026-11-27; "
        "also 2026-01-30 and 2026-02-02 have only 2-3 hourly bars, which looks like missing data) never reach the "
        "15:45 flatten bar, so open positions are closed as 'eod_force' at the last bar's close and priced with time "
        "to expiry measured to 16:00 (e.g. 210 minutes on 2025-07-03) although 0DTE options stop trading around "
        "13:15 on those days; entries are also allowed right before the early close.",
        "compute_metrics avg_yearly_return_pct averages calendar-year returns without annualizing partial years "
        "(TRAIN's 2025 is 6 months, TEST's 2025 is 6 months and 2026 is 11 months, the 5m check is 3 months), so it "
        "is not directly comparable with a 66%/year goal; cagr_pct is the annualized number.",
    ],
    "selection_history": "An earlier version of this script scored TRAIN combinations by log(final cash equity) and "
    "printed TEST for the configuration it picked (probability gate only, -30% stop: TEST cash avg/yr -26.6% at IV "
    "x1.0, -25.4% at x0.7). That score could not rank combinations because every losing one stalls at ~$700-750 "
    "equity (the 20% cap blocks a $1.50 contract below ~$757), so it was replaced by the per-contract TRAIN P&L "
    "score used here. Nothing was changed because of those TEST numbers. Before any TEST run, TRAIN diagnostics "
    "led to two definition fixes: a breakout on the day's first bar is measured from that bar's open (not "
    "yesterday's close), and VWAP is not a breakout level.",
}


def _load5():
    if "5m" not in BARS:
        BARS["5m"] = load_intraday("QQQ", "5m")
        FEATS["5m"] = build_features(BARS["5m"], DAILY, VOL, 5)


def _clean(o):
    if isinstance(o, dict):
        return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return None if not np.isfinite(o) else float(o)
    if isinstance(o, float) and not math.isfinite(o):
        return None
    return o


def run(params: dict, ivm: float, acct: str, period: tuple[str, str], tf: str = "1h"):
    if tf == "5m":
        _load5()
    cfg = BotConfig()
    cfg.risk.account_type = acct
    cfg.execution.iv_multiplier = ivm
    strat = OwnerStylePlus(params, cfg.execution)
    return run_backtest(BARS[tf], DAILY, VOL, strat, cfg, period[0], period[1], features=FEATS[tf]), strat


def run_per_contract(params: dict, ivm: float, period: tuple[str, str]):
    """One contract per signal, no capital cap / settlement (research view)."""
    cfg = BotConfig()
    cfg.risk.account_type = "none"
    cfg.risk.starting_equity = 1e6
    cfg.execution.iv_multiplier = ivm
    strat = OwnerStylePlus(params, cfg.execution)
    return run_backtest(BARS["1h"], DAILY, VOL, strat, cfg, period[0], period[1], features=FEATS["1h"])


def _train_job(params: dict) -> dict:
    out = {"params": params}
    pnl = []
    for ivm in IVS:
        r, _ = run(params, ivm, "cash", TRAIN)
        m = r.metrics
        rec = {"cash_" + k: m.get(k) for k in ("final_equity", "avg_yearly_return_pct", "max_drawdown_pct", "trades")}
        t = run_per_contract(params, ivm, TRAIN).trades
        rec["pc_trades"] = int(len(t))
        rec["pc_total_pnl"] = round(float(t["pnl"].sum()), 2) if len(t) else 0.0
        rec["pc_mean_pnl"] = round(float(t["pnl"].mean()), 2) if len(t) else 0.0
        rec["pc_win_rate_pct"] = round(float((t["pnl"] > 0).mean() * 100), 1) if len(t) else 0.0
        out[f"iv{ivm}"] = rec
        pnl.append(rec["pc_total_pnl"])
    out["score"] = float(np.mean(pnl))
    out["eligible"] = all(out[f"iv{iv}"]["pc_trades"] >= MIN_TRADES for iv in IVS)
    return out


class Grid:
    """Evaluates TRAIN combinations (cached) and counts how many were tried."""

    def __init__(self, pool):
        self.pool = pool
        self.cache: dict[str, dict] = {}
        self.log: list[dict] = []

    @staticmethod
    def key(p):
        return json.dumps(p, sort_keys=True)

    def eval(self, plist: list[dict], stage: str) -> list[dict]:
        todo = [p for p in plist if self.key(p) not in self.cache]
        for p, res in zip(todo, self.pool.map(_train_job, todo)):
            self.cache[self.key(p)] = res
            self.log.append({"stage": stage, **res})
        return [self.cache[self.key(p)] for p in plist]


def best(results: list[dict]) -> dict:
    el = [r for r in results if r["eligible"]] or results
    return max(el, key=lambda r: r["score"])


def summarize(r) -> dict:
    keep = ("avg_yearly_return_pct", "yearly_return_pct", "cagr_pct", "total_return_pct", "max_drawdown_pct",
            "sharpe", "trades", "win_rate_pct", "profit_factor", "avg_win", "avg_loss", "final_equity",
            "exit_reasons", "tiers_used", "trading_days", "avg_trades_per_active_day", "max_trades_in_a_day")
    m = {k: r.metrics.get(k) for k in keep}
    t = r.trades
    if len(t):
        # Engine diagnostic: a 'ratchet' exit below the entry price can only
        # come from the min-of-stops rule (see engine_issues in the JSON).
        m["ratchet_exits_below_entry"] = int(((t["reason"] == "ratchet") & (t["exit_px"] < t["entry_px"])).sum())
        m["biggest_win"] = round(float(t["pnl"].max()), 2)
        m["avg_entry_premium"] = round(float(t["entry_px"].mean()), 2)
    return _clean(m)


def ratchet_bug_impact(r, ivm: float, tf: str = "1h") -> dict:
    """Engine issue check (informational, not used for any choice).

    When the ratchet stop and a lower stop (sl_pct / u_stop) trigger in the
    same bar, run_backtest fills at the LOWER one (min of stop fills), but a
    falling price reaches the higher (ratchet) stop first. For each 'ratchet'
    exit below the entry price, estimate the fill had the break-even ratchet
    been honoured: min(entry_px, bid at the bar's open). This is a lower
    bound when more than break-even had been locked.
    """
    from bot.backtest import OptionPricer
    from bot.config import ExecutionConfig

    f = FEATS[tf]
    pr = OptionPricer(ExecutionConfig(iv_multiplier=ivm))
    t = r.trades
    if not len(t):
        return {"n": 0, "pnl_understated_usd": 0.0}
    bad = t[(t["reason"] == "ratchet") & (t["exit_px"] < t["entry_px"])]
    rows, tot = [], 0.0
    for x in bad.itertuples():
        row = f.loc[x.exit_time]
        bid_open = pr.bid(float(row["open"]), x.strike, 390.0 - float(row["min_from_open"]), float(row["vix_prev"]),
                          x.direction > 0)
        fair = min(x.entry_px, bid_open)
        diff = (fair - x.exit_px) * 100 * x.contracts
        tot += diff
        rows.append({"exit_time": str(x.exit_time), "entry_px": x.entry_px, "engine_exit_px": x.exit_px,
                     "exit_if_ratchet_honoured": round(fair, 2), "pnl_diff_usd": round(diff, 2)})
    return {"n": len(rows), "pnl_understated_usd": round(tot, 2), "trades": rows}


def attribution(params: dict, period=TRAIN) -> dict:
    """Per-trade P&L of the UNGATED setups split by whether each gate would
    have passed (1 contract, account rules off, huge equity so the cap never
    binds). TRAIN only: this is how the gates were judged."""
    out = {}
    f = FEATS["1h"]
    pos = {ts: i for i, ts in enumerate(f.index)}
    for ivm in IVS:
        cfg = BotConfig()
        cfg.risk.account_type = "none"
        cfg.risk.starting_equity = 1e6
        cfg.execution.iv_multiplier = ivm
        strat = OwnerStylePlus({**params, **GATES_OFF}, cfg.execution)
        sig = strat.generate(f)
        r = run_backtest(BARS["1h"], DAILY, VOL, strat, cfg, period[0], period[1], features=f)
        t = r.trades.copy()
        t["sig_ts"] = [f.index[pos[e] - 1] for e in t["entry_time"]]
        t = t.join(sig, on="sig_ts")
        d = {"all": {"n": int(len(t)), "mean_pnl": round(float(t.pnl.mean()), 2)}}
        for g in ["dir_ok", "prob_ok", "stat_ok", "ev_ok"]:
            d[g] = {str(bool(k)): {"n": int(len(x)), "mean_pnl": round(float(x.pnl.mean()), 2)}
                    for k, x in t.groupby(g)}
        d["by_setup"] = {SETUP_NAMES[int(k)]: {"n": int(len(x)), "mean_pnl": round(float(x.pnl.mean()), 2)}
                         for k, x in t.groupby("raw_setup")}
        out[f"iv{ivm}"] = d
    return out


def day_report(params: dict, day: str, tf: str = "5m") -> dict:
    """What the strategy did on `day`: signals (with gates) and trades."""
    if tf == "5m":
        _load5()
    rep = {}
    for ivm in IVS:
        r, strat = run(params, ivm, "cash", CHECK5 if tf == "5m" else FULL, tf)
        sig = strat.generate(FEATS[tf])
        s = sig.loc[day]
        s = s[s["raw_signal"] != 0]
        f = FEATS[tf].loc[day]
        rows = []
        for ts, x in s.iterrows():
            rows.append({
                "bar": str(ts), "close": round(float(f.loc[ts, "close"]), 2),
                "side": "CALL" if x.raw_signal > 0 else "PUT", "setup": SETUP_NAMES[int(x.raw_setup)],
                "traded_signal": bool(x.signal != 0), "dir_ok": bool(x.dir_ok), "prob_ok": bool(x.prob_ok),
                "stat_ok": bool(x.stat_ok), "ev_ok": bool(x.ev_ok),
                "p_hit": None if not np.isfinite(x.p_hit) else round(float(x.p_hit), 3),
                "ev_usd": None if not np.isfinite(x.ev) else round(float(x.ev), 1),
                "stop": round(float(x.stop), 2), "target": round(float(x.target), 2),
            })
        t = r.trades
        t = t[pd.DatetimeIndex(t["entry_time"]).strftime("%Y-%m-%d") == day] if len(t) else t
        trades = [{
            "entry": str(x.entry_time), "exit": str(x.exit_time), "side": "CALL" if x.direction > 0 else "PUT",
            "strike": float(x.strike), "contracts": int(x.contracts), "entry_px": float(x.entry_px),
            "exit_px": float(x.exit_px), "pnl": round(float(x.pnl), 2), "reason": x.reason,
            "QQQ_entry": round(float(x.S_entry), 2), "QQQ_exit": round(float(x.S_exit), 2)} for x in t.itertuples()]
        eq = r.equity
        rep[f"iv{ivm}"] = {"raw_signals": rows, "trades": trades,
                           "equity_start_of_day": _clean(float(eq[eq.index < pd.Timestamp(day)].iloc[-1]))
                           if (eq.index < pd.Timestamp(day)).any() else None}
    return rep


def main():
    t0 = time.time()
    base = {**DEFAULTS}
    res: dict = {"strategy": "owner_style_plus", "protocol": __doc__, "min_trades_per_iv": MIN_TRADES, "notes": NOTES}
    with Pool(3) as pool:
        g = Grid(pool)

        # ---- Stage 1a: stop before the first +$50 -------------------------
        stops = ["none", "close", "pct30", "pct40", "level"]
        plist = [{**base, **gs, "stop_mode": sm} for sm in stops for gs in (GATES_OFF, GATES_ON)]
        r1 = g.eval(plist, "1a_stop")
        by_stop = {}
        for sm in stops:
            rr = [x for x in r1 if x["params"]["stop_mode"] == sm]
            by_stop[sm] = float(np.mean([x["score"] for x in rr]))
        stop_mode = max(by_stop, key=by_stop.get)
        res["stage1a_stop_scores"] = by_stop
        res["stop_mode_chosen"] = stop_mode
        print("stage 1a", by_stop, "->", stop_mode, f"{time.time() - t0:.0f}s", flush=True)

        # ---- Stage 1b: gate ablation --------------------------------------
        sets = {"none": GATES_OFF, "all": GATES_ON}
        for k in GATE_KEYS:
            sets["only_" + k] = {**GATES_OFF, k: True}
            sets["all_but_" + k] = {**GATES_ON, k: False}
        for k in GATE_KEYS[:3]:  # pairs with the EV gate
            sets["ev_gate+" + k] = {**GATES_OFF, "ev_gate": True, k: True}
        plist = [{**base, **gs, "stop_mode": stop_mode} for gs in sets.values()]
        r2 = g.eval(plist, "1b_gates")
        abl = {name: {"score": x["score"], "eligible": x["eligible"], "iv1.0": x["iv1.0"], "iv0.7": x["iv0.7"]}
               for name, x in zip(sets, r2)}
        res["stage1b_gate_ablation_train"] = abl
        b2 = best(r2)
        gate_set = {k: b2["params"][k] for k in GATE_KEYS}
        for k, v in abl.items():
            print(f"  {k:22s} score={v['score']:9.1f} elig={v['eligible']} iv1.0={v['iv1.0']} iv0.7={v['iv0.7']}")
        print("stage 1b ->", gate_set, flush=True)
        cur = {**base, **gate_set, "stop_mode": stop_mode}

        # ---- Stage 2: one-at-a-time threshold sweeps (plateau) -------------
        sweeps = []
        if cur["dir_gate"]:
            sweeps.append(("min_daily_bias", [0, 1, 2]))
            sweeps.append(("min_intraday_bias", [1, 2]))
        if cur["prob_gate"]:
            sweeps.append(("min_prob", [0.40, 0.45, 0.50, 0.55, 0.60]))
        if cur["stat_gate"]:
            sweeps.append(("z_max", [1.5, 2.0, 2.5, 3.0]))
            sweeps.append(("vxn_max", [0.30, 0.35, 0.40, 0.50]))
        if cur["ev_gate"]:
            sweeps.append(("ev_min", [-20.0, -10.0, 0.0, 10.0, 20.0]))
            sweeps.append(("ev_horizon_min", [30, 60, 120]))
        if cur["ev_gate"] or cur["prob_gate"]:
            sweeps.append(("drift_lookback_min", [390, 720, 1560]))
        res["stage2_sweeps"] = {}
        for name, vals in sweeps:
            plist = [{**cur, name: v} for v in vals]
            rr = g.eval(plist, "2_" + name)
            sc = [x["score"] for x in rr]
            elig = [x["eligible"] for x in rr]
            # plateau: mean of the value and its neighbours (edges count their
            # own score twice); only eligible values can be chosen.
            padded = np.pad(np.array(sc, float), 1, mode="edge")
            smooth = [float(padded[i:i + 3].mean()) for i in range(len(sc))]
            j = int(np.argmax([sm if e else -np.inf for sm, e in zip(smooth, elig)]))
            res["stage2_sweeps"][name] = {"values": vals, "score": sc, "eligible": elig, "plateau_score": smooth,
                                          "trades_iv1.0_iv0.7": [(x["iv1.0"]["pc_trades"], x["iv0.7"]["pc_trades"])
                                                                 for x in rr], "chosen": vals[j]}
            cur[name] = vals[j]
            print("stage 2", name, dict(zip(vals, np.round(sc, 1))), "->", vals[j],
                  [(x["iv1.0"]["pc_trades"], x["iv0.7"]["pc_trades"]) for x in rr], flush=True)

        # ---- Stage 3: strict 1-3 OTM vs fallback to nearest $1.50-5.50 ------
        rr = g.eval([{**cur, "strict": True}, {**cur, "strict": False}], "3_strict")
        res["stage3_strict"] = {"strict": rr[0]["score"], "fallback": rr[1]["score"],
                                "eligible": [rr[0]["eligible"], rr[1]["eligible"]]}
        cur = best(rr)["params"]
        print("stage 3", res["stage3_strict"], "-> strict =", cur["strict"], flush=True)

        res["train_combinations_tried"] = len(g.cache)
        res["train_log"] = _clean(g.log)
    res["params_chosen"] = cur
    print("combos tried:", res["train_combinations_tried"], f"{time.time() - t0:.0f}s", flush=True)

    # ---- per-trade gate attribution on TRAIN -----------------------------
    res["gate_trade_attribution_train"] = attribution(cur)
    if "--train-only" in sys.argv:
        print(json.dumps(_clean(res["gate_trade_attribution_train"]), indent=1))
        print("params:", cur)
        return

    # ---- final evaluation (TEST run once, as-is) ---------------------------
    ev = {}
    for name, per, tf in [("train", TRAIN, "1h"), ("test", TEST, "1h"), ("full", FULL, "1h"),
                          ("check_5m", CHECK5, "5m"), ("check_1h_same_window", CHECK5, "1h")]:
        for acct in ("cash", "none"):
            for ivm in IVS:
                r, _ = run(cur, ivm, acct, per, tf)
                ev[f"{name}_{acct}_iv{ivm}"] = summarize(r)
                if acct == "cash":
                    ev[f"{name}_{acct}_iv{ivm}"]["engine_min_of_stops_check"] = ratchet_bug_impact(r, ivm, tf)
                print(f"{name:22s} {acct:4s} iv{ivm}: avg/yr={r.metrics.get('avg_yearly_return_pct')} "
                      f"cagr={r.metrics.get('cagr_pct')} dd={r.metrics.get('max_drawdown_pct')} "
                      f"trades={r.metrics.get('trades')} final={r.metrics.get('final_equity')}", flush=True)
    res["evaluation"] = ev

    # ---- diagnostics on TEST (reported only; nothing below was used to choose) --
    pc = {}
    for ivm in IVS:
        t = run_per_contract(cur, ivm, TEST).trades
        by_year = t.groupby(pd.DatetimeIndex(t["entry_time"]).year)["pnl"].agg(["count", "sum"]) if len(t) else None
        pc[f"iv{ivm}"] = {"trades": int(len(t)), "total_pnl_usd": round(float(t["pnl"].sum()), 2) if len(t) else 0.0,
                          "mean_pnl_usd": round(float(t["pnl"].mean()), 2) if len(t) else 0.0,
                          "win_rate_pct": round(float((t["pnl"] > 0).mean() * 100), 1) if len(t) else 0.0,
                          "by_year": {int(y): {"trades": int(row["count"]), "pnl": round(float(row["sum"]), 2)}
                                      for y, row in by_year.iterrows()} if by_year is not None else {}}
    res["test_per_contract_no_cap_diagnostic"] = pc
    res["gate_trade_attribution_test_diagnostic_only"] = attribution(cur, TEST)
    tc = ev["test_cash_iv1.0"]["avg_yearly_return_pct"]
    tc7 = ev["test_cash_iv0.7"]["avg_yearly_return_pct"]
    res["meets_66pct_on_test"] = bool(tc is not None and tc >= 66.0)
    res["meets_66pct_on_test_iv0.7"] = bool(tc7 is not None and tc7 >= 66.0)

    # ---- 2026-12-01 on 5m bars -------------------------------------------
    res["day_2026_12_01_5m"] = day_report(cur, "2026-12-01", "5m")
    res["day_2026_12_01_1h"] = day_report(cur, "2026-12-01", "1h")
    res["runtime_s"] = round(time.time() - t0, 1)
    OUT.write_text(json.dumps(_clean(res), indent=2, default=str))
    print("wrote", OUT, f"{time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
