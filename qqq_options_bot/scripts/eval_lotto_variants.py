"""Lotto variants (round 8b): can cheap 0DTE QQQ lottos work for a $1,450 account?

Follow-up to scripts/eval_lotto.py (30 x ~$0.05 on 10 existing trend
detectors: every $1,450 account hit the $950 floor after 3-5 trades). The
owner said "do whatever", so this tries a few things a trader would naturally
try next. Every variant, threshold and the selection rule below were written
down BEFORE any of them was run; none was changed after a run, and no data
after 2025-08-29 was used to choose anything (it is reported, never tuned on).

VARIANTS (hold to the flatten = the 15:30 bar's open on hourly bars; no stop,
no target; contract = the nearest-to-the-money strike whose modeled ask is in
the band, no other strike; a fixed number of contracts, fewer only if a limit
binds)
  major_30x_005       new strict "major trend" detector (bot/strategies/
                      lotto_trend.py: move from the open >= 1.5 implied s.d.,
                      close in the trend end of the day's range, VWAP side,
                      at least normal volume, decided 12:30-14:30), 30 x
                      $0.03-0.05: the owner's example size on a stricter signal.
  major_10x_005       same detector, 10 x $0.03-0.05 (a third of the risk).
  major_5x_005        same detector, 5 x $0.03-0.05: about $32 at risk a trade,
                      so the $500 above the floor lasts ~15 losers.
  major_3x_010_020    same detector, 3 x $0.10-0.20: slightly pricier lottos.
                      Why: in this model a $0.05 ask is mostly spread and
                      slippage (at #10 its mid is about $0.02) and the $0.68
                      fee is 14% of it; at $0.15 both bite much less.
  impulse_late_5x_005 the repo's t1_apriori detector (volume-confirmed hourly
                      impulse, every setting fixed a priori; in eval_lotto it
                      had the best DEV result of the 8 non-control detectors at
                      all three price scenarios), keeping only its signals that
                      fill at 12:30-14:30 (buy later, closer to the money),
                      5 x $0.03-0.05.

ACCOUNTS (Black-Scholes prices at prior-day VXN x the scenario multiplier;
scenarios #1 / #10 / #20 from scripts/target_gauntlet.py)
  floor950  $1,450 cash account, fixed $950 floor only (each order sized so
            losing it all still leaves >= $950), from 2024-01-04 to 2026-12-01.
  no0409    the same with the signals of 2025-04-09 removed (the tariff-pause
            day, QQQ +12% in the afternoon) to see whether a result is that day.
  owner     $1,450 with the owner's default rules (floor = max($950, 75% of the
            high), daily loss stop, loss-streak brake).
  holdout   a fresh $1,450 account (fixed $950 floor) from 2025-09-02.
  edge      unlimited money, every signal traded: per-trade statistics.
Added after the first run (reporting only; variants and the selection rule
unchanged): owner_no0409 (owner account without 2025-04-09), holdout_owner
(fresh $1,450 from 2025-09-02 under the owner's rules), and a wider
`depends_on_2025_04_09` flag. The first flag looked only at the $950
account, which for the major_* variants was already at the floor before
2025-04-09; it now is True if, in the floor950 or owner account or the edge
run, at any scenario, the result is a gain with 2025-04-09 and not without.

SPREAD SENSITIVITY (`tight`, a model check, never used to choose anything):
in this model a $0.05 ask is mostly friction (at #10 a $0.05 ask is a $0.02
mid with a $0.00 bid; the round trip costs about $0.06 a share), while real
QQQ 0DTE options near $0.05 usually quote a penny wide. `tight` reruns the
edge, floor950 and holdout accounts at each scenario's IV with a $0.01
minimum spread and no slippage (fees unchanged).

SELECTION RULE (fixed in advance; dev = 2024-01-04 .. 2025-08-29)
  A variant qualifies if its floor950 account at #10 is above $1,450 on
  2025-08-29 both with and without 2025-04-09. Among those, the one with the
  highest #10 equity on 2025-08-29 without 2025-04-09 is chosen; its holdout
  is the out-of-sample answer. If none qualifies, nothing is chosen.

Costs: $0.65 + $0.03 per contract per side (also charged when a worthless
option is "sold" at a $0 bid; a real trader would let it expire, reported as
`pnl_if_worthless_expire`), spread at least $0.02 wide, slippage
$0.01-$0.03. No skew. Hourly bars.

RESULT (results/lotto_variants.json): nothing works. The rule chose
impulse_late_5x_005 (dev #10: $3,789, $1,786 without 2025-04-09). Its fresh
$1,450 account from 2025-09-02 went to the $950 floor at #1, #10 and #20
($950 / $953 / $954), with 0 wins in 16-17 trades, by April 2026; the same
with penny-wide spreads. Its whole-period $6,989 / $2,654 / $952 is dev
profit (at #10 it is $951 without 2025-04-09). Every major_* account with the
$950 floor reached the floor in 2024 with 0 wins; every variant's fresh
holdout account lost money at every scenario (best: major_3x_010_020 at #1,
$1,315); every variant's unlimited-money P&L after 2025-08-29 is negative
at every scenario, also with penny-wide spreads.

Usage:
    python scripts/eval_lotto_variants.py [--json results/lotto_variants.json]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig, PremiumTier  # noqa: E402
from bot.strategies.base import Strategy  # noqa: E402
from bot.strategies.lotto_trend import LottoTrend, lotto_exits  # noqa: E402
from scripts.eval_famous import _load  # noqa: E402
from scripts.gauntlet import _data  # noqa: E402
from scripts.target_gauntlet import END, SPLIT, START, scenario  # noqa: E402

START_EQUITY = 1450.0
FLOOR = 950.0
HOLDOUT_START = "2025-09-02"
BIG_DAY = "2025-04-09"
SCEN = (1, 10, 20)

VARIANTS = [
    dict(name="major_30x_005", detector="lotto_trend", band=(0.03, 0.05), contracts=30,
         desc="strict major-trend detector (12:30-14:30), 30 x $0.03-0.05 (owner's example size)"),
    dict(name="major_10x_005", detector="lotto_trend", band=(0.03, 0.05), contracts=10,
         desc="strict major-trend detector, 10 x $0.03-0.05"),
    dict(name="major_5x_005", detector="lotto_trend", band=(0.03, 0.05), contracts=5,
         desc="strict major-trend detector, 5 x $0.03-0.05"),
    dict(name="major_3x_010_020", detector="lotto_trend", band=(0.10, 0.20), contracts=3,
         desc="strict major-trend detector, 3 x $0.10-0.20 (pricier lottos)"),
    dict(name="impulse_late_5x_005", detector="t1_apriori_late", band=(0.03, 0.05), contracts=5,
         desc="t1_apriori hourly impulse, only fills 12:30-14:30, 5 x $0.03-0.05"),
]


class _Lotto(Strategy):
    """Fixed signals (direction and timing only) with the lotto contract."""

    def __init__(self, name: str, sig: pd.DataFrame, band: tuple[float, float]):
        super().__init__(name=name, params={}, exits=lotto_exits(), tier_order=("lotto",))
        self.prefer_premium, self.prefer_otm_strikes, self.prefer_strict = band, None, True
        self.risk_overrides = {}
        self._sig = sig[["signal"]].copy()

    def generate(self, f):
        return self._sig.loc[f.index]


def detector_signals(name: str, f: pd.DataFrame) -> pd.DataFrame:
    if name == "lotto_trend":
        return LottoTrend().generate(f)[["signal"]]
    if name == "t1_apriori_late":
        s = _load("bot.strategies.t1_apriori:T1APriori", None)
        sig = s.generate(f)[["signal"]].copy()
        close_min = f["min_from_open"].to_numpy() + 60  # hourly bars: bar close, minutes after 09:30
        late = (close_min >= 180) & (close_min <= 300)  # fills at 12:30, 13:30, 14:30
        sig.loc[~late, "signal"] = 0
        return sig
    raise ValueError(name)


def drop_day(sig: pd.DataFrame, day: str) -> pd.DataFrame:
    out = sig.copy()
    out.loc[np.asarray(out.index.date) == pd.Timestamp(day).date(), "signal"] = 0
    return out


def make_cfg(k: int, mode: str, band, contracts: int, tight: bool = False) -> BotConfig:
    sc = scenario(k)
    c = BotConfig()
    if tight:  # spread sensitivity: penny-wide quotes, no slippage (a model check only)
        c.execution.min_spread = 0.01
        sc = {**sc, "slippage": 0.0}
    c.risk.account_type = "cash"
    c.risk.starting_equity = START_EQUITY
    c.risk.sizing_mode = "tiers"
    c.tiers = (PremiumTier("lotto", band[0], band[1], contracts),)
    c.risk.max_capital_pct = 0.50
    c.execution.iv_multiplier = sc["iv_multiplier"]
    c.execution.slippage = sc["slippage"]
    if mode in ("edge", "floor950"):
        c.risk.floor_peak_fraction = None
        c.risk.bet_ramp_min = None
        c.risk.daily_max_loss_pct = None
        c.risk.daily_loss_room_share = None
        c.risk.loss_streak_halve = None
        c.risk.loss_streak_stop = None
        c.risk.equity_floor = FLOOR
    if mode == "edge":
        c.risk.starting_equity = 1e6
        c.risk.equity_floor = None
    return c


def _dates(t: pd.DataFrame) -> pd.DatetimeIndex:
    return pd.DatetimeIndex(t["entry_time"]).tz_localize(None).normalize()


def _eq_on(eq: pd.Series, day: str) -> float:
    e = eq[eq.index <= pd.Timestamp(day)]
    return round(float(e.iloc[-1]), 2) if len(e) else START_EQUITY


def account(r) -> dict:
    t, eq = r.trades, r.equity
    n = int(len(t))
    out = {"end": round(float(r.metrics.get("final_equity", START_EQUITY)), 2), "trades": n,
           "wins": int((t["pnl"] > 0).sum()) if n else 0,
           "high": round(max(START_EQUITY, float(eq.max()) if len(eq) else START_EQUITY), 2),
           "low": round(min(START_EQUITY, float(eq.min()) if len(eq) else START_EQUITY), 2),
           "equity_2025_08_29": _eq_on(eq, SPLIT)}
    if n:
        d = _dates(t)
        out.update({
            "first_trade": str(d[0].date()), "last_trade": str(d[-1].date()),
            "best_trade": round(float(t["pnl"].max()), 2),
            "best_trade_date": str(d[int(t["pnl"].to_numpy().argmax())].date()),
            "traded_2025_04_09": bool((d == pd.Timestamp(BIG_DAY)).any()),
            "pnl_2025_04_09": round(float(t["pnl"][d == pd.Timestamp(BIG_DAY)].sum()), 2),
            "avg_contracts": round(float(t["contracts"].mean()), 1),
        })
    return out


def edge_stats(r, contracts: int, fee: float) -> dict:
    t = r.trades
    if not len(t):
        return {"trades": 0}
    pnl = t["pnl"].to_numpy(float)
    roi = pnl / t["cost"].to_numpy(float)
    d = _dates(t)
    dev = d <= pd.Timestamp(SPLIT)
    worthless = t["exit_px"].to_numpy(float) <= 0
    order = np.argsort(pnl)[::-1]
    top = [{"date": str(d[i].date()), "dir": "call" if t["direction"].iloc[i] > 0 else "put",
            "strike": float(t["strike"].iloc[i]), "entry_px": float(t["entry_px"].iloc[i]),
            "exit_px": float(t["exit_px"].iloc[i]), "pnl": round(float(pnl[i]), 2)} for i in order[:3]]
    return {
        "trades": int(len(t)), "wins": int((pnl > 0).sum()), "win_rate_pct": round(float((pnl > 0).mean() * 100), 1),
        "worthless_pct": round(float(worthless.mean() * 100), 1),
        "avg_premium": round(float(t["entry_px"].mean()), 3), "avg_cost": round(float(t["cost"].mean()), 2),
        "avg_roi_pct": round(float(roi.mean() * 100), 1),
        "pnl": round(float(pnl.sum()), 2), "pnl_dev": round(float(pnl[dev].sum()), 2),
        "pnl_holdout": round(float(pnl[~dev].sum()), 2), "trades_dev": int(dev.sum()),
        "trades_holdout": int((~dev).sum()), "wins_holdout": int((pnl[~dev] > 0).sum()),
        "pnl_without_2025_04_09": round(float(pnl[d != pd.Timestamp(BIG_DAY)].sum()), 2),
        "pnl_dev_without_2025_04_09": round(float(pnl[dev & (d != pd.Timestamp(BIG_DAY))].sum()), 2),
        "pnl_without_best_3": round(float(np.sort(pnl)[:-3].sum()), 2) if len(pnl) > 3 else None,
        # a real trader lets a worthless option expire instead of paying the selling fee
        "pnl_if_worthless_expire": round(float(pnl.sum() + worthless.sum() * contracts * fee), 2),
        "top_3": top,
    }


def evaluate(v: dict, bars, daily, vxn, f, sig: pd.DataFrame) -> dict:
    band, n = v["band"], v["contracts"]
    fee = BotConfig().execution.commission_per_contract + BotConfig().execution.fees_per_contract
    full = _Lotto(v["name"], sig, band)
    no09 = _Lotto(v["name"], drop_day(sig, BIG_DAY), band)
    on = sig["signal"].to_numpy() != 0
    res = {"name": v["name"], "description": v["desc"], "detector": v["detector"], "band": list(band),
           "contracts": n, "signals": int(on.sum()),
           "signals_dev": int((on & (f.index <= pd.Timestamp(SPLIT, tz=f.index.tz) + pd.Timedelta(days=1))).sum()),
           "signal_on_2025_04_09": bool(on[np.asarray(f.index.date) == pd.Timestamp(BIG_DAY).date()].any())}
    runs = (("floor950", full, START, "floor950", False), ("no0409", no09, START, "floor950", False),
            ("owner", full, START, "owner", False), ("owner_no0409", no09, START, "owner", False),
            ("holdout", full, HOLDOUT_START, "floor950", False), ("holdout_owner", full, HOLDOUT_START, "owner", False),
            ("edge", full, START, "edge", False),
            ("tight_floor950", full, START, "floor950", True), ("tight_holdout", full, HOLDOUT_START, "floor950", True),
            ("tight_edge", full, START, "edge", True))
    for mode, strat, start, cfg_mode, tight in runs:
        res[mode] = {}
        for k in SCEN:
            r = run_backtest(bars, daily, vxn, strat, make_cfg(k, cfg_mode, band, n, tight), start, END, features=f)
            res[mode][f"s{k}"] = edge_stats(r, n, fee) if cfg_mode == "edge" else account(r)
    gain = []
    for k in SCEN:
        s = f"s{k}"
        gain.append(res["floor950"][s]["end"] > START_EQUITY >= res["no0409"][s]["end"])
        gain.append(res["owner"][s]["end"] > START_EQUITY >= res["owner_no0409"][s]["end"])
        e = res["edge"][s]
        gain.append(e.get("pnl", 0) > 0 >= e.get("pnl_without_2025_04_09", 0))
    res["depends_on_2025_04_09"] = any(gain)
    res["delta_end_from_2025_04_09"] = {
        acct: {f"s{k}": round(res[acct][f"s{k}"]["end"] - res[no][f"s{k}"]["end"], 2) for k in SCEN}
        for acct, no in (("floor950", "no0409"), ("owner", "owner_no0409"))}
    d10, d10x = res["floor950"]["s10"]["equity_2025_08_29"], res["no0409"]["s10"]["equity_2025_08_29"]
    res["dev_s10_equity_2025_08_29"] = d10
    res["dev_s10_equity_2025_08_29_without_2025_04_09"] = d10x
    res["qualifies"] = bool(d10 > START_EQUITY and d10x > START_EQUITY)
    return res


def line(r: dict) -> str:
    a = r["floor950"]
    h = r["holdout"]
    e = r["edge"]["s10"]
    ends = " / ".join(f"${a[f's{k}']['end']:,.0f}" for k in SCEN)
    hends = " / ".join(f"${h[f's{k}']['end']:,.0f}" for k in SCEN)
    o = r["owner"]
    oends = " / ".join(f"${o[f's{k}']['end']:,.0f}" for k in SCEN)
    th = " / ".join(f"${r['tight_holdout'][f's{k}']['end']:,.0f}" for k in SCEN)
    return (f"{r['name']:<20} signals {r['signals']:>3}  $1,450 -> {ends} (#1/#10/#20, trades {a['s10']['trades']}, "
            f"wins {a['s10']['wins']}, high ${a['s10']['high']:,.0f})  owner {oends}  "
            f"dev#10 ${r['dev_s10_equity_2025_08_29']:,.0f} "
            f"(w/o 4/9 ${r['dev_s10_equity_2025_08_29_without_2025_04_09']:,.0f})  holdout {hends}  "
            f"edge#10 {e.get('trades', 0)} tr, {e.get('wins', 0)} wins, ${e.get('pnl', 0):,.0f} "
            f"(w/o 4/9 ${e.get('pnl_without_2025_04_09', 0):,.0f}, holdout ${e.get('pnl_holdout', 0):,.0f})  "
            f"4/9-dependent {r['depends_on_2025_04_09']}  [tight spread: holdout {th}]")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", default=None)
    a = ap.parse_args()
    bars, daily, vxn, f = _data("1h")
    sigs: dict[str, pd.DataFrame] = {}
    out = []
    for v in VARIANTS:
        if v["detector"] not in sigs:
            sigs[v["detector"]] = detector_signals(v["detector"], f)
        r = evaluate(v, bars, daily, vxn, f, sigs[v["detector"]])
        out.append(r)
        print(line(r), flush=True)
    q = [r for r in out if r["qualifies"]]
    chosen = max(q, key=lambda r: r["dev_s10_equity_2025_08_29_without_2025_04_09"])["name"] if q else None
    print(f"selection (dev only, rule in the docstring): {chosen or 'none qualifies'}")
    summary = [{
        "name": r["name"], "signals": r["signals"],
        "floor950_end": {s: r["floor950"][s]["end"] for s in ("s1", "s10", "s20")},
        "floor950_trades": {s: r["floor950"][s]["trades"] for s in ("s1", "s10", "s20")},
        "floor950_wins": {s: r["floor950"][s]["wins"] for s in ("s1", "s10", "s20")},
        "floor950_high": {s: r["floor950"][s]["high"] for s in ("s1", "s10", "s20")},
        "floor950_end_without_2025_04_09": {s: r["no0409"][s]["end"] for s in ("s1", "s10", "s20")},
        "owner_end": {s: r["owner"][s]["end"] for s in ("s1", "s10", "s20")},
        "holdout_fresh_end": {s: r["holdout"][s]["end"] for s in ("s1", "s10", "s20")},
        "holdout_fresh_trades_wins": {s: [r["holdout"][s]["trades"], r["holdout"][s]["wins"]] for s in ("s1", "s10", "s20")},
        "edge_pnl_holdout": {s: r["edge"][s].get("pnl_holdout") for s in ("s1", "s10", "s20")},
        "depends_on_2025_04_09": r["depends_on_2025_04_09"], "qualifies": r["qualifies"],
    } for r in out]
    doc = {"summary": summary, "start_equity": START_EQUITY, "floor": FLOOR, "period": [START, END], "dev_end": SPLIT,
           "holdout_start": HOLDOUT_START, "scenarios": {f"s{k}": scenario(k) for k in SCEN},
           "selection_rule": "qualify if floor950 #10 equity on 2025-08-29 > $1,450 with and without 2025-04-09; "
                             "choose the highest without 2025-04-09; none if no variant qualifies",
           "chosen": chosen, "variants": out}
    if a.json:
        Path(a.json).write_text(json.dumps(doc, indent=2, default=str))


if __name__ == "__main__":
    main()
