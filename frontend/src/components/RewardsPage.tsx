import { useMemo, type ReactNode } from "react";
import { parseTs } from "../lib/clock";
import { baht } from "../lib/money";
import type { Draw, PoolEntry, Standings } from "../lib/types";
import { useLive, useServerNow, useStandings } from "../live";
import { prizeLabel } from "./DrawOverlay";
import { Meter } from "./Meters";
import { Wheel } from "./Wheel";

// Display copy only. The real values live in the database (draws.prize_baht and the standings view in
// db/001); a saved draw's own prize_baht always wins over these.
const PRIZES: { no: number; baht: string; icon: string }[] = [
  { no: 1, baht: "500", icon: "🥇" },
  { no: 2, baht: "300", icon: "🥈" },
  { no: 3, baht: "500", icon: "🎁" },
];
const PRIZE_TOTAL = "1300";
const FIRST_TICKET_AT = 25000;
const TICKET_STEP = 18000;
const LADDER = [1, 2, 3, 4].map((n) => ({ tickets: n, at: String(FIRST_TICKET_AT + (n - 1) * TICKET_STEP) }));

// Shown when nobody has a ticket yet, so the wheel is never empty.
const TEASER: PoolEntry[] = Array.from({ length: 8 }, (_, i) => ({ user_id: `teaser-${i}`, name: "คุณ?", tickets: 1 }));

/**
 * Showcase of what can be won: an idle wheel with everyone who holds tickets now, the three prizes and
 * how to get onto the wheel. Nothing here draws or decides anything; the live draw is DrawOverlay.
 */
export function RewardsPage({ cid, isMember, frozen }: { cid: string; isMember: boolean; frozen: boolean }) {
  const { live, draws, replay } = useLive();
  const now = useServerNow(1000);
  const { data, error } = useStandings(cid);
  const totalTickets = useWheelHolders(data).reduce((s, h) => s + h.tickets, 0);
  const closed = frozen || !!live?.frozen_at;
  const me = data?.me ?? null;
  const unlocked = data?.progress.bonus_unlocked ?? live?.bonus_unlocked ?? false;

  return (
    <div className="stack rewards">
      <RewardsHero data={data} error={error} />

      {isMember && me && (
        <section className="card my-chance">
          <div className="my-chance-row">
            <div>
              <p className="eyebrow">ตั๋วลุ้นโชคของคุณ</p>
              <p className="my-chance-count">
                {me.tickets} <span>ใบ</span>
              </p>
              {totalTickets > 0 && me.tickets > 0 && <p className="muted small">จากตั๋วทั้งหมด {totalTickets} ใบบนวงล้อ</p>}
            </div>
            <span className="my-chance-icon" aria-hidden="true">🎟️</span>
          </div>
          {!closed && (
            <>
              <Meter value={me.step_progress} label={`ความคืบหน้าสู่ตั๋วใบที่ ${me.tickets + 1}`} />
              <p className="ticket-next">
                {me.tickets === 0 ? (
                  <>อีก <strong>{baht(me.remaining_to_next)}</strong> ชื่อคุณจะขึ้นวงล้อ!</>
                ) : (
                  <>อีก <strong>{baht(me.remaining_to_next)}</strong> ได้ตั๋วใบที่ {me.tickets + 1} ช่องของคุณจะกว้างขึ้น</>
                )}
              </p>
              <a className="btn btn-primary btn-xl" href="#/sales">บันทึกยอดขาย เพิ่มโอกาส</a>
            </>
          )}
          {closed && <p className="muted small">ปิดรับยอดขายแล้ว ตั๋วของคุณถูกนับเรียบร้อย</p>}
        </section>
      )}

      <section className="card">
        <h2 className="section-title">{draws.length ? "รางวัลทั้งหมด" : "รางวัลที่รอคุณอยู่"}</h2>
        <ul className="prize-cards">
          {PRIZES.map((p) => (
            <PrizeCard
              key={p.no}
              prize={p}
              draw={draws.find((d) => d.prize_no === p.no)}
              now={now}
              locked={p.no === 3 && !unlocked}
              ratio={data?.progress.ratio ?? 0}
              onReplay={replay}
            />
          ))}
        </ul>
        <p className="muted small rewards-fine">ผู้ที่ได้รางวัลแล้วจะไม่ถูกสุ่มซ้ำ · สุ่มแบบถ่วงน้ำหนักตามจำนวนตั๋ว</p>
      </section>

      <section className="card">
        <h2 className="section-title">ขึ้นวงล้อได้อย่างไร</h2>
        <p className="muted small">ยอดขายสะสม ฿25,000 ได้ตั๋วใบแรก จากนั้นทุก ๆ ฿18,000 ได้เพิ่มอีก 1 ใบ</p>
        <ol className="ladder">
          {LADDER.map((s) => (
            <li key={s.tickets} className={me && me.tickets >= s.tickets ? "reached" : ""}>
              <span className="ladder-at">{baht(s.at)}</span>
              <span className="ladder-tickets">{"🎟️".repeat(s.tickets)}</span>
              <span className="ladder-count">{s.tickets} ใบ</span>
            </li>
          ))}
          <li className="ladder-more">
            <span className="ladder-at">+{baht(String(TICKET_STEP))}</span>
            <span className="ladder-tickets">…</span>
            <span className="ladder-count">+1 ใบ</span>
          </li>
        </ol>
      </section>
    </div>
  );
}

/** Everyone who holds at least one ticket, in the shape the wheel draws. */
function useWheelHolders(data: Standings | null): PoolEntry[] {
  return useMemo(
    () => (data?.rows ?? []).filter((r) => r.tickets > 0).map((r) => ({ user_id: r.user_id, name: r.display_name, tickets: r.tickets })),
    [data],
  );
}

/** The idle, slowly turning wheel with the prize total. `children` render under the caption. */
export function RewardsHero({ data, error, className = "", children }: {
  data: Standings | null;
  error: string | null;
  className?: string;
  children?: ReactNode;
}) {
  const holders = useWheelHolders(data);
  const totalTickets = holders.reduce((s, h) => s + h.tickets, 0);
  return (
    <section className={`rewards-hero ${className}`}>
      <p className="rewards-kicker">ลุ้นเงินรางวัลรวม</p>
      <p className="rewards-total">{baht(PRIZE_TOTAL)}</p>
      <p className="rewards-sub">3 รางวัล · หมุนวงล้อสดต่อหน้าทุกคน</p>
      <div className="rewards-wheel">
        <Wheel pool={holders.length ? holders : TEASER} rotation={0} restRotation={0} winnerId="" revealed={false} idle />
      </div>
      <p className="rewards-sub">
        {holders.length
          ? `ตอนนี้มี ${holders.length} คนบนวงล้อ · ตั๋วรวม ${totalTickets} ใบ`
          : data
            ? "ยังไม่มีใครได้ตั๋ว ชื่อแรกบนวงล้ออาจเป็นของคุณ!"
            : (error ?? "กำลังโหลด…")}
      </p>
      <p className="rewards-note">ตัวอย่างวงล้อ · ตั๋วยิ่งมาก ช่องของคุณยิ่งกว้าง</p>
      {children}
    </section>
  );
}

type PrizeProps = {
  prize: (typeof PRIZES)[number];
  draw: Draw | undefined;
  now: number;
  locked: boolean;
  ratio: number;
  onReplay: (id: string) => void;
};

function PrizeCard({ prize, draw, now, locked, ratio, onReplay }: PrizeProps) {
  const revealed = draw ? now >= parseTs(draw.reveal_at) : false;
  const amount = baht(draw ? String(draw.prize_baht) : prize.baht);
  const state = draw ? (revealed ? "won" : "spinning") : locked ? "locked" : "open";
  return (
    <li className={`prize-card prize-${prize.no} is-${state}`}>
      <span className="prize-icon" aria-hidden="true">{state === "locked" ? "🔒" : prize.icon}</span>
      <div className="prize-body">
        <p className="prize-name">{prizeLabel(prize.no)}</p>
        <p className="prize-amount">{amount}</p>
        {state === "won" && draw && (
          <p className="prize-state">
            ผู้โชคดี <strong>{draw.winner_name}</strong>{" "}
            <button className="linklike" onClick={() => onReplay(draw.id)}>ดูวงล้อ</button>
          </p>
        )}
        {state === "spinning" && <p className="prize-state">กำลังหมุน…</p>}
        {state === "open" && <p className="prize-state">{prize.no === 3 ? "ปลดล็อกแล้ว! รอจับรางวัล" : "รอจับรางวัล"}</p>}
        {state === "locked" && (
          <>
            <p className="prize-state">ปลดล็อกเมื่อยอดรวมทุกคนเกิน ฿400,000</p>
            <Meter value={Math.min(ratio, 0.995)} tone="gold" label="ความคืบหน้ารางวัลโบนัส" />
          </>
        )}
      </div>
    </li>
  );
}
