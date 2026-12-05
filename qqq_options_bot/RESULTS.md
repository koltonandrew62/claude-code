# Research results

Every strategy here was tuned on one period and then tested once on months
it never saw. Losing results are listed on purpose: they are what the data
said. Numbers come from the files in `results/` and the research scripts in
`scripts/`; rerun a script to reproduce its numbers.

Setup for all rows: QQQ 0DTE long calls/puts, $1,500 cash account (settled
cash only), hourly bars, option prices modeled with Black-Scholes from the
prior day's VXN. "IV 0.7" uses 0.7 × VXN, which matches the owner's real fill
on 2026-12-01 (663 call at $2.00 with QQQ near 660).

## Round 1: strategy families (owner's original rules: tiers, 20% cap)

Tuning: 2024-01-04 → 2025-06-30. Test: 2025-07-01 → 2026-12-01.

| Strategy | Tuning, avg yearly | Test, avg yearly (IV 1.0 / 0.7) | Test win rate | Test trades | Test end equity (IV 1.0 / 0.7) |
|---|---|---|---|---|---|
| goldmine_trend (trend-day hunter) | +51% | −44% / −34% | 5% | 21 | $472 / $656 |
| sr_probability (S/R + barrier odds + EV gate) | +49% | −24% / −42% | 0% | 6 | $777 / $240 |
| vwap_reversion (z-score fades on range days) | −12% | −32% / −19% | 20% | 30 | $641 / $977 |
| owner_style (owner's three setups, $50 ratchet) | −26% | −26% / −26% | 0% | 16 | $723 / $731 |
| owner_style_plus (owner's setups + quant gates) | −29% | −28% / −30% | 14% | 14 | $727 / $704 |
| intraday_momentum (first-hour / power-hour) | −30% | −57% / −54% | 0% | 19 | $245 / $255 |
| orb_breakout (opening-range breakout) | −50% | −58% / −63% | 0% | 10 | $240 / $204 |

Independent verifiers re-ran the owner-style results and found no
look-ahead and no tuning on the test period. The other strategies were
not sent to a verifier because their test results were negative.

### What went wrong

* **Direction was a coin flip.** On hourly bars, the next move after a
  breakout, bounce or power-hour signal went the right way about 50% of the
  time.
* **0DTE costs eat a coin flip.** Buying a 0DTE option at a fixed time every
  day lost about $70 per contract at IV 1.0 and $27 at IV 0.7 (spread, fees,
  time decay).
* **Overfitting.** Strategies that made about +50% a year in the tuning
  period lost on the test months.
* **The 20% cap hurts a $1,500 account.** 20% is $300, so near-the-money
  contracts (often $3+) were out of reach and the bot bought farther
  out-of-the-money ones, which lost the most. Below about $754 of equity no
  $1.50 contract fits at all and the bot stops trading for good.

## Round 2: quant + technical analysis, relaxed rules

The owner relaxed the personal rules and asked for a quant + TA bot whose
quant side maximizes the probability of winning. The loop
(`scripts/gauntlet.py`) scores each version on 20 monthly backtests
(DEV: 2024-01 → 2025-08, each month starting fresh at $1,500) and stops when
all 20 are profitable. The 15 months after that (HOLDOUT: 2025-09 → 2026-11)
were run once by an independent judge at the end.

| Version | DEV months green | DEV longest streak | DEV trade win rate | DEV sum of monthly returns |
|---|---|---|---|---|
| q1_quant (round 1, quant lens) | 14 / 20 | 6 | 55% | +526% |
| q1_ta (round 1, TA lens) | 16 / 20 | 6 | 50% | +228% |
| q2_quant (round 2, quant lens) | 19 / 20 | 12 | 83% | +18% |
| **q2_ta (round 2, TA lens)** | **20 / 20** | **20** | **95%** | **+126%** |

### The winner: `bot/strategies/q2_ta.py` (class `Q2TA`)

* **TA side.**
  * *Impulse*: a 12:30 or 13:30 hourly bar that moves at least 1 implied
    standard deviation; trade in that direction.
  * *Trend*: by 10:30 or 11:30, QQQ has moved at least 1 implied s.d. from
    the open and sits on the same side of VWAP, EMA 9/21 and yesterday's
    close.
* **Quant side.**
  * Every past candidate is replayed as a real trade under 6 exit plans:
    hold to the close, hold with a stop, and $25/$50/$100/$200 QQQ targets.
  * The results give a win probability and an expected value for each
    setup and plan, shrunk toward a Brownian-motion prior and trained only
    on months before the one being traded.
  * The bot takes the plan with the best mix of win probability and
    expected value, and needs 60%+ for the month's first trade.
* **Trade.** One contract, 3 strikes in the money, one position at a time.
* **Month rules.**
  * Once the month is green, the bot stops trading until next month.
  * After a losing first trade it keeps trading to win the month back,
    up to a 60% monthly loss cap.

### Judge's verdict: not trustworthy yet

The code is honest. The judge cut the data at 49 points and at every DEV
month start, and the signals and probabilities never changed, so nothing
looks ahead. There are no date-specific rules and no sign of holdout use.
But the result did not hold up on the 15 unseen months:

| | DEV (tuned on) IV 1.0 / 0.7 | HOLDOUT (unseen) IV 1.0 / 0.7 |
|---|---|---|
| Months green | 20 / 20 · 20 / 20 | 11 / 15 · 12 / 15 |
| Longest streak | 20 · 20 | 7 · 7 |
| Average month | +6.3% · +7.8% | −0.3% · +3.7% |
| Worst month | +0.4% · +2.0% | −33.2% · −40.9% |
| Trade win rate | 95% · 95% | 60% · 64% |
| Trades | 21 · 21 | 20 · 22 |

Full period with compounding (2024-01-04 → 2026-12-01, $1,500 start, the
strategy's own sizing):

| | End equity | Yearly growth (CAGR) | Max drawdown |
|---|---|---|---|
| IV 1.0 | $4,133 | 42% | −69% |
| IV 0.7 | $19,762 | 143% | −51% |

What the judge found:

* **What works.** The month's first trade, a high-probability target
  trade, won 11 of 14 on holdout. Its predicted win rate (77%) matched
  the real one (79%).
* **What fails.** After a losing first trade, the win-it-back trades are
  ~45% bets held to the close. They won 1 of 6 on holdout and caused
  every big losing month (2026-05, 2026-10). On DEV the same trades went
  6 for 6, which is about a 1% fluke, and the settings were tuned on that
  luck.
* **The 95% win rate is mostly the month lock.** The bot trades about
  once a month and stops after a win. About 15 settings were tuned on
  only 21 DEV trades.
* **Some trades had negative expected value.** The first trade of the
  month was allowed even when the model said its EV was slightly below
  zero.
* **Not ready for live use:**
  * On a partial live day it would think every day is a 13:00 half day,
    which changes its signals.
  * It assumes a fresh $1,500 book each month instead of reading the
    account's real P&L.
  * It only works on hourly bars; on 5-minute bars it lost 30–40%.

Gauntlet numbers: `results/q2_ta_gauntlet_dev.json`,
`results/q2_ta_gauntlet_holdout.json`.

Because of this verdict, `Q2TA` is **not** in the live bot's strategy
registry. The holdout breakdown above was seen, so tuning on it again would
make it in-sample; a fair next test needs months after 2026-11.

## Round 3 (2026-12-02): review and strengthening by three parallel teams

The owner's hard rule since this round: equity may never fall below
**max($950, 50% of the account's highest value)**. Every order is sized so
that even if it went to zero, equity would still be at or above that floor.

**Strategy (`growth`, `bot/strategies/growth_fixed.py`).** The module
docstring is now a numbered 13-rule RULEBOOK (setups, entry timing, edge
gate, sizing, strike, exits, what it never does, each with its reason and
parameter). Bugs fixed: strike math assumed $1 strikes; fees, flatten time,
entry window and premium band were hard-coded; non-hourly bars gave wrong
signals. New rule 10: a paper account picks the deepest strike one contract
of the bet can buy whose loss still fits above the floor, and emits no
signal otherwise. Before this, a $1,500 account stopped trading from
mid-2025 (contracts cost $500-$1,345 against $550 of room).

**Risk (`bot/risk.py`, `bot/config.py`).** Settings are validated with
plain-English errors. A duplicate close can no longer make money-at-risk
negative (that inflated the floor room). Loss-streak brake: after 3 losses
in a row bets are halved until a win, and after 5 there are no new entries
that day. Daily loss stop in dollars = min(daily % x day-start equity, 50%
of the room above the floor). `RiskManager.explain()` lists every rule and
its current value; the live START screen prints it.

**Live bot (`bot/live.py`).** Fixed: it could stack two full-size bets when
an entry order was still working at Schwab (unconfirmed cancel, an API error
after the order was accepted, or a restart), which could take $1,500 to
$401. It now reads Schwab's open orders before every entry, cancels and
skips, and fails closed if orders can't be read. The exit-fee reserve is
released on close. Stock or funds in the account count as at risk, not as a
cushion. The START room matches the risk manager exactly. The strategy now
gets the cached history (2024 on) merged with Schwab's bars, as in the
backtest, and new entries stop if there is a gap. It is not flat at the
close while a buy order could still fill. The README has a DAILY RUNBOOK.

**Independent review of the merged code** (two reviewers, each finding
checked by a separate skeptic) confirmed four more bugs, all fixed:
the loss-streak brake did not cut small bets (now it halves whichever
limit binds, but never below one contract, so a small account cannot
freeze); the live bot forgot the losing streak on restart (now kept in
`logs/loss_streak.json`); settings validation crashed the fixed-ticket
research scripts; and the strategy's paper account started at the data
start, so a backtest or gauntlet month starting later got strikes a $1,500
account could not buy (now `account_start` is set to where the engine
starts).

Results, `growth`, whole history 2024-01-04 to 2026-12-01, $1,500 start,
cash account, all rules on (`scripts/target_gauntlet.py --scenarios 1,10,20`):

| Scenario (IV x VXN, slippage) | Before round 3 | After | Max drawdown | Trades | Since 2025-08-29 |
|---|---|---|---|---|---|
| #1 (0.70, $0.01) | $3,237 | $6,403 | -40% | 66 | x0.86 |
| #10 (0.84, $0.02) | $4,370 | $5,606 | -33% | 66 | x0.85 |
| #20 (1.00, $0.03) | $4,787 | $4,962 | -36% | 62 | x0.81 |

Honest reading: all the gain came before 2025-08-29 (the period earlier
rounds were tuned on). Since then the strategy has lost 14-19%. It rests on
few trades (about 65 in three years). In the monthly gauntlet (a fresh
$1,500 each month, holdout split) it made 4 trades in 15 months, all
losers. Run it in dry run first and size expectations to that.

## Round 4 (2026-12-02): owner's 25% maximum drawdown and 15% -> 25% bets

The owner asked for $100,000 after 15 months, a 15-25% maximum drawdown and
bets that grow from 15% to 25% of the account. Tests first showed no honest
setting reaches $100,000 (67x in 15 months needs about +10% compounded on
every trade with no bad stretch over 25%). The best seen in 15 months was
about $10,000, with a 50% floor and full-Kelly bets (drawdown 41-48%). The
owner chose a 25% maximum drawdown and the bet ramp. Both are now defaults
in `bot/config.py` and cannot be overridden by strategies:

* Floor = max($950, 75% of the account's high). At $1,500 the floor is
  $1,125 and every open trade together may lose at most $375.
* Bet ramp ("fraction" sizing): at most 15% of equity at $1,500 or less,
  rising by the same step per doubling to 25% from $10,000.
* `growth` bets exactly the ramp on every trade its edge gate passes.

Results, `growth`, 2024-01-04 to 2026-12-01, $1,500 start
(`results/target_r4_growth_25dd.json`):

| Scenario | End | High | Max drawdown | Trades |
|---|---|---|---|---|
| #1 (IV 0.70, $0.01) | $3,322 | $4,004 | -17% | 22 |
| #10 (IV 0.84, $0.02) | $3,252 | $3,775 | -14% | 22 |
| #20 (IV 1.00, $0.03) | $2,654 | $3,245 | -18% | 20 |

What this means:

* The drawdown limit holds; the worst was -18%.
* Every trade happened before May 2025. After the April 2025 crash the
  account sat about 20% below its high. The room left above the floor was
  smaller than any contract the strategy has an edge on, so it stopped
  trading. That is the drawdown limit working as designed. Allowing cheaper,
  out-of-the-money strikes when room is short was tested; it only lost the
  rest of the room.
* A fresh $1,500 account started 2025-01-02 made 3 trades ($1,505 at the
  end). Started 2025-07-01 or 2026-01-02 it made **no trades**: a 15% bet
  is $225, and the in-the-money 0DTE contracts the strategy buys cost more.

## Round 5 (2026-12-03): cheap contracts, more trades

The owner asked for a strategy built around cheaper contracts that makes
125% more trades than `growth` (22 trades at scenario #10 under the owner's
rules, so at least 50) with more than one trade on some days. Three builders
worked in parallel, each on a different idea, and an independent judge
re-ran and attacked each one. All three keep every owner rule (25% maximum
drawdown floor, 15% -> 25% bet ramp, daily and loss-streak stops, settled
cash, entries 10:30-14:30, flat by 15:45) and buy only contracts one bet can
afford (about $2.20 or less at $1,500). Scorecard: `scripts/eval_cheap.py`.

2024-01-04 to 2026-12-01, $1,500 start (`results/cheap_*.json`):

| Strategy | Trades #10 | 2-trade days | Avg premium | End #1 / #10 / #20 | After 2025-08-29 | Judge |
|---|---|---|---|---|---|---|
| `cheap_momentum` | **56** (target met) | 6 | $1.47 | $40,196 / $15,400 / $2,161 | 0 trades | 1/10 |
| `cheap_levels` | 44 | 3 | $1.16 | $13,315 / $3,909 / $2,056 | 3 trades, all losers (x0.88) | 2/10 |
| `cheap_expected_move` | 16 | 3 | $1.93 | $7,712 / $5,234 / $3,940 | 0 trades at #10 | 1.5/10 |

Fresh $1,500 accounts at #10:

| Strategy | from 2025-01-02 | from 2025-07-01 | from 2026-01-02 |
|---|---|---|---|
| `cheap_momentum` | $1,839 (22 trades) | $1,207 (5) | $1,236 (4) |
| `cheap_levels` | $2,167 (27) | $1,213 (5) | $1,361 (2) |
| `cheap_expected_move` | $5,420 (16) | $1,861 (3) | $1,820 (2) |

`cheap_momentum` (hourly impulse continuation/fade, at the money to 3
strikes out, one-hour holds so cash recycles during the day) is the only
one that meets the trade target, and it is registered so it can be run and
watched in dry run. The judges' findings, which apply to all three:

* **No edge after the design period.** Every `cheap_momentum` trade is
  dated 2024-01 to 2025-04-10. The 9 signals its gate passed after
  2025-08-29 all lost (average -54%). Fresh accounts started in the second
  half lost 15-20%.
* **The account freezes at the floor.** After the April 2025 swings each
  account sat less than one contract above its 25% floor ($43-90 of room) and
  stopped trading for the rest of the history. That is the drawdown rule
  doing its job, but it also means the measured drawdown (-19% on daily
  closes) was really -24.6% from the high.
* **A few trades make all the money.** At #10 the top 5 `cheap_momentum`
  trades are 146% of the profit; the other 51 lose $6,432. The largest
  (+$7,835, a 2024-12-18 FOMC-afternoon put) is priced with the prior day's
  VXN and is probably overstated.
* **Fragile.** Changing one setting at a time (14 ways) moved the #10 end
  from $1,146 to $10,845; 12 of 14 ended below $3,000.

Bottom line: cheaper contracts and more trades are possible inside the
owner's rules, but none of the three made money on data it was not designed
on. Do not trade them live; `growth` remains the default.

## Round 6 (2026-12-04): famous 0DTE strategies, $1,450 -> $10,000,000 in 3 years?

The owner asked to test famous or very profitable 0DTE strategies on an
account a little under $1,500 ($1,450 used) against a $10,000,000 target in
3 years: a 6,897x multiple, about +1,800% a year. Four builders
implemented 19 published or widely taught strategies as faithfully as hourly
bars and long calls/puts allow (published parameters, no tuning, every
translation documented in the module docstrings); independent judges re-ran
every number, checked for look-ahead and compared the code with the
sources; a final critic audited the scorecard and added 2 more strategies.
Scorecard: `scripts/eval_famous.py` (2024-01-04 .. 2026-12-01, the only
3-year intraday data). Famous premium-selling 0DTE strategies (iron condors,
iron butterflies, credit spreads) were not tested: the owner buys calls and
puts only.

Scenario #10 (middle option prices). "Avg per trade" is the option's return
with every signal traded and no account limits; "dev / holdout" splits it
at 2025-08-29. "Owner rules" = 25% max drawdown and the 15% -> 25% bet ramp;
"max rules" = $950 floor and up to 50% bets.

| Strategy (source) | Trades | Win | Avg per trade | Dev / holdout | Owner rules end | Max rules end |
|---|---|---|---|---|---|---|
| Control: buy a call every day at 10:30 | 728 | 22.9% | -35.7% | -31.3% / -41.4% | $1,106 | $953 |
| Control: buy a put every day at 10:30 | 728 | 22.0% | -33.6% | -31.0% / -37.1% | $1,157 | $951 |
| Control: coin flip | 728 | 24.7% | -34.1% | -33.6% / -34.9% | $1,259 | $950 |
| Noise-area momentum (Zarattini, Aziz & Barbon 2024, "Beat the Market") | 396 | 24.7% | -11.4% | -6.9% / -17.2% | $1,088 | $956 |
| Market intraday momentum (Gao, Han, Li & Zhou 2018) | 721 | 18.0% | -34.1% | -31.9% / -36.9% | $1,090 | $954 |
| Opening-range breakout, 60 min (Zarattini, Barbon & Aziz 2023) | 728 | 23.9% | -22.8% | -17.1% / -30.3% | $1,119 | $952 |
| TTM Squeeze (John Carter) | 64 | 31.2% | -21.6% | -29.5% / -6.6% | $1,088 | $953 |
| Supertrend (10, 3) | 161 | 25.5% | -22.4% | -6.0% / -40.3% | $1,359 | $953 |
| EMA 9/21 cross + VWAP | 146 | 26.7% | -27.6% | -19.0% / -37.4% | $1,189 | $951 |
| MACD + 200 EMA | 53 | 20.8% | -37.1% | -22.8% / -52.0% | $1,110 | $952 |
| MACD + 200 EMA, swing stop, 1.5R target | 52 | 17.3% | -41.8% | -31.2% / -52.4% | $1,089 | $950 |
| VWAP reclaim / rejection | 738 | 16.3% | -28.3% | -26.3% / -31.2% | $1,117 | $952 |
| RSI(2) (Connors & Alvarez 2008) | 136 | 25.7% | -34.1% | -21.8% / -45.6% | $1,088 | $953 |
| IBS (Pagonidis 2013) | 337 | 23.4% | -33.4% | -24.3% / -47.0% | $1,093 | $953 |
| Double 7's (Connors) | 350 | 24.6% | -33.4% | -20.1% / -45.6% | $1,477 | $953 |
| Bollinger reversion | 206 | 25.2% | -36.7% | -31.7% / -43.1% | $1,090 | $952 |
| Buy the big down day | 80 | 26.2% | -29.4% | -5.3% / -58.8% | $1,213 | $955 |
| Pre-FOMC drift (Lucca & Moench 2015) | 23 | 8.7% | -42.6% | -39.6% / -46.5% | $1,102 | $951 |
| Turn of the month (Lakonishok & Smidt 1988) | 137 | 29.9% | -23.3% | -16.9% / -31.7% | $1,090 | $951 |
| Power-hour lotto (2 strikes OTM) | 721 | 11.8% | -50.3% | -51.1% / -49.4% | $1,101 | $954 |
| Gap and go | 151 | 27.2% | -17.6% | -13.3% / -21.9% | $1,132 | $953 |
| Gap fill | 123 | 40.7% | -9.0% | +5.8% / -22.7% | $1,467 | $951 |
| VWAP trend (Zarattini & Aziz 2023) | 1466 | 18.1% | -23.6% | -22.3% / -25.4% | $1,322 | $953 |
| Pre-holiday (Ariel 1990) | 29 | 20.7% | -27.8% | -40.5% / -6.9% | $1,089 | $952 |

Files: `results/famous_*.json`, `bot/strategies/famous_*.py`.

What this means:

* **Every famous strategy loses money as a long 0DTE option.** All 21 lose
  9% to 50% per trade at #10, and no bet size, even one picked with
  hindsight, grows the account. The best per-trade result, gap fill, is
  +5.8% before 2025-08-29 and -22.7% after.
* **Why:** an at-the-money 0DTE option held 10:30-15:30 needs QQQ to move
  about 0.25% (cheap pricing) to 0.42% (middle) the right way just to break
  even. The published edges are small moves in the stock (often measured
  close to close, or traded with 4x leverage on the ETF itself), worth -0.1%
  to +0.15% here. The option's premium eats them.
* **$10M is out of reach for all of them.** Under the owner's rules each one
  hits its 25% floor within weeks and stops near $1,090-$1,480; with 50% bets
  each ends at the $950 floor.
* The true 5-minute ORB (only 3 months of 5-minute data) loses 9.3% a trade
  over 43 trades (`results/famous_academic_orb_5m.json`): too short to prove
  anything either way.

The in-house strategies on the same scorecard (`results/famous_references.json`):

| Strategy | Avg per trade (dev / holdout) | Owner rules end | Max rules end (worst drop) |
|---|---|---|---|
| t1_growth | +31.2% (+37.5% / +16.6%) | $1,450 (contract too expensive) | $1,534,994 (-69%) |
| cheap_momentum | +53.9% (+57.3% / -54.0%, 2 trades) | $14,287 | $33,717 (-38%) |
| goldmine_trend | +24.4% (+36.4% / +4.3%) | $3,572 | $4,091 (-91%) |
| growth | +32.5% (no holdout trades) | $3,248 | $3,248 (-14%) |

`t1_growth` is the only result anywhere near $10M, and its settings were
picked by looking at the whole history, test period included. Round 7 tests
it without that.

## Round 7 (2026-12-04): t1_growth without overfitting, max drawdown 15%

The owner asked to "fix t1_growth so it isn't overfit and test it", with the
-69% drawdown reduced to -15% "but with those returns". Two independent
rebuilds, each checked by its own judge (numbers reproduce, no look-ahead,
not overfit), both run with the equity floor at 85% of the high
(`--owner-floor 0.85`):

* `t1_walkforward`: T1Growth's trade, with every hand-picked setting
  (thresholds, hours, volume cut, strike depth, bet) chosen day by day from
  earlier data only.
* `t1_apriori`: T1Growth's idea rebuilt with a few settings fixed in advance
  from stated reasons, nothing chosen from the data.

| Version | Raw edge at #10 (dev / holdout) | $1,450, 15% max drawdown | Fresh account from 2025-09-02 |
|---|---|---|---|
| t1_growth (as is) | +37.5% / +16.6% (settings seen the holdout) | 0 trades, $1,450 | – |
| t1_growth bets cut to 8% (hindsight) | same trades | about $8,860 (-14.7%) | – |
| t1_walkforward | no trade passes at $1,450; with $100k: +15.0% (t 1.6) / -15.1% (t -1.3) | 0 trades, $1,450 | 0 trades; $100k loses 11% |
| t1_apriori | +7.6% / -5.5% (t 0.5 overall) | 0 trades, $1,450 | 0 trades; $25k loses 7.6% |

What this means:

* **T1Growth's big returns were mostly hindsight.** Chosen without looking
  ahead, its late-day edge is small before 2025-08-29 and negative after.
  Its holdout profit came from its 10:30 bar, which earlier data did not
  support, and from 3 trades (+239%, +132%, +125%).
* **A 15% drawdown with "those returns" is not possible.** Even with
  T1Growth's own hindsight trades, keeping the worst drop near 15% means
  bets of about 8% and an end near $8,860, not $1.5M.
* **A $1,450 account cannot hold this trade under a 15% cap.** The room
  above the floor is $217.50; one in-the-money contract costs $218-$923
  (an at-the-money one needs an account of about $7,400). Both rebuilds
  therefore wait and make no trades, which also means they lose nothing.

## Round 8 (2026-12-05): cheap 0DTE lottos on major-trend signals

The owner asked to test really cheap 0DTE options, "30 contracts of $5 as an
example trade", bought when the code expects a major up- or downtrend.
Read as 30 contracts at about $0.05 ($5 a contract, ~$150 a trade plus
$20.40 fees each way). `scripts/eval_lotto.py` keeps each trend detector's
direction and timing and swaps the contract for the nearest strike with a
$0.03-$0.05 ask, 30 contracts, held to the 15:30 flatten. An independent
verifier re-priced every trade (0 mismatches) and a builder tried honest
variants (`scripts/eval_lotto_variants.py`, `bot/strategies/lotto_trend.py`).

$1,450 account, scenario #10 (`results/lotto_hold.json`):

| Trend detector | Lottos | Winners | $1,450 -> ($950 floor) | Owner rules |
|---|---|---|---|---|
| goldmine_trend (trend-day hunter) | 51 | 0 | $952 | $1,088 |
| Noise-area breakout (Beat the Market) | 338 | 3 | $952 | $1,091 |
| Opening-range breakout | 728 | 5 | $954 | $1,088 |
| Gap and go | 151 | 0 | $952 | $1,088 |
| Supertrend / TTM Squeeze | 160 / 64 | 2 / 1 | $954 / $954 | $1,088 |
| Big hourly impulse (t1_apriori) | 230 | 9 | $952 | $1,088 |
| Big impulse + volume (cheap_momentum) | 57 | 7 | $954 | $1,088 |

What this means:

* **The account is gone in 3-5 trades.** A worthless 30-lot costs $170-$191,
  and the room above $950 is $500, so every detector reaches the floor after
  3-5 straight losers between January and May 2024.
* **86-99% of the lottos are worth nothing at the exit** (#10).
* **Paper profits rest on 1-3 extreme days.** With unlimited money a few
  detectors end positive, but without each one's 3 best trades every one
  loses, and at #10/#20 every one loses after 2025-08-29. The biggest
  winner, a $0.05 call on 2025-04-09 (tariff pause, QQQ +12%) worth about
  $19.75 at 15:30 (+$59k on 30), is probably heavily overstated: the model
  priced that day at 33% volatility while real 0DTE volatility was about
  60-100%, so a real $0.05 call was much farther out of the money and paid
  $0 to about $5k.
* **No variant fixes it** (`results/lotto_variants.json`): 5 or 10 contracts,
  $0.10-$0.20 lottos, a stricter "major trend" detector, and entries only at
  12:30-14:30. The best, 5 x $0.05 on late hourly impulses, shows $2,654 at
  #10 over the whole period but $951 without 2025-04-09, and a fresh
  $1,450 account started 2025-09-02 hits the $950 floor at every price
  scenario with 0 winners.
* Model biases go both ways: the spread/slippage model is built for $0.50+
  options and overcharges penny options, and worthless options pay an exit
  fee; but flat volatility flatters put lottos and stale volatility flatters
  the crash-day winners. None of these changes the result.

## Round 9 (2026-12-05): 0DTE credit spreads and iron condors on $1,450

The owner asked to test 0DTE credit spreads and iron condors with $1,450
(earlier rounds were long calls/puts only). `bot/spreads.py` is a new
multi-leg engine. It reuses the Black-Scholes pricer, enters at the next
bar's open, and picks strikes by delta on the $1 grid. It charges fees on
every leg on both sides, always buys the short legs back (no assignment),
and closes everything by the 15:30 open. `scripts/eval_spreads.py` runs ten
common 0DTE seller rules:

* iron condors with ~16-delta shorts (`ic_16d`) or ~10-delta shorts (`ic_10d`)
  and $1 wings;
* `ic_16d_stop2x` (stop at 2x the credit) and the "breakeven" iron condor
  (`breakeven_ic`);
* iron butterflies with $3 wings, at 10:30 (`iron_fly`) and at 13:30
  (`iron_fly_late`);
* daily 16-delta put and call credit spreads;
* `trend_spread` (put spread after an up first hour, call spread after a
  down one);
* a 14:30 "last-hour theta" condor (`ic_late`).

Three agents worked on it:

* a builder: the engine, 38 tests, and `results/spreads.json`;
* a calibrator: real-price research, written to
  `results/spreads_calibration.json`;
* an independent verifier.

The verifier wrote its own pricer from scratch. It matched 58,176 trades to
the cent and found no look-ahead.

**Prices.** Real quotes could not be fetched here (Cboe and Nasdaq are not
allowed by this environment's network, and Yahoo needs a browser cookie).
The calibration therefore triangulates from the dev data, published 0DTE
studies and the owner's own fill. Its central estimate:

* 0DTE IV is about 0.65 x the prior day's VXN (0.55 conservative, 0.75
  generous). QQQ's 10:30 -> 15:30 move was 0.52x the VXN-implied move on the
  median dev day, and 0.44x in the holdout.
* Put skew about 0.4 and call skew about 0.1 (unmeasured priors).

The engine's default of 1.0 x VXN hands a seller an edge that is not real.

Realistic run, 1 lot over the whole period, IV 0.65 x VXN, skew 0.4/0.1. The
two fill models:

* **C (conservative):** per-leg fills at the model's usual spread.
* **R (realistic):** one net price per order, 1-cent minimum spread, half
  the slippage.

The account columns use C fills. The owner account starts at $1,450 on
2024-01-04; the fresh accounts start on 2025-09-02.

The verifier's independent simulator produced this table, and the builder's
engine matched it on 21,730 of 21,752 trades (the rest differ by $1). The
full grid is in `results/spreads_realistic.csv`, which also has 0.55/0.75 x
VXN, zero skew and the builder's complex fills. The C rows can be reproduced
with `eval_spreads.py --iv 0.65 --friction legs --put-skew 0.4 --call-skew
0.1`. The R fill model is not a command-line option.

| Strategy | 1-lot dev / holdout (C) | 1-lot dev / holdout (R) | Win % (C) | Worst trade (C) | Owner rules end | $950-floor end | Fresh, owner / $950 floor |
|---|---|---|---|---|---|---|---|
| ic_16d | -$5,151 / -$2,322 | -$1,587 / +$347 | 66% | -$195 | $1,150 | $1,007 | $1,269 / $522 |
| ic_10d | -$5,219 / -$2,676 | -$1,847 / -$140 | 2% | -$201 | $1,114 | $1,040 | $1,172 / $940 |
| ic_16d_stop2x | -$5,711 / -$3,145 | -$1,372 / +$437 | 55% | -$141 | $1,139 | $1,008 | $1,210 / $883 |
| breakeven_ic | -$5,920 / -$4,196 | -$2,165 / -$784 | 29% | -$141 | $1,164 | $1,025 | $1,114 / $981 |
| iron_fly (10:30) | -$8,888 / -$8,688 | -$4,482 / -$4,565 | 44% | -$215 | $1,064 | $939 | $1,370 / $1,010 |
| iron_fly_late (13:30) | -$1,125 / -$289 | +$2,689 / +$3,094 | 65% | -$192 | $1,081 | $981 | $1,685 / $978 |
| put_spread_16d | -$3,026 / -$1,833 | -$1,422 / -$653 | 61% | -$146 | $1,094 | $985 | $1,152 / $845 |
| call_spread_16d | -$2,124 / -$489 | -$509 / +$722 | 77% | -$196 | $1,166 | $988 | $1,392 / $918 |
| trend_spread | -$2,165 / -$1,164 | -$584 / +$30 | 73% | -$146 | $1,169 | $963 | $1,247 / $684 |
| ic_late (14:30) | -$4,296 / -$2,644 | -$1,546 / -$76 | 0% | -$119 | $1,182 | $1,045 | $1,181 / $1,037 |

What this means:

* **No credit strategy makes money at realistic prices.**
  * With conservative fills, every one loses in dev.
  * At 0.55 x VXN, nothing is positive in dev with either fill model.
  * At 0.75 x VXN, or the engine's default of 1.0, many look profitable. That
    profit is the model overpricing options, not an edge.
* **Costs are as large as the edge.**
  * A condor collects about $0.19-$0.27 a share, while fills and fees cost
    $14-$18 a trade ($4.08 of that is commissions).
  * At 0.70 x VXN, ic_16d's whole edge before costs (+$8,109 per contract over
    3 years) is smaller than its costs ($10,153-$13,313).
* **The one candidate is weak.**
  * `iron_fly_late` is positive only with the realistic fills (t 3.7).
  * It loses once the afternoon is priced with QQQ's real intraday volatility
    pattern (`--clock ushape`, measured on dev only).
  * It also loses at 0.55 x VXN, and it swings about $3k on the unmeasured skew.
  * Before any money, record 20+ days of real Schwab quotes for 13:30 and
    15:30 at-the-money QQQ 0DTE flies.
* **The owner's rules freeze the account.**
  * On day one the room is $217.50 (15% of $1,450) against a contract's max
    loss of $82-$190.
  * After 2-4 losers not even one contract fits, and the 25% trailing floor
    never comes down.
  * Every owner account ends at $1,063-$1,317, mostly frozen by April 2024.
* **The max-loss formula is not a hard limit.**
  * Buying back a deep in-the-money spread before the bell costs more than its
    width in this model, so real losses ran past (width - credit) x 100.
  * Owner accounts went $1-$68 below the 25% floor at these settings.
  * Fresh $950-floor accounts (which bet up to 50%) fell to $522-$940.
  * Live sizing would need a stressed loss, not the formula.
* **The worst days:**
  * 2025-04-09 (tariff pause, QQQ +9.7% intraday): -$150 to -$215 per contract
    for anything with a short call.
  * 2025-04-08 (-5.5%) for the put spreads.
  * 2024-12-18 (FOMC) for short puts.
  * The model prices these days with the prior day's VXN and never raises IV
    in a sell-off, so the real tail is likely worse.
  * Hourly bars also flatter stops: with a pessimistic intrabar check,
    ic_16d_stop2x falls from -$5,711 to -$9,039 in dev.
* **Holdout looks better because it was calmer** (realized/implied 0.44 vs
  0.52), not because of an edge. Nothing was tuned on it.
* **Schwab (from Schwab's public pages and search snippets; please confirm
  with Schwab):**
  * Spreads and iron condors need a margin account with spread approval
    (Level 2). A cash account cannot hold them.
  * A margin account needs $2,000 of equity (FINRA 4210), so $1,450 is below
    the minimum. With a $950 floor the account could also drop back under
    $2,000.
  * Closing every leg by 15:45 avoids assignment on QQQ's American-style,
    share-settled options.

Commands:

```bash
python scripts/eval_spreads.py --sensitivities --json results/spreads.json
python scripts/eval_spreads.py --strategy iron_fly_late --iv 0.65 --friction legs,complex --put-skew 0.4 --call-skew 0.1 --clock ushape
```

## Round 10 (2026-12-05): the owner's "qqq 15 min strategy 0dte"

The owner's rule, in their words: "15 min candle pokes below or above
premarket highs and lows result in puts or calls if pokes above is puts and
below is calls. Have the bot review indicators such as vwap, 20 ema, and
pmh/pml lines. When PMH hits above reg session creates a pocket of
liquidity."

Built as `bot/strategies/qqq_15min_0dte.py` (registry `qqq_15min_0dte`).
`bot/premarket.py` computes the premarket high and low (PMH/PML) from
04:00-09:30 ET bars, the same way for backtests and the live bot. Every rule
below was fixed before any result was seen.

* **The setup.**
  * Puts: a regular-session 15-minute candle wicks above PMH and closes back
    below it.
  * Calls: a candle wicks below PML and closes back above it.
  * A close beyond the level is a breakout, so no trade.
  * The trade fills at the next candle's open, between 09:45 and 15:15.
* **Variants.**
  * V1: every poke.
  * V2: the first poke of each side per day.
  * V3 "pocket" (the default): the first sweep of the level, only if the day
    opened inside the premarket range, so liquidity is resting beyond it.
  * V4: V2, with the poke candle also closing on the trade's side of the
    20 EMA or VWAP.
* **Exits.**
  * "levels" (the default): stop $0.05 beyond the poke wick; target at VWAP
    or the 20 EMA, whichever is nearer.
  * "hold": the same stop, held to 15:45.
  * "default": the bot's +50% / -35% / 120-minute exits.
* **Contracts and sizing.** 0DTE, the nearest affordable strike at the money
  or 1-2 out, under the owner's rules (15% bets, 25% drawdown floor, $950
  minimum).

**Data.** Yahoo serves premarket bars, but only 60 days of 15-minute history.
So there are two tests:

* the exact rule on 60 sessions (2026-09-11 to 2026-12-04);
* the same rule on hourly candles from 2024-01-09 (a coarser proxy, but
  about 3 years).

Prices are 0.65 x the prior day's VXN, the round-9 calibration.

Two independent checks:

* A verifier wrote its own signal code and Black-Scholes repricing. It
  matched all 72 signal sets, 621 of 622 trades to the cent (the other was a
  strike tie) and all 408 account runs. It found no look-ahead.
* A second reviewer replayed 10 real sessions (2026-11-20 to 12-04) through
  the live bot in dry run. Every bar's signal, stop, target and PMH/PML
  matched the backtest.

15-minute candles, 60 sessions, IV 0.65 (`results/qqq15_15m.json`):

| Variant | Trades | Win % | Avg option return | $1,450 owner rules | $950 floor only |
|---|---|---|---|---|---|
| V1 every poke, levels | 108 | 41% | -3.1% | $1,103 (frozen 2026-09-17) | $954 |
| V2 first poke, levels | 53 | 42% | -4.5% | $1,146 | $1,048 |
| V3 pocket, levels (default) | 31 | 45% | -5.0% | $1,164 | $1,203 |
| V3 pocket, default exits | 31 | 35% | -4.2% | $1,196 | $1,144 |
| V4 VWAP/EMA confirmed, levels | 24 | 46% | -7.7% | $1,176 | $1,006 |
| V4 confirmed, default exits | 24 | 38% | -3.6% | $1,288 | $1,489 |
| "hold" exits (all variants) | 24-84 | 7-24% | -7% to -34% | $1,103-$1,146 | $952-$1,043 |

Hourly candles, 2024-01-09 to 2026-12-04, IV 0.65
(`results/qqq15_1h_proxy.json`):

* Every variant and exit loses: -11% to -20% a trade, in both the dev period
  (to 2025-08-29) and the holdout.
* The owner account ends at $1,112-$1,318. It freezes at the floor between
  January and May 2024.
* A fresh account started 2025-09-02 ends at $1,101-$1,149.
* With only the $950 floor, every account ends at $952-$964.

What this means:

* **It loses.**
  * Every variant and exit has a negative average option return on the 60
    real 15-minute sessions and on 3 years of hourly candles.
  * Every $1,450 owner account ends below its start, at $1,103-$1,288 on
    15-minute candles.
  * The few cells that end above $1,450 come from 2-14 trades or depend on
    the best 3 trades.
* **A poke does not predict direction.**
  * On hourly data, QQQ's move 60 minutes after a poke is -$0.02 (90%
    interval -$0.15 to +$0.10).
  * An at-the-money 0DTE option needs about +$0.50 just to break even.
* **The "pocket" pull is small.**
  * Price reaches VWAP or the 20 EMA before the stop a few points more often
    than at random times. The verifier found this is about half as large as
    first reported once random entries are matched on time of day.
  * Even then, the target is only ~$2 away, so the spread and time decay eat
    the gain.
* **60 sessions cannot show an edge either way.**
  * Each trade's return varies by 40-98%, so the 95% interval on 31-148
    trades is about ±13 to ±35 points.
  * About 200-1,200 sessions would be needed. The 3-year hourly test has that
    sample, and it shows no edge.
* **Premarket start time matters, and 07:00 is worse.**
  * Schwab/thinkorswim may count the premarket from 07:00 instead of 04:00.
    That changes PMH on 29 of the 60 days and PML on 25.
  * With 07:00 levels, every 15-minute cell is worse (V3 levels -11.2% a
    trade, owner account $1,130).
* **Model biases, both directions.**
  * When the stop and the target are touched in the same bar, the engine
    assumes the stop came first. Checking exits on 5-minute bars improves V3
    from -5.0% to -2.1% a trade, still negative.
  * The usual long-option biases from earlier rounds also apply.

**Live wiring (dry run by default).**

* `run_live.py --strategy qqq_15min_0dte --apply-strategy-overrides` runs on
  15-minute bars.
* After 09:30 it fetches today's 04:00-09:30 extended-hours bars from Schwab
  once and journals a LEVELS row with the first and last premarket bar times.
* If the fetch fails, it makes no new entries (the next bar retries) and
  keeps managing exits.
* Without `--apply-strategy-overrides`, the live bot uses the old premium
  tiers instead of the backtest's sizing.

**Data fix.** Yahoo's extended-hours files hold zero-volume after-hours bars
on 13:00 early-close days, which looked like regular-session bars.
`load_intraday` now drops them. The older bar files had none, so earlier
results do not change.

## Open decision for the owner

The $5.50 maximum premium and "one contract at $1.50-$5.50" rule is only
enforced in the original tier sizing. The relaxed "fraction" sizing used by
the quant loop can buy several contracts or pricier options. Three tests in
`tests/test_core.py` are marked as pending this decision.
