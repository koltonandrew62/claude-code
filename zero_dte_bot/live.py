#!/usr/bin/env python3
"""Schwab 0DTE bot: the same strategies and rules as the backtester.

    python live.py --login                      once a week (Schwab tokens last 7 days)
    python live.py trend_day                    PRACTICE: real quotes, pretend orders
    python live.py trend_day --live             real orders (asks you to type LIVE)

Needs your Schwab developer app (developer.schwab.com) and, in a .env file
next to this script:
    SCHWAB_APP_KEY=...
    SCHWAB_APP_SECRET=...
    SCHWAB_CALLBACK_URL=https://127.0.0.1:8182

Practice mode is the default and sends no orders: it buys at the real ask
and sells at the real bid, from a practice balance. Every trade, practice or
real, is saved to logs/trades.csv, which the trade backtester reads:
    python ../trade_backtester/backtest.py logs/trades.csv

What the bot will never do: borrow (it spends only the account's cash
balance, never margin buying power), sell to open, trade anything but QQQ
options expiring today, hold past 15:45, or make a 4th day trade in 5
business days while the account is under $25,000. Create a file named STOP
in this folder and it sells what it holds and quits.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
import time
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import data                                   # noqa: E402
from data import Bar, Series                  # noqa: E402
from pricing import strike_for                # noqa: E402
from rules import Rules                       # noqa: E402
from strategies import STRATEGIES, Strategy, add_indicators  # noqa: E402

FEE = 0.65
SYMBOL = "QQQ"
LOG_DIR = os.path.join(HERE, "logs")
STOP_FILE = os.path.join(HERE, "STOP")


# ------------------------------------------------------------------ types --
@dataclass
class Quote:
    symbol: str
    kind: str
    strike: float
    bid: float
    ask: float

    @property
    def mark(self) -> float:
        return (self.bid + self.ask) / 2


@dataclass
class Account:
    cash: float              # the account's own cash (no margin buying power)
    equity: float            # liquidation value
    round_trips: int | None = None   # Schwab's day-trade count, if given
    closing_only: bool = False


@dataclass
class OrderState:
    status: str              # FILLED, WORKING, CANCELED, REJECTED, ...
    filled: int
    price: float | None      # average fill price


@dataclass
class Position:
    symbol: str
    kind: str
    strike: float
    qty: int
    entry: float             # average fill per share
    entry_mark: float
    stop: float
    target: float
    peak: float
    opened: str              # "2026-12-07 10:35"
    reason: str


# ---------------------------------------------------------------- calendar --
def early_close_or_holiday(d: date) -> bool:
    """Days the bot sits out: 13:00 closes (July 3, the day after
    Thanksgiving, Christmas Eve). Full holidays have no bars anyway."""
    thanksgiving = date(d.year, 11, 1) + timedelta(days=(3 - date(d.year, 11, 1).weekday()) % 7 + 21)
    return d in (date(d.year, 7, 3), thanksgiving + timedelta(days=1), date(d.year, 12, 24))


def business_days_back(d: date, n: int) -> date:
    """The weekday n weekdays before d. Holidays are not skipped, which makes
    the day-trade window longer, never shorter, than FINRA's."""
    while n > 0:
        d -= timedelta(days=1)
        if d.weekday() < 5:
            n -= 1
    return d


# ------------------------------------------------------------------ trader --
class Trader:
    """One step() a few seconds apart, all day. Decisions only; the broker
    does the talking to Schwab (or pretends to)."""

    def __init__(self, broker, strategy: Strategy, rules: Rules, log_dir: str = LOG_DIR,
                 say=print):
        self.b, self.st, self.rules, self.dir, self.say = broker, strategy, rules, log_dir, say
        os.makedirs(log_dir, exist_ok=True)
        self.state_path = os.path.join(log_dir, "state.json")
        st = self._load_state()
        self.high: float = st.get("high", 0.0)
        self.day_trades: list[str] = st.get("day_trades", [])
        self.pos: Position | None = Position(**st["position"]) if st.get("position") else None
        self.today: date | None = None
        self.trades_today = 0
        self.last_bar: datetime | None = None
        self.done = False
        if self.pos and broker.position_qty(self.pos.symbol) <= 0:
            self.say(f"{self.pos.symbol} from the last run is no longer held; forgetting it.")
            self.pos = None
            self._save_state()

    # -- state ---------------------------------------------------------------
    def _load_state(self) -> dict:
        try:
            with open(self.state_path) as fh:
                return json.load(fh)
        except (OSError, ValueError):
            return {}

    def _save_state(self) -> None:
        tmp = self.state_path + ".tmp"
        with open(tmp, "w") as fh:
            book = getattr(self.b, "paper", None)
            json.dump({"high": self.high, "day_trades": self.day_trades[-50:],
                       "position": asdict(self.pos) if self.pos else None,
                       "practice_cash": book.cash if book else None}, fh, indent=1)
        os.replace(tmp, self.state_path)

    def recent_day_trades(self, today: date) -> int:
        # +2 weekdays of margin: up to two holidays can't shrink the window.
        since = business_days_back(today, self.rules.pdt_window_days + 2)
        return sum(1 for d in self.day_trades if date.fromisoformat(d) > since)

    # -- main loop -------------------------------------------------------------
    def step(self) -> None:
        now = self.b.now()
        minute = now.hour * 60 + now.minute
        close = data.SESSION_CLOSE
        exit_at = close - self.rules.exit_minutes_before_close
        if now.date() != self.today:
            self.today, self.trades_today, self.last_bar = now.date(), 0, None
            self.trades_today = sum(1 for d in self.day_trades if d == str(now.date()))

        if os.path.exists(STOP_FILE) or os.path.exists(os.path.join(self.dir, "STOP")):
            if self.pos:
                self._exit("STOP file")
            if not self.pos:
                self.say("STOP file found: done for the day.")
                self.done = True
            return
        if now.weekday() >= 5 or early_close_or_holiday(now.date()) or minute < data.SESSION_OPEN:
            return
        if minute >= exit_at:
            if self.pos:
                self._exit("time")
            if not self.pos and minute >= exit_at:
                self.done = True
            return

        # Exits that don't need a new bar: stop, target, trailing stop.
        if self.pos:
            q = self.b.quote(self.pos.symbol)
            if self.rules.use_stops and q.mark <= self.pos.stop:
                self._exit("stop")
            elif self.rules.use_stops and q.mark >= self.pos.target:
                self._exit("target")

        bars = self.b.bars()
        if not bars or bars[-1].t.date() != now.date() or bars[-1].t == self.last_bar:
            return
        self.last_bar = bars[-1].t
        series = Series(SYMBOL, 5, bars).build_days(self.b.vxn())
        add_indicators(series)
        i = len(bars) - 1
        bar_end = bars[i].minute + 5

        if self.pos:
            mark = self.b.quote(self.pos.symbol).mark
            if self._signal_invalid(series, i):
                self._exit("strategy exit")
            else:
                self.pos.peak = max(self.pos.peak, mark)
                if self.rules.use_stops and \
                        self.pos.peak >= self.pos.entry_mark * (1 + self.rules.trail_start_pct):
                    self.pos.stop = max(self.pos.stop, self.pos.peak * (1 - self.rules.trail_pct))
                self._save_state()
            return

        if (self.trades_today < self.rules.max_trades_per_day
                and bar_end <= close - self.rules.last_entry_minutes_before_close):
            sig = self.st.signal(series, i)
            if sig:
                self._signal = sig
                self._enter(sig.kind, sig.reason, bars[-1].c, now)

    def _signal_invalid(self, series: Series, i: int) -> bool:
        sig = getattr(self, "_signal", None)
        return bool(sig and sig.invalid(series, i))

    # -- entries -----------------------------------------------------------------
    def _enter(self, kind: str, reason: str, spot: float, now: datetime) -> None:
        r = self.rules
        acct = self.b.account()
        if acct.closing_only:
            self.say("Schwab has this account on closing-only: no new trades.")
            return
        if acct.cash <= 0:
            self.say(f"Cash balance is {acct.cash:,.2f}: the bot never borrows, so no trade.")
            return
        recent = max(self.recent_day_trades(now.date()), acct.round_trips or 0)
        if r.pdt_blocked(acct.equity, recent):
            self.say(f"Signal ({reason}) skipped: {recent} day trades in the last 5 "
                     "business days, and the account is under $25,000.")
            return
        self.high = max(self.high, acct.equity)
        budget = r.budget(acct.equity, acct.cash, self.high)
        chain = {q.strike: q for q in self.b.chain(kind)}
        pick = None
        for steps in range(r.strike_steps_otm, r.max_steps_otm + 1):
            q = chain.get(strike_for(kind, spot, steps))
            if q is None or q.bid <= 0 or q.ask <= 0:
                continue
            if q.mark < r.min_premium:
                break
            if q.ask - q.bid > max(0.10, 0.15 * q.mark):
                continue                                  # spread too wide
            qty = min(r.max_contracts, math.floor(budget / (q.ask * 100 + FEE)))
            if qty >= 1:
                pick = (q, qty)
                break
        if pick is None:
            self.say(f"Signal ({reason}) skipped: no {kind} fits the ${budget:,.0f} budget.")
            return
        q, qty = pick
        self.say(f"BUY {qty} {q.symbol} at {q.ask:.2f} limit ({reason}); "
                 f"budget ${budget:,.0f}, cash ${acct.cash:,.0f}.")
        oid = self.b.buy_limit(q.symbol, qty, q.ask)
        st = self._wait(oid, 20)
        if st.status != "FILLED":
            self.b.cancel(oid)
            st = self.b.order(oid)
        if st.filled <= 0:
            self.say("Not filled; cancelled.")
            return
        fill = st.price or q.ask
        self.pos = Position(q.symbol, kind, q.strike, st.filled, fill, q.mark,
                            stop=q.mark * (1 - r.stop_pct) if r.use_stops else -1.0,
                            target=q.mark * (1 + r.target_pct) if r.use_stops else 1e9,
                            peak=q.mark, opened=now.strftime("%Y-%m-%d %H:%M"), reason=reason)
        self.trades_today += 1
        self.day_trades.append(str(now.date()))        # it will be a day trade
        self._save_state()
        self.say(f"Bought {st.filled} at {fill:.2f}.")

    # -- exits -------------------------------------------------------------------
    def _exit(self, why: str) -> None:
        p = self.pos
        q = self.b.quote(p.symbol)
        sold, value = 0, 0.0
        if q.bid > 0:
            oid = self.b.sell_limit(p.symbol, p.qty, q.bid)
            st = self._wait(oid, 10)
            if st.status != "FILLED":
                self.b.cancel(oid)
                st = self.b.order(oid)
            sold, value = st.filled, st.filled * (st.price or q.bid)
        if sold < p.qty:
            left = p.qty - sold
            oid = self.b.sell_market(p.symbol, left)
            st = self._wait(oid, 10)
            sold += st.filled
            value += st.filled * (st.price or 0.0)
        if sold < p.qty:
            p.qty -= sold
            self._save_state()
            self.say(f"ALERT: {p.qty} {p.symbol} still not sold ({why}). Will keep trying.")
            return
        exit_px = value / sold if sold else 0.0
        net = round((exit_px - p.entry) * 100 * sold - FEE * sold * 2, 2)
        self._log_trade(p, sold, exit_px, why, net)
        self.say(f"SOLD {sold} {p.symbol} at {exit_px:.2f} ({why}): {net:+,.2f}")
        self.pos = None
        self._signal = None
        self._save_state()

    def _wait(self, oid, seconds: int) -> OrderState:
        st = self.b.order(oid)
        waited = 0
        while st.status not in ("FILLED", "CANCELED", "REJECTED", "EXPIRED") and waited < seconds:
            self.b.sleep(2)
            waited += 2
            st = self.b.order(oid)
        return st

    def _log_trade(self, p: Position, qty: int, exit_px: float, why: str, net: float) -> None:
        path = os.path.join(self.dir, "trades.csv")
        new = not os.path.exists(path)
        with open(path, "a", newline="") as fh:
            w = csv.writer(fh)
            if new:
                w.writerow(["date", "time", "symbol", "contract", "qty", "entry", "exit",
                            "fees", "pnl", "why_in", "why_out", "mode"])
            day, hhmm = p.opened.split()
            w.writerow([day, hhmm, SYMBOL, f"{p.strike:g}{p.kind[0].upper()}", qty,
                        f"{p.entry:.2f}", f"{exit_px:.2f}", f"{FEE * qty * 2:.2f}",
                        f"{net:.2f}", p.reason, why, self.b.mode])


# --------------------------------------------------------------- brokers --
class PaperBook:
    """Pretend orders against real quotes: buys fill at the ask, sells at the
    bid, if the limit allows. Starts from a practice cash balance."""

    def __init__(self, quote, cash: float):
        self.quote, self.cash, self.held, self.orders, self.n = quote, cash, {}, {}, 0

    def _fill(self, symbol, qty, side, limit):
        q = self.quote(symbol)
        self.n += 1
        px = q.ask if side == "buy" else q.bid
        ok = px > 0 and (limit is None or (px <= limit if side == "buy" else px >= limit))
        if ok and side == "buy" and px * 100 * qty + FEE * qty > self.cash:
            ok = False
        if ok:
            sign = 1 if side == "buy" else -1
            self.cash -= sign * px * 100 * qty + FEE * qty
            self.held[symbol] = self.held.get(symbol, 0) + sign * qty
        self.orders[self.n] = OrderState("FILLED" if ok else "CANCELED", qty if ok else 0,
                                         px if ok else None)
        return self.n

    def equity(self, quote) -> float:
        return self.cash + sum(n * quote(s).mark * 100 for s, n in self.held.items() if n)


class SchwabBroker:
    """Talks to Schwab through schwab-py (pip install "schwab-py>=1.5,<2")."""

    def __init__(self, client, account_hash: str, paper_cash: float | None):
        from schwab.client import Client
        from schwab.orders import options as opt
        from schwab.utils import Utils
        self.c, self.h, self.Client, self.opt = client, account_hash, Client, opt
        self.utils = Utils(client, account_hash)
        self.paper = PaperBook(self.quote, paper_cash) if paper_cash is not None else None
        self.mode = "practice" if self.paper else "live"
        self._vxn: dict | None = None

    @staticmethod
    def now() -> datetime:
        return data.utc_to_eastern(time.time())

    @staticmethod
    def sleep(seconds: float) -> None:
        time.sleep(seconds)

    def _json(self, resp):
        resp.raise_for_status()
        return resp.json()

    def bars(self) -> list[Bar]:
        now = self.now()
        j = self._json(self.c.get_price_history_every_five_minutes(
            SYMBOL, start_datetime=datetime.now() - timedelta(days=7),
            need_extended_hours_data=False))
        out = []
        for k in j.get("candles", []):
            t = data.utc_to_eastern(k["datetime"] / 1000)
            m = t.hour * 60 + t.minute
            if data.SESSION_OPEN <= m < data.SESSION_CLOSE and t + timedelta(minutes=5) <= now:
                out.append(Bar(t, k["open"], k["high"], k["low"], k["close"], k.get("volume", 0)))
        return out

    def vxn(self) -> dict:
        """Prior VXN closes (same source as the backtest), fetched once a run."""
        if self._vxn is None:
            try:
                self._vxn = {data.utc_to_eastern(ts).date(): c
                             for ts, o, h, l, c, v in data._yahoo("%5EVXN", "1d", "1mo")
                             if data.utc_to_eastern(ts).date() < self.now().date()}
            except Exception as e:                     # strategies stand down without it
                print(f"VXN unavailable ({e}); strategies that need it will not trade.")
                self._vxn = {}
        return self._vxn

    def account(self) -> Account:
        if self.paper:
            return Account(self.paper.cash, self.paper.equity(self.quote), None, False)
        a = self._json(self.c.get_account(self.h))["securitiesAccount"]
        bal = a.get("currentBalances", {})
        return Account(cash=float(bal.get("cashBalance", 0.0)),
                       equity=float(bal.get("liquidationValue", 0.0)),
                       round_trips=a.get("roundTrips"),
                       closing_only=bool(a.get("isClosingOnlyRestricted", False)))

    def position_qty(self, symbol: str) -> int:
        if self.paper:
            return self.paper.held.get(symbol, 0)
        a = self._json(self.c.get_account(self.h, fields=[self.Client.Account.Fields.POSITIONS]))
        for p in a["securitiesAccount"].get("positions", []):
            if p.get("instrument", {}).get("symbol") == symbol:
                return int(p.get("longQuantity", 0))
        return 0

    def chain(self, kind: str) -> list[Quote]:
        ct = self.Client.Options.ContractType.CALL if kind == "call" else self.Client.Options.ContractType.PUT
        today = self.now().date()
        j = self._json(self.c.get_option_chain(            # wide dates; keep 0 DTE only
            SYMBOL, contract_type=ct, strike_count=60,
            from_date=today - timedelta(days=1), to_date=today + timedelta(days=1)))
        out = []
        for strikes in j.get("callExpDateMap" if kind == "call" else "putExpDateMap", {}).values():
            for contracts in strikes.values():
                for k in contracts:
                    if k.get("daysToExpiration") == 0:
                        out.append(Quote(k["symbol"], kind, float(k["strikePrice"]),
                                         float(k.get("bid") or 0), float(k.get("ask") or 0)))
        return out

    def quote(self, symbol: str) -> Quote:
        j = self._json(self.c.get_quotes([symbol]))     # symbol has spaces: query, not path
        q = j[symbol]["quote"]
        return Quote(symbol, "", 0.0, float(q.get("bidPrice") or 0), float(q.get("askPrice") or 0))

    def _place(self, order) -> int:
        resp = self.c.place_order(self.h, order)
        resp.raise_for_status()
        oid = self.utils.extract_order_id(resp)
        if oid is None:
            raise RuntimeError(f"Schwab accepted an order but sent no order id: {resp.status_code}")
        return oid

    def buy_limit(self, symbol, qty, price):
        if self.paper:
            return self.paper._fill(symbol, qty, "buy", price)
        return self._place(self.opt.option_buy_to_open_limit(symbol, qty, f"{price:.2f}"))

    def sell_limit(self, symbol, qty, price):
        if self.paper:
            return self.paper._fill(symbol, qty, "sell", price)
        return self._place(self.opt.option_sell_to_close_limit(symbol, qty, f"{price:.2f}"))

    def sell_market(self, symbol, qty):
        if self.paper:
            return self.paper._fill(symbol, qty, "sell", None)
        return self._place(self.opt.option_sell_to_close_market(symbol, qty))

    def order(self, oid) -> OrderState:
        if self.paper:
            return self.paper.orders[oid]
        j = self._json(self.c.get_order(oid, self.h))
        legs = [leg for act in j.get("orderActivityCollection", [])
                for leg in act.get("executionLegs", [])]
        qty = sum(leg["quantity"] for leg in legs)
        px = sum(leg["price"] * leg["quantity"] for leg in legs) / qty if qty else None
        return OrderState(j.get("status", "UNKNOWN"), int(j.get("filledQuantity", qty) or 0), px)

    def cancel(self, oid) -> None:
        if self.paper:
            return
        try:
            self.c.cancel_order(oid, self.h)
        except Exception as e:                           # already filled or gone
            print(f"cancel {oid}: {e}")


# ------------------------------------------------------------------ main --
def _env() -> dict:
    vals = dict(os.environ)
    path = os.path.join(HERE, ".env")
    if os.path.exists(path):
        with open(path) as fh:
            for line in fh:
                if "=" in line and not line.lstrip().startswith("#"):
                    k, v = line.split("=", 1)
                    vals.setdefault(k.strip(), v.strip().strip('"'))
    return vals


def make_client(login: bool):
    try:
        from schwab import auth
    except ImportError:
        sys.exit('Install the Schwab library first:  pip install "schwab-py>=1.5,<2"')
    env = _env()
    try:
        key, secret = env["SCHWAB_APP_KEY"], env["SCHWAB_APP_SECRET"]
    except KeyError:
        sys.exit("Put SCHWAB_APP_KEY and SCHWAB_APP_SECRET in a .env file next to live.py.")
    callback = env.get("SCHWAB_CALLBACK_URL", "https://127.0.0.1:8182")
    token = os.path.join(HERE, "schwab_token.json")
    if login and os.path.exists(token):
        os.remove(token)
    return auth.easy_client(key, secret, callback, token)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("strategy", nargs="?", choices=sorted(STRATEGIES))
    ap.add_argument("--spec", help="a strategy kept by search.py (found/keepers/*.json)")
    ap.add_argument("--login", action="store_true", help="sign in to Schwab again")
    ap.add_argument("--live", action="store_true", help="send REAL orders")
    ap.add_argument("--practice-cash", type=float, default=Rules.start,
                    help="practice balance to start from (default 1400)")
    ap.add_argument("--reset-practice", action="store_true",
                    help="forget past practice trades and start again")
    ap.add_argument("--bet", type=float, default=Rules.bet_pct * 100)
    ap.add_argument("--floor", type=float, default=Rules.floor)
    ap.add_argument("--no-stop", action="store_true")
    ap.add_argument("--no-pdt", action="store_true",
                    help="only if Schwab confirms the day-trade limit doesn't apply")
    o = ap.parse_args(argv)
    client = make_client(o.login)
    if o.login:
        print("Signed in. Token saved for 7 days.")
        if not o.strategy:
            return 0
    if not o.strategy and not o.spec:
        ap.error("name a strategy, e.g.  python live.py trend_day")
    if o.strategy == "coin_flip" and o.live:
        sys.exit("coin_flip is a baseline for testing, not a strategy to trade.")
    accounts = client.get_account_numbers().json()
    if len(accounts) != 1:
        print("Accounts:", ", ".join("..." + a["accountNumber"][-4:] for a in accounts))
    acct_hash = accounts[0]["hashValue"]
    if o.live:
        print("REAL ORDERS. The backtests found no 0DTE strategy here that made money\n"
              "in every test. Only trade money you can afford to lose.")
        if input("Type LIVE to continue: ").strip() != "LIVE":
            return 1
    log_dir = os.path.join(LOG_DIR, "live" if o.live else "practice")
    state_path = os.path.join(log_dir, "state.json")
    if o.reset_practice and not o.live and os.path.exists(state_path):
        os.remove(state_path)
    saved = {}
    if os.path.exists(state_path):
        with open(state_path) as fh:
            saved = json.load(fh)
    cash = saved.get("practice_cash") or o.practice_cash
    broker = SchwabBroker(client, acct_hash, None if o.live else cash)
    if broker.paper and saved.get("position"):            # practice trade still open
        broker.paper.held[saved["position"]["symbol"]] = saved["position"]["qty"]
    rules = Rules(start=max(o.practice_cash, o.floor + 1), bet_pct=o.bet / 100,
                  floor=o.floor, pdt=not o.no_pdt, use_stops=not o.no_stop)
    if o.spec:
        from dataclasses import replace
        from generator import load_spec
        strategy, overrides = load_spec(o.spec)
        rules = replace(rules, **overrides)
    else:
        strategy = STRATEGIES[o.strategy]
    trader = Trader(broker, strategy, rules, log_dir)
    print(f"{broker.mode.upper()} mode, strategy {strategy.name}. Logs in {log_dir}. "
          "Ctrl+C or a STOP file to quit.")
    try:
        while not trader.done:
            try:
                trader.step()
            except Exception as e:                        # keep managing the position
                print(f"{broker.now():%H:%M:%S} error: {e}")
            broker.sleep(10)
    except KeyboardInterrupt:
        if trader.pos:
            print("Ctrl+C: selling the open position first.")
            trader._exit("manual stop")
    return 0


if __name__ == "__main__":
    sys.exit(main())
