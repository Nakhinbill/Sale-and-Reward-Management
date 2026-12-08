import { useEffect, useMemo, useRef, useState } from "react";
import { parseTs, serverNow } from "../lib/clock";
import { baht } from "../lib/money";
import { dismissed as dismissedStore } from "../lib/storage";
import type { Live } from "../lib/types";
import { finalRotation, wheelAt } from "../lib/wheel";
import { usePrefersReducedMotion, useLive } from "../live";
import { Wheel } from "./Wheel";

/** Name of prize `n` from the campaign's prize list (a saved draw carries its own `prize_name`). */
export const prizeLabel = (n: number, live?: Live | null) =>
  live?.rules.prizes.find((p) => p.prize_no === n)?.name ?? `รางวัลที่ ${n}`;

/**
 * Full-screen wheel for saved draws, shown on every open page of the campaign. The newest draw this
 * account has not dismissed is shown; late arrivals join mid-spin from server time or see the saved
 * winner directly. Dismissals are stored per account + campaign + draw id.
 */
export function DrawOverlay({ uid, cid }: { uid: string; cid: string; isMember?: boolean }) {
  const { draws, replayId, replay } = useLive();
  const reduced = usePrefersReducedMotion();
  const [dismissed, setDismissed] = useState(() => dismissedStore.get(uid, cid));
  useEffect(() => setDismissed(dismissedStore.get(uid, cid)), [uid, cid]);

  const active = useMemo(() => {
    if (replayId) return draws.find((d) => d.id === replayId) ?? null;
    for (let i = draws.length - 1; i >= 0; i--) if (!dismissed.has(draws[i].id)) return draws[i];
    return null;
  }, [draws, dismissed, replayId]);

  const [now, setNow] = useState(serverNow);
  const frame = useRef(0);
  const state = active ? wheelAt(active, now) : null;
  const revealed = state?.revealed ?? false;

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const t = serverNow();
      setNow(t);
      if (t < parseTs(active.reveal_at) + 50) {
        frame.current = reduced ? window.setTimeout(loop, 250) : requestAnimationFrame(loop);
      }
    };
    loop();
    return () => {
      alive = false;
      cancelAnimationFrame(frame.current);
      clearTimeout(frame.current);
    };
  }, [active, reduced]);

  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (revealed) closeRef.current?.focus();
  }, [revealed, active?.id]);

  const close = () => {
    if (!active || !revealed) return;
    const t = serverNow();
    const done = draws.filter((d) => wheelAt(d, t).revealed).map((d) => d.id);
    dismissedStore.add(uid, cid, [active.id, ...done]);
    setDismissed(dismissedStore.get(uid, cid));
    replay(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!active || !state) return null;
  const others = draws.filter((d) => d.id !== active.id && wheelAt(d, now).revealed);
  // Reduced motion: no spinning; the wheel stays still until the saved result is shown.
  const rotation = reduced ? (revealed ? state.rotation : 0) : state.rotation;

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="draw-title"
      data-draw-id={active.id}
      data-winner-id={revealed ? active.winner_id : undefined}
    >
      <div className="overlay-inner">
        <header className="overlay-head">
          <p className="overlay-kicker">จับรางวัลสด</p>
          <h2 id="draw-title">
            {active.prize_name} <span className="prize-chip">{baht(String(active.prize_baht))}</span>
          </h2>
        </header>

        <div className="wheel-wrap">
          <Wheel pool={active.pool} rotation={rotation} restRotation={finalRotation(active)} winnerId={active.winner_id} revealed={revealed} />
        </div>

        <div className="overlay-status" aria-live="polite">
          {revealed ? (
            <div className={`winner-card ${reduced ? "" : "pop"}`}>
              <p className="winner-kicker">ผู้โชคดี</p>
              <p className="winner-name">{active.winner_name}</p>
              {active.winner_team && <p className="winner-team">{active.winner_team}</p>}
              <p className="winner-prize">ได้รับเงินรางวัล {baht(String(active.prize_baht))}</p>
            </div>
          ) : (
            <p className="spinning-text">
              {reduced ? "กำลังสุ่มผู้โชคดี…" : "กำลังหมุน…"} <span className="countdown">{Math.ceil(state.msLeft / 1000)}</span>
            </p>
          )}
        </div>

        <p className="overlay-note">ยังบันทึกยอดขายได้ตามปกติ ยอดใหม่จะนับในการหมุนครั้งถัดไป</p>

        {others.length > 0 && (
          <details className="overlay-history">
            <summary>ผลรางวัลก่อนหน้า ({others.length})</summary>
            <ul>
              {others.map((d) => (
                <li key={d.id}>
                  <span>{d.prize_name} · {baht(String(d.prize_baht))}</span>
                  <strong>{d.winner_name}</strong>
                </li>
              ))}
            </ul>
          </details>
        )}

        <button ref={closeRef} className="btn btn-light overlay-close" onClick={close} disabled={!revealed}>
          {revealed ? "ปิดหน้าต่าง" : "รอประกาศผล…"}
        </button>
      </div>
    </div>
  );
}
