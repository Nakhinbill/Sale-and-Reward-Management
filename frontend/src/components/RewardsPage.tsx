import { useMemo, type ReactNode } from "react";
import { parseTs } from "../lib/clock";
import { baht } from "../lib/money";
import type { Draw, PoolEntry, PrizeRule, Rules, Standings } from "../lib/types";
import { useLive, useServerNow, useStandings } from "../live";
import { Meter } from "./Meters";
import { Wheel } from "./Wheel";

// Prizes and the ticket price come from the campaign's rules (organizer-editable, db/006); a saved draw's
// own prize_name / prize_baht always win over the current list.
const MEDALS = ["🥇", "🥈", "🥉"];
const prizeIcon = (p: PrizeRule, i: number) => (p.goal ? "🎁" : MEDALS[i] ?? "🎉");

/** Whole baht string for display, from exact decimal strings ("25000.00" + 3 × "18000.00"). */
function addBaht(a: string, b: string, times = 1): string {
  const cents = (s: string) => {
    const [i, f = ""] = s.split(".");
    return BigInt(i) * 100n + BigInt((f + "00").slice(0, 2));
  };
  const v = cents(a) + cents(b) * BigInt(times);
  return `${v / 100n}.${String(v % 100n).padStart(2, "0")}`;
}

function ladder(rules: Rules | undefined) {
  if (!rules) return [];
  return [1, 2, 3, 4].map((n) => ({ tickets: n, at: addBaht(rules.first_ticket_at, rules.ticket_step, n - 1) }));
}

/** The prize list as shown: saved draws first win over the current rules for their prize number. */
export function shownPrizes(rules: Rules | undefined, draws: Draw[]) {
  const n = Math.max(rules?.prizes.length ?? 0, draws.length ? draws[draws.length - 1].prize_no : 0);
  return Array.from({ length: n }, (_, i) => {
    const rule = rules?.prizes.find((p) => p.prize_no === i + 1);
    const draw = draws.find((d) => d.prize_no === i + 1);
    return { no: i + 1, rule, draw, name: draw?.prize_name ?? rule?.name ?? "", baht: draw?.prize_baht ?? rule?.baht ?? 0 };
  });
}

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
  const rules = live?.rules;
  const prizes = shownPrizes(rules, draws);
  const steps = ladder(rules);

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
          {prizes.map((p, i) => {
            const goal = data?.progress.goals.find((g) => g.prize_no === p.no);
            return (
              <PrizeCard
                key={p.no}
                no={p.no}
                name={p.name}
                amount={p.baht}
                icon={p.rule ? prizeIcon(p.rule, i) : "🎉"}
                rule={p.rule}
                draw={p.draw}
                now={now}
                // Share of this prize's goal reached: the bar runs to the biggest goal, at `position`.
                ratio={goal ? Math.min(1, (data?.progress.ratio ?? 0) / goal.position) : 0}
                onReplay={replay}
              />
            );
          })}
        </ul>
        <p className="muted small rewards-fine">ผู้ที่ได้รางวัลแล้วจะไม่ถูกสุ่มซ้ำ · สุ่มแบบถ่วงน้ำหนักตามจำนวนตั๋ว</p>
      </section>

      <section className="card">
        <h2 className="section-title">ขึ้นวงล้อได้อย่างไร</h2>
        {rules && (
          <p className="muted small">
            ยอดขายสะสม {baht(rules.first_ticket_at)} ได้ตั๋วใบแรก จากนั้นทุก ๆ {baht(rules.ticket_step)} ได้เพิ่มอีก 1 ใบ
          </p>
        )}
        <ol className="ladder">
          {steps.map((s) => (
            <li key={s.tickets} className={me && me.tickets >= s.tickets ? "reached" : ""}>
              <span className="ladder-at">{baht(s.at)}</span>
              <span className="ladder-tickets">{"🎟️".repeat(s.tickets)}</span>
              <span className="ladder-count">{s.tickets} ใบ</span>
            </li>
          ))}
          <li className="ladder-more">
            <span className="ladder-at">+{baht(rules?.ticket_step ?? "0")}</span>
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
    () =>
      (data?.rows ?? [])
        .filter((r) => r.tickets > 0 && !r.excluded)
        .map((r) => ({ user_id: r.user_id, name: r.display_name, tickets: r.tickets })),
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
  const { live, draws } = useLive();
  const holders = useWheelHolders(data);
  const totalTickets = holders.reduce((s, h) => s + h.tickets, 0);
  const prizes = shownPrizes(live?.rules, draws);
  const prizeTotal = prizes.reduce((s, p) => s + p.baht, 0);
  return (
    <section className={`rewards-hero ${className}`}>
      <p className="rewards-kicker">ลุ้นเงินรางวัลรวม</p>
      <p className="rewards-total">{live ? baht(String(prizeTotal)) : "…"}</p>
      <p className="rewards-sub">{prizes.length} รางวัล · หมุนวงล้อสดต่อหน้าทุกคน</p>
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
  no: number;
  name: string;
  amount: number;
  icon: string;
  rule: PrizeRule | undefined;
  draw: Draw | undefined;
  now: number;
  ratio: number;
  onReplay: (id: string) => void;
};

function PrizeCard({ no, name, amount, icon, rule, draw, now, ratio, onReplay }: PrizeProps) {
  const revealed = draw ? now >= parseTs(draw.reveal_at) : false;
  const locked = !!rule && !rule.unlocked;
  const state = draw ? (revealed ? "won" : "spinning") : locked ? "locked" : "open";
  return (
    <li className={`prize-card prize-${no} is-${state}`}>
      <span className="prize-icon" aria-hidden="true">{state === "locked" ? "🔒" : icon}</span>
      <div className="prize-body">
        <p className="prize-name">{name}</p>
        <p className="prize-amount">{baht(String(amount))}</p>
        {state === "won" && draw && (
          <p className="prize-state">
            ผู้โชคดี <strong>{draw.winner_name}</strong>{" "}
            <button className="linklike" onClick={() => onReplay(draw.id)}>ดูวงล้อ</button>
          </p>
        )}
        {state === "spinning" && <p className="prize-state">กำลังหมุน…</p>}
        {state === "open" && <p className="prize-state">{rule?.goal ? "ปลดล็อกแล้ว! รอจับรางวัล" : "รอจับรางวัล"}</p>}
        {state === "locked" && rule?.goal && (
          <>
            <p className="prize-state">ปลดล็อกเมื่อยอดรวมทุกคนเกิน {baht(rule.goal)}</p>
            <Meter value={Math.min(ratio, 0.995)} tone="gold" label={`ความคืบหน้า${name}`} />
          </>
        )}
      </div>
    </li>
  );
}
