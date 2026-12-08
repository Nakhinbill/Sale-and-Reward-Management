import { baht } from "../lib/money";
import type { Standings } from "../lib/types";

const sinceFmt = new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeStyle: "short" });
/** "2026-12-08T17:11:57.056540+07:00" -> Thai date and time (microseconds trimmed for Date). */
export const sinceText = (iso: string) => sinceFmt.format(new Date(iso.replace(/(\.\d{3})\d+/, "$1")));

/** Same-ramp meter: the track is a lighter step of the fill's hue. */
export function Meter({ value, label, tone = "red" }: { value: number; label: string; tone?: "red" | "gold" | "good" }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 1000) / 10;
  return (
    <div className={`meter meter-${tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
      <div className="meter-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** The employee's balance, drawn like a raffle ticket: sales on the body, ticket count on the stub. */
export function TicketCard({ me }: { me: NonNullable<Standings["me"]> }) {
  const nextNo = me.tickets + 1;
  return (
    <section className="ticket" aria-label="ยอดขายและตั๋วของคุณ">
      <div className="ticket-body">
        <p className="eyebrow">ยอดขายสะสมของคุณ</p>
        <p className="hero-number" style={{ ["--chars" as string]: baht(me.total).length }}>{baht(me.total)}</p>
        <Meter value={me.step_progress} label={`ความคืบหน้าสู่ตั๋วใบที่ ${nextNo}`} />
        <p className="ticket-next">
          อีก <strong>{baht(me.remaining_to_next)}</strong> ได้ตั๋วใบที่ {nextNo}
          <span className="muted"> (ครบ {baht(me.next_ticket_at)})</span>
        </p>
        {me.excluded && <p className="muted small">ผู้จัดนำคุณออกจากวงล้อ ตั๋วของคุณจึงไม่ถูกนำไปจับรางวัล และไม่แสดงในอันดับยอดขาย</p>}
      </div>
      <div className="ticket-stub">
        <p className="stub-count">{me.tickets}</p>
        <p className="stub-label">ตั๋วลุ้นโชค</p>
      </div>
    </section>
  );
}

/**
 * Team goals: one bar up to the biggest goal with a marker per goal, and the prize each goal unlocks.
 * Unlocked states come only from the server (strictly over the goal). Hidden when no prize has a goal.
 */
export function BonusCard({ progress }: { progress: Standings["progress"] }) {
  const { goals } = progress;
  if (goals.length === 0) return null;
  const done = goals.filter((g) => g.unlocked).length;
  const all = done === goals.length;
  const next = goals.find((g) => !g.unlocked);
  // The bar never looks "full" while the server still says locked (e.g. exactly at the last goal).
  const ratio = all ? 1 : Math.min(progress.ratio, 0.995);
  return (
    <section className="card bonus">
      <div className="bonus-head">
        <p className="eyebrow">เป้ายอดรวมทีม ปลดล็อกรางวัลโบนัส</p>
        <span className={`status ${all ? "status-good" : "status-locked"}`}>
          <span aria-hidden="true">{all ? "✓" : "🔒"}</span> ปลดล็อกแล้ว {done}/{goals.length}
        </span>
      </div>
      <p className="bonus-total">
        ยอดรวมทุกคน <strong>{baht(progress.total)}</strong>
        {progress.target && <span className="muted"> / {baht(progress.target)}</span>}
      </p>
      {progress.since && <p className="muted small">เริ่มนับใหม่ตั้งแต่ {sinceText(progress.since)}</p>}
      <div className="goal-meter">
        <Meter value={ratio} tone={all ? "good" : "gold"} label="ความคืบหน้าเป้ายอดรวมทีม" />
        {goals.map((g) => (
          <span key={g.prize_no} className={`goal-mark ${g.unlocked ? "is-done" : ""}`} style={{ left: `${g.position * 100}%` }}
            aria-hidden="true" />
        ))}
      </div>
      <ul className="goal-list">
        {goals.map((g) => (
          <li key={g.prize_no} className={g.unlocked ? "is-done" : ""}>
            <span aria-hidden="true">{g.unlocked ? "✓" : "🔒"}</span>
            <span>เกิน {baht(g.goal!)}</span>
            <strong>{g.name} {baht(String(g.baht))}</strong>
          </li>
        ))}
      </ul>
      <p className="muted small">
        {next ? `ยอดรวมทุกคนต้องเกิน ${baht(next.goal!)} จึงจะปลดล็อก${next.name}` : "ปลดล็อกรางวัลโบนัสครบทุกเป้าแล้ว"}
      </p>
    </section>
  );
}
