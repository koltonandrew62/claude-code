"""Tests for the live bot (bot/live.py) and the Schwab wrapper (bot/broker_schwab.py).

No network: FakeSchwab stands in for a schwab-py Client and answers with
the JSON shapes the Schwab Trader / Market Data APIs return.
"""
from __future__ import annotations

import json
import logging
import math
import sys
import warnings
from datetime import date, datetime, time, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
warnings.filterwarnings("ignore", category=FutureWarning)

from bot.broker_schwab import (  # noqa: E402
    ET,
    SchwabBroker,
    parse_account,
    parse_chain,
    parse_market_hours,
    parse_order,
    resample_bars,
)
from bot.config import BotConfig  # noqa: E402
from bot.live import (  # noqa: E402
    CONFIRM_PHRASE,
    LiveBot,
    LiveConfig,
    LivePosition,
    confirm_live,
    exit_reason,
    resolve_strategy,
)
from bot.strategies.base import ExitRules, Strategy  # noqa: E402

TODAY = date(2026, 12, 2)  # a Wednesday
HASH = "ABCDEF0123456789"
NAN = float("nan")
NO_EXITS = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=False, exit_on_opposite=False)


def et(h, m, s=0, d=TODAY):
    return datetime(d.year, d.month, d.day, h, m, s, tzinfo=ET)


def occ(pc: str, K: float, d: date = TODAY) -> str:
    return f"QQQ   {d:%y%m%d}{pc}{int(round(K * 1000)):08d}"


class FakeClock:
    def __init__(self, t: datetime):
        self.t = t

    def __call__(self) -> datetime:
        return self.t

    def sleep(self, s: float) -> None:
        self.t += timedelta(seconds=s)


class Resp:
    def __init__(self, data=None, status=200, headers=None):
        self._d = data
        self.status_code = status
        self.headers = headers or {}
        self.text = "" if data is None else json.dumps(data)

    @property
    def is_error(self):
        return self.status_code >= 400

    def json(self):
        return self._d


class FakeSchwab:
    """Minimal schwab-py Client double (same method names / argument order)."""

    def __init__(self, clock, *, account_type="CASH", equity=1500.0, cash_trading=1500.0, cash_withdraw=1500.0,
                 round_trips=0, day_trader=False, S=500.0, close="16:00"):
        self.clock = clock
        self.account_type = account_type
        self.equity = equity
        self.cash_trading = cash_trading
        self.cash_withdraw = cash_withdraw
        self.round_trips = round_trips
        self.track_round_trips = True
        self.day_trader = day_trader
        self.S = S
        self.close = close
        self.calls = {505.0: (1.98, 2.00)}  # strike -> (bid, ask)
        self.puts = {495.0: (1.98, 2.00)}
        self.positions: dict[str, dict] = {}
        self.orders: dict[int, dict] = {}
        self.placed: list[dict] = []
        self.canceled: list[str] = []
        self.next_id = 1000
        self.fill_limit_buys = True
        self.fill_limit_sells = True
        self.fill_market = True
        self.forbid_orders = False

    # ---------------------------------------------------------- accounts
    def get_account_numbers(self):
        return Resp([{"accountNumber": "12345678", "hashValue": HASH}])

    def get_account(self, account_hash, *, fields=None):
        assert account_hash == HASH
        pos = []
        for sym, p in self.positions.items():
            if p["qty"] <= 0:
                continue
            pos.append({"shortQuantity": 0.0, "longQuantity": float(p["qty"]), "averagePrice": p["avg"],
                        "marketValue": p["qty"] * 100 * self._bidask(sym)[0],
                        "instrument": {"assetType": "OPTION", "symbol": sym, "underlyingSymbol": "QQQ",
                                       "putCall": "CALL" if sym[12] == "C" else "PUT", "type": "VANILLA"}})
        if self.account_type == "CASH":
            cur = {"liquidationValue": self.equity, "cashBalance": self.cash_trading, "totalCash": self.cash_trading,
                   "cashAvailableForTrading": self.cash_trading, "cashAvailableForWithdrawal": self.cash_withdraw,
                   "unsettledCash": max(self.cash_trading - self.cash_withdraw, 0.0), "longOptionMarketValue": 0.0}
        else:
            cur = {"liquidationValue": self.equity, "equity": self.equity, "availableFunds": self.equity,
                   "buyingPower": 2 * self.equity, "buyingPowerNonMarginableTrade": self.equity,
                   "dayTradingBuyingPower": 0.0, "isInCall": False}
        sa = {"type": self.account_type, "accountNumber": "12345678", "roundTrips": self.round_trips,
              "isDayTrader": self.day_trader, "isClosingOnlyRestricted": False, "positions": pos,
              "initialBalances": {"liquidationValue": self.equity, "accountValue": self.equity},
              "currentBalances": cur, "projectedBalances": {}}
        return Resp({"securitiesAccount": sa, "aggregatedBalance": {"currentLiquidationValue": self.equity,
                                                                    "liquidationValue": self.equity}})

    def get_orders_for_account(self, account_hash, *, max_results=None, from_entered_datetime=None,
                               to_entered_datetime=None, status=None):
        return Resp(list(self.orders.values()))

    # ------------------------------------------------------- market data
    def _bidask(self, sym):
        K = int(sym[13:]) / 1000.0
        book = self.calls if sym[12] == "C" else self.puts
        return book.get(K, (0.0, 0.0))

    def get_quotes(self, symbols, *, fields=None, indicative=None):
        out = {}
        for s in symbols:
            if s == "QQQ":
                out[s] = {"assetMainType": "EQUITY", "symbol": s, "quote": {"lastPrice": self.S, "bidPrice": self.S - 0.01,
                                                                            "askPrice": self.S + 0.01, "mark": self.S}}
            else:
                b, a = self._bidask(s)
                out[s] = {"assetMainType": "OPTION", "symbol": s, "quote": {"bidPrice": b, "askPrice": a,
                                                                            "mark": (a + b) / 2}}
        return Resp(out)

    def get_option_chain(self, symbol, **kw):
        assert kw.get("from_date") == TODAY and kw.get("to_date") == TODAY

        def contract(pc, K, b, a, d=TODAY):
            return {"putCall": pc, "symbol": occ(pc[0], K, d), "bid": b, "ask": a, "last": a, "mark": (a + b) / 2,
                    "volatility": 18.0, "delta": 0.4 if pc == "CALL" else -0.4, "strikePrice": K,
                    "expirationDate": f"{d}T21:00:00.000+00:00", "daysToExpiration": (d - TODAY).days,
                    "multiplier": 100.0, "nonStandard": False}

        tomorrow = TODAY + timedelta(days=1)
        calls = {f"{TODAY}:0": {f"{K:.1f}": [contract("CALL", K, b, a)] for K, (b, a) in self.calls.items()},
                 # a next-day expiration with tempting prices: must never be used
                 f"{tomorrow}:1": {f"{K:.1f}": [contract("CALL", K, 0.60, 0.62, tomorrow)] for K in range(495, 516)}}
        puts = {f"{TODAY}:0": {f"{K:.1f}": [contract("PUT", K, b, a)] for K, (b, a) in self.puts.items()}}
        return Resp({"symbol": "QQQ", "status": "SUCCESS", "underlyingPrice": self.S, "isDelayed": False,
                     "callExpDateMap": calls, "putExpDateMap": puts})

    def _candles(self, base, start, end):
        end = min(end, self.clock())
        out = []
        d = start.astimezone(ET).date()
        while d <= end.astimezone(ET).date():
            if d.weekday() < 5:
                t0 = datetime.combine(d, time(9, 30), ET)
                t = t0
                while t < datetime.combine(d, time(16, 0), ET) and t <= end:
                    if t >= start:
                        m = (t - t0).total_seconds() / 60 + (d - TODAY).days * 390
                        p = self.S + 1.5 * math.sin(m / 40.0)
                        out.append({"open": p, "high": p + 0.3, "low": p - 0.3, "close": p + 0.05, "volume": 1000,
                                    "datetime": int(t.timestamp() * 1000)})
                    t += timedelta(minutes=base)
            d += timedelta(days=1)
        return Resp({"candles": out, "symbol": "QQQ", "empty": not out})

    def get_price_history_every_minute(self, symbol, *, start_datetime=None, end_datetime=None,
                                       need_extended_hours_data=None, need_previous_close=None):
        return self._candles(1, start_datetime, end_datetime)

    def get_price_history_every_five_minutes(self, symbol, *, start_datetime=None, end_datetime=None,
                                             need_extended_hours_data=None, need_previous_close=None):
        return self._candles(5, start_datetime, end_datetime)

    def get_price_history_every_thirty_minutes(self, symbol, *, start_datetime=None, end_datetime=None,
                                               need_extended_hours_data=None, need_previous_close=None):
        return self._candles(30, start_datetime, end_datetime)

    def get_price_history_every_day(self, symbol, *, start_datetime=None, end_datetime=None,
                                    need_extended_hours_data=None, need_previous_close=None):
        days = pd.bdate_range(end=pd.Timestamp(TODAY) - pd.offsets.BDay(), periods=300)
        rows = []
        for i, d in enumerate(days):
            p = 20.0 if symbol == "$VXN" else 450 + i * 0.15
            ms = int(datetime.combine(d.date(), time(0, 0), ET).timestamp() * 1000)
            rows.append({"open": p, "high": p + 3, "low": p - 3, "close": p + 0.5, "volume": 1e6, "datetime": ms})
        return Resp({"candles": rows, "symbol": symbol, "empty": False})

    def get_market_hours(self, markets, *, date=None):
        h, m = map(int, self.close.split(":"))
        return Resp({"option": {"EQO": {"date": str(date), "marketType": "OPTION", "product": "EQO", "isOpen": True,
                                        "sessionHours": {"regularMarket": [
                                            {"start": f"{date}T09:30:00-05:00", "end": f"{date}T{h:02d}:{m:02d}:00-05:00"}]}}}})

    # ------------------------------------------------------------ orders
    def place_order(self, account_hash, order_spec):
        if self.forbid_orders:
            raise AssertionError("place_order called during a dry run")
        spec = order_spec.build() if hasattr(order_spec, "build") else order_spec
        self.placed.append(spec)
        oid = self.next_id
        self.next_id += 1
        leg = spec["orderLegCollection"][0]
        ins, qty, sym = leg["instruction"], leg["quantity"], leg["instrument"]["symbol"]
        otype = spec["orderType"]
        fill = ((otype == "MARKET" and self.fill_market)
                or (otype == "LIMIT" and ins == "BUY_TO_OPEN" and self.fill_limit_buys)
                or (otype == "LIMIT" and ins == "SELL_TO_CLOSE" and self.fill_limit_sells))
        px = float(spec["price"]) if otype == "LIMIT" else self._bidask(sym)[0]
        self.orders[oid] = {
            "orderId": oid, "status": "FILLED" if fill else "WORKING", "orderType": otype, "price": spec.get("price"),
            "quantity": float(qty), "filledQuantity": float(qty) if fill else 0.0,
            "remainingQuantity": 0.0 if fill else float(qty), "orderStrategyType": "SINGLE",
            "orderLegCollection": [{"orderLegType": "OPTION", "instruction": ins, "quantity": float(qty),
                                    "instrument": {"assetType": "OPTION", "symbol": sym, "underlyingSymbol": "QQQ"}}],
            "orderActivityCollection": ([{"activityType": "EXECUTION", "executionType": "FILL",
                                          "executionLegs": [{"legId": 1, "quantity": float(qty), "price": px}]}]
                                        if fill else []),
        }
        if fill:
            self._apply_fill(ins, sym, qty, px)
        return Resp(None, 201, {"Location": f"https://api.schwabapi.com/trader/v1/accounts/{HASH}/orders/{oid}"})

    def _apply_fill(self, ins, sym, qty, px):
        if ins == "BUY_TO_OPEN":
            p = self.positions.setdefault(sym, {"qty": 0, "avg": px})
            p["avg"] = (p["avg"] * p["qty"] + px * qty) / (p["qty"] + qty)
            p["qty"] += qty
            cost = qty * px * 100 + qty * 0.68
            self.cash_trading -= cost
            self.cash_withdraw -= cost
        elif ins == "SELL_TO_CLOSE":
            self.positions[sym]["qty"] -= qty
            if self.positions[sym]["qty"] <= 0:
                del self.positions[sym]
                if self.track_round_trips:
                    self.round_trips += 1
            self.cash_trading += qty * px * 100 - qty * 0.68  # unsettled until T+1: not withdrawable
        else:  # pragma: no cover
            raise AssertionError(f"unexpected instruction {ins}")

    def get_order(self, order_id, account_hash):
        assert account_hash == HASH
        return Resp(self.orders[int(order_id)])

    def cancel_order(self, order_id, account_hash):
        if self.forbid_orders:
            raise AssertionError("cancel_order called during a dry run")
        self.canceled.append(str(order_id))
        o = self.orders[int(order_id)]
        if o["status"] == "WORKING":
            o["status"] = "CANCELED"
        return Resp(None, 200)


class Scripted(Strategy):
    """Emits `sig` on today's bars whose start time (HH:MM) is in `on`."""

    def __init__(self, on=(), sig=1, exits=None):
        super().__init__(name="scripted", exits=exits or NO_EXITS)
        self.on, self.sig = set(on), sig

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        out = pd.DataFrame(index=f.index)
        hit = np.isin(f.index.strftime("%H:%M"), list(self.on)) & (f.index.date == TODAY)
        out["signal"] = np.where(hit, self.sig, 0)
        out["u_target"] = NAN
        out["u_stop"] = NAN
        return out


def make_bot(tmp_path, fake, clock, *, dry=False, strategy=None, **live_kw):
    cfg = BotConfig()
    cfg.dry_run = dry
    live = LiveConfig(log_dir=tmp_path / "logs", stop_file=tmp_path / "STOP", history_days=3, **live_kw)
    broker = SchwabBroker(fake, HASH, "678")
    return LiveBot(broker, strategy or Scripted(), cfg, live, clock=clock, sleep=clock.sleep,
                   logger=logging.getLogger("qqq_bot.test"))


def buys(fake):
    return [o for o in fake.placed if o["orderLegCollection"][0]["instruction"] == "BUY_TO_OPEN"]


def sells(fake):
    return [o for o in fake.placed if o["orderLegCollection"][0]["instruction"] == "SELL_TO_CLOSE"]


def events(bot):
    return [r["event"] for r in bot.journal.rows]


def last_skip(bot):
    return [r for r in bot.journal.rows if r["event"] == "SKIP"][-1]["reason"]


# ============================================================ tier sizing


@pytest.mark.parametrize("ask,qty", [
    (0.50, 4), (0.60, 4), (0.74, 4), (0.76, 3), (0.90, 3), (0.99, 3), (1.01, 2), (1.10, 2), (1.25, 2),
    (1.50, 1), (2.00, 1), (2.99, 1),
    # outside every tier
    (1.30, None), (0.40, None), (5.60, None),
    # 20% cap on $1,500 = $300: the tier's count is reduced (on_cap_exceeded="reduce") or the trade skipped
    (0.75, 3),  # 4 x $75.68 = $302.72 > $300
    (1.00, 2),  # 3 x $100.68 = $302.04 > $300
    (3.50, None), (5.50, None),  # one contract costs more than $300
])
def test_tier_sizing_sets_order_quantity(tmp_path, ask, qty):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    fake.calls = {505.0: (round(ask - 0.02, 2), ask)}
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    ok = bot.try_enter(1, NAN, NAN, clock())
    if qty is None:
        assert not ok and buys(fake) == []
        return
    assert ok
    (o,) = buys(fake)
    leg = o["orderLegCollection"][0]
    assert leg["quantity"] == qty
    assert o["orderType"] == "LIMIT" and o["price"] == f"{ask:.2f}" and o["duration"] == "DAY"
    assert leg["instrument"]["symbol"] == occ("C", 505)  # today's expiration, never tomorrow's
    assert bot.pos.qty == qty and bot.pos.direction == 1


def test_one_contract_up_to_5_50_when_cap_allows(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    fake.calls = {505.0: (5.45, 5.50)}
    # 40% of $1,500 = $600 >= $550.68. Floor off: at $1,500 the default
    # floor ($1,125) would block a $5.50 contract (see the next test).
    bot = make_bot(tmp_path, fake, clock, max_capital_pct=0.40, equity_floor=0, floor_peak_fraction=0)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake)[0]["orderLegCollection"][0]["quantity"] == 1
    assert buys(fake)[0]["price"] == "5.50"


def test_equity_floor_blocks_a_trade_that_could_break_the_floor(tmp_path):
    # Floor = max($950, 75% of the $1,500 high) = $1,125, so $375 may be lost;
    # a $3.75 contract risks $375 + $1.36 fees.
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    fake.calls = {505.0: (3.70, 3.75)}
    bot = make_bot(tmp_path, fake, clock, max_capital_pct=0.40)
    assert bot.startup()
    assert bot.cfg.risk.equity_floor == 950.0 and bot.risk.current_floor() == pytest.approx(1125.0)
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake) == []
    assert "equity floor" in last_skip(bot)
    # $3.73 risks $373 + $1.36 = $374.36 <= $375: allowed.
    fake.calls = {505.0: (3.68, 3.73)}
    assert bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake)[0]["price"] == "3.73"


def test_max_capital_pct_is_clamped_to_hard_limit(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    bot = make_bot(tmp_path, FakeSchwab(clock), clock, max_capital_pct=0.95)
    assert bot.cfg.risk.max_capital_pct == 0.50
    assert bot.cfg.risk.max_open_positions == 1


def test_put_signal_buys_a_put(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    fake.puts = {495.0: (0.88, 0.90)}
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(-1, NAN, NAN, clock())
    leg = buys(fake)[0]["orderLegCollection"][0]
    assert leg["instrument"]["symbol"] == occ("P", 495) and leg["quantity"] == 3


def test_unfilled_entry_is_cancelled(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    fake.fill_limit_buys = False
    bot = make_bot(tmp_path, fake, clock, entry_timeout_s=10)
    assert bot.startup()
    t0 = clock()
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert len(buys(fake)) == 1 and fake.canceled == ["1000"]
    assert bot.pos is None and "NOFILL" in events(bot)
    assert clock() - t0 >= timedelta(seconds=10)


# ==================================================== settled cash / PDT


def test_no_settled_cash_blocks_entries(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, cash_trading=1500.0, cash_withdraw=0.0)  # all of it unsettled
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake) == []
    assert "settled cash" in last_skip(bot)


def test_settled_cash_limits_contracts(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, cash_trading=1500.0, cash_withdraw=150.0)
    fake.calls = {505.0: (0.58, 0.60)}  # tier says 4, $150 settled pays for 2
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake)[0]["orderLegCollection"][0]["quantity"] == 2


def test_sale_proceeds_are_not_reused_the_same_day(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, cash_trading=300.0, cash_withdraw=300.0)
    fake.calls = {505.0: (0.58, 0.60)}
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())  # 4 x $60.68 = $242.72 of the $300
    assert bot.close_position("test")
    assert fake.cash_trading > 250  # Schwab shows the (unsettled) proceeds as tradable cash...
    clock.t = et(10, 30)
    assert not bot.try_enter(1, NAN, NAN, clock())  # ...but only $57 is settled
    assert len(buys(fake)) == 1
    assert bot.risk.s.settled_cash < 60


def test_pdt_blocks_margin_account_under_25k(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, account_type="MARGIN", round_trips=3)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.cfg.risk.account_type == "margin"
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake) == [] and "PDT" in last_skip(bot)


def test_pdt_allows_trade_with_day_trades_left_then_blocks(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, account_type="MARGIN", round_trips=2)
    fake.track_round_trips = False  # Schwab's roundTrips lags: the bot must count its own
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    assert bot.close_position("test")
    clock.t = et(10, 30)
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert len(buys(fake)) == 1 and "PDT" in last_skip(bot)


def test_pdt_flagged_account_blocked(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, account_type="MARGIN", round_trips=0, day_trader=True)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake) == [] and "pattern day trader" in last_skip(bot)


def test_pdt_not_applied_at_25k_or_more(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, account_type="MARGIN", equity=30_000.0, round_trips=5)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())


def test_one_position_at_a_time(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    assert not bot.try_enter(-1, NAN, NAN, clock())
    assert len(buys(fake)) == 1 and "max open positions" in last_skip(bot)


def test_daily_entry_cap(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, cash_trading=1e6, cash_withdraw=1e6, equity=1e6)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    bot.risk.s.entries_today = 50
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert "daily trade cap" in last_skip(bot)


# =============================================================== flatten


def test_flatten_at_1545_limit_then_market(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    fake.fill_limit_sells = False  # the limit at the bid will not fill
    clock.t = et(15, 44, 50)
    assert bot.step(clock()) is True
    assert sells(fake) == []  # not yet
    clock.t = et(15, 45, 0)
    assert bot.step(clock()) is False  # flattened -> day over
    s = sells(fake)
    assert [o["orderType"] for o in s] == ["LIMIT", "MARKET"]
    assert s[0]["price"] == "1.98" and s[0]["orderLegCollection"][0]["quantity"] == 1
    assert str(fake.next_id - 2) in fake.canceled  # the limit was cancelled before the market order
    assert bot.pos is None and fake.positions == {}
    ev = events(bot)
    assert "FLATTEN" in ev and ev[-1] == "DAY_END"


def test_flatten_15_minutes_before_an_early_close(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock, close="13:00")
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.flatten_dt == et(12, 45) and bot.last_entry_dt == et(12, 15)
    assert bot.try_enter(1, NAN, NAN, clock())
    clock.t = et(12, 45)
    assert bot.step(clock()) is False
    assert len(sells(fake)) == 1 and bot.pos is None


def test_no_entries_after_last_entry_time(tmp_path):
    clock = FakeClock(et(15, 20))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert "last entry time" in last_skip(bot)


@pytest.mark.parametrize("bar,enters", [("15:10", True), ("15:15", False)])
def test_last_entry_uses_the_signal_bar_close(tmp_path, bar, enters):
    # Backtest: a signal on the 15:10 bar fills at the 15:15 open (allowed);
    # one on the 15:15 bar would fill at 15:20 (too late).
    clock = FakeClock(et(15, 9))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock, strategy=Scripted(on={bar}))
    assert bot.startup()
    while clock() < et(15, 21):
        bot.step(clock())
        clock.sleep(5)
    assert (len(buys(fake)) == 1) is enters


def test_open_position_found_at_startup_is_adopted_and_flattened(tmp_path):
    clock = FakeClock(et(15, 46))
    fake = FakeSchwab(clock)
    fake.positions[occ("C", 505)] = {"qty": 2, "avg": 1.50}
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.pos is not None and bot.pos.adopted and bot.pos.qty == 2
    assert bot.step(clock()) is False
    assert sells(fake)[0]["orderLegCollection"][0]["quantity"] == 2 and fake.positions == {}


# ====================================================== dry run / journal


def test_dry_run_never_sends_orders(tmp_path):
    clock = FakeClock(et(14, 58))
    fake = FakeSchwab(clock)
    fake.forbid_orders = True  # any place_order / cancel_order call fails the test
    bot = make_bot(tmp_path, fake, clock, dry=True, strategy=Scripted(on={"15:00"}))
    assert bot.dry_run and bot.cfg.dry_run
    bot.run()
    assert fake.placed == [] and fake.canceled == []
    ev = events(bot)
    assert "SIGNAL" in ev and "FILL" in ev and "EXIT" in ev and "DAY_END" in ev
    assert {r["mode"] for r in bot.journal.rows} == {"DRY"}
    fill = next(r for r in bot.journal.rows if r["event"] == "FILL")
    assert fill["side"] == "BUY_TO_OPEN" and fill["symbol"] == occ("C", 505) and fill["time"].startswith("2026-12-02T15:05")
    csv_text = (tmp_path / "logs" / "trades.csv").read_text()
    assert csv_text.startswith("time,mode,event") and "DAY_END" in csv_text


def test_dry_run_is_the_default():
    assert BotConfig().dry_run is True


def test_live_loop_enters_on_closed_bar_signal(tmp_path):
    clock = FakeClock(et(10, 4, 58))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock, strategy=Scripted(on={"10:00"}))
    assert bot.startup()
    assert bot.last_bar_done == et(9, 55)  # bar that closed before start is skipped
    while clock() < et(10, 5, 4):
        bot.step(clock())
        clock.sleep(1)
    assert buys(fake) == []  # 10:00 bar closes at 10:05; acted on after the fetch delay
    while clock() < et(10, 5, 30):
        bot.step(clock())
        clock.sleep(1)
    assert len(buys(fake)) == 1 and bot.pos is not None
    sig = next(r for r in bot.journal.rows if r["event"] == "SIGNAL")
    assert "bar 10:00" in sig["reason"]


def test_hourly_bars_are_aligned_to_0930(tmp_path):
    idx = pd.date_range(et(9, 30), et(15, 59), freq="1min")
    df = pd.DataFrame({"open": 1.0, "high": 2.0, "low": 0.5, "close": 1.5, "volume": 10.0}, index=idx)
    h = resample_bars(df, 60)
    assert [t.strftime("%H:%M") for t in h.index] == ["09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "15:30"]
    assert h["volume"].iloc[0] == 600 and h["volume"].iloc[-1] == 300


# ========================================================== kill switch


def test_stop_file_flattens_and_exits(tmp_path):
    clock = FakeClock(et(11, 0))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    (tmp_path / "STOP").touch()
    assert bot.step(clock()) is False
    assert len(sells(fake)) == 1 and bot.pos is None and fake.positions == {}
    assert "KILL" in events(bot)


def test_stop_file_present_at_startup_refuses_to_start(tmp_path):
    clock = FakeClock(et(9, 0))
    fake = FakeSchwab(clock)
    (tmp_path / "STOP").touch()
    bot = make_bot(tmp_path, fake, clock)
    bot.run()
    assert fake.placed == [] and events(bot) == ["STOP_FILE"]


def test_ctrl_c_flattens_and_exits(tmp_path):
    clock = FakeClock(et(10, 4, 58))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock, strategy=Scripted(on={"10:00"}))
    fired = []

    def sleep(s):
        clock.sleep(s)
        if bot.pos is not None and clock() > et(10, 6) and not fired:
            fired.append(1)
            raise KeyboardInterrupt

    bot.sleep = sleep
    bot.run()
    assert fired and len(buys(fake)) == 1 and len(sells(fake)) == 1
    assert bot.pos is None and fake.positions == {}
    ev = events(bot)
    assert "KILL" in ev and ev[-1] == "STOPPED"


# ================================================================= exits


def test_exit_rules():
    pos = LivePosition(occ("C", 505), 1, 505.0, 1, 2.00, 200.68, et(10, 0), u_target=503.0, u_stop=497.0)
    ex = ExitRules(tp_pct=0.5, sl_pct=0.35, max_hold_min=120, use_underlying_levels=True, ratchet_step_usd=50)
    assert exit_reason(pos, 2.10, 500.0, et(10, 10), ex) is None
    assert exit_reason(pos, 1.30, 500.0, et(10, 10), ex) == "stop"
    assert exit_reason(pos, 3.00, 500.0, et(10, 10), ex) == "target"
    assert exit_reason(pos, 2.10, 496.9, et(10, 10), ex) == "u_stop"
    assert exit_reason(pos, 2.10, 503.0, et(10, 10), ex) == "u_target"
    assert exit_reason(pos, 2.10, 500.0, et(12, 0), ex) == "time"
    pos.peak_bid = 2.60  # +$60 open profit -> stop moved to break-even
    assert exit_reason(pos, 2.01, 500.0, et(10, 10), ex) is None
    assert exit_reason(pos, 2.00, 500.0, et(10, 10), ex) == "ratchet"
    put = LivePosition(occ("P", 495), -1, 495.0, 1, 2.00, 200.68, et(10, 0), u_target=497.0, u_stop=503.0)
    assert exit_reason(put, 2.10, 503.5, et(10, 10), ex) == "u_stop"


def test_stop_loss_exit_in_loop(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock, strategy=Scripted(exits=ExitRules(tp_pct=None, sl_pct=0.35, max_hold_min=None,
                                                                            use_underlying_levels=False,
                                                                            exit_on_opposite=False)))
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    fake.calls[505.0] = (1.20, 1.22)
    clock.t = et(10, 1)
    bot.step(clock())
    assert bot.pos is None and sells(fake)[0]["price"] == "1.20"
    ex = next(r for r in bot.journal.rows if r["event"] == "EXIT")
    assert ex["reason"] == "stop" and float(ex["pnl"]) < 0


# =============================================================== parsing


def test_parse_account_cash_and_margin():
    clock = FakeClock(et(10, 0))
    cash = parse_account(FakeSchwab(clock, cash_trading=1400.0, cash_withdraw=900.0).get_account(HASH).json())
    assert cash.account_type == "CASH" and cash.equity == 1500.0 and cash.settled_cash == 900.0
    assert cash.account_last3 == "678"
    m = parse_account(FakeSchwab(clock, account_type="MARGIN", round_trips=2, day_trader=True).get_account(HASH).json())
    assert m.account_type == "MARGIN" and m.round_trips == 2 and m.is_day_trader and m.option_buying_power == 1500.0


def test_parse_chain_keeps_only_todays_expiration():
    clock = FakeClock(et(10, 0))
    ch = parse_chain(FakeSchwab(clock).get_option_chain("QQQ", from_date=TODAY, to_date=TODAY).json(), TODAY)
    assert set(ch.calls) == {505.0} and set(ch.puts) == {495.0}
    assert all(c.expiration == TODAY for c in ch.calls.values())
    assert ch.underlying_price == 500.0


def test_parse_order_average_fill_price():
    st = parse_order({"status": "FILLED", "quantity": 3.0, "filledQuantity": 3.0, "remainingQuantity": 0.0,
                      "orderType": "LIMIT", "price": 1.25,
                      "orderActivityCollection": [
                          {"activityType": "EXECUTION", "executionLegs": [{"quantity": 1.0, "price": 1.20}]},
                          {"activityType": "EXECUTION", "executionLegs": [{"quantity": 2.0, "price": 1.25}]}]}, 7)
    assert st.terminal and st.filled_qty == 3 and abs(st.avg_price - (1.20 + 2.5) / 3) < 1e-9


def test_parse_market_hours_closed_day():
    assert parse_market_hours({"option": {"option": {"date": "2026-12-25", "isOpen": False}}}) == (False, None, None)


def test_market_closed_day_does_nothing(tmp_path):
    clock = FakeClock(et(9, 0))
    fake = FakeSchwab(clock)
    fake.get_market_hours = lambda markets, date=None: Resp({"option": {"option": {"isOpen": False}}})
    bot = make_bot(tmp_path, fake, clock)
    bot.run()
    assert events(bot) == ["CLOSED"] and fake.placed == []


# ======================================================= misc / startup


def test_unknown_strategy_fails_clearly():
    with pytest.raises(ValueError, match="Unknown strategy 'nope'.*Registered: .*sr_trend"):
        resolve_strategy("nope")
    assert resolve_strategy("sr_trend").name == "sr_trend"


def test_live_confirmation_must_be_typed_exactly():
    assert confirm_live(["x"], input_fn=lambda _: CONFIRM_PHRASE, print_fn=lambda *_: None)
    assert not confirm_live(["x"], input_fn=lambda _: "yes", print_fn=lambda *_: None)
    assert not confirm_live(["x"], input_fn=lambda _: "trade live", print_fn=lambda *_: None)


def test_secrets_are_not_in_settings_repr(monkeypatch):
    from bot.broker_schwab import load_settings

    monkeypatch.setenv("SCHWAB_APP_KEY", "KEY-SHOULD-NOT-SHOW")
    monkeypatch.setenv("SCHWAB_APP_SECRET", "SECRET-SHOULD-NOT-SHOW")
    monkeypatch.setenv("SCHWAB_ACCOUNT_LAST3", "678")
    s = load_settings("/nonexistent/.env")
    assert "SHOULD-NOT-SHOW" not in repr(s) and s.callback_url == "https://127.0.0.1:8182"


def test_skip_entry_when_price_already_past_the_stop(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)  # QQQ 500.00
    bot = make_bot(tmp_path, fake, clock, strategy=Scripted(exits=ExitRules(use_underlying_levels=True)))
    assert bot.startup()
    assert not bot.try_enter(1, 503.0, 500.5, clock())
    assert buys(fake) == [] and "past the stop" in last_skip(bot)
    assert bot.try_enter(1, 503.0, 499.0, clock())


# ============================== the real schwab-py Client, recorded HTTP


class RecordingSession:
    """Stands in for the OAuth session under a REAL schwab.client.Client, so
    the library's own enum checks, parameter names and date formatting run."""

    def __init__(self, fake):
        self.fake, self.calls, self.timeout = fake, [], None

    def _route(self, method, url, params=None, body=None):
        self.calls.append((method, url, params, body))
        f, path = self.fake, url.replace("https://api.schwabapi.com", "")
        if path == "/trader/v1/accounts/accountNumbers":
            return f.get_account_numbers()
        if path == f"/trader/v1/accounts/{HASH}" and method == "GET":
            return f.get_account(HASH)
        if path == f"/trader/v1/accounts/{HASH}/orders" and method == "POST":
            return f.place_order(HASH, body)
        if path == f"/trader/v1/accounts/{HASH}/orders" and method == "GET":
            return f.get_orders_for_account(HASH)
        if path.startswith(f"/trader/v1/accounts/{HASH}/orders/"):
            oid = path.rsplit("/", 1)[1]
            return f.cancel_order(oid, HASH) if method == "DELETE" else f.get_order(oid, HASH)
        if path == "/marketdata/v1/quotes":
            return f.get_quotes(params["symbols"].split(","))
        if path == "/marketdata/v1/chains":
            return f.get_option_chain(params["symbol"], from_date=date.fromisoformat(params["fromDate"]),
                                      to_date=date.fromisoformat(params["toDate"]))
        if path == "/marketdata/v1/markets":
            return f.get_market_hours(params["markets"], date=params["date"])
        if path == "/marketdata/v1/pricehistory":
            start = datetime.fromtimestamp(params["startDate"] / 1000, ET)
            end = datetime.fromtimestamp(params["endDate"] / 1000, ET)
            if params["frequencyType"] == "daily":
                return f.get_price_history_every_day(params["symbol"])
            return f._candles(params["frequency"], start, end)
        raise AssertionError(f"unexpected {method} {path}")

    def get(self, url, params=None):
        return self._route("GET", url, params)

    def post(self, url, json=None):
        return self._route("POST", url, body=json)

    def delete(self, url):
        return self._route("DELETE", url)


def test_broker_against_real_schwab_client(tmp_path):
    from schwab.client import Client

    from bot.broker_schwab import resolve_account_hash

    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    sess = RecordingSession(fake)
    client = Client("dummy-app-key", sess, enforce_enums=True)
    h, last3 = resolve_account_hash(client, "678")
    assert (h, last3) == (HASH, "678")
    broker = SchwabBroker(client, h, last3)
    bot = make_bot(tmp_path, fake, clock)
    bot.broker = broker
    assert bot.startup()
    assert bot.build_signal(et(9, 55), clock()) is not None  # 5-minute history + daily + $VXN
    assert bot.try_enter(1, NAN, NAN, clock())
    assert bot.close_position("test")
    raw, base = broker.intraday_bars("QQQ", 60, clock(), 3)  # hourly runs on 30-minute history
    assert base == 30 and not raw.empty
    ps = {url.split("/v1/")[1]: (params or body) for _, url, params, body in sess.calls}
    chain = ps["chains"]
    assert chain["fromDate"] == chain["toDate"] == "2026-12-02" and chain["contractType"] == "ALL"
    assert chain["strategy"] == "SINGLE" and chain["includeUnderlyingQuote"] is True
    assert ps[f"accounts/{HASH}"] == {"fields": "positions"}
    assert ps["markets"] == {"markets": "option", "date": "2026-12-02"}
    hist = [p for _, url, p, _ in sess.calls if url.endswith("pricehistory")]
    assert {p["frequency"] for p in hist} >= {5, 30} and all(p.get("needExtendedHoursData") in (False, None) for p in hist)
    # orders query: schwab-py writes a literal 'Z', so the bot must send UTC
    oq = next(p for m, url, p, _ in sess.calls if m == "GET" and url.endswith(f"{HASH}/orders"))
    assert oq["fromEnteredTime"] == "2026-12-02T05:00:00Z"
    posted = [b for m, _, _, b in sess.calls if m == "POST"]
    assert [b["orderLegCollection"][0]["instruction"] for b in posted] == ["BUY_TO_OPEN", "SELL_TO_CLOSE"]
    assert posted[0] == {"session": "NORMAL", "duration": "DAY", "orderType": "LIMIT", "price": "2.00",
                         "orderLegCollection": [{"instruction": "BUY_TO_OPEN", "instrument": {
                             "assetType": "OPTION", "symbol": "QQQ   261202C00505000"}, "quantity": 1}],
                         "orderStrategyType": "SINGLE"}


def test_strategy_contract_preference_uses_real_asks(tmp_path):
    # Owner style: 1-3 strikes out of the money at $1.50-$2.50, strict.
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)  # QQQ 500.00
    fake.calls = {500.0: (3.10, 3.15), 501.0: (2.60, 2.65), 502.0: (2.20, 2.25), 503.0: (1.70, 1.75),
                  504.0: (1.20, 1.25), 505.0: (0.80, 0.82), 506.0: (0.55, 0.57)}
    strat = Scripted()
    strat.prefer_premium, strat.prefer_otm_strikes, strat.prefer_strict = (1.50, 2.50), (1, 3), True
    bot = make_bot(tmp_path, fake, clock, strategy=strat)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())
    o = buys(fake)[0]
    assert o["orderLegCollection"][0]["instrument"]["symbol"] == occ("C", 502) and o["price"] == "2.25"


def test_strategy_risk_overrides_only_with_flag(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    strat = Scripted()
    strat.risk_overrides = {"sizing_mode": "fraction", "max_capital_pct": 0.35, "risk_fraction": 0.35,
                            "max_open_positions": 2}
    off = make_bot(tmp_path, FakeSchwab(clock), clock, strategy=strat)
    assert off.cfg.risk.max_capital_pct == 0.20 and off.cfg.risk.sizing_mode == "tiers"
    on = make_bot(tmp_path, FakeSchwab(clock), clock, strategy=strat, apply_strategy_overrides=True)
    assert on.cfg.risk.max_capital_pct == 0.35 and on.cfg.risk.sizing_mode == "fraction"
    assert on.cfg.risk.max_open_positions == 1  # one position at a time, always
