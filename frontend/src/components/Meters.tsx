import { baht } from "../lib/money";
import type { Standings } from "../lib/types";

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
      </div>
      <div className="ticket-stub">
        <p className="stub-count">{me.tickets}</p>
        <p className="stub-label">ตั๋วลุ้นโชค</p>
      </div>
    </section>
  );
}

/** Team-wide bonus. Unlocked state comes only from the server's boolean (strictly over ฿400,000). */
export function BonusCard({ progress }: { progress: Standings["progress"] }) {
  const unlocked = progress.bonus_unlocked;
  // The bar never looks "full" while the server still says locked (e.g. exactly ฿400,000).
  const ratio = unlocked ? 1 : Math.min(progress.ratio, 0.995);
  return (
    <section className="card bonus">
      <div className="bonus-head">
        <p className="eyebrow">รางวัลโบนัส ฿500 (รางวัลที่ 3)</p>
        <span className={`status ${unlocked ? "status-good" : "status-locked"}`}>
          <span aria-hidden="true">{unlocked ? "✓" : "🔒"}</span> {unlocked ? "ปลดล็อกแล้ว" : "ยังล็อกอยู่"}
        </span>
      </div>
      <p className="bonus-total">
        ยอดรวมทุกคน <strong>{baht(progress.total)}</strong> <span className="muted">/ {baht(progress.target)}</span>
      </p>
      <Meter value={ratio} tone={unlocked ? "good" : "gold"} label="ความคืบหน้ารางวัลโบนัส" />
      <p className="muted small">
        {unlocked ? "ยอดรวมเกิน ฿400,000 แล้ว จะมีการจับรางวัลที่ 3" : "ต้องมียอดรวมทุกคน เกิน ฿400,000 จึงจะปลดล็อก"}
      </p>
    </section>
  );
}
