// Server-time estimate, so every device animates a saved draw from the same database clock.

/** Parse a server ISO timestamp (may carry microseconds) to epoch ms. */
export function parseTs(iso: string): number {
  return Date.parse(iso.replace(/(\.\d{3})\d+/, "$1"));
}

let best = { rtt: Number.POSITIVE_INFINITY, offset: 0, at: 0 };

/** Record one sample: t0/t1 are Date.now() before sending and after receiving. */
export function sampleClock(serverIso: string, t0: number, t1: number): void {
  const rtt = Math.max(0, t1 - t0);
  const offset = parseTs(serverIso) - (t0 + t1) / 2;
  // Prefer low-latency samples; refresh periodically in case the device clock is adjusted.
  if (rtt <= best.rtt * 1.5 || t1 - best.at > 60_000) best = { rtt, offset, at: t1 };
}

export function serverNow(): number {
  return Date.now() + best.offset;
}
