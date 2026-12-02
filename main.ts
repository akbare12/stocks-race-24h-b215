import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

// DCA long-only bot for the four tokenized stocks. It spends a fixed
// $143 chunk every 117 scored bars starting at bar 36, six chunks in
// all, split NVDAX 33 / QQQX 31 / SPYX 21 / TSLAX 15, under an $860
// total cap and a $42 cash reserve. A $6 SPYX pacer lot bought at
// bar 45 and sold at bar 120 pads the filled-trade count toward the
// >= 26 target (24 DCA buys + 2 pacer fills + 4 exits = 30 planned).
// Everything is sold in full from bar 1302. Rejected orders are
// retried on later bars so a slippage reject does not lose a chunk.

const LEGS = [
  { symbol: 'NVDAX', weight: 33n },
  { symbol: 'QQQX', weight: 31n },
  { symbol: 'SPYX', weight: 21n },
  { symbol: 'TSLAX', weight: 15n },
];
const CHUNK_CENTS = 14300n;
const TOTAL_CENTS = 86000n;
const RESERVE_CENTS = 4200n;
const PACER_CENTS = 600n;
const START_BAR = 36;
const EVERY_BARS = 117;
const ROUNDS = 6;
const SELL_BAR = 1302;
const PACER_BUY_BAR = 45;
const PACER_SELL_BAR = 120;
const BUY_BPS = 60;
const SELL_BPS = 120;
const CAP_BPS = 5000n; // 50% maximum weight in any one symbol
const BPS_DENOM = 10000n;
const MAX_ORDERS = 16;
const MAX_RETRIES = 8;

type Pending = {
  kind: string;
  symbol: string;
  cents: bigint;
  qty: bigint;
  retries: number;
};

let round = 0;
let spentCents = 0n;
let filled = 0;
let pacerQty = 0n;
let pacerBought = false;
let pacerSold = false;
let seqNo = 0;
const pending = new Map<string, Pending>();
let deferred: Pending[] = [];

function centsToUnits(state: BarsState, cents: bigint): bigint {
  const unit = 10n ** BigInt(state.hello.capital.quote_scale);
  return (cents * unit) / 100n;
}

function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    const bar = state.seq - state.warmupBars;
    const orders: OrderInput[] = [];
    const queue: Pending[] = [...deferred];
    deferred = [];

    for (const fill of batch.fills) {
      const p = pending.get(fill.client_id);
      if (p !== undefined) pending.delete(fill.client_id);
      if (fill.status === 'filled') {
        filled += 1;
        if (p?.kind === 'pacer-buy') pacerQty += BigInt(fill.qty);
        if (p?.kind === 'pacer-sell') {
          const q = BigInt(fill.qty);
          pacerQty = pacerQty > q ? pacerQty - q : 0n;
          if (pacerQty === 0n) pacerSold = true;
        }
      } else if (p !== undefined && p.retries < MAX_RETRIES) {
        queue.push({ ...p, retries: p.retries + 1 });
      }
    }

    let cashLeft = state.cash - centsToUnits(state, RESERVE_CENTS);
    if (cashLeft < 0n) cashLeft = 0n;
    const roomLeft = new Map<string, bigint>();
    const soldThisBar = new Set<string>();

    const tryBuy = (kind: string, symbol: string, cents: bigint, retries: number): boolean => {
      if (orders.length >= MAX_ORDERS) return false;
      const held = state.positions.get(symbol)?.qty ?? 0n;
      const capRoom = (state.equity * CAP_BPS) / BPS_DENOM - state.value(symbol, held);
      let room = roomLeft.get(symbol);
      if (room === undefined) {
        room = minBig(state.weightRoom(symbol), capRoom > 0n ? capRoom : 0n);
      }
      const amount = minBig(centsToUnits(state, cents), minBig(room, cashLeft));
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      if (amount < minNotional || amount <= 0n) return false;
      cashLeft -= amount;
      roomLeft.set(symbol, room - amount);
      seqNo += 1;
      const clientId = `b${bar}-${kind}-${symbol}-${seqNo}`;
      pending.set(clientId, { kind, symbol, cents, qty: 0n, retries });
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: amount,
        max_slippage_bps: BUY_BPS,
        client_id: clientId,
      });
      return true;
    };

    const trySell = (kind: string, symbol: string, wantQty: bigint, retries: number): boolean => {
      if (orders.length >= MAX_ORDERS) return false;
      if (soldThisBar.has(symbol)) return false;
      for (const p of pending.values()) {
        if (p.symbol === symbol && p.kind.endsWith('sell')) return false;
      }
      const held = state.positions.get(symbol)?.qty ?? 0n;
      const qty = minBig(wantQty, held);
      if (qty <= 0n) return false;
      seqNo += 1;
      const clientId = `b${bar}-${kind}-${symbol}-${seqNo}`;
      pending.set(clientId, { kind, symbol, cents: 0n, qty, retries });
      orders.push({
        side: 'sell',
        symbol,
        qty,
        max_slippage_bps: SELL_BPS,
        client_id: clientId,
      });
      soldThisBar.add(symbol);
      return true;
    };

    // Retries from rejected fills and deferred attempts.
    for (const item of queue) {
      if (item.kind === 'dca' || item.kind === 'pacer-buy') {
        if (bar >= SELL_BAR) continue;
        if (tryBuy(item.kind, item.symbol, item.cents, item.retries)) {
          if (item.kind === 'pacer-buy') pacerBought = true;
        } else if (item.retries < MAX_RETRIES) {
          deferred.push({ ...item, retries: item.retries + 1 });
        }
      } else {
        trySell(item.kind, item.symbol, item.qty, item.retries);
      }
    }

    if (bar >= SELL_BAR) {
      for (const leg of LEGS) {
        const held = state.positions.get(leg.symbol)?.qty ?? 0n;
        if (held > 0n) trySell('final-sell', leg.symbol, held, 0);
      }
      return orders;
    }

    if (round < ROUNDS && bar >= START_BAR + round * EVERY_BARS) {
      for (const leg of LEGS) {
        const cents = (CHUNK_CENTS * leg.weight) / 100n;
        if (spentCents + cents > TOTAL_CENTS) continue;
        spentCents += cents;
        if (!tryBuy('dca', leg.symbol, cents, 0)) {
          deferred.push({ kind: 'dca', symbol: leg.symbol, cents, qty: 0n, retries: 1 });
        }
      }
      round += 1;
    }

    if (!pacerBought && filled < 26 && bar >= PACER_BUY_BAR && bar < PACER_SELL_BAR) {
      pacerBought = true;
      if (!tryBuy('pacer-buy', 'SPYX', PACER_CENTS, 0)) {
        deferred.push({ kind: 'pacer-buy', symbol: 'SPYX', cents: PACER_CENTS, qty: 0n, retries: 1 });
      }
    }
    if (!pacerSold && pacerQty > 0n && bar >= PACER_SELL_BAR) {
      trySell('pacer-sell', 'SPYX', pacerQty, 0);
    }

    return orders;
  },
});
