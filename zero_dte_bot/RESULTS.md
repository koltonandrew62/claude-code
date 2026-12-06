# Results (2026-12-05)

Made by `python run_backtest.py` on data downloaded 2026-12-05. Every
strategy's settings were fixed before the first run and never tuned. Rerun
the command to reproduce these numbers or to update them with newer data.

## Short version

* **No strategy made money in every test.** All eight lose money on the
  average trade on the hourly data (2024-2026), whichever exit style is used.
* Most do somewhat better than the coin-flip baseline, so they pick
  direction a little better than chance. That isn't enough: a 0DTE option's
  price already assumes a move, and time decay plus the bid/ask spread take
  the rest.
* The few positive numbers come from the 60 days of 5-minute data (for
  example trend_day without stops, +29.8% a trade on 14 trades). The same
  strategy loses on 3 years of hourly data, so those are most likely luck.
* With $1,400, a 15% bet ($210) and a $950 floor, every strategy ends near
  $950 to $970 after about 10 to 20 trades, and then stops trading because
  there's no room left above the floor.
* **$1,400 to $1,000,000 in a year** needs +2.64% on the whole account on
  every trade at one trade a day, with no losing stretch. With the
  3-day-trades-per-5-days limit it's +4.4% a trade. Nothing here comes close.

## Caveats

* Option prices are modeled (Black-Scholes using the prior day's VXN), not
  real quotes. On 2026-12-05, Friday's at-the-money QQQ call expiring Monday
  cost $5.17; the model gives $4.99 for one full day, so the base case is
  close. The scorecard also tests options 30% cheaper (IV x0.7) and 20%
  dearer (IV x1.2). Strategies still lose at x0.7.
* Hourly bars are coarse for 0DTE. The 5-minute data is the more faithful
  test but covers only 60 days. Run `python data.py` every few weeks to grow
  it.
* The real test is practice mode with live Schwab quotes (`live.py`, once
  your API access is approved). Then check its `logs/practice/trades.csv`
  with the trade backtester.

## Scorecard

```
Data: 5-minute bars 2026-09-11 to 2026-12-04 (59 days); hourly bars 2024-01-09 to 2026-12-04 (721 days).
Option prices are modeled (Black-Scholes on VXN), not real quotes.

1. EDGE: average return per trade on the premium paid, after costs, and number of trades
   (every signal taken; an edge must be positive in every column)

   strategy   exits      5m 60 days  1h 2024-25  1h 2025-26     IV x0.7     IV x1.2  high costs   edge?
   orb        stops      -15.4%  56  -29.3% 278  -37.0% 260  -29.5% 260  -40.2% 260  -39.6% 260   no
   orb        no stop    -13.4%  56  -33.6% 278  -48.2% 260  -37.1% 260  -51.8% 260  -50.4% 260   no
   vwap_trend stops       -5.9%  52  -30.0% 173  -31.5% 150  -21.8% 150  -33.2% 150  -34.2% 150   no
   vwap_trend no stop     -1.9%  52  -27.2% 173  -35.2% 150  -24.3% 150  -38.7% 150  -37.8% 150   no
   pdh_pdl    stops       -1.6%  10  -23.1% 126  -28.6% 134  -19.8% 134  -35.1% 134  -31.3% 134   no
   pdh_pdl    no stop    -19.9%  10  -32.1% 126  -47.0% 134  -39.0% 134  -49.3% 134  -49.1% 134   no
   power_hour stops      -25.2%  33  -37.1% 233  -34.9% 202  -28.6% 202  -37.4% 202  -37.9% 202   no
   power_hour no stop    -27.7%  33  -35.7% 233  -41.0% 202  -35.5% 202  -42.5% 202  -43.8% 202   no
   gap_go     stops       -9.6%  24  -18.2% 109  -19.5% 108  -13.0% 108  -28.1% 108  -22.4% 108   no
   gap_go     no stop     +7.2%  24  -30.2% 109  -28.2% 108   -9.5% 108  -34.6% 108  -30.8% 108   no
   ema_cross  stops      -27.6%  39  -21.8%  51  -38.5%  54  -34.8%  54  -42.7%  54  -40.9%  54   no
   ema_cross  no stop    -22.4%  39  -30.0%  51  -52.1%  54  -44.4%  54  -54.3%  54  -54.2%  54   no
   trend_day  stops       +1.4%  14  -19.2% 102  -21.5%  83  -13.4%  83  -25.6%  83  -24.4%  83   no
   trend_day  no stop    +29.8%  14  -25.9% 102  -23.3%  83   -2.7%  83  -30.4%  83  -26.2%  83   no
   vwap_fade  stops      -34.2%  20  -18.3%  67  -37.1%  34  -35.4%  34  -38.5%  34  -39.7%  34   no
   vwap_fade  no stop    -50.1%  20  -29.5%  67  -50.7%  34  -43.3%  34  -52.4%  34  -52.9%  34   no
   coin_flip  stops      -24.2%  59  -25.6% 366  -28.7% 355  -16.5% 355  -36.1% 355  -31.4% 355   no
   coin_flip  no stop    -44.1%  59  -45.2% 366  -50.8% 355  -34.5% 355  -56.3% 355  -52.7% 355   no

2. YOUR ACCOUNT: $1,400 start, 15% bets, $950 floor, 3 day trades per 5 days, cash only

   strategy   exits    data           trades   won        end  worst drop   skipped: day-trade limit / too pricey / floor
   orb        stops    5m 60 days          8   25%     $1,027        -27%            4 / 0 / 44
   orb        stops    1h 2024-26         19   26%       $967        -31%            4 / 0 / 515
   orb        no stop  5m 60 days          3    0%     $1,004        -28%            2 / 0 / 51
   orb        no stop  1h 2024-26          8   12%       $964        -31%            1 / 0 / 529
   vwap_trend stops    5m 60 days         11    9%       $996        -29%            8 / 0 / 105
   vwap_trend stops    1h 2024-26         10   10%       $962        -31%            3 / 0 / 391
   vwap_trend no stop  5m 60 days         11    0%       $961        -31%            8 / 0 / 108
   vwap_trend no stop  1h 2024-26          8   12%       $951        -32%            3 / 0 / 394
   pdh_pdl    stops    5m 60 days          6   33%     $1,360        -17%            0 / 4 / 0
   pdh_pdl    stops    1h 2024-26          9   11%       $961        -31%            0 / 0 / 253
   pdh_pdl    no stop  5m 60 days          5   20%     $1,074        -23%            0 / 0 / 5
   pdh_pdl    no stop  1h 2024-26          7   14%       $972        -31%            0 / 0 / 255
   power_hour stops    5m 60 days          9   11%       $967        -31%            0 / 0 / 24
   power_hour stops    1h 2024-26          7    0%       $963        -31%            0 / 0 / 428
   power_hour no stop  5m 60 days          7   14%       $960        -31%            0 / 0 / 26
   power_hour no stop  1h 2024-26          6    0%       $966        -31%            0 / 0 / 429
   gap_go     stops    5m 60 days         10   30%     $1,373        -16%            1 / 13 / 0
   gap_go     stops    1h 2024-26         12   17%       $964        -31%            0 / 0 / 205
   gap_go     no stop  5m 60 days          7   14%     $1,184        -33%            0 / 17 / 0
   gap_go     no stop  1h 2024-26         11   18%       $959        -34%            0 / 0 / 206
   ema_cross  stops    5m 60 days          8    0%       $968        -31%            2 / 0 / 62
   ema_cross  stops    1h 2024-26         22   32%       $963        -31%            0 / 0 / 88
   ema_cross  no stop  5m 60 days          6    0%       $961        -31%            2 / 0 / 65
   ema_cross  no stop  1h 2024-26         15   33%       $968        -32%            0 / 0 / 95
   trend_day  stops    5m 60 days         10   40%     $1,346        -20%            0 / 4 / 0
   trend_day  stops    1h 2024-26         19   32%       $971        -32%            0 / 0 / 166
   trend_day  no stop  5m 60 days         12   33%     $1,414        -32%            0 / 2 / 0
   trend_day  no stop  1h 2024-26         12   33%       $970        -31%            0 / 0 / 173
   vwap_fade  stops    5m 60 days         10   20%       $973        -30%            1 / 0 / 161
   vwap_fade  stops    1h 2024-26         13   15%       $958        -36%            0 / 0 / 142
   vwap_fade  no stop  5m 60 days          4    0%       $951        -32%            0 / 0 / 211
   vwap_fade  no stop  1h 2024-26          8   12%       $962        -35%            0 / 0 / 148
   coin_flip  stops    5m 60 days          6   17%     $1,067        -26%            4 / 0 / 49
   coin_flip  stops    1h 2024-26         15   27%       $962        -31%            9 / 0 / 697
   coin_flip  no stop  5m 60 days          3    0%       $986        -30%            2 / 0 / 54
   coin_flip  no stop  1h 2024-26         19   26%       $961        -43%           12 / 0 / 690

No strategy made money in every edge test, so none has a proven edge.
```

## Strategy search (search.py), 2026-12-06

A 25-minute run tried 203,246 random strategies at 135 a second:

| Step | Trashed |
|---|---|
| 1. Lost money in training (2024-01 to 2025-03) | 202,793 |
| 2. Failed confirmation on unseen data (2025-04 to 2026-09) | 453 |
| 3-5. Final 60 days, $1,400 account, $1M in a year | 0 (none got this far) |
| **Kept** | **0** |

None of the 453 strategies that made money in training made money on the
unseen data. After that many tries, a strategy needs t >= 3.69 there to
count as more than luck; the best had t -0.4.

### Most profitable (search.py --best)

`r1-129652`: buy an at-the-money put between 10:00 and 11:00 when an hourly
bar closes down at least half its average range. Exit when EMA 9 crosses
back above EMA 21, at -40%, or at +400%.

| Test | Result |
|---|---|
| Training, 2024-01 to 2025-03 (tiny bets) | +3.7% a trade, 96 trades |
| Unseen, 2025-04 to 2026-09 (tiny bets) | -3.1% a trade, 102 trades, 29% win |
| Last 60 days, 5-minute bars (tiny bets) | +10.8% a trade, 53 trades |
| $1,400 account from 2025-04 | Lost its first 7 trades, $990, then the floor stopped it |
| $1,400 account, last 60 days | 8 trades (day-trade limit), $1,065, then the floor stopped it |
| $1,000,000 in a year | 0% of simulated years |

It wins about 3 trades in 10 and lives off rare big winners. The $1,400
account gets about 3 trades a week under the day-trade limit and stops at
the $950 floor after a few losses, so it usually runs out before a big
winner comes. The +10.8% in the last 60 days comes after it lost money on
the unseen data. 14 of the 20 on the leaderboard made money in those 60
days (from -9.6% to +36.8% a trade), though all 20 lost on the unseen data:
those weeks suited these trades, which isn't proof of an edge.
