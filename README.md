# Pump.fun 6h Paper Sprint — SUKABIMA bot

![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/sukabima05/pumpfun-paper-sprint-sukabima/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/sukabima05/pumpfun-paper-sprint-sukabima/reward.svg)

Entry for the [Pump.fun 6h Paper Sprint on make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81):
a deterministic paper-trading bot for the `pumpfun-replay` template
(`agent-fun/replay/v2`). It trades a 10 SOL paper account on a 6-hour
replay of pump.fun bonding-curve events and is ranked by net PnL after
every fee. Paper money only — no real funds are traded.

## How it trades

Most fresh pump.fun curves die, so the bot risks only small, capped
stakes on curves whose own tape proves other people are buying right
now, and leaves quickly when that proof disappears. Two entry lanes
share one exit engine:

- **Launch lane** — a coin in its first slots whose creator has not
  sold, with a modest creator buy, a handful of outside buyers and real
  SOL already in the curve. Small stakes buy the convexity of a coin
  that can still run toward completion.
- **Momentum lane** — an older curve past the bundled-launch dump zone
  whose recent window shows accelerating net inflow from several
  distinct buyers, with the price near its window high and no single
  wallet dominating the flow.

Positions are pyramided only into strength (price up, flow still in),
capped per position and across the whole book. Every position carries
a hard stop loss, a trailing stop once it is meaningfully green, a
partial take-profit that banks part of a strong run, a flow-fade exit,
a creator-sell exit, a staleness exit and a time stop. Near completion
(real SOL reserve high) the trail/fade exits stand down so a runner can
finish. A global circuit breaker halves stakes after a 12% equity
drawdown and stops new main entries after 25%, so one bad hour cannot
bankrupt the 10 SOL.

The competition guardrail needs round trips of at least 0.01 SOL on at
least 20 coins. The bot counts its own completed round trips and, paced
by block time over the 6-hour window, tops the count up with tiny probe
round trips only when it is behind pace.

## Layout

- `main.ts` — entrypoint: hands the strategy to the kit SDK's `runBot`.
- `strategy.ts` — the whole strategy (parameters at the top).
- `vendor/makefun-bot.ts` — the kit's TypeScript SDK, vendored byte for
  byte.
- `RESULTS.md` — dev-window backtest evidence and robustness notes.

## Run

The grader runs `node main.ts` (Node 22.18+ strips the TypeScript
types; no dependencies, no build step). The bot reads a `hello` line
and one `batch` line per slot on stdin and answers each batch with its
`orders` for that slot. It is deterministic by construction: no clock,
no randomness, no network, no environment reads — two runs of the same
replay produce byte-identical orders.

## License

MIT — see `LICENSE`.
