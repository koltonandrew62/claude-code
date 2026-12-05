"""Random 0DTE strategies built from simple parts, for search.py.

A strategy is a small dict (a "spec") that can be saved as JSON and loaded
back by run_backtest.py and live.py with --spec:

    {"id": "...", "window": [600, 780], "sides": "both",
     "conditions": [["vwap_side"], ["rsi_strong", 60]],
     "exit": "vwap", "rules": {"use_stops": true, "stop_pct": 0.5, ...}}

Inside the time window (bar close times, minutes after midnight ET), the
first bar where every condition holds in the bullish form buys a call; where
every condition holds in the mirrored bearish form, a put. "sides" can limit
it to calls or puts. Conditions only look at bar i and earlier.
"""
from __future__ import annotations

import json
import random

from data import Series
from strategies import Signal, Strategy, end_minute, expected_move

# name -> list of parameter choices (an empty list means no parameter)
CONDITIONS = {
    "vwap_side": [],              # above VWAP / below
    "from_open": [0.0, 0.25, 0.5, 0.75],   # up >= k x normal day's move from the open
    "ema_side": [],               # EMA 9 above 21 / below
    "vwap_cross": [],             # just crossed above VWAP / below
    "ema_cross": [],              # EMA 9 just crossed above 21 / below
    "or_break": [30, 60],         # above the opening range high / below its low
    "pd_break": [],               # above yesterday's high / below its low
    "gap": [0.002, 0.004, 0.008], # gapped up at least this much / down
    "rsi_strong": [55, 60, 70],   # RSI above x / below 100-x (momentum)
    "rsi_weak": [30, 40],         # RSI below x / above 100-x (bounce)
    "near_extreme": [0.1, 0.2],   # within q of the day's range from its high / low
    "strong_bar": [0.5, 1.0],     # bar closed up >= m x ATR / down
    "stretch": [0.25, 0.5],       # >= k x day's move below VWAP (bounce) / above
}
STATE_EXITS = ("none", "vwap", "ema")
WINDOW_STARTS = [600, 630, 660, 690, 720, 780, 840, 870]     # 10:00 .. 14:30
WINDOW_LENGTHS = [30, 60, 120, 180, 300]
LAST_SIGNAL = 15 * 60


def check(cond: list, s: Series, i: int, bull: bool) -> bool:
    name, *p = cond
    b, d = s.bars[i], s.day_of(i)
    c = b.c
    if name == "vwap_side":
        return c > s.vwap[i] if bull else c < s.vwap[i]
    if name == "ema_side":
        return s.ema9[i] > s.ema21[i] if bull else s.ema9[i] < s.ema21[i]
    if name in ("vwap_cross", "ema_cross"):
        if i == d.first:
            return False
        if name == "vwap_cross":
            a0, a1 = s.bars[i - 1].c - s.vwap[i - 1], c - s.vwap[i]
        else:
            a0, a1 = s.ema9[i - 1] - s.ema21[i - 1], s.ema9[i] - s.ema21[i]
        return (a0 <= 0 < a1) if bull else (a0 >= 0 > a1)
    if name in ("from_open", "stretch"):
        em = expected_move(s, i)
        if em <= 0:
            return False
        if name == "from_open":
            return c - d.open >= p[0] * em if bull else d.open - c >= p[0] * em
        return c <= s.vwap[i] - p[0] * em if bull else c >= s.vwap[i] + p[0] * em
    if name == "or_break":
        hi, lo = s.or_hi[p[0]][i], s.or_lo[p[0]][i]
        if hi is None:
            return False
        return c > hi if bull else c < lo
    if name == "pd_break":
        if d.prev_high is None:
            return False
        return c > d.prev_high if bull else c < d.prev_low
    if name == "gap":
        if not d.prev_close:
            return False
        g = d.open / d.prev_close - 1
        return g >= p[0] if bull else g <= -p[0]
    if name == "rsi_strong":
        return s.rsi[i] > p[0] if bull else s.rsi[i] < 100 - p[0]
    if name == "rsi_weak":
        return s.rsi[i] < p[0] if bull else s.rsi[i] > 100 - p[0]
    if name == "near_extreme":
        hi, lo = s.day_hi[i], s.day_lo[i]
        if hi <= lo:
            return False
        return hi - c <= p[0] * (hi - lo) if bull else c - lo <= p[0] * (hi - lo)
    if name == "strong_bar":
        m = p[0] * s.atr[i]
        return c - b.o >= m if bull else b.o - c >= m
    raise ValueError(f"unknown condition {name}")


class GeneratedStrategy(Strategy):
    def __init__(self, spec: dict):
        self.spec = spec
        self.name = spec["id"]
        self.summary = describe(spec)
        self.start, self.end = spec["window"]

    def signal(self, s: Series, i: int) -> Signal | None:
        m = end_minute(s, i)
        if not self.start <= m <= self.end:
            return None
        conds, sides = self.spec["conditions"], self.spec["sides"]
        for kind, bull in (("call", True), ("put", False)):
            if sides not in ("both", kind + "s"):
                continue
            if all(check(c, s, i, bull) for c in conds):
                return Signal(kind, describe_conditions(conds, bull), self._exit(bull))
        return None

    def _exit(self, bull: bool):
        how = self.spec["exit"]
        if how == "vwap":
            return (lambda s, j: s.bars[j].c < s.vwap[j]) if bull else \
                   (lambda s, j: s.bars[j].c > s.vwap[j])
        if how == "ema":
            return (lambda s, j: s.ema9[j] < s.ema21[j]) if bull else \
                   (lambda s, j: s.ema9[j] > s.ema21[j])
        return lambda s, j: False


def random_spec(rnd: random.Random, ident: str) -> dict:
    start = rnd.choice(WINDOW_STARTS)
    end = min(LAST_SIGNAL, start + rnd.choice(WINDOW_LENGTHS))
    names = rnd.sample(sorted(CONDITIONS), rnd.choices([1, 2, 3], [4, 4, 2])[0])
    conds = [[n] + ([rnd.choice(CONDITIONS[n])] if CONDITIONS[n] else []) for n in names]
    use_stops = rnd.random() < 0.6
    rules = {"use_stops": use_stops, "strike_steps_otm": rnd.choice([0, 1, 2, 3])}
    if use_stops:
        rules.update(stop_pct=rnd.choice([0.25, 0.4, 0.5, 0.7]),
                     target_pct=rnd.choice([0.5, 1.0, 2.0, 4.0]),
                     trail_start_pct=rnd.choice([0.3, 0.5, 1.0, 100.0]),
                     trail_pct=rnd.choice([0.2, 0.3, 0.5]))
    return {"id": ident, "window": [start, end],
            "sides": rnd.choices(["both", "calls", "puts"], [6, 2, 2])[0],
            "conditions": conds, "exit": rnd.choice(STATE_EXITS), "rules": rules}


def _hhmm(m: int) -> str:
    return f"{m // 60}:{m % 60:02d}"


def describe_conditions(conds: list, bull: bool = True) -> str:
    return " & ".join(n + ("" if not p else f" {p[0]:g}") + ("" if bull else " (mirror)")
                      for n, *p in conds)


def describe(spec: dict) -> str:
    sides = {"both": "calls+puts", "calls": "calls", "puts": "puts"}[spec["sides"]]
    r = spec["rules"]
    exits = (f"stop -{r['stop_pct']:.0%} / target +{r['target_pct']:.0%}"
             if r.get("use_stops") else "no stop")
    return (f"{sides} {_hhmm(spec['window'][0])}-{_hhmm(spec['window'][1])} "
            f"[{describe_conditions(spec['conditions'])}] exit {spec['exit']}, {exits}, "
            f"strike +{r.get('strike_steps_otm', 1)}")


def load_spec(path: str) -> tuple[GeneratedStrategy, dict]:
    """A saved strategy and its rule settings (stops, strike)."""
    with open(path) as fh:
        spec = json.load(fh)
    spec = spec.get("spec", spec)            # keeper files wrap the spec
    return GeneratedStrategy(spec), spec["rules"]
