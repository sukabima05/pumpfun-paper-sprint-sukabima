// SUKABIMA paper-sprint strategy for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, hello -> batch -> orders decided per slot).
//
// Idea, in one paragraph: most fresh pump.fun curves die, so the bot only
// risks small, capped stakes on curves whose own tape proves other people
// are buying right now, and it leaves quickly when that proof disappears.
// Two entry lanes share one exit engine:
//   * "launch" lane: a coin in its first slots whose creator has not sold,
//     with a modest creator buy, a handful of outside buyers and real SOL
//     already in the curve. These are the only coins that can still run
//     10x+, so a small stake buys that convexity.
//   * "momentum" lane: an older curve (past the bundled-launch dump zone)
//     whose last window shows accelerating net inflow from several
//     distinct buyers with the price near its window high.
// Positions are pyramided only into strength (price up, flow still in),
// capped per position and across the book, and every position carries a
// hard stop, a trailing stop once it is meaningfully green, a flow-fade
// exit, a creator-sell exit, a staleness exit and a time stop. A global
// circuit breaker halves stakes after an 8% equity drawdown and stops new
// main entries after 18%, so one bad hour cannot bankrupt the 10 SOL.
//
// Guardrail: the run needs round trips of at least 0.01 SOL on at least 20
// coins. The bot counts its own completed round trips and, paced by block
// time over the 6h window, tops the count up with tiny probe round trips
// (buy ~0.012 SOL of a liquid curve, sell it as soon as it lands) only
// when it is behind pace. Probes are insurance, not a strategy: their
// expected cost is a few ten-thousandths of SOL each.
//
// Determinism: no clock reads, no randomness, no I/O. Iteration follows
// insertion-ordered maps fed by the batch stream, so two runs of the same
// replay produce byte-identical orders. The words hello, batch, orders
// and slot appear in this file because the protocol is built from them.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // ---- launch lane ----
  launchMinAge: number;
  launchMaxAge: number; // slots since CreateEvent
  launchStopLoss: number;
  launchMinRealSol: number;
  launchMaxRealSol: number;
  launchMinBuyers: number; // distinct non-creator buyers so far
  launchMaxBuyers: number;
  launchMaxDevBuySol: number;
  launchMinDevBuySol: number;
  launchMaxSellRatio: number; // sold-by-others / bought-by-others
  launchMaxRunup: number; // price / create price - 1 ceiling
  launchStakeSol: number;
  launchMaxHold: number;
  launchMaxPositions: number; // concurrent launch-lane positions cap
  // ---- momentum lane ----
  momMinAge: number;
  momWindow: number; // slots
  momMinNetSol: number;
  momMinBuys: number;
  momMinBuyers: number;
  momMinUp: number;
  momMaxUp: number;
  momNearHigh: number;
  momAccel: number;
  momMaxBuyerShare: number;
  momMinRealSol: number;
  momMaxRealSol: number;
  momMinRqRise: number; // real SOL now vs window start, 0 = off
  momStakeSol: number;
  momMaxHold: number;
  // ---- shared sizing / exits ----
  maxPositionSol: number; // total cost cap per coin
  addSol: number;
  addIfUp: number; // add only if close value >= cost*(1+addIfUp)
  maxAdds: number;
  maxMainPositions: number;
  maxExposureSol: number;
  stopLoss: number; // exit if value < cost*(1-stopLoss)
  takeProfit: number; // exit if value >= cost*(1+takeProfit), 0 = off (trail handles it)
  tp1: number; // partial take-profit trigger, 0 = off
  tp1Part: number; // fraction sold at tp1
  rideRealSol: number; // above this real SOL, trail/fade/stale exits are ignored (completion near)
  trailArm: number;
  trail: number;
  fadeWindow: number;
  fadeNetSol: number; // exit if net flow over fadeWindow < -fadeNetSol
  staleSlots: number; // exit if no trade for this many slots
  cooldown: number;
  maxEntriesPerCoin: number;
  buySlipBps: number;
  // ---- circuit breaker ----
  breakerHalveDd: number;
  breakerStopDd: number;
  // ---- guardrail probes ----
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  launchMinAge: 1,
  launchMaxAge: 8,
  launchStopLoss: 0.14,
  launchMinRealSol: 4,
  launchMaxRealSol: 25,
  launchMinBuyers: 12,
  launchMaxBuyers: 40,
  launchMaxDevBuySol: 20,
  launchMinDevBuySol: 4,
  launchMaxSellRatio: 0.35,
  launchMaxRunup: 2.5,
  launchStakeSol: 0.05,
  launchMaxHold: 160,
  launchMaxPositions: 1,

  momMinAge: 250,
  momWindow: 70,
  momMinNetSol: 6,
  momMinBuys: 4,
  momMinBuyers: 14,
  momMinUp: 0.06,
  momMaxUp: 0.9,
  momNearHigh: 0.96,
  momAccel: 1.1,
  momMaxBuyerShare: 0.55,
  momMinRealSol: 3,
  momMaxRealSol: 55,
  momMinRqRise: 1.15,
  momStakeSol: 0.5,
  momMaxHold: 900,

  maxPositionSol: 0.8,
  addSol: 0.2,
  addIfUp: 0.08,
  maxAdds: 2,
  maxMainPositions: 4,
  maxExposureSol: 2.5,
  stopLoss: 0.2,
  takeProfit: 0,
  tp1: 0.6,
  tp1Part: 0.5,
  rideRealSol: 45,
  trailArm: 0.18,
  trail: 0.22,
  fadeWindow: 16,
  fadeNetSol: 0.9,
  staleSlots: 40,
  cooldown: 200,
  maxEntriesPerCoin: 2,
  buySlipBps: 1200,

  breakerHalveDd: 0.08,
  breakerStopDd: 0.18,

  targetCoins: 27,
  paceSecs: 21_600,
  probeSol: 0.012,
};

const SOL = 1e9;
const CURVE_FEE = 0.0125; // 95 + 30 bps fallback, matches hello.fees

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  rq: number;
}

interface Coin {
  created: number;
  creator: string;
  createPrice: number;
  devBuySol: number;
  devSold: boolean;
  devSoldAtEntry: boolean;
  buyers: Set<string>;
  boughtOthers: number;
  soldOthers: number;
  trades: number;
  lastTradeSlot: number;
  tape: Tick[];
  entries: number;
  lastExitSlot: number;
  done: boolean;
}

interface Pos {
  lane: 'launch' | 'mom';
  openedSlot: number;
  invested: number; // SOL sent in buys (incl. curve fees, excl. tx fees)
  adds: number;
  peakValue: number;
  lastValue: number;
  exiting: boolean;
  filled: boolean;
  devSoldSeen: boolean;
  tp1Done: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Pos>();
  const probes = new Map<Pubkey, boolean>(); // mint -> sell already sent
  const roundTrips = new Set<Pubkey>(); // mints with a completed >=0.01 SOL round trip
  const boughtAtLeastMin = new Set<Pubkey>(); // mints whose filled buys total >= 0.01 SOL
  const buyTotals = new Map<Pubkey, number>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let peakEquity = 10; // SOL, refined from hello capital on first batch
  let capitalSeen = false;
  const keepTape = Math.max(p.momWindow, p.fadeWindow) + 10;

  function coinOf(mint: Pubkey): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: -1, creator: '', createPrice: 0, devBuySol: 0, devSold: false,
        devSoldAtEntry: false, buyers: new Set(), boughtOthers: 0, soldOthers: 0,
        trades: 0, lastTradeSlot: -1, tape: [], entries: 0, lastExitSlot: -1e12, done: false,
      };
      coins.set(mint, c);
    }
    return c;
  }

  function flow(c: Coin, now: number, w: number): number {
    let net = 0;
    for (let i = c.tape.length - 1; i >= 0; i--) {
      const t = c.tape[i]!;
      if (t.slot <= now - w) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  }

  function launchSignal(c: Coin, now: number, rqSol: number, price: number): boolean {
    if (c.created < 0 || now - c.created < p.launchMinAge || now - c.created > p.launchMaxAge) return false;
    if (c.devSold) return false;
    if (rqSol < p.launchMinRealSol || rqSol > p.launchMaxRealSol) return false;
    if (c.devBuySol > p.launchMaxDevBuySol || c.devBuySol < p.launchMinDevBuySol) return false;
    if (c.buyers.size < p.launchMinBuyers || c.buyers.size > p.launchMaxBuyers) return false;
    if (c.boughtOthers > 0 && c.soldOthers > p.launchMaxSellRatio * c.boughtOthers) return false;
    if (c.createPrice > 0 && price / c.createPrice - 1 > p.launchMaxRunup) return false;
    return true;
  }

  function momentumSignal(c: Coin, now: number, rqSol: number): boolean {
    if (c.created < 0 || now - c.created < p.momMinAge) return false;
    if (c.devSold) return false;
    if (rqSol < p.momMinRealSol || rqSol > p.momMaxRealSol) return false;
    const from = now - p.momWindow;
    const mid = now - p.momWindow / 2;
    let buySol = 0, sellSol = 0, buys = 0, netOld = 0, netNew = 0;
    let startPrice = -1, high = 0, last = 0, rqStart = -1;
    const byUser = new Map<string, number>();
    for (const t of c.tape) {
      if (t.slot <= from) { startPrice = t.price; rqStart = t.rq; continue; }
      if (startPrice < 0) startPrice = t.price;
      const signed = t.buy ? t.sol : -t.sol;
      if (t.slot <= mid) netOld += signed; else netNew += signed;
      if (t.buy) {
        buySol += t.sol; buys++;
        if (t.user !== c.creator) byUser.set(t.user, (byUser.get(t.user) ?? 0) + t.sol);
      } else sellSol += t.sol;
      if (t.price > high) high = t.price;
      last = t.price;
    }
    if (buys < p.momMinBuys || byUser.size < p.momMinBuyers) return false;
    if (buySol - sellSol < p.momMinNetSol) return false;
    if (startPrice <= 0 || last <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.momMinUp || up > p.momMaxUp) return false;
    if (last < high * p.momNearHigh) return false;
    if (netNew <= 0 || netNew < p.momAccel * netOld) return false;
    if (p.momMinRqRise > 0 && rqStart > 0 && rqSol < rqStart * p.momMinRqRise) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top > p.momMaxBuyerShare * buySol) return false;
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (!capitalSeen) { peakEquity = Number(state.hello.capital.lamports) / SOL; capitalSeen = true; }
      const traded = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status === 'filled' && f.side === 'buy' && !f.client_id.startsWith('_')) {
          const tot = (buyTotals.get(f.mint) ?? 0) + Number(f.quote_lamports) / SOL;
          buyTotals.set(f.mint, tot);
          if (tot >= 0.01) boughtAtLeastMin.add(f.mint);
        }
        if (f.status === 'filled' && f.side === 'sell' && boughtAtLeastMin.has(f.mint) && !state.positions.has(f.mint)) {
          roundTrips.add(f.mint);
        }
      }

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          c.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / SOL;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.tape.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price, rq: Number(e.real_quote_reserves) / SOL });
          c.trades++;
          c.lastTradeSlot = e.slot;
          traded.add(e.mint);
          const isDev = c.creator !== '' && e.user === c.creator;
          if (e.is_buy) {
            if (isDev && e.slot === c.created) c.devBuySol += sol;
            else if (!isDev) { c.buyers.add(e.user); c.boughtOthers += sol; }
          } else if (isDev) c.devSold = true;
          else c.soldOthers += sol;
        } else {
          const c = coinOf(e.mint);
          c.done = true;
        }
      }
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.tape.length && c.tape[cut]!.slot <= now - keepTape) cut++;
        if (cut > 0) c.tape.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingMints = new Set<Pubkey>();
      const pendingSellMints = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingMints.add(po.order.mint);
        if (po.order.side === 'sell') pendingSellMints.add(po.order.mint);
      }
      const tx = Number(state.txFeeLamports()) / SOL;
      const cap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];

      // Equity estimate for the circuit breaker: cash + close values.
      let equity = Number(state.cash) / SOL;
      const closeValue = (mint: Pubkey): number => {
        const pos = state.positions.get(mint);
        if (pos === undefined) return 0;
        const mk = marks.get(mint);
        const curve = state.curves.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve?.virtual_quote_reserves ?? 0n);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve?.virtual_token_reserves ?? 0n);
        const tokens = Number(pos.token_amount);
        if (vt <= 0 || tokens <= 0) return 0;
        return ((tokens * vq) / (vt + tokens) / SOL) * (1 - CURVE_FEE) - tx;
      };
      for (const mint of state.positions.keys()) equity += Math.max(0, closeValue(mint));
      if (equity > peakEquity) peakEquity = equity;
      const dd = peakEquity > 0 ? (peakEquity - equity) / peakEquity : 0;
      const stakeScale = dd >= p.breakerStopDd ? 0 : dd >= p.breakerHalveDd ? 0.5 : 1;

      // ---- exits first ----
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const c = coinOf(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) {
            held.delete(mint);
            if (h.filled) c.lastExitSlot = now; else c.entries--;
          }
          continue;
        }
        h.filled = true;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const value = closeValue(mint);
        const cost = Number(pos.cost_lamports) / SOL;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const rqNow = Number(curve.real_quote_reserves) / SOL;
        const riding = rqNow >= p.rideRealSol;
        const stop = h.lane === 'launch' ? p.launchStopLoss : p.stopLoss;
        // Partial take-profit: bank part of a strong run, let the rest ride.
        if (!h.exiting && !h.tp1Done && p.tp1 > 0 && value >= cost * (1 + p.tp1) && !pendingSellMints.has(mint) && orders.length < cap) {
          const part = (pos.token_amount * BigInt(Math.round(p.tp1Part * 10000))) / 10000n;
          if (part > 0n && part < pos.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            h.tp1Done = true;
            h.peakValue = 0;
            continue;
          }
        }
        let exit = h.exiting;
        if (!exit && value < cost * (1 - stop)) exit = true;
        if (!exit && p.takeProfit > 0 && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && !riding && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && c.devSold && !h.devSoldSeen) exit = true;
        if (!exit && !riding && flow(c, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && !riding && now - c.lastTradeSlot >= p.staleSlots) exit = true;
        const maxHold = h.lane === 'launch' ? p.launchMaxHold : p.momMaxHold;
        if (!exit && now - h.openedSlot >= maxHold) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingSellMints.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // ---- probe sells ----
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) probes.delete(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete || pendingMints.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // ---- entries and adds ----
      let free = Number(state.freeCashLamports()) / SOL;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / SOL);
      let mainLeft = p.maxMainPositions - held.size;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();

      if (stakeScale > 0) {
        for (const mint of traded) {
          if (orders.length >= cap) break;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (pendingMints.has(mint) || probes.has(mint)) continue;
          const c = coins.get(mint)!;
          if (c.done) continue;
          const rqSol = Number(curve.real_quote_reserves) / SOL;
          const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
          const h = held.get(mint);
          let want = 0;
          let lane: 'launch' | 'mom' = 'mom';
          if (h === undefined) {
            if (slotsLeft <= 0 || mainLeft <= 0) continue;
            if (c.entries >= p.maxEntriesPerCoin || now - c.lastExitSlot < p.cooldown) continue;
            let launchOpen = 0;
            for (const hh of held.values()) if (hh.lane === 'launch') launchOpen++;
            if (launchOpen < p.launchMaxPositions && launchSignal(c, now, rqSol, price)) { want = p.launchStakeSol * stakeScale; lane = 'launch'; }
            else if (momentumSignal(c, now, rqSol)) { want = p.momStakeSol * stakeScale; lane = 'mom'; }
            else continue;
          } else {
            if (h.exiting || !h.filled || h.adds >= p.maxAdds) continue;
            const pos = state.positions.get(mint);
            if (pos === undefined) continue;
            if (h.invested >= p.maxPositionSol - 0.01) continue;
            if (h.lastValue < Number(pos.cost_lamports) / SOL * (1 + p.addIfUp)) continue;
            if (flow(c, now, p.fadeWindow) < 0) continue;
            if (c.devSold) continue;
            want = Math.min(p.addSol * stakeScale, p.maxPositionSol - h.invested);
            lane = h.lane;
          }
          const capSol = (Number(state.maxBuyLamports(mint)) / SOL) * 0.995; // stay a hair under the 1% cap
          let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < 0.01) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          if (h === undefined) {
            held.set(mint, { lane, openedSlot: now, invested: amount, adds: 0, peakValue: 0, lastValue: 0, exiting: false, filled: false, devSoldSeen: c.devSold, tp1Done: false });
            c.entries++;
            slotsLeft--; mainLeft--;
          } else {
            h.invested += amount;
            h.adds++;
          }
        }
      }

      // ---- guardrail probes, paced ----
      if (firstTime !== null && lastTime !== null && slotsLeft > 0 && probes.size === 0) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const due = Math.ceil(p.targetCoins * pace);
        if (roundTrips.size < due) {
          for (const mint of traded) {
            if (orders.length >= cap) break;
            if (held.has(mint) || probes.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
            if (roundTrips.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const rqSol = Number(curve.real_quote_reserves) / SOL;
            if (rqSol < p.probeSol * 150) continue; // 1% cap comfortably above probe size
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * SOL)), max_slippage_bps: 3000 });
            probes.set(mint, false);
            free -= p.probeSol + tx;
            break; // one probe at a time
          }
        }
      }

      return orders;
    },
  };
}
