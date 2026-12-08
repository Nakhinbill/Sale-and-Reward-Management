// One authenticated lightweight poll per signed-in app shell (~every 2 s while visible; immediately on
// focus, visibility and reconnect). Draws from the organizer's own spin response are merged by id, so
// the button response and the poll can never show the same draw twice.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, api, errorText } from "./lib/api";
import { parseTs, sampleClock, serverNow } from "./lib/clock";
import { POLL_MS } from "./lib/config";
import type { Draw, Live, Standings } from "./lib/types";

type LiveValue = {
  live: Live | null;
  draws: Draw[];
  connection: "ok" | "reconnecting";
  /** Changes whenever sales, roster, freeze, draws, exclusions or rules change: pages refetch on it. */
  version: string;
  refresh: () => void;
  announce: (draw: Draw, live?: Live) => void;
  /** Adopt a live snapshot returned by a write (e.g. a draw reset) without waiting for the next poll. */
  adopt: (live: Live) => void;
  replay: (drawId: string | null) => void;
  replayId: string | null;
};

const Ctx = createContext<LiveValue | null>(null);

export function LiveProvider({ cid, children }: { cid: string; children: ReactNode }) {
  const [live, setLive] = useState<Live | null>(null);
  const [announced, setAnnounced] = useState<Record<string, Draw>>({});
  const [connection, setConnection] = useState<"ok" | "reconnecting">("ok");
  const [replayId, setReplayId] = useState<string | null>(null);
  const inflight = useRef(false);
  const current = useRef(cid);
  current.current = cid;

  const accept = useCallback((l: Live) => {
    if (l.campaign_id !== current.current) return; // late answer for a campaign we left
    setLive((prev) => (prev && prev.campaign_id === l.campaign_id && parseTs(prev.server_time) > parseTs(l.server_time) ? prev : l));
  }, []);

  const tick = useCallback(async () => {
    if (inflight.current || document.visibilityState === "hidden") return;
    inflight.current = true;
    const t0 = Date.now();
    try {
      const l = await api.live(cid);
      sampleClock(l.server_time, t0, Date.now());
      accept(l);
      setConnection("ok");
    } catch (e) {
      setConnection(e instanceof ApiError && e.status !== 401 ? "ok" : "reconnecting");
    } finally {
      inflight.current = false;
    }
  }, [cid, accept]);

  useEffect(() => {
    setLive(null);
    setAnnounced({});
    setReplayId(null);
    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);
    const wake = () => void tick();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
    };
  }, [cid, tick]);

  const announce = useCallback(
    (draw: Draw, l?: Live) => {
      setAnnounced((a) => ({ ...a, [draw.id]: draw }));
      if (l) accept(l);
    },
    [accept],
  );

  const draws = useMemo(() => {
    const byId = new Map<string, Draw>();
    // An announced draw that a live snapshot taken after it started no longer lists was cleared by an
    // organizer reset, so drop it.
    const asOf = live ? parseTs(live.server_time) : -Infinity;
    Object.values(announced)
      .filter((d) => asOf < parseTs(d.started_at))
      .forEach((d) => byId.set(d.id, d));
    live?.draws.forEach((d) => byId.set(d.id, d));
    return [...byId.values()].sort((a, b) => a.prize_no - b.prize_no);
  }, [live, announced]);

  const version = live
    ? `${live.sales_count}|${live.sales_sum}|${live.member_count}|${live.frozen_at}|${live.draws.length}|${live.excluded_count}|${live.next.remaining_eligible}|${JSON.stringify(live.rules)}|${live.goal_since}`
    : "";

  const value = useMemo<LiveValue>(
    () => ({ live, draws, connection, version, refresh: () => void tick(), announce, adopt: accept, replay: setReplayId, replayId }),
    [live, draws, connection, version, tick, announce, accept, replayId],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLive(): LiveValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useLive outside LiveProvider");
  return v;
}

/** Campaign standings, refetched whenever the live version changes. Keeps the last good copy on errors. */
export function useStandings(cid: string): { data: Standings | null; error: string | null } {
  const { version } = useLive();
  const [data, setData] = useState<Standings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.standings(cid).then(
      (s) => alive && (setData(s), setError(null)),
      (e) => alive && setError(errorText(e)),
    );
    return () => {
      alive = false;
    };
  }, [cid, version]);
  return { data, error };
}

/** Re-render periodically with the current estimated server time. */
export function useServerNow(intervalMs: number): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const t = window.setInterval(() => setNow(serverNow()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function usePrefersReducedMotion(): boolean {
  const q = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}
