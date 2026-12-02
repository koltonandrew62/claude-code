"""Live equity-floor fixes: entry orders still working at Schwab are never
stacked (P1), the exit-fee reserve is released on close (P2), stock in the
account counts as at risk (C1), and the START screen shows the same room as
floor_room()."""
from __future__ import annotations

import pytest

from test_live import NAN, FakeClock, FakeSchwab, Resp, buys, et, make_bot

from bot.live import describe_limits
from bot.broker_schwab import parse_account


class SlowCancel(FakeSchwab):
    """A cancel request stays PENDING_CANCEL until `ack()` is called."""

    def __init__(self, clock, **kw):
        super().__init__(clock, **kw)
        self.ack_cancels = True
        self.fail_get_order = False
        self.fail_orders = False

    def cancel_order(self, order_id, account_hash):
        if self.ack_cancels:
            return super().cancel_order(order_id, account_hash)
        self.canceled.append(str(order_id))
        o = self.orders[int(order_id)]
        if o["status"] == "WORKING":
            o["status"] = "PENDING_CANCEL"
        return Resp(None, 200)

    def get_order(self, order_id, account_hash):
        if self.fail_get_order:
            return Resp({"error": "boom"}, 500)
        return super().get_order(order_id, account_hash)

    def get_orders_for_account(self, account_hash, **kw):
        if self.fail_orders:
            return Resp({"error": "boom"}, 500)
        return super().get_orders_for_account(account_hash, **kw)


def _open_buy(fake, sym_pc="C", K=505.0, qty=1, price=5.48):
    from test_live import occ

    oid = fake.next_id
    fake.next_id += 1
    fake.orders[oid] = {
        "orderId": oid, "status": "WORKING", "orderType": "LIMIT", "price": price, "quantity": float(qty),
        "filledQuantity": 0.0, "remainingQuantity": float(qty), "orderStrategyType": "SINGLE",
        "orderLegCollection": [{"orderLegType": "OPTION", "instruction": "BUY_TO_OPEN", "quantity": float(qty),
                                "instrument": {"assetType": "OPTION", "symbol": occ(sym_pc, K),
                                               "underlyingSymbol": "QQQ"}}],
        "orderActivityCollection": [],
    }
    return str(oid)


# ------------------------------------------------------------------ P1


def test_unconfirmed_cancel_blocks_the_next_entry(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    fake.fill_limit_buys, fake.ack_cancels = False, False
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert bot._stray_orders == ["1000"]
    # next signal: the first order is still open at Schwab -> cancel again, no new buy
    fake.fill_limit_buys = True
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert len(buys(fake)) == 1
    assert "still open at Schwab" in [r for r in bot.journal.rows if r["event"] == "SKIP"][-1]["reason"]
    # once Schwab confirms the cancel, trading resumes
    fake.orders[1000]["status"] = "CANCELED"
    assert bot.try_enter(1, NAN, NAN, clock())
    assert len(buys(fake)) == 2 and bot._stray_orders == []


def test_poll_error_after_order_accepted_is_tracked(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    fake.fill_limit_buys = False
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    fake.fail_get_order = True
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert bot._stray_orders == ["1000"]
    fake.fail_get_order = False
    fake.fill_limit_buys = True
    assert not bot.try_enter(1, NAN, NAN, clock())  # cancels 1000, skips
    assert "1000" in fake.canceled and len(buys(fake)) == 1


def test_restart_cancels_a_working_entry_order(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    oid = _open_buy(fake)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    assert oid in fake.canceled
    assert fake.orders[int(oid)]["status"] == "CANCELED"
    assert bot.try_enter(1, NAN, NAN, clock())  # the old order is gone: one bet only
    assert len(buys(fake)) == 1


def test_unreadable_orders_fail_closed(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    fake.fail_orders = True
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake) == []
    assert "could not read open orders" in [r for r in bot.journal.rows if r["event"] == "SKIP"][-1]["reason"]


def test_flatten_cancels_untracked_entry_orders(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    oid = _open_buy(fake)  # appeared after startup (e.g. placed by a crashed run)
    assert bot.flatten_all("test")
    assert oid in fake.canceled


def test_flatten_is_not_done_while_a_stray_entry_order_may_fill(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    fake.fill_limit_buys, fake.ack_cancels = False, False
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert bot._stray_orders == ["1000"]
    # Schwab has not confirmed the cancel: the order could still fill
    assert not bot.flatten_all("test")
    assert any(r["event"] == "STRAY_OPEN" for r in bot.journal.rows)
    # once Schwab shows it cancelled, flatten reports flat
    fake.orders[1000]["status"] = "CANCELED"
    assert bot.flatten_all("test")
    assert bot._stray_orders == []


def test_dry_run_never_reads_or_cancels_orders(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    fake.forbid_orders = True
    fake.fail_orders = True  # would fail closed in live mode
    bot = make_bot(tmp_path, fake, clock, dry=True)
    assert bot.startup()
    assert bot.try_enter(1, NAN, NAN, clock())


def test_owner_buy_order_on_another_symbol_blocks_but_is_not_cancelled(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = SlowCancel(clock)
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    oid = _open_buy(fake)
    leg = fake.orders[int(oid)]["orderLegCollection"][0]
    leg["instrument"] = {"assetType": "OPTION", "symbol": "AAPL  261204C00200000", "underlyingSymbol": "AAPL"}
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert oid not in fake.canceled and buys(fake) == []


# ------------------------------------------------------------------ P2


def test_exit_fee_reserve_is_released_on_close_dry_run(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    bot = make_bot(tmp_path, fake, clock, dry=True)
    assert bot.startup()
    room0 = bot.risk.floor_room()
    for _ in range(3):
        assert bot.try_enter(1, NAN, NAN, clock())
        assert bot.risk.s.exit_fee_reserve > 0
        assert bot.close_position("test")
        assert bot.risk.s.exit_fee_reserve == pytest.approx(0.0)
    # only realized P&L (fees, bid/ask) moves the room, not a leaking reserve
    pnl = sum(float(r["pnl"]) for r in bot.journal.rows if r["event"] == "EXIT")
    assert bot.risk.floor_room() == pytest.approx(room0 + pnl)


# ------------------------------------------------------------------ C1


class WithStock(FakeSchwab):
    stock_mv = 800.0

    def get_account(self, account_hash, *, fields=None):
        resp = super().get_account(account_hash, fields=fields)
        resp._d["securitiesAccount"]["positions"].append(
            {"shortQuantity": 0.0, "longQuantity": 2.0, "averagePrice": 400.0, "marketValue": self.stock_mv,
             "instrument": {"assetType": "EQUITY", "symbol": "AAPL"}})
        return resp


def test_parse_account_reports_non_option_holdings():
    clock = FakeClock(et(10, 0, 30))
    fake = WithStock(clock)
    snap = parse_account(fake.get_account("ABCDEF0123456789").json())
    assert snap.other_long_value == pytest.approx(800.0) and snap.other_symbols == ["AAPL"]
    assert all(p.symbol != "AAPL" for p in snap.positions)


def test_stock_in_the_account_is_not_a_cushion(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = WithStock(clock, equity=1500.0, cash_trading=700.0, cash_withdraw=700.0)
    fake.calls = {505.0: (5.40, 5.48)}
    bot = make_bot(tmp_path, fake, clock, max_capital_pct=0.50)
    assert bot.startup()
    assert bot.risk.other_value == pytest.approx(800.0)
    assert bot.risk.floor_room() == pytest.approx(1500.0 - 800.0 - 1125.0)  # negative: no room
    assert not bot.try_enter(1, NAN, NAN, clock())
    assert buys(fake) == []
    start = [r for r in bot.journal.rows if r["event"] == "START"][-1]["detail"]
    assert "other_holdings_at_risk=800.00" in start


# ------------------------------------------------------------- display


def test_start_screen_room_matches_floor_room(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    fake = FakeSchwab(clock)
    from test_live import occ

    fake.positions[occ("C", 505.0)] = {"qty": 2, "avg": 1.50}  # adopted: exit fees reserved
    bot = make_bot(tmp_path, fake, clock)
    assert bot.startup()
    lines = describe_limits(bot.cfg, bot.snapshot, "cash", bot.risk.s.peak_equity, bot.risk)
    floor_line = [ln for ln in lines if ln.startswith("Equity floor")][0]
    assert f"${max(bot.risk.floor_room(), 0):,.2f}" in floor_line
    # without the risk manager the arithmetic is the same (fees included)
    lines2 = describe_limits(bot.cfg, bot.snapshot, "cash", bot.risk.s.peak_equity)
    assert [ln for ln in lines2 if ln.startswith("Equity floor")][0] == floor_line


# ------------------------------------------------------ loss-streak memory


def test_live_remembers_the_loss_streak_across_restarts(tmp_path):
    from datetime import timedelta

    from bot.live import load_streak, save_streak

    clock = FakeClock(et(10, 0, 30))
    today = clock().date()
    path = tmp_path / "logs" / "loss_streak.json"
    save_streak(path, 5, "5 losing trades in a row (stop at 5): no new entries today", today)
    bot = make_bot(tmp_path, FakeSchwab(clock), clock)
    assert bot.startup()
    assert bot.risk.s.loss_streak == 5 and bot.risk.size_mult() == 0.5
    assert bot.risk.can_open(clock())[0] is False  # today's halt survives the restart
    # the next day the halt is gone but the streak (and the halved bets) remain
    assert load_streak(path, today + timedelta(days=1)) == (5, None)


def test_dry_run_keeps_its_own_streak_file(tmp_path):
    clock = FakeClock(et(10, 0, 30))
    bot = make_bot(tmp_path, FakeSchwab(clock), clock, dry=True)
    assert bot._streak_path().name == "loss_streak_dry.json"
