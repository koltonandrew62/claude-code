# QQQ 0DTE options bot (Schwab)

A Python bot that buys **0DTE QQQ calls and puts** (options that expire the
same day) on a Schwab individual brokerage account, using support/resistance
levels, market direction, probability and statistics. It works for any one
optionable ticker, but every default and every backtest here is for QQQ.

> **It starts in dry-run mode.** It logs the orders it *would* place and sends
> nothing to Schwab until you run it with `--live` and type the confirmation.
> Read "Honest expectations" before you turn it on.

## The owner's rules (built in)

| Rule | Setting (`bot/config.py`) |
|---|---|
| Options | Long calls / long puts only, **0DTE only** |
| Contracts by premium (ask) | $0.50–0.75 → **4** · $0.76–1.00 → **3** · $1.01–1.25 → **2** · $1.50–5.50 → **1** (anything else is skipped) |
| Capital in use | at most **20%** of account equity (`max_capital_pct`) |
| Trades per day | at most **50** entries (`max_trades_per_day`) |
| Positions | 1 at a time |
| End of day | everything sold by **15:45 ET**; no new trades after 15:15 ET |
| Daily loss stop | stop opening trades after −10% on the day |
| Owner-style exits | at **+$50** open profit the stop moves to break-even, then trails up **$50 at a time** (`ExitRules.ratchet_step_usd = 50`) |
| Owner-style contract | 1–3 strikes out of the money, **$1.50–$2.50** (`prefer_premium`, `prefer_otm_strikes`) |

### Broker rules that limit a $1,500 account

The 50-trades-a-day cap is a ceiling; the account's own rules hit first:

* **Cash account**: no day-trade limit, but you can only buy with *settled*
  cash, and option sale proceeds settle the next business day (T+1). At 20% a
  trade, that is about **5 trades a day** on $1,500. The bot tracks settled
  cash (from Schwab's balances when live) and stops when it runs out.
* **Margin account under $25,000**: FINRA's pattern-day-trader rule allows
  only **3 day trades in any 5 business days**. Every trade this bot makes is
  a day trade (it never holds overnight), so it will make at most 3 trades a
  week. A 4th would get the account flagged and restricted.

Set `RiskConfig.account_type` to `"cash"` or `"margin"` to match your account
(the live bot also reads it from Schwab).

## Layout

```
bot/
  config.py          all settings and the owner's rules
  sizing.py          premium tier -> contracts, then the 20% cap
  risk.py            daily cap, capital cap, flatten time, PDT / settled cash
  options_math.py    Black-Scholes, probability ITM, barrier (touch) odds
  indicators.py      VWAP, EMAs, ATR, RSI, z-scores, prior-day levels, pivots,
                     opening range, swing highs/lows, market-direction scores
  backtest.py        intraday 0DTE backtester (see its docstring for fill rules)
  strategies/        one file per strategy (see bot/strategies/__init__.py)
  broker_schwab.py   Schwab API wrapper (schwab-py)
  live.py            the live / dry-run trading loop
scripts/
  run_backtest.py    run one strategy over the cached data
  research_*.py      walk-forward research for each strategy
  schwab_login.py    one-time Schwab login (creates the token file)
  run_live.py        start the bot
data/                cached QQQ / VXN history used by the backtests
results/             research results (JSON) per strategy
tests/               pytest suite
```

## 1. Get Schwab API access (one time)

API keys are not issued by email; you get them by registering an app:

1. Go to **developer.schwab.com**, register, and confirm your email. Use the
   same identity as your brokerage account.
2. Under **API Products**, open **Trader API – Individual** and click
   **Request Access**. Wait for approval (it can take several days).
3. **Create an app** with callback URL `https://127.0.0.1:8182`.
4. Wait until the app's status is **Ready For Use** ("Approved – Pending" is
   not ready yet). Then open the app and copy the **App Key** and **Secret**.
5. If it stalls, email `traderapi@schwab.com` or open a ticket in the portal.

Make sure your brokerage account is approved for options trading (buying
calls and puts needs Schwab's basic options level).

## 2. Install

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # then put your App Key / Secret in .env
```

## 3. Log in once

```bash
python scripts/schwab_login.py
```

A browser opens; log in to Schwab and approve. The token is saved to the path
in `SCHWAB_TOKEN_PATH`. Schwab refresh tokens expire after 7 days, so you will
need to log in again weekly.

## 4. Dry run (default)

```bash
python scripts/run_live.py --strategy growth --interval 60 --apply-strategy-overrides --params '{"account_start": "YYYY-MM-DD"}'
```

`growth` is the recommended strategy (rulebook in
`bot/strategies/growth_fixed.py`). It needs hourly bars (`--interval 60`),
its own per-trade size and strike (`--apply-strategy-overrides`), and
`account_start` = the first day this account trades with the bot (its
small-account rule sizes strikes for a $1,500 account from that day).

Cheap-contract, more-trades version (research only, see RESULTS.md round
5: it met the trade target but made no money after April 2025):

```bash
python scripts/run_live.py --strategy cheap_momentum --interval 60 --apply-strategy-overrides --params '{"account_start": "YYYY-MM-DD"}'
```

Owner's 15-minute premarket high/low poke strategy (research only, see
RESULTS.md round 10: it lost in every test). It runs on 15-minute bars by
default; `--interval` defaults to a strategy's preferred bar size, else 5.
After 09:30 it fetches today's premarket high/low from Schwab once and logs
a LEVELS row. Check the `first=` time there: if Schwab's premarket starts at
07:00, the levels differ from the 04:00 levels used in the backtest.

```bash
python scripts/run_live.py --strategy qqq_15min_0dte --apply-strategy-overrides
```

Runs during market hours, logs every signal and the order it would send to
`logs/bot.log` and `logs/trades.csv`. Nothing is sent to Schwab.

## 5. Live

```bash
python scripts/run_live.py --strategy growth --interval 60 --apply-strategy-overrides --params '{"account_start": "YYYY-MM-DD"}' --live
```

You must type the confirmation it asks for. To stop at any time: create a
file named `STOP` in this folder or press Ctrl-C. Either one sells any open
position and exits.

## DAILY RUNBOOK

### Setup (once)

1. Steps 1-3 above: Schwab app key in `.env` (never commit it, never paste it
   anywhere), `pip install -r requirements.txt`, `python scripts/schwab_login.py`.
2. Keep the history caches current: `data/QQQ_1h.csv.gz`, `QQQ_5m.csv.gz`,
   `QQQ_1m.csv.gz`, `QQQ_1d.csv.gz`, `VXN_1d.csv.gz`. The live bot prepends
   them to the ~30 days of bars Schwab returns so the strategy sees the same
   history as in the backtest. If a cache ends before Schwab's window starts
   (a missing session), every bar logs `ERROR ... history gap` and **no new
   trades are made** (exits still work). Refresh the caches, or run with
   `--no-merge-history` to trade on Schwab's bars only (signals may then
   differ from the backtest).

### Every morning (before 09:30 ET)

1. **Token age.** Schwab tokens die after 7 days. The bot refuses to start
   with an expired token and warns on the last day; if warned, run
   `python scripts/schwab_login.py` now, not mid-session.
2. **No `STOP` file** in this folder (the bot will not start while it exists).
3. **Dry run first**: the step-4 command above (same strategy and flags you
   will trade live). Read the START lines in the console
   / `logs/bot.log`:
   * `Equity (liquidation value)`, settled cash, roundTrips;
   * `equity_floor=` and `peak=`: today's floor and the remembered account
     high (`logs/equity_peak.json`);
   * `floor_room=` / `the next trade may lose at most $X`: the most any new
     trade may risk (premium + fees both ways). The screen shows exactly what
     the risk manager uses;
   * `other_holdings_at_risk=`: stock or funds in the same account. They count
     as money that can fall, **not** as a cushion above the floor;
   * `RULE` lines: every active risk limit and its value right now (floor and
     room, per-trade size, capital cap, entries left, daily loss stop in
     dollars, loss-streak brake state, settled cash).
4. If the numbers look right, stop the dry run (Ctrl-C) and start live:
   the same command with `--live` added, then type
   `TRADE LIVE`. Anything else quits without sending an order.

### How the equity floor works (hard rule: 25% maximum drawdown)

Equity may never fall below **max($950, 75% of the account's highest value)**,
so the account can never end more than 25% below its high.
Before every entry the bot computes

    room = equity - open options (at market, or cost if higher) - stock/funds
           - fees to sell what is open - floor

and the new trade's premium plus fees both ways must fit in `room`. Bets
shrink as equity nears the floor and stop when one contract no longer fits.

* $1,500 account, high $1,500: floor = max($950, $1,125) = **$1,125**, room **$375**.
* Account grows to a $4,000 high: floor = max($950, $3,000) = **$3,000**. It
  never goes back down, even if the account later falls.
* **When the account is about 25% below its high the bot stops opening
  trades**: no contract fits the room left. That is the drawdown limit
  working. Review what happened before you reset the high with
  `--equity-peak <today's value>` (which lowers the floor). For `growth`,
  also set `account_start` to that day so its own paper account restarts
  too.
* The high is only raised from Schwab's real balances while flat, and is
  saved in `logs/equity_peak.json` (`--equity-peak` sets it by hand).
* **Bet size (bet ramp):** each trade spends at most 15% of the account at
  $1,500 or less, rising the same step per doubling to 25% from $10,000
  ($3,000 -> 18.7%, $6,000 -> 22.3%). Smaller if the floor room, settled
  cash or the loss-streak brake say so.
* Entry orders are never stacked: before each entry the bot reads today's
  orders at Schwab; an older BUY order still working (unconfirmed cancel,
  lost connection, a crashed earlier run) is cancelled and that signal is
  skipped. If Schwab's order list cannot be read, no entry is made.

### Kill switch

* Create a file named `STOP` in this folder (`touch STOP`), or press Ctrl-C
  once: the bot sells any open position (limit at the bid, then market) and
  exits. Delete `STOP` before the next start.
* A second Ctrl-C aborts **without** selling: check the account in thinkorswim.
* Everything is sold by 15:45 ET (15 minutes before an early close) anyway.

### After the close

* `logs/trades.csv`: one row per decision (SIGNAL, ORDER, FILL, SKIP, EXIT
  with pnl, ERROR, DAY_END, STOPPED). The last row should say `flat`.
* `logs/bot.log`: the same plus every bar. Search for `ERROR`, `KILL`,
  `RECONCILE`, `history gap`, `NOT FLAT`.
* Compare with thinkorswim: no open options, no working orders.

### What the bot will never do

* Send an order without `--live` and the typed `TRADE LIVE` (dry run is the
  default).
* Sell or write options, trade anything but QQQ 0DTE calls/puts, hold past
  15:45 ET, hold more than one position, or stack a second entry order.
* Size a trade that could take equity below the floor if every open option
  went to zero.
* Print or log your Schwab key, secret or token.

## Backtesting

```bash
python scripts/run_backtest.py --strategy owner_style --interval 1h --account cash
python scripts/research_owner_style.py        # full walk-forward report
python scripts/eval_cheap.py --strategy bot.strategies.cheap_momentum:CheapMomentum   # round 5 scorecard
python scripts/eval_famous.py --strategy bot.strategies.famous_academic:OpeningRangeBreakout   # round 6: $1,450 -> $10M?
python scripts/eval_famous.py --owner-floor 0.85 --strategy bot.strategies.t1_walkforward:T1WalkForward   # round 7: 15% max drawdown
python scripts/eval_lotto.py              # round 8: 30 x $0.05 lottos on trend signals
python scripts/eval_spreads.py --iv 0.65 --friction legs --put-skew 0.4 --call-skew 0.1   # round 9: credit spreads / iron condors (research only)
python scripts/eval_qqq15.py              # round 10: 15-min premarket high/low pokes (qqq_15min_0dte)
pytest -q
```

Data: hourly QQQ bars from 2024-01 to 2026-12 (Yahoo only serves about 2
years of hourly history), 5-minute bars for the last 60 days, and daily VXN
for implied volatility. Refresh with `bot.data.fetch_yfinance`.

### How the backtest works, and its limits

* **No real option prices.** Free historical 0DTE option quotes aren't
  available, so option prices come from Black-Scholes with implied volatility
  = the prior day's VXN × `iv_multiplier`. Your real fill on 2026-12-01 (663
  call at $2.00) suggests real 0DTE IV runs about 0.65–0.7× VXN, so results
  are shown at both 1.0 and 0.7.
* **Coarse bars.** Two years of history are only available as 1-hour bars (7
  per day). A stop and a target hit in the same hour are scored as the stop.
  5-minute bars cover only 60 days.
* **Walk-forward, no peeking.** Parameters are picked on 2024-01 → 2025-06
  (train) and judged once on 2025-07 → 2026-12 (test). Signals use only data
  available at the bar's close and fill at the next bar's open.

## Honest expectations

See `RESULTS.md` for the out-of-sample numbers of every strategy, including
the ones that lose money. A backtest that was tuned until it hit a target
return almost never repeats live; the bot ships with the configuration that
held up out of sample, not the one with the prettiest in-sample number.
0DTE options can go to zero within minutes; only trade money you can lose.
