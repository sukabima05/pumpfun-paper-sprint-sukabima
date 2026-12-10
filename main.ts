// SUKABIMA entry for the Pump.fun 6h Paper Sprint (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`: it sends a hello line, then one
// batch per slot; this bot answers each batch with its orders for that
// slot. All strategy logic lives in strategy.ts; the wire protocol is
// the kit SDK vendored byte for byte in vendor/makefun-bot.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
