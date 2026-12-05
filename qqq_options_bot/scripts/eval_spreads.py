"""Scorecard: 0DTE credit spreads, iron condors and iron flies on QQQ with
the owner's $1,450 account (engine: bot/spreads.py).

Every strategy rule and setting is fixed in bot.spreads.STRATEGIES before any
result was seen; nothing here is tuned. Results are split at 2025-08-29
(scripts/target_gauntlet.SPLIT): "dev" = trades entered on or before it,
"holdout" = after it. The holdout is reported, never used to choose anything.

For every strategy, IV multiplier and friction mode the scorecard reports:
  * per 1 contract (no account limits): trades, win rate, average credit,
    total P&L (dev / holdout / all), the model's edge at mid before friction,
    the worst single trade;
  * the $1,450 account from 2024-01-04 in two modes ("owner": floor
    max($950, 75% of the high) and 15%->25% bet ramp; "floor950": fixed
    $950 floor, up to 50% of equity): end, high, max drawdown from the
    realized high, trades, last trade;
  * a fresh $1,450 account started 2025-09-02 (holdout only), both modes.

Diagnostics: QQQ's realized move over each strategy's holding window versus
the move VXN implies, dev and holdout, and realized variance by hour of day.

Option-price scenarios: --iv (IV = prior-day VXN x multiplier), --slippage,
--put-skew / --call-skew (default 0 = flat). Friction: --friction legs,complex.
Flags: --intrabar (pessimistic stop check at the bar's adverse extreme),
--waive-btc (no commission on a buy-to-close at $0.05 or less), --itm-cap
(deep in-the-money verticals bought back near their width; a sensitivity on a
known flaw of the per-leg spread model), --clock ushape (time to expiry in
"variance minutes" from QQQ's dev-period intraday variance pattern instead of
clock minutes). --sensitivities adds the itm-cap, intrabar, waiver and
U-shaped-clock grids to the JSON.

Usage:
    python scripts/eval_spreads.py                                   # full grid, print only
    python scripts/eval_spreads.py --sensitivities --json results/spreads.json
    python scripts/eval_spreads.py --strategy ic_16d --iv 0.7 --friction complex --intrabar
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time as _time
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.config import ExecutionConfig, RiskConfig  # noqa: E402
from bot.spreads import (  # noqa: E402
    FRICTIONS,
    STRATEGIES,
    load_features,
    per_contract_stats,
    run_spreads,
    simulate_account,
    split_trades,
)
from scripts.target_gauntlet import END, SPLIT, START  # noqa: E402

START_EQUITY = 1450.0
FRESH_START = "2025-09-02"  # first session after the split (2025-09-01 was Labor Day)
IVS = (0.60, 0.70, 0.85, 1.00)
STOP_STRATS = ("ic_16d_stop2x", "breakeven_ic")
SESSION_MIN = 390.0 * 252.0


def exe_for(iv: float, slippage: float = 0.01, put_skew: float = 0.0, call_skew: float = 0.0) -> ExecutionConfig:
    e = ExecutionConfig()
    e.iv_multiplier, e.slippage, e.put_skew, e.call_skew = float(iv), float(slippage), float(put_skew), float(call_skew)
    return e


def _acct(tr, mode, exe, start=None) -> dict:
    r = simulate_account(tr, mode, START_EQUITY, RiskConfig(), exe, start=start)
    log = r.pop("log")
    if start is None and log:
        at = [x["equity"] for x in log if pd.Timestamp(str(x["date"])) <= pd.Timestamp(SPLIT)]
        r["equity_at_split"] = round(at[-1], 2) if at else START_EQUITY
    return r


def _worst(tr: pd.DataFrame, k: int = 5) -> list[dict]:
    if not len(tr):
        return []
    w = tr.nsmallest(k, "pnl")
    return [{"date": str(r.date), "pnl": round(float(r.pnl), 2), "legs": r.legs, "reason": r.reason,
             "S_entry": round(float(r.S_entry), 2), "S_exit": round(float(r.S_exit), 2),
             "move_pct": round(float(r.move_pct), 2), "vxn_prev": round(float(r.vxn_prev), 4),
             "credit": float(r.credit), "close_cost": round(float(r.close_cost), 2),
             "worst_mtm": round(float(r.worst_mtm), 2)} for r in w.itertuples(index=False)]


def scenario(f, name: str, iv: float, friction: str, *, slippage=0.01, put_skew=0.0, call_skew=0.0,
             intrabar=False, waive_btc=False, itm_cap=False, clock=None, start=START, end=END,
             compact=False) -> dict:
    exe = exe_for(iv, slippage, put_skew, call_skew)
    tr = run_spreads(f, STRATEGIES[name], exe, friction=friction, intrabar=intrabar, waive_btc=waive_btc,
                     itm_cap=itm_cap, clock=clock, start=start, end=end)
    dev, hold = split_trades(tr, SPLIT)
    out = {"strategy": name, "iv_multiplier": iv, "friction": friction, "slippage": slippage,
           "put_skew": put_skew, "call_skew": call_skew, "intrabar": intrabar, "waive_btc": waive_btc,
           "itm_cap": itm_cap, "clock": "ushape_dev" if clock else "flat",
           "entries_skipped_no_credit": int(tr.attrs.get("skipped_no_credit", 0)),
           "per_contract": {"all": per_contract_stats(tr), "dev": per_contract_stats(dev),
                            "holdout": per_contract_stats(hold)},
           "account_owner": _acct(tr, "owner", exe),
           "account_floor950": _acct(tr, "floor950", exe),
           "fresh_owner": _acct(tr, "owner", exe, FRESH_START),
           "fresh_floor950": _acct(tr, "floor950", exe, FRESH_START)}
    if compact:
        keep = ("trades", "win_rate_pct", "avg_credit", "total_pnl", "avg_pnl", "gross_mid_total", "t_stat")
        for k, v in out["per_contract"].items():
            wt = v.get("worst_trade")
            out["per_contract"][k] = {**{x: v.get(x) for x in keep},
                                      "worst_trade": {"date": wt["date"], "pnl": wt["pnl"]} if wt else None}
        for k in ("account_owner", "account_floor950", "fresh_owner", "fresh_floor950"):
            a = out[k]
            out[k] = {x: a.get(x) for x in ("end", "high", "max_dd_pct", "trades", "last_trade", "floor_breaches")}
    else:
        out["worst_trades"] = _worst(tr)
    out["_trades"] = tr
    return out


# ---------------------------------------------------------------- diagnostics
def realized_vs_implied(f: pd.DataFrame) -> dict:
    """QQQ's open-to-open log move over each holding window vs VXN's implied s.d.

    rms_ratio = RMS(realized log move) / RMS(VXN x sqrt(minutes / (390 x 252)));
    median_ratio = median(|move| / implied s.d.) / 0.6745 (big days count less).
    A ratio of 0.55 means the model is roughly fair for a seller at IV
    multiplier ~0.55; any higher multiplier is a built-in seller edge in this
    model.
    """
    t = pd.Series(f.index.time, index=f.index)
    out = {}
    for label, (a, b) in {"10:30->15:30": ("10:30", "15:30"), "13:30->15:30": ("13:30", "15:30"),
                          "14:30->15:30": ("14:30", "15:30")}.items():
        ta, tb = pd.Timestamp(a).time(), pd.Timestamp(b).time()
        oa = f["open"][t == ta]
        ob = f["open"][t == tb]
        da = pd.Series(oa.to_numpy(), index=oa.index.date)
        db = pd.Series(ob.to_numpy(), index=ob.index.date)
        iv = pd.Series(f["vix_prev"][t == ta].to_numpy(), index=oa.index.date)
        common = da.index.intersection(db.index)
        r = np.log(db[common] / da[common])
        mins = (pd.Timestamp(b) - pd.Timestamp(a)).total_seconds() / 60.0
        sd = iv[common] * math.sqrt(mins / SESSION_MIN)
        res = {}
        for part, mask in (("dev", pd.to_datetime(pd.Index(common)) <= pd.Timestamp(SPLIT)),
                           ("holdout", pd.to_datetime(pd.Index(common)) > pd.Timestamp(SPLIT))):
            rr, ss = r[mask].to_numpy(float), sd[mask].to_numpy(float)
            if not len(rr):
                continue
            res[part] = {"days": int(len(rr)),
                         "rms_ratio": round(float(np.sqrt((rr ** 2).mean()) / np.sqrt((ss ** 2).mean())), 3),
                         # robust: median |move / implied s.d.| / 0.6745 (= 1.0 for a fair normal model)
                         "median_ratio": round(float(np.median(np.abs(rr) / ss) / 0.6745), 3),
                         "share_beyond_1sd_at_iv1.0_pct": round(float((np.abs(rr) > ss).mean() * 100), 1),
                         "share_beyond_1sd_at_iv0.7_pct": round(float((np.abs(rr) > 0.7 * ss).mean() * 100), 1),
                         "share_beyond_1sd_at_iv0.6_pct": round(float((np.abs(rr) > 0.6 * ss).mean() * 100), 1)}
        out[label] = res
    return out


def variance_by_hour(f: pd.DataFrame, until: str | None = None) -> dict:
    """Realized open-to-close variance per minute of each bar, relative to the
    10:30-15:30 average (the model spreads variance evenly over the day).
    until: only bars on or before this date (dev only for the clock sensitivity)."""
    if until is not None:
        f = f[f.index < pd.Timestamp(until, tz=f.index.tz) + pd.Timedelta(days=1)]
    t = pd.Series(f.index.time, index=f.index)
    r2 = np.log(f["close"] / f["open"]) ** 2
    full = {pd.Timestamp(x).time(): 60.0 for x in ("09:30", "10:30", "11:30", "12:30", "13:30", "14:30")}
    full[pd.Timestamp("15:30").time()] = 30.0
    normal = pd.Series(f.index.date).map(pd.Series(f.index.date).value_counts()).to_numpy() == 7
    per_min = {k: float(r2[(t == k).to_numpy() & normal].mean() / m) for k, m in full.items()}
    mid = np.mean([per_min[pd.Timestamp(x).time()] for x in ("10:30", "11:30", "12:30", "13:30", "14:30")])
    return {k.strftime("%H:%M"): round(v / mid, 2) for k, v in per_min.items()}


# ------------------------------------------------------------------- output
def line(s: dict) -> str:
    pc = s["per_contract"]
    a, d, h = pc["all"], pc["dev"], pc["holdout"]
    o, m, fo, fm = s["account_owner"], s["account_floor950"], s["fresh_owner"], s["fresh_floor950"]
    wt = a.get("worst_trade") or {}
    return (f"{s['strategy']:<16} iv {s['iv_multiplier']:.2f} {s['friction']:<7} n {a.get('trades', 0):>3} "
            f"win {a.get('win_rate_pct', 0):>5}% cr {a.get('avg_credit', 0):>5} | 1-lot dev ${d.get('total_pnl', 0):>9,.0f} "
            f"hold ${h.get('total_pnl', 0):>8,.0f} (mid-edge ${a.get('gross_mid_total', 0):>7,.0f}) worst ${wt.get('pnl', 0):>7,.0f} "
            f"{wt.get('date', '')} | owner ${o['end']:>7,.0f} dd {o['max_dd_pct']:>5}% n {o['trades']:>3} last {o['last_trade']} "
            f"| f950 ${m['end']:>8,.0f} dd {m['max_dd_pct']:>5}% | fresh ${fo['end']:>6,.0f}/${fm['end']:>6,.0f}")


def _positive(rows) -> dict:
    """Per strategy: the scenarios whose 1-contract P&L is > 0 in BOTH dev and holdout."""
    out: dict = {}
    for s in rows:
        pc = s["per_contract"]
        ok = (pc["dev"].get("total_pnl") or 0) > 0 and (pc["holdout"].get("total_pnl") or 0) > 0
        out.setdefault(s["strategy"], [])
        if ok:
            out[s["strategy"]].append(f"iv{s['iv_multiplier']:.2f}_{s['friction']}")
    return out


def _strip(s: dict) -> dict:
    return {k: v for k, v in s.items() if k != "_trades"}


def settings_doc() -> dict:
    e, r = ExecutionConfig(), RiskConfig()
    return {
        "data": f"QQQ 1h bars {START}..{END}, IV = prior-day VXN close x multiplier (bot.indicators vix_prev)",
        "split": f"dev = entered on or before {SPLIT}; holdout = after (reported only, never used to choose)",
        "start_equity": START_EQUITY, "fresh_start": FRESH_START,
        "strategies": {k: {"rule": v.rule, "structure": v.structure, "entry_bar_open": v.entry_time.strftime("%H:%M"),
                           "short_delta": v.short_delta, "wing": v.wing, "stop": v.stop,
                           "stop_mult": v.stop_mult if v.stop == "total" else None}
                       for k, v in STRATEGIES.items()},
        "fills": {"legs": "each leg at the model bid (sell) / ask (buy): mid -/+ max($0.02, 3% of mid)/2 -/+ slippage, "
                          "rounded per leg, bids floored at 0",
                  "complex": "each leg at mid -/+ half the model spread (sells floored at 0), one slippage per order, "
                             "net rounded to $0.01"},
        "fees_per_contract_per_leg_per_side": e.commission_per_contract + e.fees_per_contract,
        "exit": "everything closed at the 15:30 bar's open (30 min before expiry; 11:30 open on half days); "
                "longs whose sale price is $0 left to expire (no fee); shorts always bought back; stops checked on "
                "the mid mark at bar closes and filled at the next open",
        "entry_skip": "no trade if the net credit is not positive",
        "account_owner": f"floor = max(${r.equity_floor:.0f}, {r.floor_peak_fraction} x realized high); "
                         "budget = min(bet_ramp(equity) x equity, equity - floor); bet_ramp 15% at <=$1,500 -> 25% at $10k",
        "account_floor950": "floor = $950; budget = min(50% x equity, equity - 950)",
        "max_loss_per_contract": "(width - credit) x 100 + round-trip fees of every leg",
        "contracts": "floor(budget / max loss per contract); skip if < 1; one position at a time; P&L at the exit",
        "not_modelled": ["real 0DTE smile/skew (flat unless --put-skew/--call-skew)",
                         "intraday IV changes (shock days use the prior close's VXN)",
                         "pattern-day-trader rule and margin-account requirements for spreads",
                         "early assignment (positions are flat before the close)"],
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--strategy", action="append", default=None, help=f"one of {list(STRATEGIES)}; repeatable")
    ap.add_argument("--iv", default=",".join(f"{x:.2f}" for x in IVS), help="IV multipliers, comma separated")
    ap.add_argument("--friction", default=",".join(FRICTIONS), help="legs,complex")
    ap.add_argument("--slippage", type=float, default=0.01)
    ap.add_argument("--put-skew", type=float, default=0.0)
    ap.add_argument("--call-skew", type=float, default=0.0)
    ap.add_argument("--intrabar", action="store_true", help="pessimistic stop check at the bar's adverse extreme")
    ap.add_argument("--waive-btc", action="store_true", help="no commission on a buy-to-close at $0.05 or less")
    ap.add_argument("--itm-cap", action="store_true", help="cap a deep ITM vertical's buy-back near its width")
    ap.add_argument("--clock", choices=("flat", "ushape"), default="flat",
                    help="time to expiry in clock minutes (flat) or dev-measured variance minutes (ushape)")
    ap.add_argument("--start", default=START)
    ap.add_argument("--end", default=END)
    ap.add_argument("--sensitivities", action="store_true", help="also run the itm-cap, intrabar and waiver grids")
    ap.add_argument("--trades-csv", default=None, help="write every trade of the main grid to this CSV")
    ap.add_argument("--json", default=None)
    a = ap.parse_args()
    names = a.strategy or list(STRATEGIES)
    for n in names:
        if n not in STRATEGIES:
            raise SystemExit(f"unknown strategy {n!r}; choose from {list(STRATEGIES)}")
    ivs = [float(x) for x in a.iv.split(",")]
    fr = [x.strip() for x in a.friction.split(",")]
    for x in fr:
        if x not in FRICTIONS:
            raise SystemExit(f"--friction must be from {FRICTIONS}")
    t0 = _time.time()
    f = load_features()
    ushape = variance_by_hour(f, until=SPLIT)  # dev bars only: fixed before any holdout result
    clock = ushape if a.clock == "ushape" else None
    kw = dict(slippage=a.slippage, put_skew=a.put_skew, call_skew=a.call_skew, start=a.start, end=a.end)
    main_rows, all_trades = [], []
    for n in names:
        for iv in ivs:
            for x in fr:
                s = scenario(f, n, iv, x, intrabar=a.intrabar, waive_btc=a.waive_btc, itm_cap=a.itm_cap,
                             clock=clock, **kw)
                print(line(s), flush=True)
                if a.trades_csv:
                    t = s["_trades"].copy()
                    t.insert(0, "strategy", n)
                    t.insert(1, "iv_multiplier", iv)
                    t.insert(2, "friction", x)
                    all_trades.append(t)
                main_rows.append(_strip(s))
    out = {"settings": settings_doc(),
           "run": {"iv_multipliers": ivs, "frictions": fr, "slippage": a.slippage, "put_skew": a.put_skew,
                   "call_skew": a.call_skew, "intrabar": a.intrabar, "waive_btc": a.waive_btc,
                   "itm_cap": a.itm_cap, "clock": a.clock, "start": a.start, "end": a.end},
           "diagnostics": {"realized_vs_vxn_implied": realized_vs_implied(f),
                           "variance_per_minute_by_bar_all": variance_by_hour(f),
                           "variance_per_minute_by_bar_dev": ushape,
                           "variance_per_minute_by_bar_holdout": variance_by_hour(f[f.index > pd.Timestamp(SPLIT, tz=f.index.tz) + pd.Timedelta(days=1)])},
           "matrix_total_pnl_per_contract": {}, "scenarios": main_rows}
    for s in main_rows:
        pc = s["per_contract"]
        out["matrix_total_pnl_per_contract"].setdefault(s["strategy"], {})[f"iv{s['iv_multiplier']:.2f}_{s['friction']}"] = {
            "dev": pc["dev"].get("total_pnl"), "holdout": pc["holdout"].get("total_pnl"),
            "owner_end": s["account_owner"]["end"], "floor950_end": s["account_floor950"]["end"],
            "fresh_owner_end": s["fresh_owner"]["end"], "fresh_floor950_end": s["fresh_floor950"]["end"]}
    if a.sensitivities:
        sens = {"itm_cap": [], "intrabar_stops": [], "waive_btc": [], "ushape_clock": []}
        print("\n# sensitivity: deep-ITM verticals bought back near their width (--itm-cap)")
        for n in names:
            for iv in ivs:
                for x in fr:
                    s = scenario(f, n, iv, x, itm_cap=True, compact=True, **kw)
                    print(line(s), flush=True)
                    sens["itm_cap"].append(_strip(s))
        print("\n# sensitivity: pessimistic intrabar stop check (--intrabar)")
        for n in [x for x in names if x in STOP_STRATS]:
            for iv in ivs:
                for x in fr:
                    for cap in (False, True):
                        s = scenario(f, n, iv, x, intrabar=True, itm_cap=cap, compact=True, **kw)
                        print(line(s) + ("  [itm-cap]" if cap else ""), flush=True)
                        sens["intrabar_stops"].append(_strip(s))
        print("\n# sensitivity: buy-to-close commission waived at $0.05 or less (--waive-btc)")
        for n in names:
            for iv in ivs:
                for x in fr:
                    s = scenario(f, n, iv, x, waive_btc=True, compact=True, **kw)
                    print(line(s), flush=True)
                    sens["waive_btc"].append(_strip(s))
        print("\n# sensitivity: time priced in dev-measured variance minutes (--clock ushape)")
        for n in names:
            for iv in ivs:
                for x in fr:
                    s = scenario(f, n, iv, x, clock=ushape, compact=True, **kw)
                    print(line(s), flush=True)
                    sens["ushape_clock"].append(_strip(s))
        out["sensitivities"] = sens
        out["positive_dev_and_holdout_per_contract"] = {
            k: _positive(v) for k, v in (("main", main_rows), ("itm_cap", sens["itm_cap"]),
                                         ("ushape_clock", sens["ushape_clock"]),
                                         ("waive_btc", sens["waive_btc"]))}
    out["run"]["seconds"] = round(_time.time() - t0, 1)
    print(json.dumps(out["diagnostics"], indent=1))
    if a.trades_csv and all_trades:
        pd.concat(all_trades).to_csv(a.trades_csv, index=False)
    if a.json:
        Path(a.json).write_text(json.dumps(out, indent=1, default=str))
        print(f"wrote {a.json} in {out['run']['seconds']}s")


if __name__ == "__main__":
    main()
