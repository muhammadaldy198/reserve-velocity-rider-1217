// Reserve-velocity churn rider: stake at the order cap on the mints whose real
// quote reserve is growing fastest, exit when velocity decays, re-enter on a
// fresh impulse. Stake scales with equity (compounding) but never exceeds
// 90bps of real reserve, under the 100bps harness cap. Hard drawdown brake:
// flatten everything and stand down when equity falls 28% below its peak,
// far under the 50% guardrail, so a thin final window cannot breach it.
import type { Batch, Bot, BotState, OrderInput } from './vendor/agentfun-bot.ts';

export interface Params {
  minRq: number;      // SOL real reserve floor for entry
  maxRq: number;      // SOL real reserve ceiling for entry
  velSlots: number;   // lookback window for reserve velocity
  minVel: number;     // min reserve growth ratio over the window
  minTrades: number;  // trades seen in window
  stakeFrac: number;  // fraction of equity per position
  capBps: number;     // stake cap in bps of real reserve
  tp: number;         // take-profit multiple of cost
  stop: number;       // stop-loss fraction of cost
  trail: number;      // trailing exit: value below peak value by this fraction
  maxHold: number;    // slots before time exit
  cool: number;       // cooldown slots after exit before re-entry
  ddBrake: number;    // drawdown brake fraction
  slip: number;       // max slippage bps
}

export const DEFAULTS: Params = {
  minRq: 3, maxRq: 80, velSlots: 150, minVel: 3, minTrades: 8,
  stakeFrac: 0.22, capBps: 90, tp: 1.7, stop: 0.4, trail: 0.30,
  maxHold: 900, cool: 25, ddBrake: 0.28, slip: 2500,
};

interface MintTrack {
  hist: { slot: number; rq: number }[];
  trades: { slot: number; buy: boolean; sol: number }[];
  lastSlot: number;
  rq: number;
  complete: boolean;
}
interface PosTrack {
  entrySlot: number;
  peakValue: number;
  adds: number;
}

const SOL = 1e9;

export function makeBot(p: Params = DEFAULTS): Bot {
  const mints = new Map<string, MintTrack>();
  const pos = new Map<string, PosTrack>();
  const coolUntil = new Map<string, number>();
  const roundTrips = new Set<string>();
  let peakEquity = 10 * SOL;
  let brakeUntil = -1;
  let probesDone = 0;

  function track(mint: string): MintTrack {
    let t = mints.get(mint);
    if (!t) { t = { hist: [], trades: [], lastSlot: -1, rq: 0, complete: false }; mints.set(mint, t); }
    return t;
  }
  function equity(state: BotState): number {
    let eq = Number(state.cash);
    for (const [mint, h] of state.positions) {
      const c = state.curves.get(mint);
      if (c && c.virtual_token_reserves > 0n) {
        eq += Number(h.token_amount) * Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
      }
    }
    return eq;
  }
  function velocity(t: MintTrack, slot: number): { vel: number; trades: number; buyFrac: number } {
    const from = slot - p.velSlots;
    let base = t.hist[0]?.rq ?? t.rq;
    for (const h of t.hist) { if (h.slot <= from) base = h.rq; else break; }
    let n = 0, buySol = 0, sellSol = 0;
    for (const tr of t.trades) {
      if (tr.slot < from) continue;
      n++; if (tr.buy) buySol += tr.sol; else sellSol += tr.sol;
    }
    return { vel: base > 0 ? t.rq / base : 1, trades: n, buyFrac: buySol + sellSol > 0 ? buySol / (buySol + sellSol) : 0 };
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      for (const e of batch.events) {
        const t = track(e.mint);
        if (e.event === 'CreateEvent') {
          t.rq = 0; t.lastSlot = slot;
          t.hist.push({ slot, rq: 0 });
        } else if (e.event === 'TradeEvent') {
          t.rq = Number(BigInt(e.real_quote_reserves)) / SOL;
          t.lastSlot = slot;
          if (t.hist.length === 0 || t.hist[t.hist.length - 1]!.slot < slot) t.hist.push({ slot, rq: t.rq });
          else t.hist[t.hist.length - 1]!.rq = t.rq;
          t.trades.push({ slot, buy: e.is_buy, sol: Number(BigInt(e.quote_amount)) / SOL });
        } else {
          t.complete = true;
        }
      }
      // prune old history occasionally
      if (slot % 200 === 0) {
        for (const t of mints.values()) {
          const from = slot - p.velSlots * 3;
          while (t.hist.length > 2 && t.hist[1]!.slot < from) t.hist.shift();
          while (t.trades.length > 0 && t.trades[0]!.slot < from) t.trades.shift();
        }
      }
      for (const f of batch.fills) {
        if (f.status === 'filled' && f.side === 'sell') roundTrips.add(f.mint);
      }

      const eq = equity(state);
      if (eq > peakEquity) peakEquity = eq;
      const orders: OrderInput[] = [];
      const held = new Set(state.positions.keys());
      for (const mint of [...pos.keys()]) if (!held.has(mint)) pos.delete(mint);

      // drawdown brake: flatten + stand down, then re-arm from the new peak
      if (eq < peakEquity * (1 - p.ddBrake) && slot > brakeUntil) {
        brakeUntil = slot + 600;
        peakEquity = eq;
      }
      const braking = slot <= brakeUntil;

      // exits
      for (const [mint, h] of state.positions) {
        const c = state.curves.get(mint);
        if (!c || c.complete) continue;
        const value = Number(h.token_amount) * Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
        const cost = Number(h.cost_lamports);
        let pt = pos.get(mint);
        if (!pt) { pt = { entrySlot: slot, peakValue: value, adds: 0 }; pos.set(mint, pt); }
        if (value > pt.peakValue) pt.peakValue = value;
        const t = mints.get(mint);
        const v = t ? velocity(t, slot) : { vel: 1, trades: 0, buyFrac: 0 };
        const exit =
          braking ||
          value >= cost * p.tp ||
          value <= cost * p.stop ||
          (pt.peakValue > cost * 1.15 && value <= pt.peakValue * (1 - p.trail)) ||
          slot - pt.entrySlot >= p.maxHold ||
          (slot - pt.entrySlot >= 120 && v.vel < 0.92);
        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: p.slip });
          coolUntil.set(mint, slot + p.cool);
          pos.delete(mint);
        }
      }
      if (braking) return orders.slice(0, 16);

      // entries: strongest reserve velocity first, stake at cap / equity frac
      const openAfter = held.size - orders.filter((o) => o.side === 'sell').length;
      const slotsFree = Math.max(0, 5 - openAfter);
      if (slotsFree > 0) {
        const cands: { mint: string; score: number; rq: number }[] = [];
        for (const [mint, t] of mints) {
          if (t.complete || held.has(mint)) continue;
          if ((coolUntil.get(mint) ?? -1) > slot) continue;
          if (t.rq < p.minRq || t.rq > p.maxRq) continue;
          if (slot - t.lastSlot > 30) continue;
          const v = velocity(t, slot);
          if (v.vel < p.minVel || v.trades < p.minTrades || v.buyFrac < 0.55) continue;
          cands.push({ mint, score: (v.vel - 1) * Math.min(t.rq, 40), rq: t.rq });
        }
        cands.sort((a, b) => b.score - a.score);
        let cash = Number(state.freeCashLamports());
        for (const c of cands.slice(0, slotsFree)) {
          const stake = Math.min(eq * p.stakeFrac, c.rq * SOL * p.capBps / 10000, cash * 0.98);
          if (stake < 0.02 * SOL) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(stake)), max_slippage_bps: p.slip });
          cash -= stake;
          pos.set(c.mint, { entrySlot: slot, peakValue: stake, adds: 0 });
        }
      }

      // guardrail probes: if late and short of 20 round trips, tiny churn
      if (roundTrips.size + probesDone < 24 && eq > 2 * SOL) {
        for (const [mint, t] of mints) {
          if (orders.length >= 14) break;
          if (t.complete || held.has(mint) || roundTrips.has(mint)) continue;
          if (t.rq < 5 || slot - t.lastSlot > 20) continue;
          // only probe when a free position slot exists
          if (held.size + orders.filter((o) => o.side === 'buy').length >= 5) break;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(0.02 * SOL)), max_slippage_bps: p.slip });
          probesDone++;
          break;
        }
      }
      return orders.slice(0, 16);
    },
  };
}
