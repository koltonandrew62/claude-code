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

## Round 2: quant + technical analysis, relaxed rules (in progress)

The owner relaxed the personal rules and asked for a quant + TA bot whose
quant side maximizes the probability of winning. The loop
(`scripts/gauntlet.py`) scores each version on 20 monthly backtests
(2024-01 → 2025-08, each month starting fresh at $1,500) and stops when all
20 are profitable. The 15 months after that (2025-09 → 2026-11) are run
once by an independent judge at the end. Results will be added here.

## Open decision for the owner

The $5.50 maximum premium and "one contract at $1.50-$5.50" rule is only
enforced in the original tier sizing. The relaxed "fraction" sizing used by
the quant loop can buy several contracts or pricier options. Three tests in
`tests/test_core.py` are marked as pending this decision.
