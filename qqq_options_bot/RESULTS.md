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

## Open decision for the owner

The $5.50 maximum premium and "one contract at $1.50-$5.50" rule is only
enforced in the original tier sizing. The relaxed "fraction" sizing used by
the quant loop can buy several contracts or pricier options. Three tests in
`tests/test_core.py` are marked as pending this decision.
