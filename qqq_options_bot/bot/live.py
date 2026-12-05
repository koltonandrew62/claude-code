"""Live / dry-run trading loop for the QQQ 0DTE options bot.

What it does each trading day
-----------------------------
* Before the open: reads Schwab's market hours (holidays, 13:00 early
  closes), the account (liquidation value, CASH/MARGIN, settled cash,
  roundTrips / isDayTrader, open option positions) and today's filled
  entries, then waits.
* Every `poll_seconds`: checks the kill switch (a file named STOP in the bot
  folder, Ctrl-C, SIGTERM), the hard flatten time, and the open position's
  live bid / QQQ price against the strategy's exits (tp / sl / trailing /
  $-ratchet / u_target / u_stop / time stop).
* When a bar closes (1, 5, 10, 15, 30 or 60 minutes, aligned to 09:30 ET):
  fetches intraday bars, daily bars and the prior-day VXN close (or an ATM IV
  estimated from today's chain if VXN is unavailable), builds features with
  bot.indicators.build_features, runs the strategy's generate(), and acts on
  the row of the latest CLOSED bar: exit_signal / exit_call / exit_put /
  opposite signal, then a new entry.
* Premarket levels (strategies with needs_premarket = True): once per day,
  after 09:30 ET, today's extended-hours bars from 04:00 to 09:30 ET are
  fetched (Schwab may start them at 07:00), turned into pmh / pml / pm_last /
  pm_bars by bot.premarket and added to the feature table. If that fails the
  columns stay NaN (no entries), it is retried on the next bar and journaled
  as one ERROR for the day; exits keep being managed.
* Entries: today's (0DTE) chain only; bot.backtest.pick_contract picks the
  strike from the REAL asks (premium tiers, strategy preferences), sized by
  bot.sizing.size_order and bot.risk.RiskManager fed with Schwab's balances
  (capital cap, daily cap, one position, daily loss stop, settled cash for
  cash accounts, pattern-day-trader limit for margin accounts under $25k).
  Limit buy at ask + entry_offset, cancelled if not filled within
  entry_timeout_s.
* Exits: limit sell at the bid, re-priced `exit_retries` times, then market.
  At the flatten time (15:45 ET, or 15 minutes before an early close) and on
  the kill switch: one limit at the bid for flatten_limit_timeout_s, then
  market. Nothing is held into the options close.
* Journal: every decision goes to logs/trades.csv and logs/bot.log.

DRY RUN is the default (BotConfig.dry_run=True): market data and balances
are real, orders are only logged and filled on paper at the limit price.
place_order / cancel_order are never called in dry run.
"""
from __future__ import annotations

import copy
import csv
import json
import logging
import math
import signal as _signal
import threading
import time as _time
from collections import deque
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from pathlib import Path

import pandas as pd

from .backtest import apply_overrides, pick_contract, risk_for_signal
from .broker_schwab import (
    BOT_DIR,
    ET,
    AccountSnapshot,
    BrokerError,
    OptionChain,
    OptionContract,
    TERMINAL,
    base_frequency,
    resample_bars,
)
from .config import OVERRIDE_LIMITS, BotConfig
from .indicators import build_features
from .options_math import implied_vol, years_to_expiry
from .premarket import PM_END, PM_START, add_premarket_levels, premarket_bars, premarket_levels
from .risk import RiskManager
from .sizing import round_price, size_order
from .strategies.base import ExitRules, Strategy

CONFIRM_PHRASE = "TRADE LIVE"
HARD_FLATTEN = time(15, 45)
INTERVALS = (1, 5, 10, 15, 30, 60)  # bar sizes the live bot supports (minutes)
DEFAULT_INTERVAL = 5
REGULAR_CLOSE = time(16, 0)
NAN = float("nan")


# =================================================================== config


@dataclass
class LiveConfig:
    interval_min: int = 5  # bar size the strategy runs on (1, 5, 10, 15, 30, 60)
    poll_seconds: float = 5.0  # how often exits / kill switch are checked
    bar_close_delay_s: float = 5.0  # wait after a bar closes before fetching it
    bar_wait_max_s: float = 90.0  # give up on a bar whose data never shows up
    history_days: int | None = None  # intraday lookback (None: 5 days for 1m, 30 otherwise)
    daily_days: int = 400  # daily lookback (200-day SMA needs ~300 calendar days)
    entry_offset: float = 0.00  # buy limit = ask + offset
    entry_timeout_s: float = 15.0  # cancel an unfilled entry after this
    exit_offset: float = 0.00  # sell limit = bid - offset
    exit_timeout_s: float = 8.0
    exit_retries: int = 2  # limit re-prices before going to market (normal exits)
    flatten_limit_timeout_s: float = 8.0  # flatten / kill: one limit try, then market
    cancel_wait_s: float = 5.0
    order_poll_s: float = 1.0
    max_spread_pct: float = 0.20  # skip contracts whose (ask - bid) > this * ask
    strike_count: int = 60
    vxn_symbol: str = "$VXN"
    account_type: str = "auto"  # auto (from Schwab) | cash | margin
    max_capital_pct: float | None = None  # override the 20% cap (clamped to OVERRIDE_LIMITS)
    equity_floor: float | None = None  # override RiskConfig.equity_floor ($950); 0 = no fixed floor
    floor_peak_fraction: float | None = None  # override the rising floor (default 0.75 = 25% max drawdown; 0 = off)
    equity_peak: float | None = None  # set the remembered account high (e.g. to reset it)
    peak_file: Path | None = None  # where the account high is remembered (default: log_dir/equity_peak.json)
    apply_strategy_overrides: bool = False  # use the strategy's risk_overrides like the backtest
    sync_seconds: float = 60.0  # live: re-read balances / positions this often
    # Prepend the local history caches (data/QQQ_<interval>.csv.gz, QQQ_1d,
    # VXN_1d) to the bars fetched from Schwab so walk-forward strategies see
    # the same history as in the backtest. A gap between the cache and the
    # fetched window blocks new entries (fail closed). False: Schwab only.
    merge_history: bool = True
    data_dir: Path | None = None  # where the caches are (default bot.data.DATA_DIR)
    # Premarket levels for strategies with needs_premarket = True: Schwab
    # frequency of the extended-hours fetch (1 = exact PMH/PML), and the
    # premarket start (None: the strategy's params['premarket_start'], else its
    # premarket_start attribute, else 04:00 ET).
    premarket_base_min: int = 1
    premarket_start: time | None = None
    max_consecutive_errors: int = 30
    stop_file: Path = field(default_factory=lambda: BOT_DIR / "STOP")
    log_dir: Path = field(default_factory=lambda: BOT_DIR / "logs")

    def peak_path(self) -> Path:
        return self.peak_file or (self.log_dir / "equity_peak.json")

    def lookback_days(self) -> int:
        if self.history_days is not None:
            return self.history_days
        return 5 if self.interval_min == 1 else 30


def effective_config(base: BotConfig, strategy: Strategy, live: LiveConfig) -> BotConfig:
    """The BotConfig the live bot trades with.

    Owner's rules stay on: one position at a time, at most 50 entries a day,
    0DTE, flatten by 15:45. A strategy's risk_overrides are applied only when
    asked (clamped to OVERRIDE_LIMITS, as in the backtest), and
    --max-capital-pct can change the capital cap within those limits.
    """
    cfg = copy.deepcopy(base)
    if live.apply_strategy_overrides:
        cfg = apply_overrides(cfg, strategy)
    if live.max_capital_pct is not None:
        lo, hi = OVERRIDE_LIMITS["max_capital_pct"]
        cfg.risk.max_capital_pct = min(max(float(live.max_capital_pct), lo), hi)
    cfg.risk.max_open_positions = 1
    cfg.risk.max_trades_per_day = min(int(cfg.risk.max_trades_per_day), 50)
    if cfg.risk.flatten_time > HARD_FLATTEN:
        cfg.risk.flatten_time = HARD_FLATTEN
    if live.equity_floor is not None:
        cfg.risk.equity_floor = max(float(live.equity_floor), 0.0)
    if live.floor_peak_fraction is not None:
        cfg.risk.floor_peak_fraction = min(max(float(live.floor_peak_fraction), 0.0), 1.0)
    cfg.dte = 0
    return cfg


# ================================================================ strategies


def resolve_strategy(name: str, params: dict | None = None) -> Strategy:
    """Look a strategy up in bot.strategies.REGISTRY at call time."""
    import importlib

    mod = importlib.import_module("bot.strategies")
    registry = dict(getattr(mod, "REGISTRY", {}) or {})
    if name not in registry:
        here = Path(mod.__file__).parent
        loose = sorted(p.stem for p in here.glob("*.py") if p.stem not in ("__init__", "base") and p.stem not in registry)
        msg = f"Unknown strategy '{name}'. Registered: {', '.join(sorted(registry)) or '(none)'}."
        if loose:
            msg += (f" Present in bot/strategies/ but not in REGISTRY: {', '.join(loose)}"
                    " (add them to bot/strategies/__init__.py to use them).")
        raise ValueError(msg)
    factory = registry[name]
    try:
        strat = factory(params) if params else factory()
    except TypeError as e:
        raise ValueError(f"Strategy '{name}' could not be built with params {params!r}: {e}") from e
    if not callable(getattr(strat, "generate", None)):
        raise ValueError(f"Strategy '{name}' has no generate() method")
    ex = getattr(strat, "exits", None)
    if isinstance(ex, dict):
        strat.exits = ExitRules(**ex)
    elif not isinstance(ex, ExitRules):
        strat.exits = ExitRules()
    if not hasattr(strat, "tier_order"):
        strat.tier_order = ("cheap", "low", "mid", "atm")
    return strat


def resolve_interval(requested: int | None, strategy) -> tuple[int, str]:
    """(bar minutes, where it came from): --interval if given, else the
    strategy's preferred_interval if it has one, else 5."""
    if requested is not None:
        n, src = int(requested), "--interval"
    elif getattr(strategy, "preferred_interval", None) is not None:
        n, src = int(strategy.preferred_interval), "strategy preferred_interval"
    else:
        n, src = DEFAULT_INTERVAL, "default"
    if n not in INTERVALS:
        raise ValueError(f"bar interval {n} min ({src}) is not one of {', '.join(map(str, INTERVALS))}")
    return n, src


def _as_time(v) -> time | None:
    """A datetime.time, or 'HH:MM' -> time; None/'' -> None."""
    if v is None or v == "":
        return None
    if isinstance(v, time):
        return v
    try:
        h, m = str(v).strip().split(":")[:2]
        return time(int(h), int(m))
    except ValueError as e:
        raise ValueError(f"premarket_start {v!r} is not a time like '07:00'") from e


def premarket_start_for(strategy, live: "LiveConfig") -> time:
    """Premarket start for the live PMH/PML: LiveConfig.premarket_start, else
    the strategy's params['premarket_start'] (e.g. --params '{"premarket_start":
    "07:00"}'), else its premarket_start attribute, else 04:00 ET like the
    backtest. Params come before the attribute because the attribute is a
    class-wide default (qqq_15min_0dte sets 04:00) and would otherwise hide a
    per-run setting."""
    for v in (live.premarket_start, (getattr(strategy, "params", None) or {}).get("premarket_start"),
              getattr(strategy, "premarket_start", None)):
        t = _as_time(v)
        if t is not None:
            return t
    return PM_START


# ================================================================== logging


class _ETFormatter(logging.Formatter):
    """Log timestamps in US/Eastern, the market's clock."""

    def formatTime(self, record, datefmt=None):
        return datetime.fromtimestamp(record.created, ET).strftime(datefmt or "%Y-%m-%d %H:%M:%S ET")


def setup_logging(log_dir: Path, verbose: bool = False, console: bool = True) -> logging.Logger:
    log_dir = Path(log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)
    lg = logging.getLogger("qqq_bot")
    lg.setLevel(logging.DEBUG if verbose else logging.INFO)
    lg.propagate = False
    fmt = _ETFormatter("%(asctime)s %(levelname)s %(message)s")
    path = str((log_dir / "bot.log").resolve())
    if not any(isinstance(h, logging.FileHandler) and h.baseFilename == path for h in lg.handlers):
        fh = logging.FileHandler(path)
        fh.setFormatter(fmt)
        lg.addHandler(fh)
    if console and not any(type(h) is logging.StreamHandler for h in lg.handlers):
        sh = logging.StreamHandler()
        sh.setFormatter(fmt)
        lg.addHandler(sh)
    for n in ("schwab", "httpx", "httpcore", "authlib"):
        logging.getLogger(n).setLevel(logging.WARNING)
    return lg


class Journal:
    FIELDS = ["time", "mode", "event", "symbol", "side", "qty", "price", "reason", "pnl", "equity", "detail"]

    def __init__(self, log_dir: Path, mode: str, logger: logging.Logger, clock):
        self.path = Path(log_dir) / "trades.csv"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.mode = mode
        self.log = logger
        self.clock = clock
        self.rows: list[dict] = []

    def write(self, event: str, **kw) -> dict:
        row = {k: "" for k in self.FIELDS}
        row.update({k: ("" if v is None else v) for k, v in kw.items() if k in self.FIELDS})
        row["time"] = self.clock().isoformat(timespec="seconds")
        row["mode"] = self.mode
        row["event"] = event
        for k in ("price", "pnl", "equity"):
            if isinstance(row[k], float):
                row[k] = f"{row[k]:.2f}"
        new = not self.path.exists()
        with self.path.open("a", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=self.FIELDS)
            if new:
                w.writeheader()
            w.writerow(row)
        self.rows.append(row)
        parts = [f"[{self.mode}] {event}"] + [f"{k}={row[k]}" for k in self.FIELDS[3:] if row[k] != ""]
        level = logging.WARNING if event in ("ERROR", "KILL") else logging.INFO
        self.log.log(level, " ".join(parts))
        return row

    def count_today(self, day: date, event: str, side: str | None = None) -> int:
        if not self.path.exists():
            return 0
        n = 0
        with self.path.open(newline="") as fh:
            for r in csv.DictReader(fh):
                if (r.get("mode") == self.mode and r.get("event") == event and str(r.get("time", "")).startswith(day.isoformat())
                        and (side is None or r.get("side") == side)):
                    n += 1
        return n


# ============================================================ equity peak


def load_peak(path: Path) -> float | None:
    """The account high remembered from earlier runs, or None."""
    try:
        v = float(json.loads(Path(path).read_text())["peak"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return v if math.isfinite(v) and v > 0 else None


def save_peak(path: Path, peak: float, when: datetime) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"peak": round(float(peak), 2), "updated": when.isoformat(timespec="seconds")}))
    tmp.replace(path)


def load_streak(path: Path, today: date) -> tuple[int, str | None]:
    """(losing streak, today's loss-streak halt or None) remembered from
    earlier runs. The streak carries across days and restarts; a halt only
    holds for the day it was set."""
    try:
        d = json.loads(Path(path).read_text())
        n = max(int(d.get("streak", 0)), 0)
    except (OSError, ValueError, TypeError, AttributeError):
        return 0, None
    halt = d.get("halted_reason") if d.get("halted_day") == today.isoformat() else None
    return n, halt


def save_streak(path: Path, streak: int, halted_reason: str | None, today: date) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    halted = bool(halted_reason and "losing trades in a row" in halted_reason)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"streak": int(streak), "halted_day": today.isoformat() if halted else None,
                               "halted_reason": halted_reason if halted else None}))
    tmp.replace(path)


def initial_peak(live: "LiveConfig", snap: AccountSnapshot) -> float:
    """Account high to start from: --equity-peak if given, else the
    remembered one; raised to today's equity when no options are open."""
    base = live.equity_peak if live.equity_peak is not None else load_peak(live.peak_path())
    flat = not any(p.quantity > 0 for p in snap.positions)
    if base is None:
        return float(snap.equity)
    return max(float(base), float(snap.equity)) if flat else float(base)


# ============================================================ history merge


def merge_history(cache, fresh, today: date, sessions=None):
    """(merged, gap) for a local cache and freshly fetched rows (DataFrame or
    Series, sorted DatetimeIndex). Fresh rows win on equal timestamps; the
    result is de-duplicated and sorted. `gap` is a message when trading
    sessions are missing between the cache's last session and the first
    fetched one (or today, if nothing was fetched); None when they touch.
    `sessions`: the trading days to check against (else business days)."""
    if cache is None or len(cache) == 0:
        return fresh, "no local history cache"
    if fresh is not None and len(fresh) and getattr(fresh.index, "tz", None) is not None:
        if getattr(cache.index, "tz", None) is not None:
            cache = cache.tz_convert(fresh.index.tz)
    if fresh is None or len(fresh) == 0:
        merged, first = cache, today
    else:
        merged = pd.concat([cache, fresh])
        merged = merged[~merged.index.duplicated(keep="last")].sort_index()
        first = pd.Timestamp(fresh.index[0]).date()
    last = pd.Timestamp(cache.index[-1]).date()
    if last >= first:
        return merged, None
    if sessions is None:
        days = pd.bdate_range(last + timedelta(days=1), first - timedelta(days=1))
        missing = [d.date() for d in days]
    else:
        missing = sorted({pd.Timestamp(d).date() for d in sessions if last < pd.Timestamp(d).date() < first})
    if not missing:
        return merged, None
    return merged, (f"history gap: cache ends {last}, fetched data starts {first}, "
                    f"{len(missing)} session(s) missing ({missing[0]}..{missing[-1]})")


# ============================================================ pricing / risk


class ChainPricer:
    """Duck-typed stand-in for backtest.OptionPricer so pick_contract can run
    on REAL quotes: ask() returns the chain's ask for strike K (inf if that
    strike is missing, has no bid, or its spread is too wide)."""

    def __init__(self, chain: OptionChain, direction: int, max_spread_pct: float = 0.20):
        self.book = chain.calls if direction > 0 else chain.puts
        self.max_spread_pct = max_spread_pct

    def contract(self, K: float) -> OptionContract | None:
        return self.book.get(round(float(K), 2))

    def tradable(self, c: OptionContract | None) -> bool:
        return (c is not None and c.ask > 0 and c.bid > 0 and c.ask >= c.bid
                and (c.ask - c.bid) <= self.max_spread_pct * c.ask + 1e-9)

    def ask(self, S, K, minutes_left=None, atm_iv=None, is_call=None) -> float:
        c = self.contract(K)
        return round_price(c.ask) if self.tradable(c) else math.inf

    def bid(self, S, K, minutes_left=None, atm_iv=None, is_call=None) -> float:
        c = self.contract(K)
        return c.bid if c is not None else 0.0


def atm_iv_from_chain(chain: OptionChain, minutes_left: float, r: float = 0.04) -> float | None:
    """ATM implied vol (percent) from today's chain: Schwab's 'volatility'
    field at the strike nearest spot, else solved from the mid price."""
    S = chain.underlying_price
    if not S or (not chain.calls and not chain.puts):
        return None
    strikes = sorted(set(chain.calls) | set(chain.puts), key=lambda k: abs(k - S))
    vals = []
    for K in strikes[:2]:
        for c, is_call in ((chain.calls.get(K), True), (chain.puts.get(K), False)):
            if c is None:
                continue
            if c.volatility is not None and 1.0 < c.volatility < 300.0:
                vals.append(c.volatility)
                continue
            if c.bid > 0 and c.ask > 0:
                v = implied_vol((c.bid + c.ask) / 2, S, K, years_to_expiry(max(minutes_left, 1.0)), r, is_call)
                if v is not None:
                    vals.append(v * 100)
    return float(sum(vals) / len(vals)) if vals else None


class LiveRiskManager(RiskManager):
    """RiskManager plus the account flags only a live broker has."""

    def __init__(self, cfg, equity=None):
        super().__init__(cfg, equity)
        self.closing_only = False
        self.flagged_pdt = False
        self.extra_buying_power: float | None = None  # broker cash/option buying power cap
        self.positions_value = 0.0  # market value of long options at the last sync
        self.other_value = 0.0  # market value of stock / funds / other non-option holdings

    def open_value(self) -> float:
        # Live equity is the liquidation value, so open options count at their
        # market value; their cost covers fills since the last sync. Stock and
        # other holdings in the same account can fall too: they are NOT a
        # cushion for the floor, so their market value counts as at risk.
        return max(self.s.capital_in_use, self.positions_value) + self.other_value

    def buying_power(self) -> float | None:
        bp = super().buying_power()
        if self.extra_buying_power is not None:
            bp = self.extra_buying_power if bp is None else min(bp, self.extra_buying_power)
        return None if bp is None else max(bp, 0.0)

    def can_open(self, now: datetime) -> tuple[bool, str]:
        if self.closing_only:
            return False, "account is closing-only restricted"
        c = self.cfg
        if c.account_type == "margin" and self.flagged_pdt and self.s.equity < c.pdt_equity_threshold:
            return False, "PDT: account is flagged as a pattern day trader with equity under $25,000"
        ok, why = super().can_open(now)
        if not ok:
            return ok, why
        bp = self.buying_power()
        if bp is not None and bp <= 0:
            return False, "no buying power"
        return True, "ok"


@dataclass
class LivePosition:
    symbol: str
    direction: int  # +1 call, -1 put
    strike: float
    qty: int  # contracts still open
    entry_px: float
    cost: float  # premium + entry fees for the contracts bought
    entry_time: datetime
    tier: str = ""
    u_target: float = NAN
    u_stop: float = NAN
    peak_bid: float = 0.0
    proceeds: float = 0.0  # from partial exits so far (after fees)
    adopted: bool = False
    missing_syncs: int = 0


def exit_reason(pos: LivePosition, bid: float | None, S: float | None, now: datetime, ex: ExitRules) -> str | None:
    """Which exit (if any) fires now. Same rules and order as the backtest:
    stops first (option % stop, trailing, $ ratchet, underlying stop), then
    targets (option %, underlying target), then the time stop."""
    e = pos.entry_px
    if bid is not None:
        if ex.sl_pct is not None and bid <= round_price(e * (1 - ex.sl_pct)):
            return "stop"
        if ex.trail_activate_pct is not None and ex.trail_giveback_pct is not None:
            if pos.peak_bid >= e * (1 + ex.trail_activate_pct) and bid <= round_price(pos.peak_bid * (1 - ex.trail_giveback_pct)):
                return "trail"
        if ex.ratchet_step_usd and pos.qty > 0:
            step = ex.ratchet_step_usd
            peak_profit = (pos.peak_bid - e) * 100 * pos.qty
            if peak_profit >= step:
                locked = (math.floor(peak_profit / step + 1e-9) - 1) * step
                if bid <= round_price(e + locked / (100 * pos.qty)):
                    return "ratchet"
    is_call = pos.direction > 0
    if ex.use_underlying_levels and S is not None and not math.isnan(pos.u_stop):
        if (is_call and S <= pos.u_stop) or (not is_call and S >= pos.u_stop):
            return "u_stop"
    if bid is not None and ex.tp_pct is not None and bid >= round_price(e * (1 + ex.tp_pct)):
        return "target"
    if ex.use_underlying_levels and S is not None and not math.isnan(pos.u_target):
        if (is_call and S >= pos.u_target) or (not is_call and S <= pos.u_target):
            return "u_target"
    if ex.max_hold_min is not None and now - pos.entry_time >= timedelta(minutes=ex.max_hold_min):
        return "time"
    return None


def _num(x) -> float:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return NAN
    return v


def _flag(row: pd.Series, col: str) -> bool:
    v = row.get(col, False)
    try:
        return bool(v) and not pd.isna(v)
    except (TypeError, ValueError):
        return False


def describe_limits(cfg: BotConfig, snap: AccountSnapshot, account_type: str,
                    peak: float | None = None, risk: RiskManager | None = None) -> list[str]:
    rc, exe = cfg.risk, cfg.execution
    fee = exe.commission_per_contract + exe.fees_per_contract
    cap = rc.max_capital_pct * snap.equity
    budget = cap if account_type != "cash" or snap.settled_cash is None else min(cap, snap.settled_cash)
    top = max((budget - fee) / 100.0, 0.0)
    lines = [
        f"Account ...{snap.account_last3}  type {snap.account_type} (rules: {account_type})",
        f"Equity (liquidation value) ${snap.equity:,.2f}; settled cash "
        + (f"${snap.settled_cash:,.2f}" if snap.settled_cash is not None else "unknown")
        + f"; roundTrips {snap.round_trips}; flagged day trader {snap.is_day_trader}",
        f"Capital cap {rc.max_capital_pct:.0%} of equity = ${cap:,.2f}; sizing mode {rc.sizing_mode}; "
        f"max {rc.max_trades_per_day} entries/day; 1 position at a time; daily loss stop "
        + (f"{rc.daily_max_loss_pct:.0%}" if rc.daily_max_loss_pct is not None else "off"),
        "Premium tiers: " + ", ".join(f"${t.min_premium:.2f}-${t.max_premium:.2f} -> {t.contracts}" for t in cfg.tiers),
        f"Most it can pay for ONE contract right now: ${top:.2f}"
        + ("" if top >= max(t.max_premium for t in cfg.tiers) else
           f" (asks above that are skipped; a ${max(t.max_premium for t in cfg.tiers):.2f} contract needs "
           f"{(max(t.max_premium for t in cfg.tiers) * 100 + fee) / max(snap.equity, 1):.0%} of equity)"),
        f"Entries {rc.first_entry_time:%H:%M}-{rc.last_entry_time:%H:%M} ET; everything sold by {rc.flatten_time:%H:%M} ET",
    ]
    if rc.equity_floor is not None:
        pk = snap.equity if peak is None else peak
        frac = rc.floor_peak_fraction or 0.0
        floor = max(rc.equity_floor, frac * pk)
        longs = [p for p in snap.positions if p.quantity > 0]
        # Same arithmetic as LiveRiskManager.floor_room(): equity minus every
        # open option at market, minus other holdings (stock), minus the fees
        # to sell the open options, minus the floor.
        at_risk = (max(sum(abs(p.market_value) for p in longs), sum(p.cost for p in longs))
                   + float(getattr(snap, "other_long_value", 0.0) or 0.0)
                   + sum(int(p.quantity) for p in longs) * fee)
        room = snap.equity - at_risk - floor
        if risk is not None and risk.current_floor() is not None:
            floor, room = risk.current_floor(), risk.floor_room()
        rule = f"max(${rc.equity_floor:,.0f}, {frac:.0%} of the ${pk:,.2f} high)" if frac else "fixed"
        lines.append(
            f"Equity floor ${floor:,.2f} ({rule}): the next trade may lose at most ${max(room, 0.0):,.2f} "
            "(premium + fees); bets shrink as equity nears the floor and stop when one contract no longer fits"
            + (" -- FLOOR REACHED, no new trades" if room <= 0 else ""))
        other = float(getattr(snap, "other_long_value", 0.0) or 0.0)
        if other > 0:
            lines.append(f"Other holdings (stock/funds) ${other:,.2f} count as AT RISK, not as a cushion above the floor")
    return lines


def confirm_live(lines: list[str], input_fn=input, print_fn=print) -> bool:
    print_fn("")
    print_fn("=" * 72)
    print_fn("LIVE TRADING: real orders will be sent to Schwab with real money.")
    for ln in lines:
        print_fn("  " + ln)
    print_fn("Stop at any time: create a file named STOP in the bot folder, or press Ctrl-C.")
    print_fn("=" * 72)
    try:
        ans = input_fn(f"Type {CONFIRM_PHRASE} to continue (anything else quits): ")
    except EOFError:
        return False
    return ans.strip() == CONFIRM_PHRASE


# =================================================================== the bot


class LiveBot:
    def __init__(self, broker, strategy: Strategy, cfg: BotConfig | None = None, live: LiveConfig | None = None,
                 *, clock=None, sleep=None, logger: logging.Logger | None = None):
        self.broker = broker
        self.strategy = strategy
        self.live = live or LiveConfig()
        base = cfg or BotConfig()
        self.dry_run = bool(base.dry_run)
        self.cfg = effective_config(base, strategy, self.live)
        self.cfg.dry_run = self.dry_run
        self.symbol = self.cfg.symbol
        self.clock = clock or (lambda: datetime.now(ET))
        self.sleep = sleep or _time.sleep
        self.log = logger or logging.getLogger("qqq_bot")
        self.journal = Journal(self.live.log_dir, "DRY" if self.dry_run else "LIVE", self.log, self.clock)
        base_frequency(self.live.interval_min)  # validates the interval
        if 390 % self.live.interval_min and self.live.interval_min not in (60,):
            raise ValueError("interval_min must divide the 390-minute session (1, 5, 10, 15, 30) or be 60")

        self.risk: LiveRiskManager | None = None
        self.pos: LivePosition | None = None
        self.snapshot: AccountSnapshot | None = None
        self.day: date | None = None
        self.session_open = self.session_close = self.flatten_dt = self.last_entry_dt = None
        self.last_bar_done: datetime | None = None
        self._kill_reason: str | None = None
        self._stopping = False
        self._sigint_count = 0
        self._daily_cache: tuple[date, pd.DataFrame] | None = None
        self._vol_cache: tuple[date, pd.Series | None] | None = None
        self._settled_start = 0.0
        self._spent_today = 0.0
        self._rt_start = 0
        self._rt_local = 0
        self._last_sync: datetime | None = None
        self._last_bid: dict[str, float] = {}
        self._errors = 0
        self._stray_orders: list[str] = []
        self._foreign_buys: list[str] = []  # open BUY_TO_OPEN orders on other symbols (owner's; never cancelled)
        self._hist_cache: tuple | None = None  # (day, interval) -> cached intraday bars
        self._daily_gap: str | None = None
        self._vol_gap: str | None = None
        self._history_gap: str | None = None  # set per bar; blocks new entries
        # Premarket high / low (strategies with needs_premarket = True).
        self.needs_premarket = bool(getattr(strategy, "needs_premarket", False))
        self.pm_start = premarket_start_for(strategy, self.live)
        if self.needs_premarket and self.live.premarket_base_min not in (1, 5, 10, 15, 30):
            raise ValueError("premarket_base_min must be a Schwab minute frequency (1, 5, 10, 15, 30)")
        self._pm_cache: tuple[date, pd.DataFrame] | None = None  # today's levels, once loaded
        self._pm_error_day: date | None = None  # day an ERROR was journaled for missing levels
        self._pm_missing: str | None = None  # set per bar when today's levels are not loaded; blocks entries

    # ------------------------------------------------------------ helpers
    def _fees(self, n: int) -> float:
        e = self.cfg.execution
        return n * (e.commission_per_contract + e.fees_per_contract)

    def _equity(self) -> float:
        return self.risk.s.equity if self.risk else NAN

    def stop_requested(self) -> bool:
        return self.live.stop_file.exists()

    def request_kill(self, reason: str) -> None:
        if self._kill_reason is None:
            self._kill_reason = reason

    # ------------------------------------------------------------ startup
    def startup(self) -> bool:
        now = self.clock()
        today = now.astimezone(ET).date()
        self.day = today
        if self.stop_requested():
            self.journal.write("STOP_FILE", reason=f"remove {self.live.stop_file} to start the bot")
            return False
        try:
            is_open, o, c = self.broker.market_hours(today)
        except (BrokerError, Exception) as e:  # fall back to the regular session
            self.log.warning("market hours unavailable (%s); assuming 09:30-16:00 on weekdays", e)
            is_open, o, c = today.weekday() < 5, None, None
        if not is_open:
            self.journal.write("CLOSED", reason="options market closed today")
            return False
        self.session_open = (o or datetime.combine(today, time(9, 30), ET)).astimezone(ET)
        self.session_close = (c or datetime.combine(today, REGULAR_CLOSE, ET)).astimezone(ET)
        rc = self.cfg.risk
        flat_cfg = datetime.combine(today, rc.flatten_time, ET)
        lead = datetime.combine(today, REGULAR_CLOSE, ET) - flat_cfg
        self.flatten_dt = min(flat_cfg, self.session_close - lead)
        entry_cfg = datetime.combine(today, rc.last_entry_time, ET)
        self.last_entry_dt = min(entry_cfg, self.flatten_dt - (flat_cfg - entry_cfg))

        snap = self.broker.account()
        self.snapshot = snap
        acct = self.live.account_type
        if acct == "auto":
            acct = {"CASH": "cash", "MARGIN": "margin"}.get(snap.account_type)
            if acct is None:
                self.log.warning("unknown account type %r; applying margin (PDT) rules", snap.account_type)
                acct = "margin"
        rc.account_type = acct
        self.risk = LiveRiskManager(rc, equity=snap.equity)
        self.risk.s.peak_equity = initial_peak(self.live, snap)
        save_peak(self.live.peak_path(), self.risk.s.peak_equity, now)
        self.risk.start_day(today, snap.equity)
        # Loss-streak brake state survives restarts and carries across days.
        streak, halt = load_streak(self._streak_path(), today)
        self.risk.s.loss_streak = streak
        if halt:
            self.risk.s.halted_reason = halt
        if not self.dry_run and snap.day_start_equity:
            self.risk.s.day_start_equity = snap.day_start_equity
        self._settled_start = snap.settled_cash if snap.settled_cash is not None else 0.0
        if acct == "cash" and snap.settled_cash is None:
            self.log.warning("Schwab did not report settled cash; treating it as $0 (no entries)")
        self._rt_start = snap.round_trips
        self._apply_snapshot(snap)
        if self.dry_run:
            self.risk.s.entries_today = self.journal.count_today(today, "FILL", "BUY_TO_OPEN")
        else:
            try:
                self.risk.s.entries_today = self.broker.filled_entries_today(now, self.symbol)
            except BrokerError as e:
                self.log.warning("could not count today's entries (%s); assuming %d", e, self.cfg.risk.max_trades_per_day)
                self.risk.s.entries_today = self.cfg.risk.max_trades_per_day
            self._adopt_positions(snap, now)
            # An entry order left working by an earlier run would fill on top
            # of what this run sizes: cancel it now (try_enter checks again).
            self._cancel_entry_orders(now)
        for p in snap.positions:
            if p.quantity > 0 and p.underlying == self.symbol and p.expiration != today:
                self.log.warning("open %s option %s does not expire today: no new entries while it is open",
                                 self.symbol, p.symbol)
        # Skip the bar that already closed before we started (its entry time has passed).
        self.last_bar_done = self.due_bar(now)
        pref = getattr(self.strategy, "preferred_interval", None)
        if pref is not None and int(pref) != self.live.interval_min:
            self.log.warning("strategy %s is built for %s-minute bars but this run uses %d-minute bars",
                             getattr(self.strategy, "name", "?"), pref, self.live.interval_min)
        if self.needs_premarket:
            self.log.info("premarket levels: PMH/PML from Schwab extended-hours %d-minute bars %s-%s ET, fetched "
                          "once after %s ET; Schwab may start at 07:00 ET while the backtest uses 04:00",
                          self.live.premarket_base_min, f"{self.pm_start:%H:%M}", f"{PM_END:%H:%M}",
                          f"{datetime.combine(today, PM_END) + timedelta(minutes=self.live.premarket_base_min):%H:%M}")
        self.journal.write(
            "START", equity=self._equity(),
            detail=(f"strategy={getattr(self.strategy, 'name', '?')} interval={self.live.interval_min}m "
                    + (f"premarket={self.pm_start:%H:%M}-{PM_END:%H:%M} " if self.needs_premarket else "")
                    + f"account=...{snap.account_last3} type={snap.account_type}/{acct} "
                    f"cap={rc.max_capital_pct:.0%} settled={self.risk.s.settled_cash:.2f} "
                    f"equity_floor={self.risk.current_floor()} peak={self.risk.s.peak_equity:.2f} "
                    f"floor_room={self.risk.floor_room()} other_holdings_at_risk={self.risk.other_value:.2f} "
                    f"entries_today={self.risk.s.entries_today} session={self.session_open:%H:%M}-"
                    f"{self.session_close:%H:%M} flatten={self.flatten_dt:%H:%M} last_entry={self.last_entry_dt:%H:%M}"))
        for ln in describe_limits(self.cfg, snap, acct, self.risk.s.peak_equity, self.risk):
            self.log.info(ln)
        for ln in self.risk.explain():  # every active risk rule and its value now
            self.log.info("RULE  %s", ln)
        return True

    def _apply_snapshot(self, snap: AccountSnapshot) -> None:
        s, rc = self.risk.s, self.cfg.risk
        s.equity = snap.equity
        self.risk.closing_only = snap.closing_only
        self.risk.flagged_pdt = snap.is_day_trader
        s.day_trade_dates = deque([self.day] * max(snap.round_trips, self._rt_start + self._rt_local))
        if rc.account_type == "cash":
            broker_settled = snap.settled_cash if snap.settled_cash is not None else 0.0
            s.settled_cash = max(min(broker_settled, self._settled_start - self._spent_today), 0.0)
            self.risk.extra_buying_power = snap.cash_available_for_trading
        else:
            self.risk.extra_buying_power = snap.option_buying_power
        longs = [p for p in snap.positions if p.quantity > 0]
        s.capital_in_use = sum(p.cost for p in longs)
        self.risk.positions_value = sum(abs(p.market_value) for p in longs)
        self.risk.other_value = float(getattr(snap, "other_long_value", 0.0) or 0.0)
        # The floor rises with the account high, measured only when flat and
        # only from Schwab's real balances (never from dry-run fills).
        if not longs and self.risk.note_flat_equity(snap.equity):
            save_peak(self.live.peak_path(), self.risk.s.peak_equity, self.clock())
            self.log.info("new account high $%.2f: equity floor is now $%.2f", self.risk.s.peak_equity,
                          self.risk.current_floor() or 0.0)
        s.exit_fee_reserve = sum(self._fees(int(p.quantity)) for p in longs)
        s.open_positions = sum(1 for p in longs if p.underlying == self.symbol)

    def _todays(self, snap: AccountSnapshot):
        return [p for p in snap.positions if p.quantity > 0 and p.underlying == self.symbol and p.expiration == self.day]

    def _adopt_positions(self, snap: AccountSnapshot, now: datetime) -> None:
        for p in self._todays(snap):
            if self.pos is not None:
                if p.symbol != self.pos.symbol:
                    self.log.warning("another 0DTE position %s is open; it will be sold at the flatten time", p.symbol)
                continue
            self.pos = LivePosition(
                symbol=p.symbol, direction=1 if p.put_call == "CALL" else -1, strike=p.strike or NAN,
                qty=int(p.quantity), entry_px=p.average_price, cost=p.cost + self._fees(int(p.quantity)),
                entry_time=now, tier="adopted", adopted=True)
            self.journal.write("ADOPT", symbol=p.symbol, qty=int(p.quantity), price=p.average_price,
                               reason="open 0DTE position found at startup; managing exits and flatten")

    # --------------------------------------------------------------- sync
    def sync(self, force: bool = False) -> None:
        """Live only: refresh balances / positions from Schwab and reconcile."""
        if self.dry_run or self.risk is None:
            return
        now = self.clock()
        if not force and self._last_sync and (now - self._last_sync).total_seconds() < self.live.sync_seconds:
            return
        snap = self.broker.account()
        self.snapshot = snap
        self._last_sync = now
        self._apply_snapshot(snap)
        self._reconcile(snap, now)

    def _reconcile(self, snap: AccountSnapshot, now: datetime) -> None:
        held = {p.symbol: p for p in self._todays(snap)}
        if self.pos is not None:
            p = held.get(self.pos.symbol)
            if p is None:
                self.pos.missing_syncs += 1
                if self.pos.missing_syncs >= 2 and (now - self.pos.entry_time).total_seconds() > 30:
                    self.journal.write("RECONCILE", symbol=self.pos.symbol, qty=self.pos.qty,
                                       reason="position no longer at Schwab (closed outside the bot?)")
                    self.risk.on_close(self.pos.cost, self.pos.proceeds, self.day, self._fees(self.pos.qty))
                    self._save_streak()
                    self.pos = None
                    self._apply_snapshot(snap)
            else:
                self.pos.missing_syncs = 0
                if int(p.quantity) != self.pos.qty:
                    self.journal.write("RECONCILE", symbol=p.symbol, qty=int(p.quantity),
                                       reason=f"Schwab shows {int(p.quantity)} contracts, bot had {self.pos.qty}")
                    self.pos.qty = int(p.quantity)
        if self.pos is None and held:
            self._adopt_positions(snap, now)

    # --------------------------------------------------------------- bars
    def due_bar(self, now: datetime) -> datetime | None:
        """Start time of the latest bar that has closed (plus the fetch delay)."""
        if self.session_open is None:
            return None
        iv = timedelta(minutes=self.live.interval_min)
        t = now - timedelta(seconds=self.live.bar_close_delay_s)
        if t < self.session_open + iv:
            return None
        k = int((t - self.session_open) / iv)
        start = self.session_open + (k - 1) * iv
        last = self.session_open + int((self.session_close - self.session_open - timedelta(seconds=1)) / iv) * iv
        return min(start, last)

    def _data_dir(self) -> Path:
        from . import data as _data

        return Path(self.live.data_dir) if self.live.data_dir else _data.DATA_DIR

    def _load_cache(self, what: str):
        """A local history cache, or None (logged) if it cannot be read."""
        from . import data as _data

        d = self._data_dir()
        try:
            if what == "daily":
                return _data.load_daily(self.symbol, d)
            if what == "vol":
                name = self.live.vxn_symbol.lstrip("$") or "VXN"
                return _data.load_vol_index(name, d)
            n = int(what)
            if n == 60 and (d / f"{self.symbol}_1h.csv.gz").exists():
                return _data.load_intraday(self.symbol, "1h", d)
            for b in (n, 5, 1):
                if n % b == 0 and (d / f"{self.symbol}_{b}m.csv.gz").exists():
                    df = _data.load_intraday(self.symbol, f"{b}m", d)
                    return df if b == n else resample_bars(df, n)
        except Exception as e:  # noqa: BLE001
            self.log.error("history cache %s in %s unreadable: %s", what, d, e)
        return None

    def _daily_base(self, now: datetime) -> pd.DataFrame:
        if self._daily_cache is None or self._daily_cache[0] != self.day:
            fresh = self.broker.daily_bars(self.symbol, now, self.live.daily_days)
            self._daily_gap = None
            if self.live.merge_history:
                fresh, self._daily_gap = merge_history(self._load_cache("daily"), fresh, self.day)
            self._daily_cache = (self.day, fresh)
        return self._daily_cache[1]

    def _sessions(self, now: datetime):
        d = self._daily_base(now)
        return None if d is None or d.empty else d.index

    def _daily(self, now: datetime, today_bars: pd.DataFrame) -> pd.DataFrame:
        daily = self._daily_base(now)
        today = pd.Timestamp(self.day)
        daily = daily[daily.index <= today]
        if today not in daily.index:
            # build_features shifts daily levels by one row, so today's row
            # only has to exist; its values are not used for today's levels.
            if not today_bars.empty:
                row = {"open": today_bars["open"].iloc[0], "high": today_bars["high"].max(),
                       "low": today_bars["low"].min(), "close": today_bars["close"].iloc[-1],
                       "volume": today_bars["volume"].sum()}
            else:
                row = daily.iloc[-1][["open", "high", "low", "close", "volume"]].to_dict()
            daily = pd.concat([daily, pd.DataFrame([row], index=pd.DatetimeIndex([today], name="date"))])
        return daily

    def _vol(self, now: datetime) -> pd.Series | None:
        if self._vol_cache is None or self._vol_cache[0] != self.day:
            v = None
            if self.live.vxn_symbol:
                v = self.broker.vol_index_daily(self.live.vxn_symbol, now)
                self._vol_gap = None
                if self.live.merge_history:
                    cache = self._load_cache("vol")
                    fresh = None if v is None else v.dropna()
                    if fresh is not None:
                        fresh = fresh[fresh.index < pd.Timestamp(self.day)]
                    v, self._vol_gap = merge_history(cache, fresh, self.day, self._sessions(now))
            self._vol_cache = (self.day, v)
        return self._vol_cache[1]

    def _vol_series(self, now: datetime) -> tuple[pd.Series, str]:
        today = pd.Timestamp(self.day)
        v = self._vol(now)
        if v is not None and not v.dropna().empty:
            v = v[v.index < today].dropna()
            if not v.empty:
                v = pd.concat([v, pd.Series([NAN], index=pd.DatetimeIndex([today]))])
                return v, "vxn"
        chain = self.broker.option_chain_0dte(self.symbol, self.day, 10)
        minutes_left = max((self.session_close - now).total_seconds() / 60.0, 1.0)
        iv = atm_iv_from_chain(chain, minutes_left, self.cfg.execution.risk_free_rate)
        if iv is None:
            raise BrokerError("neither VXN nor an ATM IV from the chain is available")
        prev = today - pd.offsets.BDay()
        return pd.Series([iv, iv], index=pd.DatetimeIndex([prev, today])), "chain_iv"

    def _premarket(self, now: datetime) -> pd.DataFrame:
        """Today's premarket levels (one row: pmh, pml, pm_last, pm_bars), or
        an empty frame, which leaves the feature columns NaN (no entries).

        Fetched once per day, only after the premarket is over (09:30 ET plus
        one base bar, so the 09:29 bar is in): levels are never computed from
        a partial premarket. A failed or empty fetch is retried on the next
        bar and journaled as one ERROR per day; the failure never stops the
        bar (exits are still managed)."""
        empty = premarket_levels(pd.DataFrame(columns=["open", "high", "low", "close", "volume"]))
        if self._pm_cache is not None and self._pm_cache[0] == self.day:
            self._pm_missing = None
            return self._pm_cache[1]
        base = int(self.live.premarket_base_min)
        pm_over = datetime.combine(self.day, PM_END, ET) + timedelta(minutes=base)
        if now < pm_over:
            self._pm_missing = f"premarket not over until {pm_over:%H:%M} ET"
            return empty
        reason = None
        try:
            raw = self.broker.premarket_bars(self.symbol, now, base)
            raw = raw[raw.index.date == self.day] if len(raw) else raw
            used = premarket_bars(raw, bar_minutes=base, start=self.pm_start) if len(raw) else raw
            lv = premarket_levels(raw, bar_minutes=base, start=self.pm_start) if len(used) else empty
            lv = lv[lv.index == pd.Timestamp(self.day)].dropna(subset=["pmh", "pml"])
            if lv.empty:
                reason = (f"no premarket bars from Schwab for {self.day} "
                          f"({self.pm_start:%H:%M}-{PM_END:%H:%M} ET, extended hours)")
        except Exception as e:  # noqa: BLE001 - any failure: no levels, keep going
            reason = f"premarket fetch failed: {type(e).__name__}: {e}"
            self.log.debug("traceback", exc_info=True)
        if reason is None:
            self._pm_cache = (self.day, lv)
            self._pm_missing = None
            r = lv.iloc[0]
            self.journal.write("LEVELS", symbol=self.symbol, reason="premarket high/low for today",
                               detail=(f"pmh={r['pmh']:.2f} pml={r['pml']:.2f} pm_last={r['pm_last']:.2f} "
                                       f"bars={int(r['pm_bars'])} first={used.index[0]:%H:%M} "
                                       f"last={used.index[-1]:%H:%M} ET (from {self.pm_start:%H:%M}; Schwab "
                                       f"may start at 07:00, the backtest at 04:00)"))
            return lv
        self._pm_missing = reason
        if self._pm_error_day != self.day:
            self._pm_error_day = self.day
            self.journal.write("ERROR", symbol=self.symbol,
                               reason=f"{reason}; PMH/PML left empty, so no new entries until they load "
                                      f"(retried each bar); open positions are still managed")
        return empty

    def build_signal(self, bar_start: datetime, now: datetime):
        """(features, signal row, iv source) for the bar starting at bar_start,
        or None if Schwab has not published that bar yet."""
        n = self.live.interval_min
        raw, base = self.broker.intraday_bars(self.symbol, n, now, self.live.lookback_days())
        raw = raw[raw.index + pd.Timedelta(minutes=base) <= pd.Timestamp(now)]
        bars = raw if n == base else resample_bars(raw, n)
        self._history_gap = None
        if self.live.merge_history:
            key = (self.day, n)
            if self._hist_cache is None or self._hist_cache[0] != key:
                self._hist_cache = (key, self._load_cache(str(n)))
            bars, gap = merge_history(self._hist_cache[1], bars, self.day, self._sessions(now))
            self._vol(now)
            gaps = [g for g in (("intraday " + gap) if gap else None,
                                ("daily " + self._daily_gap) if self._daily_gap else None,
                                ("VXN " + self._vol_gap) if self._vol_gap else None) if g]
            self._history_gap = "; ".join(gaps) or None
        bs = pd.Timestamp(bar_start)
        bars = bars[bars.index <= bs]
        bar_end = min(bar_start + timedelta(minutes=n), self.session_close)
        last_base = pd.Timestamp(bar_end - timedelta(minutes=base))
        if bars.empty or bars.index[-1] != bs or last_base not in raw.index:
            return None
        today_bars = bars[bars.index.date == self.day]
        daily = self._daily(now, today_bars)
        vol, src = self._vol_series(now)
        f = build_features(bars, daily, vol, n)
        if self.needs_premarket:
            # Only today's row matters; merged history days get NaN levels.
            f = add_premarket_levels(f, self._premarket(now))
        sig = self.strategy.generate(f)
        if sig.index[-1] != bs:
            raise RuntimeError("strategy output is not aligned with the bars")
        return f, sig.iloc[-1], src

    def on_bar_close(self, bar_start: datetime, now: datetime) -> None:
        try:
            out = self.build_signal(bar_start, now)
        except BrokerError as e:  # data not available yet: retry until bar_wait_max_s
            self.log.warning("bar %s: %s", f"{bar_start:%H:%M}", e)
            if now - bar_start > timedelta(minutes=self.live.interval_min, seconds=self.live.bar_wait_max_s):
                self.journal.write("ERROR", reason=f"bar {bar_start:%H:%M} skipped: {e}")
                self.last_bar_done = bar_start
            return
        except Exception as e:  # features / strategy bug: skip this bar, keep managing exits
            self.journal.write("ERROR", reason=f"bar {bar_start:%H:%M} skipped: {type(e).__name__}: {e}")
            self.log.debug("traceback", exc_info=True)
            self.last_bar_done = bar_start
            return
        if out is None:
            if now - (bar_start + timedelta(minutes=self.live.interval_min)) > timedelta(seconds=self.live.bar_wait_max_s):
                self.journal.write("SKIP", reason=f"bar {bar_start:%H:%M} never arrived from Schwab")
                self.last_bar_done = bar_start
            return
        self.last_bar_done = bar_start
        f, row, src = out
        if self._history_gap:
            self.journal.write("ERROR", reason=f"bar {bar_start:%H:%M}: {self._history_gap}; no new entries this bar")
        sig = row.get("signal", 0)
        signal = 0 if sig is None or pd.isna(sig) else int(sig)
        u_t, u_s = _num(row.get("u_target", NAN)), _num(row.get("u_stop", NAN))
        frac, strike_k = _num(row.get("size_frac", NAN)), _num(row.get("strike_k", NAN))
        ex_any, ex_c, ex_p = _flag(row, "exit_signal"), _flag(row, "exit_call"), _flag(row, "exit_put")
        close_px = float(f["close"].iloc[-1])
        lv = ""
        if self.needs_premarket:
            lv = f" pmh={_num(f['pmh'].iloc[-1]):.2f} pml={_num(f['pml'].iloc[-1]):.2f}"
        self.log.info("bar %s close=%.2f signal=%d exit=%s/%s/%s iv=%s(%.3f)%s pos=%s equity=%.2f", f"{bar_start:%H:%M}",
                      close_px, signal, ex_any, ex_c, ex_p, src, float(f["vix_prev"].iloc[-1]), lv,
                      self.pos.symbol if self.pos else "-", self._equity())
        self.sync(force=True)
        if signal != 0 or ex_any or ex_c or ex_p:
            self.journal.write("SIGNAL", symbol=self.symbol, side="CALL" if signal > 0 else "PUT" if signal < 0 else "",
                               price=close_px, reason=f"bar {bar_start:%H:%M}",
                               detail=f"signal={signal} u_target={u_t:.2f} u_stop={u_s:.2f} exit={ex_any}/{ex_c}/{ex_p}")
        ex = self.strategy.exits
        if self.pos is not None:
            reason = None
            if ex.exit_on_opposite and signal == -self.pos.direction:
                reason = "opposite"
            if ex_any or (ex_c and self.pos.direction > 0) or (ex_p and self.pos.direction < 0):
                reason = "exit_signal"
            if reason:
                self.close_position(reason)
        if signal != 0:
            if self.pos is None and self._history_gap:
                self.journal.write("SKIP", side="CALL" if signal > 0 else "PUT",
                                   reason="history incomplete (see ERROR); strategy may differ from the backtest")
            elif self.pos is None and self.needs_premarket and self._pm_missing:
                # The strategy should emit nothing without PMH/PML; fail closed if it does.
                self.journal.write("SKIP", side="CALL" if signal > 0 else "PUT",
                                   reason=f"premarket levels unavailable ({self._pm_missing})")
            elif self.pos is None:
                bar_close = min(bar_start + timedelta(minutes=self.live.interval_min), self.session_close)
                self.try_enter(signal, u_t, u_s, now, at=bar_close, size_frac=frac, strike_k=strike_k)
            else:
                self.journal.write("SKIP", side="CALL" if signal > 0 else "PUT", reason="a position is already open")

    # ------------------------------------------------------------- orders
    def _wait(self, oid: str, timeout: float):
        return self.broker.wait_for_order(oid, timeout, self.live.order_poll_s, self.clock, self.sleep)

    def _finish(self, oid: str, st, cancel: bool):
        if cancel and not st.terminal:
            self.broker.cancel(oid)
            self.journal.write("CANCEL", detail=f"order {oid} status {st.status} filled {st.filled_qty:g}")
            st = self._wait(oid, self.live.cancel_wait_s)
            if not st.terminal:
                self._stray_orders.append(oid)
                self.journal.write("ERROR", reason=f"order {oid} still {st.status} after cancel; will reconcile")
        return st

    def _buy(self, symbol: str, qty: int, limit: float) -> tuple[int, float]:
        if self.dry_run:
            self.log.info("DRY RUN (not sent): BUY_TO_OPEN %d %s LIMIT %.2f DAY", qty, symbol, limit)
            return qty, limit
        oid = self.broker.buy_to_open_limit(symbol, qty, limit)
        try:
            st = self._finish(oid, self._wait(oid, self.live.entry_timeout_s), cancel=True)
        except BrokerError:
            # Schwab accepted the order but we lost track of it: remember it
            # so no new entry is sized until it is cancelled / finished.
            if oid not in self._stray_orders:
                self._stray_orders.append(oid)
            raise
        return int(st.filled_qty), (st.avg_price or limit)

    def _sell(self, symbol: str, qty: int, limit: float | None, timeout: float) -> tuple[int, float]:
        if self.dry_run:
            px = limit if limit is not None else self._last_bid.get(symbol, 0.0)
            self.log.info("DRY RUN (not sent): SELL_TO_CLOSE %d %s %s DAY", qty, symbol,
                          f"LIMIT {limit:.2f}" if limit is not None else "MARKET")
            return qty, px
        if limit is None:
            oid = self.broker.sell_to_close_market(symbol, qty)
        else:
            oid = self.broker.sell_to_close_limit(symbol, qty, limit)
        st = self._finish(oid, self._wait(oid, timeout), cancel=True)
        px = st.avg_price if st.avg_price is not None else (limit if limit is not None else self._last_bid.get(symbol, 0.0))
        return int(st.filled_qty), px

    def _open_orders(self, now: datetime) -> tuple[list[str], set[str]]:
        """(ids of still-open BUY_TO_OPEN orders, ids of every still-open
        order) from today's orders at Schwab. Raises if they cannot be read."""
        buys, opened = [], set()
        self._foreign_buys = []
        for o in self.broker.orders_today(now) or []:
            if str(o.get("status", "")).upper() in TERMINAL:
                continue
            oid = str(o.get("orderId"))
            opened.add(oid)
            legs = [leg for leg in o.get("orderLegCollection") or [] if leg.get("instruction") == "BUY_TO_OPEN"]
            if not legs:
                continue
            ins = legs[0].get("instrument") or {}
            und = ins.get("underlyingSymbol") or str(ins.get("symbol", ""))[:6].strip()
            # The owner's own buy orders on other symbols are not cancelled,
            # but they still block entries (they spend the same cash).
            (buys if und == self.symbol else self._foreign_buys).append(oid)
        return buys, opened

    def _cancel_entry_orders(self, now: datetime) -> list[str] | None:
        """Live: cancel every BUY_TO_OPEN still open at Schwab (tracked or not)
        and every stray order. Strays Schwab shows as finished are forgotten.
        Returns the ids that were still open, or None if orders could not be
        read (callers must then assume something is open)."""
        try:
            buys, opened = self._open_orders(now)
        except Exception as e:  # noqa: BLE001 - fail closed
            self.log.warning("could not read today's orders at Schwab: %s", e)
            buys, opened = None, None
        if opened is not None:
            self._stray_orders = [o for o in self._stray_orders if o in opened]
        targets = list(dict.fromkeys((buys or []) + list(self._stray_orders)))
        for oid in targets:
            try:
                self.broker.cancel(oid)
                self.journal.write("CANCEL", detail=f"open order {oid} at Schwab (entry orders are never stacked)")
            except BrokerError as e:
                self.log.warning("cancel %s failed: %s", oid, e)
        if buys is None:
            return None
        return targets + [o for o in getattr(self, "_foreign_buys", []) if o not in targets]

    def _option_bid(self, symbol: str) -> float | None:
        try:
            q = self.broker.quotes([symbol]).get(symbol)
        except BrokerError as e:
            self.log.warning("quote for %s failed: %s", symbol, e)
            return self._last_bid.get(symbol)
        if q is None or q.bid is None:
            return None
        self._last_bid[symbol] = q.bid
        return q.bid

    # ------------------------------------------------------------- entry
    def try_enter(self, direction: int, u_target: float, u_stop: float, now: datetime,
                  at: datetime | None = None, size_frac: float = NAN, strike_k: float = NAN) -> bool:
        """Buy the 0DTE contract for a signal. `at` is the signal bar's close
        (the backtest's entry time); entry-window rules are checked against it
        so a fetch delay of a few seconds does not change which signals trade."""
        side = "CALL" if direction > 0 else "PUT"
        if direction not in (1, -1):
            return False
        if self._stopping or self._kill_reason:
            self.journal.write("SKIP", side=side, reason="stopping")
            return False
        t_rule = at or now
        if t_rule > self.last_entry_dt or now >= self.flatten_dt - timedelta(minutes=5):
            self.journal.write("SKIP", side=side, reason=f"past last entry time {self.last_entry_dt:%H:%M}")
            return False
        self.sync(force=True)
        if not self.dry_run:
            # Never size a new bet while an earlier entry order may still fill:
            # cancel it and skip this signal (fail closed if unreadable).
            pending = self._cancel_entry_orders(now)
            if pending is None or pending:
                self.journal.write("SKIP", side=side, reason=(
                    "could not read open orders at Schwab; no entry" if pending is None
                    else f"BUY order(s) {', '.join(pending)} still open at Schwab ({self.symbol} ones cancelled); no new entry"))
                return False
        ok, why = self.risk.can_open(t_rule)
        if not ok:
            self.journal.write("SKIP", side=side, reason=why, equity=self._equity())
            return False
        chain = self.broker.option_chain_0dte(self.symbol, self.day, self.live.strike_count)
        if chain.empty:
            self.journal.write("SKIP", side=side, reason="no options expiring today (0DTE) in the chain")
            return False
        S = chain.underlying_price
        if not S:
            q = self.broker.quotes([self.symbol]).get(self.symbol)
            S = q.last if q else None
        if not S:
            self.journal.write("SKIP", side=side, reason="no underlying price")
            return False
        ex = self.strategy.exits
        if ex.use_underlying_levels and not math.isnan(u_stop) and (
                (direction > 0 and S <= u_stop) or (direction < 0 and S >= u_stop)):
            self.journal.write("SKIP", side=side, price=S, reason=f"QQQ {S:.2f} is already past the stop {u_stop:.2f}")
            return False
        pricer = ChainPricer(chain, direction, self.live.max_spread_pct)
        minutes_left = max((self.session_close - now).total_seconds() / 60.0, 0.0)
        pick = pick_contract(direction, S, minutes_left, 0.0, pricer, self.cfg, self.strategy.tier_order, self.risk,
                             self.strategy, size_frac=size_frac, strike_k=strike_k)
        if pick is None:
            room = self.risk.floor_room()
            floor_note = ("" if room is None else
                          f" (equity floor ${self.risk.current_floor():,.2f}: at most ${max(room, 0.0):,.2f} may be lost)")
            self.journal.write("SKIP", side=side, price=S, equity=self._equity(),
                               reason="no 0DTE contract with a real ask inside a premium tier fits the caps" + floor_note,
                               detail=f"buying_power={self.risk.buying_power()} cap={self.cfg.risk.max_capital_pct:.0%}")
            return False
        K, ask, d = pick
        c = pricer.contract(K)
        # Owner's rules, checked again right before the order.
        if c is None or c.expiration != self.day or c.put_call != side:
            self.journal.write("ERROR", reason=f"picked contract failed the 0DTE/{side} check: {c}")
            return False
        limit = round_price(ask + self.live.entry_offset)
        s = self.risk.s
        d2 = size_order(limit, s.equity, s.capital_in_use, self.cfg.tiers, risk_for_signal(self.cfg, size_frac),
                        self.cfg.execution, self.risk.buying_power(), self.risk.floor_room(),
                        size_mult=self.risk.size_mult())
        qty = min(d.contracts, d2.contracts)
        if qty < 1:
            self.journal.write("SKIP", side=side, symbol=c.symbol, price=limit, reason=f"limit {limit:.2f}: {d2.reason}")
            return False
        tier = d.tier.name if d.tier else ""
        self.journal.write("ORDER", symbol=c.symbol, side="BUY_TO_OPEN", qty=qty, price=limit,
                           reason=f"{side} signal", equity=self._equity(),
                           detail=f"tier={tier} bid={c.bid:.2f} ask={c.ask:.2f} S={S:.2f} strike={K:g} "
                                  f"u_target={u_target:.2f} u_stop={u_stop:.2f}")
        try:
            filled, px = self._buy(c.symbol, qty, limit)
        except BrokerError as e:
            self.journal.write("ERROR", symbol=c.symbol, reason=f"buy failed: {e}")
            return False
        if filled < 1:
            self.journal.write("NOFILL", symbol=c.symbol, side="BUY_TO_OPEN", qty=qty, price=limit,
                               reason=f"not filled within {self.live.entry_timeout_s:g}s; cancelled")
            return False
        cost = filled * px * 100 + self._fees(filled)
        self.pos = LivePosition(c.symbol, direction, K, filled, px, cost, now, tier, u_target, u_stop)
        self.risk.on_open(cost, self._fees(filled))
        self._spent_today += cost
        self._last_bid[c.symbol] = c.bid
        self.journal.write("FILL", symbol=c.symbol, side="BUY_TO_OPEN", qty=filled, price=px,
                           reason=f"{side} {tier}", equity=self._equity(), detail=f"cost={cost:.2f}")
        self.sync(force=True)
        return True

    # -------------------------------------------------------------- exits
    def manage_position(self, now: datetime) -> None:
        pos = self.pos
        if pos is None:
            return
        try:
            q = self.broker.quotes([pos.symbol, self.symbol])
        except BrokerError as e:
            self.log.warning("quotes failed: %s", e)
            return
        oq, uq = q.get(pos.symbol), q.get(self.symbol)
        bid = oq.bid if oq else None
        if bid is not None:
            self._last_bid[pos.symbol] = bid
        S = (uq.last or uq.mark) if uq else None
        reason = exit_reason(pos, bid, S, now, self.strategy.exits)
        if reason:
            self.close_position(reason)
        elif bid is not None:
            pos.peak_bid = max(pos.peak_bid, bid)

    def close_position(self, reason: str, urgent: bool = False) -> bool:
        """Sell the open position. Limit at the bid (re-priced), then market."""
        pos = self.pos
        if pos is None:
            return True
        tries = 1 if urgent else self.live.exit_retries + 1
        timeout = self.live.flatten_limit_timeout_s if urgent else self.live.exit_timeout_s
        for _ in range(tries):
            if pos.qty <= 0:
                break
            bid = self._option_bid(pos.symbol)
            if bid is None or bid <= 0:
                break
            limit = max(round_price(bid - self.live.exit_offset), 0.01)
            self.journal.write("ORDER", symbol=pos.symbol, side="SELL_TO_CLOSE", qty=pos.qty, price=limit, reason=reason)
            try:
                filled, px = self._sell(pos.symbol, pos.qty, limit, timeout)
            except BrokerError as e:
                self.journal.write("ERROR", symbol=pos.symbol, reason=f"sell failed: {e}")
                filled, px = 0, 0.0
            self._record_sale(pos, filled, px)
        if pos.qty > 0:
            self.journal.write("ORDER", symbol=pos.symbol, side="SELL_TO_CLOSE", qty=pos.qty, reason=f"{reason} (market)")
            try:
                filled, px = self._sell(pos.symbol, pos.qty, None, self.live.exit_timeout_s)
            except BrokerError as e:
                self.journal.write("ERROR", symbol=pos.symbol, reason=f"market sell failed: {e}")
                filled, px = 0, 0.0
            self._record_sale(pos, filled, px)
        if pos.qty > 0:
            self.journal.write("ERROR", symbol=pos.symbol, qty=pos.qty, reason=f"{reason}: still open, will retry")
            return False
        pnl = pos.proceeds - pos.cost
        # exit fees were released in _record_sale for each contract sold
        self.risk.on_close(pos.cost, pos.proceeds, self.day, 0.0)
        self._save_streak()
        self._rt_local += 1
        self.pos = None
        self.journal.write("EXIT", symbol=pos.symbol, side="CALL" if pos.direction > 0 else "PUT", reason=reason,
                           pnl=pnl, equity=self._equity(),
                           detail=f"entry={pos.entry_px:.2f} proceeds={pos.proceeds:.2f} cost={pos.cost:.2f}")
        self.sync(force=True)
        return True

    def _record_sale(self, pos: LivePosition, filled: int, px: float) -> None:
        if filled <= 0:
            return
        filled = min(filled, pos.qty)
        pos.proceeds += filled * px * 100 - self._fees(filled)
        pos.qty -= filled
        s = self.risk.s
        s.exit_fee_reserve = max(s.exit_fee_reserve - self._fees(filled), 0.0)
        self.journal.write("FILL", symbol=pos.symbol, side="SELL_TO_CLOSE", qty=filled, price=px)

    def _streak_path(self) -> Path:
        # dry runs keep their own file so simulated fills never touch the live streak
        return self.live.log_dir / ("loss_streak_dry.json" if self.dry_run else "loss_streak.json")

    def _save_streak(self) -> None:
        try:
            save_streak(self._streak_path(), self.risk.s.loss_streak, self.risk.s.halted_reason, self.day)
        except OSError as e:
            self.log.warning("could not save the loss streak: %s", e)

    def flatten_all(self, reason: str) -> bool:
        """Sell everything the bot is responsible for (all long 0DTE options on
        the symbol). Returns True when flat."""
        self._stopping = True
        if not self.dry_run:
            self._cancel_entry_orders(self.clock())
        self.journal.write("FLATTEN", symbol=self.pos.symbol if self.pos else "", reason=reason)
        if self.pos is not None:
            self.close_position(reason, urgent=True)
        if not self.dry_run:
            for _ in range(5):
                self.sync(force=True)
                if self.pos is None:
                    break
                self.close_position(reason, urgent=True)
        if not self.dry_run and self._stray_orders:
            # A buy order whose cancel Schwab has not confirmed could still
            # fill: not flat until it is gone (step() retries next poll).
            self.journal.write("STRAY_OPEN", reason=f"{len(self._stray_orders)} entry order(s) not confirmed cancelled")
            self.log.error("flatten: %d entry order(s) not yet confirmed cancelled at Schwab; retrying", len(self._stray_orders))
            return False
        return self.is_flat()

    def is_flat(self) -> bool:
        if self.pos is not None:
            return False
        if self.dry_run or self.snapshot is None:
            return True
        return not self._todays(self.snapshot)

    def kill(self, reason: str) -> bool:
        self.journal.write("KILL", reason=reason)
        return self.flatten_all(f"kill switch: {reason}")

    # --------------------------------------------------------------- loop
    def step(self, now: datetime) -> bool:
        """One pass of the loop. Returns False when the bot should exit."""
        if self._kill_reason is None and self.stop_requested():
            self._kill_reason = f"STOP file {self.live.stop_file.name}"
        if self._kill_reason:
            self.kill(self._kill_reason)
            return False
        if now >= self.flatten_dt:
            flat = (self.is_flat() and not self._stray_orders) or self.flatten_all(
                f"flatten time {self.flatten_dt:%H:%M} ET")
            if flat:
                self.journal.write("DAY_END", equity=self._equity(), detail=f"entries={self.risk.s.entries_today}")
                return False
            return True
        if now < self.session_open:
            return True
        if self.pos is not None:
            self.manage_position(now)
        self.sync()
        bar = self.due_bar(now)
        if bar is not None and (self.last_bar_done is None or bar > self.last_bar_done):
            self.on_bar_close(bar, now)
        return True

    def _on_signal(self, signum, frame) -> None:
        if signum == _signal.SIGINT:
            self._sigint_count += 1
            if self._sigint_count > 1:
                raise KeyboardInterrupt
            self.request_kill("Ctrl-C")
            self.log.warning("Ctrl-C: flattening and exiting (press Ctrl-C again to abort immediately)")
        else:
            self.request_kill(f"signal {signum}")

    def run(self) -> None:
        if not self.startup():
            return
        handlers = {}
        if threading.current_thread() is threading.main_thread():
            for sig in (_signal.SIGINT, _signal.SIGTERM):
                try:
                    handlers[sig] = _signal.signal(sig, self._on_signal)
                except (ValueError, OSError):
                    pass
        try:
            while True:
                try:
                    cont = self.step(self.clock())
                    self._errors = 0
                except KeyboardInterrupt:
                    raise
                except Exception as e:  # keep managing the position through API hiccups
                    self._errors += 1
                    self.journal.write("ERROR", reason=f"{type(e).__name__}: {e}")
                    self.log.debug("traceback", exc_info=True)
                    if self._errors >= self.live.max_consecutive_errors:
                        self.request_kill(f"{self._errors} errors in a row")
                    cont = True
                if not cont:
                    break
                self.sleep(self.live.poll_seconds)
        except KeyboardInterrupt:
            if self._sigint_count > 1:
                self.journal.write("KILL", reason="second Ctrl-C: aborted WITHOUT flattening; CHECK THE ACCOUNT")
            else:
                self.request_kill("Ctrl-C")
                try:
                    self.kill("Ctrl-C")
                except Exception as e:
                    self.journal.write("ERROR", reason=f"flatten after Ctrl-C failed: {e}; CHECK THE ACCOUNT")
        finally:
            for sig, h in handlers.items():
                try:
                    _signal.signal(sig, h)
                except (ValueError, OSError):
                    pass
            self.journal.write("STOPPED", equity=self._equity(),
                               detail="flat" if self.is_flat() else "NOT FLAT - check the account")
