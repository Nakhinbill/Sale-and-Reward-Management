// Wheel geometry for a SAVED draw. Nothing here is random: the winner comes from the database and the
// landing angle is derived from the draw id, so every device shows the identical spin.

import { parseTs } from "./clock";
import type { Draw, PoolEntry } from "./types";

// Validated with the dataviz palette checker against the dark overlay surface (#14122b).
export const WHEEL_COLORS = ["#d6453a", "#00a0a6", "#c98a0c", "#9367cf", "#47a34c", "#4a86db"];
export const TURNS = 6;

export type Sector = PoolEntry & { start: number; end: number; color: string };

/** Sectors in pool order, clockwise from the pointer at 12 o'clock, sized by tickets. */
export function sectors(pool: PoolEntry[]): Sector[] {
  const total = pool.reduce((s, p) => s + p.tickets, 0) || 1;
  let at = 0;
  const n = pool.length;
  return pool.map((p, i) => {
    const start = at;
    at += (p.tickets / total) * 360;
    let color = WHEEL_COLORS[i % WHEEL_COLORS.length];
    // Never let the last sector share a colour with the first one it touches.
    if (n > 1 && i === n - 1 && i % WHEEL_COLORS.length === 0) color = WHEEL_COLORS[2];
    return { ...p, start, end: i === n - 1 ? 360 : at, color };
  });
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

/** Total clockwise rotation (degrees) that leaves the pointer inside the winner's sector. */
export function finalRotation(draw: Pick<Draw, "id" | "pool" | "winner_id">): number {
  const sec = sectors(draw.pool).find((s) => s.user_id === draw.winner_id);
  if (!sec) return TURNS * 360;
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
