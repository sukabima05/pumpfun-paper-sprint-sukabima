# Backtest evidence (dev window)

All numbers below are from the kit's published dev window (24h of
pump.fun chain data, 1,222 sampled coins, 128,058 events), graded with
the kit's own `grade-local` (process driver) and cross-checked with a
local port of the harness engine. The final phase runs on a different,
unseen 6-hour window, so these are evidence about the strategy's
behaviour, not a forecast.

## Headline (shipped parameters)

- Net PnL: **+0.576 SOL** on 10 SOL paper capital (+5.76%)
- 90% bootstrap interval over coins: −0.481 .. +1.869 SOL
- Round trips: 67 over 55 coins; win rate 20.9% (14/67)
- Max drawdown: 5.80% (guardrail limit 50%)
- Fills: 160; rejected orders: 2; failed txs: 1
- Fees paid: 0.390 SOL curve fees + 0.017 SOL tx fees
- Net PnL at 2× fees: +0.166 SOL (kit's own sensitivity run)
- Guardrails: met — 55 coins hold a round trip of at least 0.01 SOL
  (20 required), drawdown within limit
- Determinism: two executions reproduced byte for byte
  (action_log_sha256 fad192a4…)

## Concentration warning (read this before trusting the headline)

The top 3 coins made 76% of the gains; without them the dev net PnL is
−0.45 SOL. The edge, such as it is, lives in a handful of runners that
the momentum filter catches and the trailing/partial-profit exits let
run. On a single unseen 6-hour window the bot may catch none.

## Stress test (kit's rebuilt copies of the dev window)

`grade-local --stress 20` reruns the bot on 20 block-surrogate rebuilds
of the dev window: median net PnL −0.39 SOL, p10 −0.73, p90 +0.03;
17 of 20 copies lost money, and the dev score sits above all 20. The
kit's own warnings apply: the dev score depends heavily on this
window's particular coins. The surrogates break up the exact coin
paths the winners came from, so they are a dependence measure, not a
forecast — but they underline that the +0.576 headline is fragile.

## Per-6-hour robustness (dev window split into 4 consecutive quarters)

Each quarter was run cold (fresh bot, positions flattened at the
quarter boundary, which understates a continuous run):

| Quarter | Net PnL (SOL) | Trips | Wins | Max DD |
|---------|---------------|-------|------|--------|
| Q1 | −0.032 | 29 | 4 | 0.95% |
| Q2 | −0.052 | 38 | 4 | 0.83% |
| Q3 | −0.385 | 46 | 6 | 5.93% |
| Q4 | +0.902 | 38 | 6 | 4.12% |

One of four quarters is positive; the mean is +0.108 SOL. Losses are
small because stakes are capped (0.5 SOL initial, 0.8 SOL max per
position, 2.5 SOL max book exposure, 20% hard stop), so no quarter
comes close to the 50% drawdown guardrail. The prize needs a positive
final window, which this distribution does not guarantee.

## How parameters were chosen

Grid sweeps over the dev window, scored as the mean over several
failed-tx seeds and judged on flat regions (both window halves
positive, PnL without the best coin), not the single best cell:

- Momentum entry needs breadth: ≥14 distinct buyers and ≥6 SOL net
  inflow in a 70-slot window separated winners from noise far better
  than looser settings (6 buyers was consistently negative).
- A 20% stop beat 12% and 30%; exits are dominated by the flow-fade
  and staleness exits, so the trailing stop rarely binds.
- Bigger initial stakes (0.5 SOL, pyramided to 0.8) beat 0.14 SOL
  because the 1%-of-reserve order cap, not the stake, binds on most
  entries.
- The launch lane only earns its place ultra-selective (≥12 buyers in
  the first 8 slots and a ≥4 SOL creator buy, one position at a time,
  0.05 SOL): looser launch settings lost money in every sweep.
- Dataset facts behind the filters: only 35 of 1,222 dev coins
  completed; a creator buy above ~4 SOL and ≥6 outside buyers in the
  first slots were the strongest early predictors of a coin ever
  trading 2× its create price.

## Risks

- Final-window regime risk: pump.fun flow in the final 6 hours may
  contain no completable runners; the bot then loses small (probe
  costs plus stopped momentum trades) rather than winning.
- Fee sensitivity: at 2× curve fees the dev edge shrinks to +0.17 SOL.
- Concentration: three coins dominate; the bootstrap interval
  includes zero and negative values.
- The dev window is 24h; the final is 6h, so per-window variance is
  higher than the headline suggests.
