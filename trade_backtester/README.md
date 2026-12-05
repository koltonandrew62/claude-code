# Trade backtester

Type or paste your trades and get the results in under a second: P&L, win
rate, averages, streaks, daily totals, your account curve from $2,000, and
a check of whether those trades could turn $2,000 into $1,000,000 in a year.

It's one Python file. You don't need to install anything, and it never
connects to your broker. If numpy is installed, the projection runs more
simulations in the same time.

## Run it

Type or paste trades, then press Enter on an empty line:

```bash
python backtest.py
```

From a file (plain text or CSV):

```bash
python backtest.py examples/sample_trades.txt
```

A few trades right on the command line:

```bash
python backtest.py -t "QQQ 663C 2 2.00 3.10" -t "QQQ 655P 1 1.40 0.60" -t "-30%"
```

Keep a trades file open in an editor. Every time you save it, the results
refresh:

```bash
python backtest.py my_trades.txt --watch
```

## Writing trades

One trade per line: `[date] [time] [symbol] [contract] [qty] entry exit`

```
2026-12-01 10:35 QQQ 663C 2 2.00 3.10
12/02 QQQ 655P x3 1.40 0.60
QQQ 663 call 2.00 3.10            qty is 1 when left out
QQQ 664C 2 1.10 0                 expired worthless
QQQ 663C -1 1.80 0.90             negative qty = short
AAPL 50 shares 231.50 233.10      stock: add "shares"
QQQ 663C 2 2.00 3.10 fee=0        your real fees for this trade
+45%                              only the return of a trade
$-80                              only the dollar P&L of a trade
# lines starting with # are notes
```

- The strike needs a C or P (`663C`, or write `663 call`). Otherwise
  `QQQ 663 2 2.00 3.10` has too many numbers, and the line is skipped with
  the reason shown.
- Options are 100 shares a contract. Fees default to $0.65 a contract each
  way, with no closing fee when the exit is 0.
- A line that can't be read is skipped and listed at the top with the
  reason. The other trades still run.

**CSV with a header row** also works, in any column order. Column names it
understands include `date`, `time`, `symbol`, `strike`/`contract`,
`type` (C/P/call/put), `qty`, `entry`/`buy price`, `exit`/`sell price`,
`fees`, `return %` and `p/l`. Title lines above the header are skipped.
Trades with full dates are put oldest first, so newest-first exports work.

## Reading the results

- **Profit factor**: dollars won divided by dollars lost. Above 1 makes
  money.
- **If you started with $2,000…**: your exact trades, at your exact sizes,
  from $2,000. Warns if a trade cost more than the account had, or if the
  account hit the $950 floor.
- **Can these trades turn $2,000 into $1,000,000?**
  - *Needed* is the account growth every single trade would need,
    compounded, at your pace of trades a day.
  - Each table row simulates up to 2,000 years, putting that % of the account
    into each trade. Each trade is a random pick from your own trades'
    returns.
  - *Kelly* is the bet size that grows the account fastest for these
    trades. Bigger bets than Kelly grow it more slowly and hit the floor
    more often.
  - The *Verdict* reads **NOT PROVEN** when your trades can't rule out
    luck: the 95% range of the true average reaches zero or below. With
    under ~100 trades, that is usual.

## Settings

Edit the numbers at the top of `backtest.py`, or use flags:

| Flag | Default | What it does |
|---|---|---|
| `--start` | 2000 | starting account |
| `--target` | 1000000 | goal |
| `--floor` | 950 | stop trading at this account value (0 = off) |
| `--bets` | 5,10,15,25 | % of the account per trade to project |
| `--per-day` | from your dates | trades a day to project |
| `--days` | 252 | trading days to project (one year) |
| `--fee` | 0.65 | options fee per contract, each way |
| `--all` | | list every trade even when there are more than 40 |
| `--out file.csv` | | save the per-trade results |
| `--no-projection` | | stats only |

## Limits

The projection assumes your future trades will look like the ones you
entered. It doesn't model slippage you didn't record, rounding to whole
contracts, unsettled cash in a cash account (options settle the next
business day) or taxes. A strong result on a few dozen trades is usually
luck. The NOT PROVEN verdict exists to catch that.

## Tests

```bash
python -m unittest discover -s tests -v
```
