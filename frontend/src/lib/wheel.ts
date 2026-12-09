// Wheel geometry for a SAVED draw. Nothing here is random: the winner comes from the database and the
// landing angle is derived from the draw id, so every device shows the identical spin.

import { parseTs } from "./clock";
import type { Draw, PoolEntry } from "./types";

// Validated with the dataviz palette checker against the dark overlay surface (#14122b).
export const WHEEL_COLORS = ["#d6453a", "#00a0a6", "#c98a0c", "#9367cf", "#47a34c", "#4a86db"];
export const TURNS = 6;

/** One slice of the wheel = one ticket. `ticket` counts that person's slices from 0. */
export type Sector = PoolEntry & { ticket: number; start: number; end: number; color: string };

/** Each person keeps one colour, picked by pool order. */
function userColor(i: number, n: number): string {
  // In every round the last person sits next to the first one; never give them the same colour.
  if (n > 1 && i === n - 1 && i % WHEEL_COLORS.length === 0) return WHEEL_COLORS[2];
  return WHEEL_COLORS[i % WHEEL_COLORS.length];
}

/**
 * One equal slice per ticket, clockwise from the pointer at 12 o'clock. Tickets are dealt round-robin in
 * pool order, so 2 tickets for A and 3 for B give A B A B B instead of one big block per person.
 */
export function sectors(pool: PoolEntry[]): Sector[] {
  const counts = pool.map((p) => Math.max(0, Math.floor(p.tickets)));
  const total = counts.reduce((s, c) => s + c, 0);
  if (!total) return [];
  const colors = pool.map((_, i) => userColor(i, pool.length));
  const step = 360 / total;
  const out: Sector[] = [];
  for (let round = 0; out.length < total; round++) {
    pool.forEach((p, i) => {
      if (round >= counts[i]) return;
      const k = out.length;
      out.push({ ...p, ticket: round, start: k * step, end: k === total - 1 ? 360 : (k + 1) * step, color: colors[i] });
    });
  }
  return out;
}

/** Stable value in [0, 1) from a string (FNV-1a). */
export function hashUnit(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 2 ** 32;
}

/** Total clockwise rotation (degrees) that leaves the pointer inside one of the winner's slices. */
export function finalRotation(draw: Pick<Draw, "id" | "pool" | "winner_id">): number {
  const mine = sectors(draw.pool).filter((s) => s.user_id === draw.winner_id);
  if (!mine.length) return TURNS * 360;
  const sec = mine[Math.floor(hashUnit(`${draw.id}#slice`) * mine.length)]; // which of their tickets
  const f = 0.2 + 0.6 * hashUnit(draw.id); // stay clear of the sector edges
  const landing = sec.start + f * (sec.end - sec.start);
  return TURNS * 360 + ((360 - landing) % 360);
}

/** Angle under the pointer after rotating by `rotation` (for tests). */
export function pointerAngle(rotation: number): number {
  return (((360 - rotation) % 360) + 360) % 360;
}

const ease = (p: number) => 1 - Math.pow(1 - p, 4);

/** Position of the wheel at server time `now`, so late arrivals join mid-spin. */
export function wheelAt(draw: Draw, now: number) {
  const start = parseTs(draw.started_at);
  const reveal = parseTs(draw.reveal_at);
  const progress = Math.min(1, Math.max(0, (now - start) / Math.max(1, reveal - start)));
  return { rotation: finalRotation(draw) * ease(progress), progress, revealed: now >= reveal, msLeft: Math.max(0, reveal - now) };
}
