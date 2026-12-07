import { useEffect, useRef } from "react";
import { usePrefersReducedMotion } from "../live";

const COLORS = ["#d6453a", "#e9a21a", "#00a0a6", "#9367cf", "#47a34c"];

/** Shown only when the server's ticket count went up after a sale. */
export function Celebrate({ count, onDone }: { count: number; onDone: () => void }) {
  const reduced = usePrefersReducedMotion();
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    // Timer starts once per celebration; parent re-renders (live polling) must not restart it.
    const t = window.setTimeout(() => done.current(), reduced ? 3500 : 2800);
    return () => window.clearTimeout(t);
  }, [reduced, count]);
  return (
    <div className="celebrate" role="status" aria-live="assertive">
      {!reduced && (
        <div className="confetti" aria-hidden="true">
          {Array.from({ length: 28 }, (_, i) => (
            <i
              key={i}
              style={{
                left: `${(i * 37) % 100}%`,
                background: COLORS[i % COLORS.length],
                animationDelay: `${(i % 7) * 70}ms`,
                transform: `rotate(${(i * 47) % 360}deg)`,
              }}
            />
          ))}
        </div>
      )}
      <div className="celebrate-toast">
        <span className="celebrate-big">+{count}</span> ได้ตั๋วลุ้นโชคเพิ่ม {count} ใบ!
      </div>
    </div>
  );
}
