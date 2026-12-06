# QQQ 0DTE bot and backtester

Eight 0DTE strategies, a backtester that tests them on QQQ history, and a
Schwab bot that trades them with the same rules. It starts in practice mode,
with real quotes and pretend orders.

**Read [RESULTS.md](RESULTS.md) first.** No strategy here made money in
every test.

## Rules (rules.py: the backtester and the bot share this file)

| Rule | Default |
|---|---|
| What it trades | QQQ calls and puts expiring today. Buys only, never sells to open |
| Margin | Never. It spends only the account's cash balance, never margin buying power. Money from a sale is reusable right away (margin account) |
| Bet | 15% of the account per trade, never over 50% |
| Floor | Never risks the account below $950 |
| Day trades | At most 3 in any 5 business days while the account is under $25,000 (FINRA pattern day trader rule; ask Schwab if it still applies) |
| Trades a day | 1 |
| Exits | Stop -50%, target +100%, trailing stop after +50%, the strategy's own exit, flat by 15:45. `--no-stop` keeps only the last two |
| Strike | First strike out of the money, moving further out until one contract fits the bet |

## Strategies (strategies.py)

| Name | Idea |
|---|---|
| `orb` | Opening range breakout (first 30 minutes) |
| `vwap_trend` | VWAP reclaim or rejection, with the day's trend |
| `pdh_pdl` | Break of yesterday's high or low |
| `power_hour` | Trend into the close, from 14:30 |
| `gap_go` | A gap of 0.3% or more that keeps going in the first 15 minutes |
| `ema_cross` | EMA 9/21 cross on the VWAP side |
| `trend_day` | By 11:30, half a normal day's move from the open |
| `vwap_fade` | Price stretched far from VWAP: bet on the snap back |
| `coin_flip` | Baseline only: random call or put, to compare against |

## Backtest

```bash
python data.py
```
```bash
python run_backtest.py
```
```bash
python run_backtest.py trend_day --no-stop --list
```

The first command downloads QQQ bars and VXN. The second prints the
scorecard. The third gives one strategy's full report: every trade, the
stats, and the $1,400 to $1,000,000 check. Useful flags: `--bars 1h`,
`--start 2025-07-01`, `--iv 0.7`, `--costs high`, `--bet 25`, `--no-pdt`.

How a trade is simulated is described at the top of `engine.py`. Option
prices come from a model, since real 0DTE history isn't free. RESULTS.md
explains how well the model matches real quotes.

## Strategy search bot

```bash
python search.py
```

It makes random strategies nonstop, more than 100 a second, from building
blocks in `generator.py`: a time window, 1-3 conditions (VWAP, EMAs, RSI,
opening range, yesterday's high/low, gaps, stretch from VWAP...), calls,
puts or both, a strike, and exits. Each one is backtested and trashed at the
first step it fails:

1. **Training** (hourly, 2024-01 to 2025-03): the average trade must make
   money, over at least 40 trades.
2. **Confirm** (hourly, 2025-04 to 2026-09): data the search never picks
   on. The bar it must clear rises with every strategy tried, so that after
   thousands of tries luck alone can't pass. It must also still make money
   with options 20% dearer and with high costs.
3. **Final** (5-minute bars, the last 60 days): must still make money.
4. **Account**: $1,400 under your rules must end higher.
5. **$1M**: at the pace the day-trade limit allows, at least half of 2,000
   simulated years must reach $1,000,000. The average trade must also stay
   above zero at the low end of its range.

Only a strategy that passes all five is kept, in `found/keepers/`. To test
or trade one:

```bash
python run_backtest.py --spec found/keepers/<id>.json --list
```
```bash
python live.py --spec found/keepers/<id>.json
```

Use `python search.py --status` for the counts so far, and `--minutes 30`
to stop after a while. The counts are saved between runs, because step 2's
bar depends on every strategy ever tried.

### The most profitable so far

```bash
python search.py --best
```

Even when nothing is kept, every strategy that passes step 1 is put through
all the other tests. The 20 with the best average trade on the step 2 data
are kept on a leaderboard, each saved in `found/best/` so it works with
`--spec` like a keeper. `--best 20` lists all 20.

Being at the top of the leaderboard doesn't prove a strategy works. It was
picked as the best of thousands on the step 2 data, so luck helped it get
there. The "last 60 days" column is the only test it wasn't picked on.

## Schwab bot

1. When Schwab approves your developer app, put its key and secret in a
   file named `.env` in this folder:
   ```
   SCHWAB_APP_KEY=your key
   SCHWAB_APP_SECRET=your secret
   SCHWAB_CALLBACK_URL=https://127.0.0.1:8182
   ```
   The callback URL must match the one in your app's settings exactly.
2. Install the Schwab library and sign in. A browser opens; sign in again
   every 7 days:
   ```bash
   pip install -r requirements.txt
   ```
   ```bash
   python live.py --login
   ```
3. Run practice mode on a trading day, before 9:30 ET:
   ```bash
   python live.py trend_day
   ```
   It uses real quotes and sends no orders. It buys at the ask and sells at
   the bid from a $1,400 practice balance, and logs every trade to
   `logs/practice/trades.csv`.
4. Check the practice trades. These use real prices, unlike the backtest:
   ```bash
   python ../trade_backtester/backtest.py logs/practice/trades.csv --start 1400
   ```
5. Only if weeks of practice trades make money, run with real orders. It
   asks you to type `LIVE`:
   ```bash
   python live.py trend_day --live
   ```

To stop at any time, create a file named `STOP` in this folder. The bot
sells what it holds and quits. Ctrl+C also sells before quitting. If the bot
restarts mid-trade, it picks the position back up from `logs/`. The practice
balance carries over from day to day; `--reset-practice` starts it over.

The bot skips the 13:00 early-close days (July 3, the day after
Thanksgiving, Christmas Eve).

## Tests

```bash
python -m unittest discover -s tests -v
```

The tests use made-up price data and a fake Schwab, so they run offline.
They cover pricing, rules, sessions, the engine's fills and exits, the
day-trade limit, the floor, cash-only sizing, a check that no strategy
peeks at future bars, and that the live bot picks the same contract as the
backtest.
