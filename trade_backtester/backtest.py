#!/usr/bin/env python3
"""Trade backtester: type or paste your trades and get the results at once.

Run it:
    python backtest.py trades.txt             a file of trades (text or CSV)
    python backtest.py                        type or paste trades, empty line to finish
    python backtest.py -t "QQQ 663C 2 2.00 3.10" -t "QQQ 655P 1 1.40 0.60"
    python backtest.py trades.txt --watch     re-run every time you save the file

One trade per line:   [date] [time] [symbol] [contract] [qty] entry exit
    2026-12-01 10:35 QQQ 663C 2 2.00 3.10
    12/02 QQQ 655P x3 1.40 0.60
    QQQ 663 call 2.00 3.10                    qty 1 when left out
    QQQ 663C -1 1.80 0.90                     negative qty = short
    AAPL 50 shares 231.50 233.10              stock: add "shares"
    +45%                                      only the return of a trade
    $-80                                      only the dollar P&L of a trade

Options are 100 shares a contract. Fees default to $0.65 a contract each way
(no closing fee when the exit is 0, i.e. it expired worthless). Put fee=1.30
on a line to use your real fees for that trade.

Nothing to install. If numpy is installed the projection runs on more
simulated years in the same time.
"""
from __future__ import annotations

import argparse
import csv
import math
import os
import random
import re
import statistics
import sys
import textwrap
import time
from dataclasses import dataclass
from datetime import datetime

try:
    import numpy as np
except ImportError:  # the projection falls back to plain Python
    np = None

# ----------------------------------------------------------------- defaults --
# Change these here or with the flags (python backtest.py --help).
START = 2_000.0            # account the "what if" and the projection start from
TARGET = 1_000_000.0       # goal for the projection
FLOOR = 950.0              # stop trading if the account falls to this (0 = off)
BETS = (5, 10, 15, 25)     # % of the account put into each trade, projected
FEE_PER_CONTRACT = 0.65    # options commission per contract, each way
TRADING_DAYS = 252         # trading days the projection covers (one year)
SIMS = 2_000               # simulated years per bet size
SEED = 7                   # same seed = same projection numbers every run

MAX_CELLS_NUMPY = 8_000_000   # simulated years x trades per bet size
MAX_CELLS_PYTHON = 2_000_000


class TradeError(ValueError):
    """A line that could not be read as a trade."""


@dataclass
class Trade:
    line: int
    text: str
    date: str = ""                  # "2026-12-01", or "12/01" without a year
    day: datetime | None = None     # parsed date, when it has a year
    time: str = ""
    symbol: str = ""
    contract: str = ""
    kind: str = "option"            # call, put, option, stock, pct, pnl
    side: int = 1                   # 1 long, -1 short
    qty: float = 1.0
    entry: float | None = None
    exit: float | None = None
    fees: float | None = None
    net: float | None = None        # dollars after fees
    cost: float | None = None       # dollars paid (or taken in) to open
    ret: float | None = None        # net / cost: 0.45 is +45%

    @property
    def outcome(self) -> float:
        return self.net if self.net is not None else self.ret


# ------------------------------------------------------------------ parsing --
DATE_FORMATS = [
    (re.compile(r"^\d{4}-\d{1,2}-\d{1,2}$"), "%Y-%m-%d"),
    (re.compile(r"^\d{1,2}/\d{1,2}/\d{4}$"), "%m/%d/%Y"),
    (re.compile(r"^\d{1,2}/\d{1,2}/\d{2}$"), "%m/%d/%y"),
]
MONTH_DAY_RE = re.compile(r"^(\d{1,2})/(\d{1,2})$")
TIME_RE = re.compile(r"^\d{1,2}:\d{2}(?::\d{2})?(?:[ap]m)?$", re.I)
CONTRACT_RE = re.compile(r"^(\d+(?:\.\d+)?)([cp])$", re.I)
WORD_CONTRACT_RE = re.compile(
    r"(?<![\w.:/$@+-])(\d+(?:\.\d+)?)\s*(calls?|puts?|c|p)\b", re.I)
QTY_RE = re.compile(r"^(?:x(\d+)|(\d+)x)$", re.I)
FEE_RE = re.compile(r"^fees?=\$?(\d+(?:\.\d+)?)$", re.I)
NUMBER_RE = re.compile(r"^([+-]?)(\$?)([+-]?)(\d+(?:\.\d*)?|\.\d+)(%?)$")
SYMBOL_RE = re.compile(r"^/?[A-Za-z][A-Za-z.]{0,6}$")

SKIP_WORDS = {
    "buy", "bought", "sell", "sold", "bto", "stc", "sto", "btc", "open",
    "close", "closed", "in", "out", "entry", "exit", "to", "at", "for", "and",
    "then", "qty", "contract", "contracts", "cons", "con", "x", "am", "pm",
    "et", "est", "edt", "ct", "cst", "cdt", "long",
}
SHORT_WORDS = {"short"}
STOCK_WORDS = {"stock", "stocks", "share", "shares", "sh", "shs", "equity"}
CALL_WORDS = {"call", "calls", "c"}
PUT_WORDS = {"put", "puts", "p"}


@dataclass
class _Num:
    value: float
    dollar: bool
    pct: bool
    whole: bool   # written without a decimal point, $ or %


def _number(tok: str) -> _Num | None:
    m = NUMBER_RE.match(tok.lstrip("@"))
    if not m:
        return None
    sign1, dollar, sign2, digits, pct = m.groups()
    value = float(digits)
    if (sign1 + sign2).count("-") == 1:
        value = -value
    return _Num(value, bool(dollar), bool(pct),
                whole=not dollar and not pct and "." not in digits)


def parse_date(tok: str) -> tuple[str, datetime | None] | None:
    """('2026-12-01', datetime) or ('12/01', None) for a date token, else None."""
    tok = tok.strip()
    for rx, fmt in DATE_FORMATS:
        if rx.match(tok):
            try:
                d = datetime.strptime(tok, fmt)
            except ValueError:
                raise TradeError(f"'{tok}' is not a real date") from None
            return d.strftime("%Y-%m-%d"), d
    m = MONTH_DAY_RE.match(tok)
    if m:
        month, day = int(m.group(1)), int(m.group(2))
        if not (1 <= month <= 12 and 1 <= day <= 31):
            raise TradeError(f"'{tok}' is not a real date")
        return f"{month:02d}/{day:02d}", None
    return None


def _kind_from_text(text: str) -> str | None:
    """call / put / stock if a contract description says so."""
    low = text.lower().strip()
    if low in CALL_WORDS or re.search(r"\bcalls?\b|\d\s?c\b", low):
        return "call"
    if low in PUT_WORDS or re.search(r"\bputs?\b|\d\s?p\b", low):
        return "put"
    if any(w in low.split() for w in STOCK_WORDS):
        return "stock"
    return None


def parse_line(text: str, line_no: int = 0,
               fee_per_contract: float = FEE_PER_CONTRACT) -> Trade:
    """Read one typed trade. Raises TradeError with a plain reason."""
    t = Trade(line=line_no, text=text.strip())
    s = re.sub(r"\s*(?:->|=>|\u2192)\s*", " ", text.strip())
    s = WORD_CONTRACT_RE.sub(
        lambda m: f" {m.group(1)}{m.group(2)[0].upper()} ", s)
    s = s.replace(",", " ")
    nums: list[_Num] = []
    qty_given: int | None = None
    kind: str | None = None
    fees: float | None = None
    side = 1
    for tok in s.split():
        low = tok.lower()
        if tok.startswith("#"):
            break                                   # rest of the line is a note
        date = parse_date(tok)
        if date:
            if not t.date:
                t.date, t.day = date
            continue                                # a 2nd date is the expiry
        if TIME_RE.match(tok):
            t.time = t.time or tok
            continue
        m = CONTRACT_RE.match(tok)
        if m:
            if not t.contract:
                t.contract = m.group(1) + m.group(2).upper()
                kind = "call" if m.group(2).upper() == "C" else "put"
            continue
        m = QTY_RE.match(tok)
        if m:
            qty_given = int(m.group(1) or m.group(2))
            continue
        m = FEE_RE.match(tok)
        if m:
            fees = float(m.group(1))
            continue
        if low in CALL_WORDS:
            kind = kind or "call"
            continue
        if low in PUT_WORDS:
            kind = kind or "put"
            continue
        if low in STOCK_WORDS:
            kind = "stock"
            continue
        if low in SHORT_WORDS:
            side = -1
            continue
        if low in SKIP_WORDS:
            continue
        num = _number(tok)
        if num:
            nums.append(num)
            continue
        if SYMBOL_RE.match(tok) or tok.isalpha():
            if not t.symbol and SYMBOL_RE.match(tok):
                t.symbol = tok.upper()
            continue                                # other words are notes
        raise TradeError(f"don't know what '{tok}' is")

    if any(n.pct for n in nums):
        if len(nums) != 1:
            raise TradeError("a % return goes alone on its line, e.g. +45%")
        t.kind, t.ret = "pct", nums[0].value / 100
        return t
    if len(nums) == 1 and nums[0].dollar:
        t.kind, t.net, t.fees = "pnl", nums[0].value, 0.0
        return t
    if len(nums) < 2:
        raise TradeError("need an entry and an exit price (2.00 3.10), "
                         "a % return (+45%) or a dollar P&L ($150)")
    if len(nums) == 2:
        qty = float(qty_given or 1)
        entry, exit_ = nums
    elif len(nums) == 3:
        if qty_given is not None:
            raise TradeError("found the quantity twice")
        if not nums[0].whole:
            raise TradeError("with three numbers the first is the quantity: "
                             "2 2.00 3.10")
        qty, entry, exit_ = nums[0].value, nums[1], nums[2]
    else:
        raise TradeError("too many numbers: write the strike with C or P "
                         "(663C), then qty, entry, exit")
    if entry.value < 0 or exit_.value < 0:
        raise TradeError("prices can't be negative")
    if qty == 0:
        raise TradeError("quantity is 0")
    if qty < 0:
        side, qty = -1, -qty
    t.kind = kind or "option"
    t.side, t.qty, t.entry, t.exit = side, qty, entry.value, exit_.value
    t.fees = fees
    return price(t, fee_per_contract)


def price(t: Trade, fee_per_contract: float = FEE_PER_CONTRACT) -> Trade:
    """Fill in fees, net, cost and return for a trade with entry and exit."""
    mult = 1 if t.kind == "stock" else 100
    if t.fees is None:
        if t.kind == "stock":
            t.fees = 0.0
        else:
            legs = 1 + (1 if t.exit > 0 else 0)     # expired worthless: no close
            t.fees = round(fee_per_contract * t.qty * legs, 2)
    gross = (t.exit - t.entry) * t.qty * mult * t.side
    t.net = round(gross - t.fees, 2)
    t.cost = t.entry * t.qty * mult
    t.ret = t.net / t.cost if t.cost > 0 else None
    return t


# CSV with a header row: column names it understands (any case, _ or space).
ALIASES = {
    "date": {"date", "day", "trade date", "exec date", "date/time", "datetime",
             "opened", "open date"},
    "time": {"time", "entry time", "open time", "exec time"},
    "symbol": {"symbol", "ticker", "underlying", "root", "stock"},
    "contract": {"contract", "strike", "option", "description", "desc",
                 "instrument"},
    "type": {"type", "call/put", "put/call", "right", "cp", "side",
             "direction"},
    "qty": {"qty", "quantity", "contracts", "size", "shares", "qty."},
    "entry": {"entry", "entry price", "buy", "buy price", "open price",
              "price in", "in", "avg buy", "avg entry", "bought"},
    "exit": {"exit", "exit price", "sell", "sell price", "close price",
             "price out", "out", "avg sell", "avg exit", "sold"},
    "fees": {"fees", "fee", "commission", "commissions", "comm",
             "fees & comm"},
    "ret": {"return", "return %", "return pct", "ret", "pct", "%", "pnl %",
            "p/l %", "p&l %", "gain %", "% return"},
    "pnl": {"pnl", "p&l", "p/l", "profit", "net", "net pnl", "net p/l",
            "net p&l", "profit/loss", "realized p/l", "realized p&l"},
}


def _header_map(cells: list[str]) -> dict[str, int] | None:
    found: dict[str, int] = {}
    for i, cell in enumerate(cells):
        name = " ".join(cell.strip().lower().replace("_", " ").split())
        for field, names in ALIASES.items():
            if name in names and field not in found:
                found[field] = i
    if ("entry" in found and "exit" in found) or "ret" in found \
            or "pnl" in found:
        return found
    return None


def _cell_number(text: str) -> float | None:
    text = text.strip().replace(",", "").replace("$", "").replace("%", "")
    if text.startswith("(") and text.endswith(")"):     # (80.00) = -80
        text = "-" + text[1:-1]
    if text in ("", "-", "--"):
        return None
    try:
        return float(text)
    except ValueError:
        raise TradeError(f"'{text}' is not a number") from None


def parse_row(cells: list[str], cols: dict[str, int], line_no: int,
              fee_per_contract: float = FEE_PER_CONTRACT) -> Trade:
    def get(field: str) -> str:
        i = cols.get(field)
        return cells[i].strip() if i is not None and i < len(cells) else ""

    t = Trade(line=line_no, text=",".join(cells))
    stamp = get("date").replace("T", " ").split()
    if stamp:
        date = parse_date(stamp[0])
        if not date:
            raise TradeError(f"'{stamp[0]}' is not a date")
        t.date, t.day = date
        if len(stamp) > 1:
            t.time = stamp[1]
    t.time = get("time") or t.time
    t.symbol = get("symbol").upper()
    t.contract = get("contract")
    kind = _kind_from_text(get("type")) or _kind_from_text(t.contract)
    if get("type").lower() in ("short", "sto"):
        t.side = -1
    entry, exit_ = _cell_number(get("entry")), _cell_number(get("exit"))
    if entry is not None and exit_ is not None:
        if entry < 0 or exit_ < 0:
            raise TradeError("prices can't be negative")
        qty = _cell_number(get("qty"))
        qty = 1.0 if qty is None else qty
        if qty == 0:
            raise TradeError("quantity is 0")
        if qty < 0:
            t.side, qty = -1, -qty
        t.kind, t.qty, t.entry, t.exit = kind or "option", qty, entry, exit_
        if kind in ("call", "put") and re.fullmatch(r"\d+(\.\d+)?", t.contract):
            t.contract += "C" if kind == "call" else "P"   # strike + C/P column
        t.fees = _cell_number(get("fees"))
        return price(t, fee_per_contract)
    ret = _cell_number(get("ret"))
    if ret is not None:
        t.kind, t.ret = "pct", ret / 100
        return t
    pnl = _cell_number(get("pnl"))
    if pnl is not None:
        t.kind, t.net, t.fees = "pnl", pnl, 0.0
        return t
    raise TradeError("no entry and exit, return or P&L in this row")


def load_trades(lines: list[str],
                fee_per_contract: float = FEE_PER_CONTRACT
                ) -> tuple[list[Trade], list[str]]:
    """Trades in input order, and a 'line N: reason' note per skipped line."""
    trades: list[Trade] = []
    errors: list[str] = []
    cols, delim, header_at = _find_header(lines)
    for no, raw in enumerate(lines, 1):
        line = raw.strip().lstrip("\ufeff")
        if not line or line.startswith("#") or no <= header_at:
            continue
        try:
            if cols is not None:
                cells = next(csv.reader([line], delimiter=delim))
                trades.append(parse_row(cells, cols, no, fee_per_contract))
            else:
                trades.append(parse_line(line.replace("\t", " "), no,
                                         fee_per_contract))
        except TradeError as e:
            errors.append(f"line {no} skipped ({line[:40]}): {e}")
    # Oldest first when every trade has a full date (broker exports are often
    # newest first). Trades on the same day keep their order, or go by time.
    if trades and all(t.day for t in trades):
        trades.sort(key=lambda t: (t.day, _minutes(t.time)))
    return trades, errors


def _find_header(lines: list[str]) -> tuple[dict[str, int] | None, str, int]:
    """A CSV header row among the first 15 lines: (columns, delimiter, line).
    Lines above it (report titles in broker exports) are skipped."""
    seen = 0
    for no, raw in enumerate(lines, 1):
        line = raw.strip().lstrip("\ufeff")
        if not line or line.startswith("#"):
            continue
        delim = "\t" if "\t" in line else ","
        cols = _header_map(next(csv.reader([line], delimiter=delim)))
        if cols is not None:
            return cols, delim, no
        seen += 1
        if seen >= 15:
            break
    return None, ",", 0


def _minutes(stamp: str) -> int:
    m = re.match(r"(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?$", stamp.strip(),
                 re.I)
    if not m:
        return 0
    h, mins, ampm = int(m.group(1)), int(m.group(2)), (m.group(3) or "").lower()
    if ampm == "pm" and h < 12:
        h += 12
    if ampm == "am" and h == 12:
        h = 0
    return h * 60 + mins


# -------------------------------------------------------------- statistics --
@dataclass
class Stats:
    n: int
    wins: int
    losses: int
    net: float | None
    fees: float
    avg_win: float | None
    avg_loss: float | None
    payoff: float | None
    profit_factor: float | None
    expectancy: float | None
    mean_ret: float | None
    median_ret: float | None
    sd_ret: float | None
    n_ret: int
    best: Trade | None
    worst: Trade | None
    win_streak: int
    loss_streak: int
    days: list[tuple[str, float, int]]   # (day, net $, trades)


def summarize(trades: list[Trade]) -> Stats:
    outcomes = [t.outcome for t in trades]
    wins = sum(1 for o in outcomes if o > 0)
    losses = sum(1 for o in outcomes if o < 0)
    dollar = [t for t in trades if t.net is not None]
    won = [t.net for t in dollar if t.net > 0]
    lost = [t.net for t in dollar if t.net < 0]
    rets = [t.ret for t in trades if t.ret is not None]

    def streak(sign: int) -> int:
        best = run = 0
        for o in outcomes:
            run = run + 1 if o * sign > 0 else 0
            best = max(best, run)
        return best

    days: dict[str, list[float]] = {}
    for t in dollar:
        if t.date:
            days.setdefault(t.date, []).append(t.net)
    avg_win = statistics.fmean(won) if won else None
    avg_loss = statistics.fmean(lost) if lost else None
    return Stats(
        n=len(trades), wins=wins, losses=losses,
        net=sum(t.net for t in dollar) if dollar else None,
        fees=sum(t.fees or 0 for t in dollar),
        avg_win=avg_win, avg_loss=avg_loss,
        payoff=avg_win / -avg_loss if avg_win and avg_loss else None,
        profit_factor=(sum(won) / -sum(lost) if lost else
                       (math.inf if won else None)),
        expectancy=statistics.fmean(t.net for t in dollar) if dollar else None,
        mean_ret=statistics.fmean(rets) if rets else None,
        median_ret=statistics.median(rets) if rets else None,
        sd_ret=statistics.stdev(rets) if len(rets) > 1 else None,
        n_ret=len(rets),
        best=max(dollar, key=lambda t: t.net) if dollar else None,
        worst=min(dollar, key=lambda t: t.net) if dollar else None,
        win_streak=streak(1), loss_streak=streak(-1),
        days=[(d, sum(v), len(v)) for d, v in days.items()],
    )


@dataclass
class Replay:
    curve: list[float]          # account after each dollar trade, start first
    high: float
    max_drawdown: float         # 0.25 = fell 25% from a high
    floor_trade: int | None     # trade number where the floor was hit
    too_big: list[int]          # trades that cost more than the account had


def replay(trades: list[Trade], start: float, floor: float) -> Replay:
    """The account if it started at `start` and made exactly these trades."""
    eq, high, dd = start, start, 0.0
    curve, too_big, floor_trade = [start], [], None
    for i, t in enumerate(trades, 1):
        if t.net is None:
            continue
        if t.cost and t.side == 1 and t.cost + (t.fees or 0) > eq + 1e-9:
            too_big.append(i)
        eq += t.net
        curve.append(eq)
        high = max(high, eq)
        if high > 0:
            dd = max(dd, min(1.0, (high - eq) / high))
        if floor_trade is None and floor > 0 and eq <= floor:
            floor_trade = i
    return Replay(curve, high, dd, floor_trade, too_big)


# -------------------------------------------------------------- projection --
def growth_per_trade(rets: list[float], f: float) -> float:
    """Average log growth of the account per trade at bet fraction f."""
    total = 0.0
    for r in rets:
        x = 1 + f * r
        if x <= 0:
            return -math.inf
        total += math.log(x)
    return total / len(rets)


def kelly(rets: list[float]) -> float | None:
    """Bet fraction (0.01 .. 1.00) that grows the account fastest, or None."""
    best_f, best_g = None, 0.0
    for i in range(1, 101):
        g = growth_per_trade(rets, i / 100)
        if g > best_g:
            best_f, best_g = i / 100, g
    return best_f


@dataclass
class Projection:
    bet: float
    growth: float          # account growth per trade, compounded (0.004 = 0.4%)
    sims: int
    median_end: float
    p10_end: float
    p90_end: float
    p_target: float
    p_floor: float
    median_drawdown: float


def project(rets: list[float], bet: float, n_trades: int, start: float,
            target: float, floor: float, sims: int = SIMS, seed: int = SEED,
            use_numpy: bool = True) -> Projection:
    """Simulate years of n_trades trades, each a random pick from `rets`,
    putting `bet` of the account into every trade. Trading stops for good the
    first time the account is at or below `floor`."""
    g = growth_per_trade(rets, bet)
    growth = math.exp(g) - 1 if g > -math.inf else -1.0
    if use_numpy and np is not None:
        sims = max(1, min(sims, MAX_CELLS_NUMPY // max(n_trades, 1)))
        ends, hit, ruined, dds = _project_numpy(rets, bet, n_trades, start,
                                                target, floor, sims, seed)
    else:
        sims = max(1, min(sims, MAX_CELLS_PYTHON // max(n_trades, 1)))
        ends, hit, ruined, dds = _project_python(rets, bet, n_trades, start,
                                                 target, floor, sims, seed)
    ends.sort()
    dds.sort()
    return Projection(bet, growth, sims, _pick(ends, 0.5), _pick(ends, 0.1),
                      _pick(ends, 0.9), hit / sims, ruined / sims,
                      _pick(dds, 0.5))


def _pick(sorted_values: list[float], q: float) -> float:
    i = min(len(sorted_values) - 1, max(0, int(q * len(sorted_values))))
    return sorted_values[i]


def _log_steps(rets, bet):
    steps = []
    for r in rets:
        x = 1 + bet * r
        steps.append(math.log(x) if x > 0 else -math.inf)
    return steps


def _project_python(rets, bet, n_trades, start, target, floor, sims, seed):
    rnd = random.Random(seed)
    steps = _log_steps(rets, bet)
    k = len(steps)
    log_target = math.log(target)
    log_floor = math.log(floor) if floor > 0 else -math.inf
    ends, dds, hit, ruined = [], [], 0, 0
    for _ in range(sims):
        level = peak = math.log(start)
        worst = 0.0
        reached = False
        for _ in range(n_trades):
            level += steps[int(rnd.random() * k)]
            if level > peak:
                peak = level
            elif level < peak:
                worst = max(worst, 1 - math.exp(level - peak))
            if level >= log_target:
                reached = True
            if level <= log_floor:
                ruined += 1
                break
        hit += reached
        ends.append(math.exp(min(level, 700.0)))
        dds.append(worst)
    return ends, hit, ruined, dds


def _project_numpy(rets, bet, n_trades, start, target, floor, sims, seed):
    rng = np.random.default_rng(seed)
    with np.errstate(divide="ignore"):
        steps = np.log(np.maximum(1 + bet * np.asarray(rets, float), 0.0))
    log_start = math.log(start)
    log_target = math.log(target)
    log_floor = math.log(floor) if floor > 0 else -np.inf
    chunk = max(1, 1_000_000 // n_trades)
    cols = np.arange(n_trades)
    ends, dds, hit, ruined = [], [], 0, 0
    for first in range(0, sims, chunk):
        m = min(chunk, sims - first)
        level = log_start + np.cumsum(
            steps[rng.integers(0, len(steps), size=(m, n_trades))], axis=1)
        below = level <= log_floor
        stopped = below.any(axis=1)
        last = np.where(stopped, below.argmax(axis=1), n_trades - 1)
        live = cols[None, :] <= last[:, None]
        hit += int(((level >= log_target) & live).any(axis=1).sum())
        ruined += int(stopped.sum())
        peak = np.maximum.accumulate(np.maximum(level, log_start), axis=1)
        with np.errstate(invalid="ignore"):
            drop = np.where(live, 1 - np.exp(level - peak), 0.0)
        dds.extend(np.nan_to_num(drop, nan=1.0).max(axis=1).tolist())
        ends.extend(np.exp(np.minimum(level[np.arange(m), last], 700.0))
                    .tolist())
    return ends, hit, ruined, dds


# ------------------------------------------------------------------ report --
def money(x: float | None, cents: bool = False, sign: bool = False) -> str:
    if x is None:
        return "n/a"
    if math.isinf(x):
        return "no limit"
    s = "-" if x < 0 else ("+" if sign and x > 0 else "")
    a = abs(x)
    if a >= 1e12:
        return f"{s}${a:.1e}"
    if a >= 1e9:
        return f"{s}${a / 1e9:,.1f} billion"
    if a >= 1e7:
        return f"{s}${a / 1e6:,.1f} million"
    return f"{s}${a:,.2f}" if cents else f"{s}${a:,.0f}"


def pct(x: float | None, digits: int = 1, sign: bool = True) -> str:
    if x is None:
        return "n/a"
    return f"{x * 100:{'+' if sign else ''}.{digits}f}%"


def plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


def spark(values: list[float], width: int = 60, ascii_only: bool = False) -> str:
    if len(values) < 2:
        return ""
    if len(values) > width:
        step = (len(values) - 1) / (width - 1)
        values = [values[round(i * step)] for i in range(width)]
    bars = " .:-=+*#" if ascii_only else "\u2581\u2582\u2583\u2584\u2585\u2586\u2587\u2588"
    lo, hi = min(values), max(values)
    if hi == lo:
        return bars[3] * len(values)
    return "".join(bars[int((v - lo) / (hi - lo) * (len(bars) - 1))]
                   for v in values)


def trades_per_day(trades: list[Trade]) -> float | None:
    days = {t.date for t in trades if t.date}
    if not days:
        return None
    return sum(1 for t in trades if t.date) / len(days)


def report(trades: list[Trade], errors: list[str], o: argparse.Namespace,
           out=sys.stdout) -> None:
    def w(line: str = "") -> None:
        out.write(line + "\n")

    for e in errors:
        w(f"! {e}")
    if errors:
        w()
    if not trades:
        w("No trades to test. One trade per line, e.g.  QQQ 663C 2 2.00 3.10")
        return

    s = summarize(trades)
    dates = sorted({t.date for t in trades if t.date})
    span = f", {dates[0]} to {dates[-1]}" if len(dates) > 1 else (
        f", {dates[0]}" if dates else "")
    w(f"TRADES ({s.n} trades{', ' + str(len(dates)) + ' days' if dates else ''}{span})")
    if len(trades) <= 40 or o.all:
        w(f"{'#':>3}  {'date':<10} {'sym':<5} {'contract':<8} {'type':<6}"
          f"{'qty':>5} {'entry':>8} {'exit':>8} {'fees':>6} {'net':>10} {'return':>8}")
        for i, t in enumerate(trades, 1):
            qty = "" if t.entry is None else f"{t.qty * t.side:g}"
            w(f"{i:>3}  {t.date:<10} {t.symbol[:5]:<5} {t.contract[:8]:<8} "
              f"{t.kind:<6}{qty:>5} "
              f"{'' if t.entry is None else f'{t.entry:.2f}':>8} "
              f"{'' if t.exit is None else f'{t.exit:.2f}':>8} "
              f"{'' if t.entry is None else f'{t.fees:.2f}':>6} "
              f"{money(t.net, cents=True, sign=True) if t.net is not None else '':>10} "
              f"{pct(t.ret) if t.ret is not None else '':>8}")
    else:
        w(f"  ({len(trades)} trades; add --all to list every one)")
    w()

    w("SUMMARY")
    if s.net is not None:
        w(f"  Net P&L          {money(s.net, cents=True, sign=True)}"
          f"   (fees {money(s.fees, cents=True)})")
    w(f"  Win rate         {s.wins / s.n * 100:.1f}%   "
      f"({s.wins} won, {s.losses} lost, {s.n - s.wins - s.losses} even)")
    if s.avg_win is not None or s.avg_loss is not None:
        payoff = f"   payoff {s.payoff:.2f}" if s.payoff else ""
        w(f"  Avg win / loss   {money(s.avg_win, cents=True, sign=True)} / "
          f"{money(s.avg_loss, cents=True)}{payoff}")
    if s.profit_factor is not None:
        pf = "no losses" if math.isinf(s.profit_factor) else f"{s.profit_factor:.2f}"
        w(f"  Profit factor    {pf}   (won $ / lost $; above 1 makes money)")
    if s.expectancy is not None or s.mean_ret is not None:
        parts = []
        if s.expectancy is not None:
            parts.append(f"{money(s.expectancy, cents=True, sign=True)} a trade")
        if s.mean_ret is not None:
            parts.append(f"{pct(s.mean_ret)} a trade (median {pct(s.median_ret)})")
        w(f"  Average          {'   '.join(parts)}")
    if s.best is not None:
        w(f"  Best / worst     {money(s.best.net, cents=True, sign=True)} "
          f"(#{trades.index(s.best) + 1}) / {money(s.worst.net, cents=True)} "
          f"(#{trades.index(s.worst) + 1})")
    w(f"  Longest streaks  {plural(s.win_streak, 'win')}, "
      f"{plural(s.loss_streak, 'loss', 'losses')}")
    if s.days:
        green = sum(1 for _, v, _ in s.days if v > 0)
        red = sum(1 for _, v, _ in s.days if v < 0)
        best_day = max(s.days, key=lambda d: d[1])
        worst_day = min(s.days, key=lambda d: d[1])
        w(f"  Days             {len(s.days)} traded: {green} green, {red} red; "
          f"best {best_day[0]} {money(best_day[1], sign=True)}, "
          f"worst {worst_day[0]} {money(worst_day[1], sign=True)}")
    w()

    if s.net is not None:
        r = replay(trades, o.start, o.floor)
        end = r.curve[-1]
        w(f"IF YOU STARTED WITH {money(o.start)} AND MADE EXACTLY THESE TRADES")
        w(f"  End {money(end)} ({pct(end / o.start - 1)})   high {money(r.high)}"
          f"   worst drop from a high {pct(-r.max_drawdown or 0.0, sign=False)}")
        w(f"  {spark(r.curve, ascii_only=o.ascii)}")
        if r.too_big:
            listed = ", ".join(f"#{i}" for i in r.too_big[:8])
            more = "" if len(r.too_big) <= 8 else f" and {len(r.too_big) - 8} more"
            w(f"  ! {len(r.too_big)} trade(s) cost more than the account had: "
              f"{listed}{more}")
        if r.floor_trade:
            w(f"  ! The account hit your {money(o.floor)} floor at trade "
              f"#{r.floor_trade}")
        w()

    if not o.no_projection:
        goal_check(trades, s, o, w)


def goal_check(trades: list[Trade], s: Stats, o: argparse.Namespace, w) -> None:
    rets = [t.ret for t in trades if t.ret is not None]
    w(f"CAN THESE TRADES TURN {money(o.start)} INTO {money(o.target)} "
      f"IN {o.days} TRADING DAYS?")
    if len(rets) < 2:
        w("  Needs at least 2 trades with entry and exit prices or % returns.")
        return
    per_day = o.per_day or trades_per_day(trades)
    note = ""
    if per_day is None:
        per_day, note = 1.0, " (no dates given, so 1 a day; set --per-day)"
    n_trades = max(1, round(per_day * o.days))
    need = (o.target / o.start) ** (1 / n_trades) - 1
    w(f"  Pace      {per_day:.1f} trades a day = {n_trades:,} trades{note}")
    w(f"  Needed    {pct(need, 2)} account growth on EVERY trade, compounded "
      f"({o.target / o.start:,.0f}x)")
    mean = statistics.fmean(rets)
    half = 1.96 * statistics.stdev(rets) / math.sqrt(len(rets))
    w(f"  Sample    {len(rets)} trades, average {pct(mean)} a trade; "
      f"95% range of the true average: {pct(mean - half)} to {pct(mean + half)}")
    if len(rets) < 100:
        w("            Under 100 trades the average is mostly luck. "
          "Treat the table as a rough guess.")

    k = kelly(rets)
    bets = sorted({b / 100 for b in o.bets} | ({k} if k else set()))
    t0 = time.perf_counter()
    rows = [project(rets, b, n_trades, o.start, o.target, o.floor,
                    o.sims, o.seed, not o.no_numpy) for b in bets]
    w()
    floor_head = f"hit {money(o.floor)}" if o.floor > 0 else "hit floor"
    w(f"  {'bet/trade':<12}{'growth/trade':>13}{'median end':>17}"
      f"{'worst 10%':>15}{'best 10%':>17}{'reach goal':>12}"
      f"{floor_head:>11}{'median drop':>13}")
    for p in rows:
        label = f"{p.bet * 100:.0f}%" + (" (Kelly)" if p.bet == k else "")
        w(f"  {label:<12}{pct(p.growth, 2):>13}{money(p.median_end):>17}"
          f"{money(p.p10_end):>15}{money(p.p90_end):>17}"
          f"{p.p_target * 100:>11.1f}%{p.p_floor * 100:>10.1f}%"
          f"{pct(-p.median_drawdown or 0.0, 0, sign=False):>13}")
    w(f"  ({rows[0].sims:,} simulated years per row, each trade a random pick "
      f"from yours; {time.perf_counter() - t0:.1f}s)")
    w()

    best = max(rows, key=lambda p: p.p_target)
    if k is None:
        verdict = ("NO. These trades lose money on average, so no bet size "
                   "grows the account; bigger bets only lose faster.")
    elif mean - half <= 0:
        verdict = (f"NOT PROVEN. {len(rets)} trades can't tell an edge from "
                   f"luck: the true average could be {pct(mean - half)} a "
                   f"trade, and then every bet size loses. The table only "
                   f"shows what happens if these exact trades repeat. "
                   f"Log more trades.")
    elif best.p_target == 0:
        verdict = (f"NO. None of the simulated years reached "
                   f"{money(o.target)} at any bet size.")
    elif best.p_target < 0.5:
        verdict = (f"UNLIKELY. At best {best.p_target * 100:.1f}% of simulated "
                   f"years reached {money(o.target)} (betting "
                   f"{best.bet * 100:.0f}%).")
    else:
        verdict = (f"ONLY IF THE NEXT {n_trades:,} TRADES MATCH THESE. "
                   f"{best.p_target * 100:.0f}% of simulated years reached "
                   f"{money(o.target)} betting {best.bet * 100:.0f}%.")
    wrap = textwrap.TextWrapper(width=78, subsequent_indent=" " * 12)
    w(wrap.fill(f"  Verdict   {verdict}"))

    low = [r - half for r in rets]
    k_low = kelly(low) if k is not None and mean - half > 0 else None
    if k_low is not None:
        p = project(low, k_low, n_trades, o.start, o.target, o.floor,
                    o.sims, o.seed, not o.no_numpy)
        w(wrap.fill(f"  Low end   If the true average is only {pct(mean - half)}"
                    f" a trade: best bet {k_low * 100:.0f}%, median end "
                    f"{money(p.median_end)}, reach goal "
                    f"{p.p_target * 100:.1f}%."))
    w("  Limits    Assumes future trades look like these. Ignores slippage you")
    w("            didn't record, whole-contract rounding, unsettled cash in a")
    w("            cash account (options settle the next day) and taxes.")


# -------------------------------------------------------------------- main --
def read_input(o: argparse.Namespace) -> list[str]:
    lines: list[str] = list(o.trade or [])
    if o.file and o.file != "-":
        with open(o.file, encoding="utf-8-sig", errors="replace") as fh:
            lines += fh.read().splitlines()
    elif o.file == "-" or (not lines and not sys.stdin.isatty()):
        lines += sys.stdin.read().splitlines()
    elif not lines:
        print("Type or paste trades, one per line. Empty line to finish.")
        print("  e.g.  2026-12-01 QQQ 663C 2 2.00 3.10")
        while True:
            try:
                line = input("> ")
            except EOFError:
                break
            if not line.strip():
                break
            lines.append(line)
    return lines


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description="Type or paste trades, get instant results.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("\n\n", 1)[1])
    ap.add_argument("file", nargs="?", help="trades file (text or CSV); - for stdin")
    ap.add_argument("-t", "--trade", action="append",
                    help='one trade, e.g. -t "QQQ 663C 2 2.00 3.10" (repeat)')
    ap.add_argument("--start", type=float, default=START,
                    help=f"starting account (default {START:,.0f})")
    ap.add_argument("--target", type=float, default=TARGET,
                    help=f"goal (default {TARGET:,.0f})")
    ap.add_argument("--floor", type=float, default=FLOOR,
                    help=f"stop trading at this account value, 0 = off "
                         f"(default {FLOOR:,.0f})")
    ap.add_argument("--bets", default=",".join(str(b) for b in BETS),
                    help="%% of the account per trade to project "
                         f"(default {','.join(str(b) for b in BETS)})")
    ap.add_argument("--days", type=int, default=TRADING_DAYS,
                    help=f"trading days to project (default {TRADING_DAYS})")
    ap.add_argument("--per-day", type=float,
                    help="trades a day to project (default: from your dates)")
    ap.add_argument("--fee", type=float, default=FEE_PER_CONTRACT,
                    help=f"options fee per contract each way "
                         f"(default {FEE_PER_CONTRACT})")
    ap.add_argument("--sims", type=int, default=SIMS,
                    help=f"simulated years per bet size (default {SIMS:,})")
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--all", action="store_true", help="list every trade")
    ap.add_argument("--out", help="also save the per-trade results to this CSV")
    ap.add_argument("--watch", action="store_true",
                    help="re-run whenever the trades file is saved")
    ap.add_argument("--no-projection", action="store_true",
                    help="skip the goal check")
    ap.add_argument("--no-numpy", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--ascii", action="store_true",
                    help="plain characters for the account curve")
    # -t "-30%" would read as a flag: glue each -t to its value first.
    args = list(sys.argv[1:] if argv is None else argv)
    glued: list[str] = []
    i = 0
    while i < len(args):
        if args[i] in ("-t", "--trade") and i + 1 < len(args):
            glued.append(f"--trade={args[i + 1]}")
            i += 2
        else:
            glued.append(args[i])
            i += 1
    o = ap.parse_args(glued)
    try:
        o.bets = [float(b) for b in o.bets.split(",") if b.strip()]
    except ValueError:
        ap.error("--bets takes percents, e.g. 5,10,15,25")
    if any(not 0 < b <= 100 for b in o.bets) or not o.bets:
        ap.error("--bets must be between 0 and 100 (percent)")
    if o.start <= 0 or o.target <= o.start:
        ap.error("--target must be above --start, and --start above 0")
    if not 0 <= o.floor < o.start:
        ap.error("--floor must be at least 0 and below --start")
    if o.days < 1 or o.sims < 1 or (o.per_day is not None and o.per_day <= 0):
        ap.error("--days, --sims and --per-day must be above 0")
    if o.watch and (not o.file or o.file == "-"):
        ap.error("--watch needs a trades file")
    enc = (getattr(sys.stdout, "encoding", "") or "").lower()
    o.ascii = o.ascii or "utf" not in enc
    return o


def save_csv(path: str, trades: list[Trade], start: float) -> None:
    eq = start
    with open(path, "w", newline="", encoding="utf-8") as fh:
        wr = csv.writer(fh)
        wr.writerow(["n", "date", "time", "symbol", "contract", "type", "qty",
                     "entry", "exit", "fees", "net", "return_pct", "account"])
        for i, t in enumerate(trades, 1):
            if t.net is not None:
                eq += t.net
            wr.writerow([i, t.date, t.time, t.symbol, t.contract, t.kind,
                         "" if t.entry is None else t.qty * t.side,
                         t.entry, t.exit, t.fees, t.net,
                         "" if t.ret is None else round(t.ret * 100, 2),
                         round(eq, 2) if t.net is not None else ""])


def run_once(o: argparse.Namespace, lines: list[str], out=sys.stdout) -> None:
    trades, errors = load_trades(lines, o.fee)
    report(trades, errors, o, out)
    if o.out and trades:
        save_csv(o.out, trades, o.start)
        out.write(f"\nSaved {len(trades)} trades to {o.out}\n")


def main(argv: list[str] | None = None) -> int:
    o = parse_args(argv)
    try:
        lines = read_input(o)
    except OSError as e:
        print(f"Can't read {o.file}: {e.strerror}", file=sys.stderr)
        return 1
    run_once(o, lines)
    if not o.watch:
        return 0
    seen = os.path.getmtime(o.file)
    print(f"\nWatching {o.file}: save it to re-run, Ctrl+C to stop.")
    try:
        while True:
            time.sleep(0.5)
            try:
                now = os.path.getmtime(o.file)
            except OSError:
                continue
            if now != seen:
                seen = now
                print("\033[2J\033[H", end="")
                run_once(o, read_input(o))
                print(f"\nWatching {o.file}: save it to re-run, Ctrl+C to stop.")
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
