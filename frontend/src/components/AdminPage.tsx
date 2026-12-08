import { useEffect, useState, type FormEvent } from "react";
import { AmbiguousError, api, errorText } from "../lib/api";
import { parseTs } from "../lib/clock";
import { baht, parseAmountInput } from "../lib/money";
import type { Campaign, Eligible, Live, Member, Rules, RulesInput } from "../lib/types";
import { useLive, useServerNow } from "../live";
import { prizeLabel } from "./DrawOverlay";
import { sinceText } from "./Meters";
import { shownPrizes } from "./RewardsPage";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Roster({ cid, frozen, myId }: { cid: string; frozen: boolean; myId: string }) {
  const { version, refresh, adopt } = useLive();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [form, setForm] = useState({ user_id: "", display_name: "", team: "" });
  const [busy, setBusy] = useState(false);
  const [toggling, setToggling] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Take anyone (also people without a ticket yet, e.g. a test account) out of the wheel and the team total.
  const toggleOut = async (m: Member) => {
    if (toggling) return;
    setToggling(m.user_id);
    setMsg(null);
    try {
      const r = await api.setExcluded(cid, m.user_id, !m.excluded);
      adopt(r.live);
      setMembers((await api.members(cid)).members);
    } catch (err) {
      setMsg({ ok: false, text: `${m.display_name}: ${errorText(err)}` });
      refresh();
    } finally {
      setToggling(null);
    }
  };

  useEffect(() => {
    let alive = true;
    api.members(cid).then((r) => alive && setMembers(r.members), (e) => alive && setMsg({ ok: false, text: errorText(e) }));
    return () => {
      alive = false;
    };
  }, [cid, version]);

  const teams = [...new Set((members ?? []).map((m) => m.team).filter(Boolean))];
  const valid = UUID_RE.test(form.user_id.trim()) && form.display_name.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.setMember(cid, form.user_id.trim().toLowerCase(), form.display_name.trim(), form.team.trim());
      const team = form.team.trim();
      setMsg({ ok: true, text: `บันทึก ${form.display_name.trim()}${team ? ` (${team})` : ""} แล้ว` });
      setForm({ user_id: "", display_name: "", team: form.team });
      setMembers((await api.members(cid)).members);
      refresh();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card roster">
      <h2 className="section-title">รายชื่อพนักงานและทีม</h2>
      {frozen ? (
        <p className="notice">เริ่มจับรางวัลแล้ว จึงเพิ่มหรือแก้ไขรายชื่อไม่ได้</p>
      ) : (
        <form className="roster-form" onSubmit={submit}>
          <label className="field-label" htmlFor="uid">Auth UUID ของพนักงาน</label>
          <input id="uid" className="input mono" value={form.user_id} spellCheck={false} autoComplete="off"
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            onChange={(e) => setForm({ ...form, user_id: e.target.value })} />
          <p className="field-help">
            พนักงานที่สมัครเองจะเข้าแคมเปญอัตโนมัติ กดที่รายชื่อด้านล่างเพื่อแก้ไขชื่อหรือทีม
            (เพิ่มบัญชีที่สร้างใน Supabase Dashboard › Authentication › Users ได้ด้วย UUID)
            {" "}
            <button type="button" className="linklike" onClick={() => setForm({ ...form, user_id: myId })}>ใช้รหัสของฉัน</button>
          </p>
          <div className="grid-2">
            <div>
              <label className="field-label" htmlFor="dname">ชื่อที่แสดง</label>
              <input id="dname" className="input" maxLength={80} value={form.display_name}
                onChange={(e) => setForm({ ...form, display_name: e.target.value })} placeholder="เช่น สมหญิง ใจดี" />
            </div>
            <div>
              <label className="field-label" htmlFor="team">ทีม (ไม่บังคับ)</label>
              <input id="team" className="input" maxLength={60} list="teams" value={form.team}
                onChange={(e) => setForm({ ...form, team: e.target.value })} placeholder="เช่น ทีมกรุงเทพฯ" />
              <datalist id="teams">{teams.map((t) => <option key={t} value={t} />)}</datalist>
            </div>
          </div>
          <button className="btn btn-dark" disabled={!valid || busy}>{busy ? "กำลังบันทึก…" : "เพิ่ม / แก้ไขรายชื่อ"}</button>
        </form>
      )}
      {msg && <p className={msg.ok ? "field-ok" : "field-error"} role="status">{msg.text}</p>}
      {members && members.length > 0 && (
        <table className="board compact">
          <thead>
            <tr><th>ชื่อ / ทีม</th><th className="num">ยอดขาย</th><th className="num">ตั๋ว</th><th className="num">วงล้อ</th></tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.user_id} onClick={() => !frozen && setForm({ user_id: m.user_id, display_name: m.display_name, team: m.team })}
                className={`${frozen ? "" : "clickable"} ${m.excluded ? "is-out" : ""}`} title={m.user_id}>
                <td className="who">
                  <span className="who-name">{m.display_name}</span>
                  {m.excluded && <span className="out-tag">ไม่ร่วมลุ้น</span>}
                  {m.team && <span className="who-team">{m.team}</span>}
                </td>
                <td className="num">{baht(m.total)}</td>
                <td className="num">{m.tickets}</td>
                <td className="num">
                  <button type="button" className="btn btn-ghost btn-sm" disabled={toggling != null}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleOut(m);
                    }}>
                    {toggling === m.user_id ? "…" : m.excluded ? "นำกลับ" : "นำออก"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {members && members.some((m) => m.excluded) && (
        <p className="muted small">
          คนที่ถูกนำออกจะไม่อยู่ในวงล้อ และยอดขายของเขาจะไม่นับรวมในยอดรวมทีม (เป้ารางวัลโบนัส)
          แต่ยังมีชื่อในอันดับและใบเสร็จตามเดิม
        </p>
      )}
      {members && members.length === 0 && <p className="muted">ยังไม่มีรายชื่อ</p>}
    </section>
  );
}

function stateText(state: string, live: Live): string | null {
  switch (state) {
    case "no_eligible":
      return `ยังไม่มีผู้มีสิทธิ์ (ต้องมียอดขายอย่างน้อย ${baht(live.rules.first_ticket_at)} จึงได้ตั๋วใบแรก และไม่ถูกนำออกจากวงล้อ) ยังรับยอดขายตามปกติ`;
    case "all_won":
      return "ผู้มีสิทธิ์ทุกคนได้รับรางวัลหรือถูกนำออกจากวงล้อแล้ว ปุ่มหมุนจะใช้ได้อีกเมื่อมีคนได้ตั๋วเพิ่ม";
    case "bonus_locked":
      return `${live.next.prize_name ?? "รางวัลถัดไป"} รอปลดล็อก: ยอดรวมทีมต้องเกิน ${baht(live.next.goal ?? "0")} `
        + `(ตอนนี้ ${baht(live.total)}) ยังรับยอดขายอยู่ ถึงเป้าเมื่อไรก็หมุนได้ทันที`;
    case "complete":
      return `จับรางวัลครบทั้ง ${live.draws.length} รางวัลแล้ว เพิ่มรางวัลได้ที่ "ตั้งค่ารางวัลและตั๋ว"`;
    default:
      return null;
  }
}

function DrawPanel({ cid }: { cid: string }) {
  const { live, draws, version, announce, adopt, refresh } = useLive();
  const now = useServerNow(250);
  const [eligible, setEligible] = useState<{ eligible: Eligible[]; total_tickets: number; excluded: Eligible[] } | null>(null);
  const [toggling, setToggling] = useState<string | null>(null); // user_id being taken out / put back
  const [exMsg, setExMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unsure, setUnsure] = useState<number | null>(null); // prize sent with an unknown outcome
  const [msg, setMsg] = useState<string | null>(null);
  const [resetting, setResetting] = useState<"idle" | "confirm" | "busy">("idle");
  const [resetMsg, setResetMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api.eligible(cid).then((r) => alive && setEligible(r), () => undefined);
    return () => {
      alive = false;
    };
  }, [cid, version]);

  useEffect(() => {
    if (unsure != null && draws.some((d) => d.prize_no === unsure)) setUnsure(null); // the poll resolved it
  }, [draws, unsure]);

  if (!live) return <section className="card"><p className="muted">กำลังโหลด…</p></section>;

  let { state } = live.next;
  const waitMs = live.next.available_at ? parseTs(live.next.available_at) - now : 0;
  if (state === "revealing" && waitMs <= 0) state = "ready";
  // The prize number shown on screen is the one sent, including on retry.
  const displayedPrize = unsure ?? live.next.prize_no;
  const canSpin = (state === "ready" || unsure != null) && !busy && displayedPrize != null && waitMs <= 0;

  const spin = async () => {
    if (!canSpin || displayedPrize == null) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.spin(cid, displayedPrize);
      setUnsure(null);
      announce(r.draw, r.live);
    } catch (err) {
      if (err instanceof AmbiguousError) setUnsure(displayedPrize);
      else {
        setUnsure(null);
        setMsg(errorText(err));
      }
      refresh();
    } finally {
      setBusy(false);
    }
  };

  // Take someone out of (or back into) the wheel for the next spins. Idempotent, so a retry is safe.
  const setExcluded = async (person: Eligible, excluded: boolean) => {
    if (toggling) return;
    setToggling(person.user_id);
    setExMsg(null);
    try {
      const r = await api.setExcluded(cid, person.user_id, excluded);
      adopt(r.live);
      setEligible(await api.eligible(cid));
    } catch (err) {
      setExMsg(`${person.display_name}: ${errorText(err)}`);
      refresh();
    } finally {
      setToggling(null);
    }
  };

  const wheelRunning = draws.some((d) => parseTs(d.reveal_at) > now);
  const canReset = draws.length > 0 && !wheelRunning && !busy && resetting !== "busy";

  const resetDraws = async () => {
    if (!canReset) return;
    if (resetting !== "confirm") return setResetting("confirm");
    setResetting("busy");
    setResetMsg(null);
    setMsg(null);
    try {
      const r = await api.resetDraws(cid);
      setUnsure(null);
      adopt(r.live);
      setResetMsg({ ok: true, text: `รีเซ็ตแล้ว ล้างผลการจับรางวัล ${r.cleared} รายการ` });
    } catch (err) {
      setResetMsg({
        ok: false,
        text: err instanceof AmbiguousError ? `${errorText(err)} กดรีเซ็ตอีกครั้งได้อย่างปลอดภัย` : errorText(err),
      });
      refresh();
    } finally {
      setResetting("idle");
    }
  };

  const prizes = shownPrizes(live.rules, draws);
  const displayedRule = live.rules.prizes.find((p) => p.prize_no === displayedPrize);
  const total = eligible?.total_tickets ?? 0;
  const text = stateText(state, live);

  return (
    <section className="card draw-panel">
      <h2 className="section-title">จับรางวัล</h2>
      <p className="muted small">ยอดรวมทีมที่นับเป้า {baht(live.total)} · ยังรับยอดขายระหว่างและหลังหมุน ยอดใหม่นับในการหมุนครั้งถัดไป</p>
      <ol className="prize-steps">
        {prizes.map(({ no, rule, draw, name, baht: amount }) => {
          const revealed = draw && now >= parseTs(draw.reveal_at);
          const locked = !draw && !!rule && !rule.unlocked;
          const isNext = !draw && no === live.next.prize_no;
          return (
            <li key={no} className={`${draw ? "done" : ""} ${isNext ? "next" : ""} ${locked ? "locked" : ""}`}>
              <span className="step-name">{name}</span>
              <span className="step-baht">{baht(String(amount))}</span>
              <span className="step-state">
                {draw
                  ? (revealed ? draw.winner_name : "กำลังหมุน…")
                  : locked ? `🔒 ต้องเกินยอด ${baht(rule!.goal!)}` : isNext ? "ถัดไป" : "—"}
              </span>
            </li>
          );
        })}
      </ol>

      {displayedPrize != null && (state === "ready" || state === "revealing" || unsure != null) && (
        <div className="current-prize">
          <p className="eyebrow">รางวัลที่กำลังจะหมุน</p>
          <p className="current-prize-name">
            {displayedRule?.name ?? prizeLabel(displayedPrize, live)} · {baht(String(displayedRule?.baht ?? live.next.prize_baht ?? 0))}
          </p>
        </div>
      )}

      {eligible && eligible.eligible.length > 0 && state !== "complete" && (
        <>
          <h3 className="sub-title">ผู้มีสิทธิ์ลุ้น {eligible.eligible.length} คน · {total} ตั๋ว</h3>
          <table className="board compact">
            <thead><tr><th>ชื่อ / ทีม</th><th className="num">ตั๋ว</th><th className="num">โอกาส</th><th aria-label="นำออก" /></tr></thead>
            <tbody>
              {eligible.eligible.map((e) => (
                <tr key={e.user_id}>
                  <td className="who"><span className="who-name">{e.display_name}</span>{e.team && <span className="who-team">{e.team}</span>}</td>
                  <td className="num">{e.tickets}</td>
                  <td className="num">{total ? `${((e.tickets / total) * 100).toFixed(1)}%` : "-"}</td>
                  <td className="num">
                    <button type="button" className="btn-x" disabled={toggling != null}
                      title={`นำ ${e.display_name} ออกจากวงล้อ`} aria-label={`นำ ${e.display_name} ออกจากวงล้อ`}
                      onClick={() => setExcluded(e, true)}>
                      {toggling === e.user_id ? "…" : "✕"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            ผู้ที่ได้รางวัลแล้วจะไม่มีสิทธิ์ในรางวัลถัดไป · ระบบสุ่มที่ฐานข้อมูลตามจำนวนตั๋ว · กด ✕ เพื่อนำผู้ที่ไม่เกี่ยวข้องออกจากวงล้อ
            (ยอดขายของเขาจะไม่นับรวมในยอดรวมทีมด้วย)
          </p>
        </>
      )}

      {eligible && eligible.excluded.length > 0 && state !== "complete" && (
        <div className="excluded">
          <h3 className="sub-title">นำออกจากวงล้อแล้ว {eligible.excluded.length} คน</h3>
          <ul className="excluded-list">
            {eligible.excluded.map((e) => (
              <li key={e.user_id}>
                <span className="who"><span className="who-name">{e.display_name}</span><span className="who-team">{e.team ? `${e.team} · ` : ""}{e.tickets} ตั๋ว</span></span>
                <button type="button" className="btn btn-ghost btn-sm" disabled={toggling != null} onClick={() => setExcluded(e, false)}>
                  {toggling === e.user_id ? "กำลังบันทึก…" : "นำกลับเข้าวงล้อ"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {exMsg && <p className="field-error" role="alert">{exMsg}</p>}

      {text && unsure == null && <p className="notice" role="status">{text}</p>}
      {state === "revealing" && waitMs > 0 && <p className="notice">รอวงล้อหยุดก่อน อีก {Math.ceil(waitMs / 1000)} วินาที</p>}
      {unsure != null && (
        <p className="notice notice-warn" role="alert">
          ยังไม่ทราบผลการหมุน{prizeLabel(unsure, live)} กดหมุนอีกครั้งได้อย่างปลอดภัย ระบบจะส่ง{prizeLabel(unsure, live)}เดิม และไม่หมุนซ้ำถ้าบันทึกไปแล้ว
        </p>
      )}
      {msg && <p className="field-error" role="alert">{msg}</p>}

      <button className="btn btn-primary btn-xl spin-btn" onClick={spin} disabled={!canSpin}>
        {busy ? "กำลังหมุน…" : unsure != null ? `หมุนวงล้อ (ลองอีกครั้ง ${prizeLabel(unsure, live)})` : "หมุนวงล้อ"}
      </button>

      {(draws.length > 0 || resetMsg) && (
        <div className="reset-draws">
          {resetting === "confirm" ? (
            <div className="confirm">
              <p>
                <strong>ยืนยันรีเซ็ตการจับรางวัล?</strong> ผลรางวัลทั้งหมด ({draws.length} รายการ) จะถูกล้าง
                ทุกคนกลับมามีสิทธิ์ลุ้นอีกครั้ง และเริ่มหมุนใหม่จาก{prizeLabel(1, live)}
              </p>
              <div className="row">
                <button className="btn btn-dark" onClick={resetDraws} disabled={!canReset}>รีเซ็ต</button>
                <button className="btn btn-ghost" onClick={() => setResetting("idle")}>ยกเลิก</button>
              </div>
            </div>
          ) : (
            draws.length > 0 && (
              <button className="btn btn-ghost" onClick={resetDraws} disabled={!canReset}>
                {resetting === "busy" ? "กำลังรีเซ็ต…" : "รีเซ็ตการจับรางวัล"}
              </button>
            )
          )}
          {wheelRunning && draws.length > 0 && <p className="muted small">รีเซ็ตได้หลังวงล้อหยุด</p>}
          {resetMsg && <p className={resetMsg.ok ? "field-ok" : "field-error"} role="status">{resetMsg.text}</p>}
        </div>
      )}
    </section>
  );
}

type PrizeDraft = { key: number; name: string; baht: string; goal: string };
type RulesDraft = { first: string; step: string; prizes: PrizeDraft[] };

let draftKey = 0;
const plain = (amount: string) => amount.replace(/\.00$/, "");
const toDraft = (r: Rules): RulesDraft => ({
  first: plain(r.first_ticket_at),
  step: plain(r.ticket_step),
  prizes: r.prizes.map((p) => ({ key: ++draftKey, name: p.name, baht: String(p.baht), goal: p.goal ? plain(p.goal) : "" })),
});
/** Whole baht as typed ("1,500" ok) -> number, or null. */
const wholeBaht = (s: string) => {
  const t = s.replace(/[\s,]/g, "");
  return /^[1-9]\d{0,8}$/.test(t) && Number(t) <= 100_000_000 ? Number(t) : null;
};
const asNumber = (s: string) => Number(s.replace(/[\s,]/g, ""));

/** Validate the form; returns the API body or the first problem in Thai. */
function checkDraft(d: RulesDraft): { ok: true; body: RulesInput } | { ok: false; error: string } {
  const first = parseAmountInput(d.first);
  if (!first.ok) return { ok: false, error: `ยอดขายสำหรับตั๋วใบแรก: ${first.error}` };
  const step = parseAmountInput(d.step);
  if (!step.ok) return { ok: false, error: `ยอดขายต่อตั๋วเพิ่ม: ${step.error}` };
  if (d.prizes.length === 0) return { ok: false, error: "ต้องมีรางวัลอย่างน้อย 1 รางวัล" };
  const prizes: RulesInput["prizes"] = [];
  for (const [i, p] of d.prizes.entries()) {
    const label = `รางวัลแถวที่ ${i + 1}`;
    if (!p.name.trim()) return { ok: false, error: `${label}: ใส่ชื่อรางวัล` };
    const amount = wholeBaht(p.baht);
    if (amount == null) return { ok: false, error: `${label}: เงินรางวัลต้องเป็นจำนวนเต็มบาทที่มากกว่า 0` };
    let goal: string | null = null;
    if (p.goal.trim()) {
      const g = parseAmountInput(p.goal);
      if (!g.ok) return { ok: false, error: `${label} (เป้ายอดรวม): ${g.error}` };
      goal = g.value;
    }
    prizes.push({ name: p.name.trim(), baht: amount, goal });
  }
  return { ok: true, body: { first_ticket_at: first.value, ticket_step: step.value, prizes } };
}

/**
 * Ticket price and the prize list (name, amount, optional team-total goal). Editable at any time; a prize
 * that was already drawn keeps the amount it was drawn with, so its row is read-only here.
 */
function RulesPanel({ cid }: { cid: string }) {
  const { live, draws, adopt, refresh } = useLive();
  const [draft, setDraft] = useState<RulesDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const rulesKey = live ? JSON.stringify(live.rules) : "";

  // Follow the saved rules (e.g. changed from another device) until the organizer starts editing.
  useEffect(() => {
    if (live && !dirty) setDraft(toDraft(live.rules));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulesKey, dirty]);

  if (!live || !draft) return null;
  const drawn = draws.length ? draws[draws.length - 1].prize_no : 0; // rows 1..drawn are already drawn

  const edit = (next: RulesDraft) => {
    setDraft(next);
    setDirty(true);
    setMsg(null);
  };
  const setPrize = (i: number, patch: Partial<PrizeDraft>) =>
    edit({ ...draft, prizes: draft.prizes.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const move = (i: number, by: number) => {
    const list = [...draft.prizes];
    [list[i], list[i + by]] = [list[i + by], list[i]];
    edit({ ...draft, prizes: list });
  };
  const remove = (i: number) => edit({ ...draft, prizes: draft.prizes.filter((_, j) => j !== i) });
  const add = (withGoal: boolean) => {
    const goals = draft.prizes.map((p) => asNumber(p.goal)).filter((g) => g > 0);
    const last = goals[goals.length - 1] ?? 0;
    const gap = goals.length > 1 ? last - goals[goals.length - 2] : last || 200000;
    const n = draft.prizes.length + 1;
    const bonusNo = goals.length + 1;
    edit({
      ...draft,
      prizes: [...draft.prizes, withGoal
        ? { key: ++draftKey, name: `รางวัลโบนัส ${bonusNo}`, baht: "500", goal: String(last + (gap > 0 ? gap : 200000)) }
        : { key: ++draftKey, name: `รางวัลที่ ${n}`, baht: "500", goal: "" }],
    });
  };

  const goals = draft.prizes.map((p) => asNumber(p.goal)).filter((g) => g > 0);
  const unordered = goals.some((g, i) => i > 0 && g < goals[i - 1]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const checked = checkDraft(draft);
    if (!checked.ok) return setMsg({ ok: false, text: checked.error });
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.setRules(cid, checked.body);
      adopt(r.live);
      setDraft(toDraft(r.live.rules));
      setDirty(false);
      setMsg({ ok: true, text: "บันทึกแล้ว มีผลตั้งแต่การหมุนครั้งถัดไป" });
    } catch (err) {
      setMsg({
        ok: false,
        text: err instanceof AmbiguousError ? `${errorText(err)} กดบันทึกอีกครั้งได้อย่างปลอดภัย` : errorText(err),
      });
      refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card rules-panel">
      <h2 className="section-title">ตั้งค่ารางวัลและตั๋ว</h2>
      <p className="muted small">เปลี่ยนได้ตลอดเวลา มีผลตั้งแต่การหมุนครั้งถัดไป รางวัลที่จับไปแล้วใช้ชื่อและเงินรางวัลเดิม</p>
      <form onSubmit={save} noValidate>
        <h3 className="sub-title">ราคาตั๋ว</h3>
        <div className="grid-2">
          <div>
            <label className="field-label" htmlFor="first-ticket">ยอดขายสะสมที่ได้ตั๋วใบแรก (฿)</label>
            <input id="first-ticket" className="input" inputMode="decimal" value={draft.first}
              onChange={(e) => edit({ ...draft, first: e.target.value })} />
          </div>
          <div>
            <label className="field-label" htmlFor="ticket-step">จากนั้นทุก ๆ (฿) ได้ตั๋วเพิ่ม 1 ใบ</label>
            <input id="ticket-step" className="input" inputMode="decimal" value={draft.step}
              onChange={(e) => edit({ ...draft, step: e.target.value })} />
          </div>
        </div>

        <h3 className="sub-title">รางวัล (จับตามลำดับจากบนลงล่าง)</h3>
        <p className="muted small">
          เว้นช่อง "เป้ายอดรวม" ว่างไว้ ถ้ารางวัลนั้นหมุนได้เลย ถ้าใส่เป้า รางวัลนั้นจะหมุนได้เมื่อยอดรวมทีมเกินเป้า
          เช่น โบนัส 1 ที่ ฿200,000 แล้วโบนัส 2 ที่ ฿400,000
        </p>
        <ol className="prize-edit-list">
          {draft.prizes.map((p, i) => {
            const isDrawn = i < drawn;
            const draw = isDrawn ? draws.find((d) => d.prize_no === i + 1) : undefined;
            return (
              <li key={p.key} className={`prize-edit ${isDrawn ? "is-drawn" : ""}`}>
                <span className="prize-edit-no">{i + 1}</span>
                <input className="input prize-edit-name" aria-label={`ชื่อรางวัลที่ ${i + 1}`} maxLength={60} value={p.name}
                  disabled={isDrawn} onChange={(e) => setPrize(i, { name: e.target.value })} />
                <label className="prize-edit-field prize-edit-baht">
                  <span>เงินรางวัล ฿</span>
                  <input className="input" inputMode="numeric" value={p.baht} disabled={isDrawn}
                    onChange={(e) => setPrize(i, { baht: e.target.value })} />
                </label>
                <label className="prize-edit-field prize-edit-goal">
                  <span>เป้ายอดรวม ฿ (ไม่บังคับ)</span>
                  <input className="input" inputMode="decimal" placeholder="ไม่มีเป้า" value={p.goal} disabled={isDrawn}
                    onChange={(e) => setPrize(i, { goal: e.target.value })} />
                </label>
                {isDrawn ? (
                  <span className="prize-edit-drawn"
                    title={draw ? `จับแล้ว: ${draw.prize_name} ${baht(String(draw.prize_baht))} · ${draw.winner_name}` : "จับแล้ว"}>
                    ✓ จับแล้ว
                  </span>
                ) : (
                  <span className="prize-edit-actions">
                    <button type="button" className="btn btn-ghost btn-sm" aria-label="เลื่อนขึ้น" disabled={i <= drawn}
                      onClick={() => move(i, -1)}>↑</button>
                    <button type="button" className="btn btn-ghost btn-sm" aria-label="เลื่อนลง"
                      disabled={i === draft.prizes.length - 1} onClick={() => move(i, 1)}>↓</button>
                    <button type="button" className="btn-x" aria-label={`ลบ ${p.name}`} disabled={draft.prizes.length <= 1}
                      onClick={() => remove(i)}>✕</button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
        <div className="row">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => add(false)}>+ เพิ่มรางวัล</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => add(true)}>+ เพิ่มเป้าถัดไป</button>
        </div>
        {unordered && <p className="notice notice-warn">เป้ายอดรวมควรเรียงจากน้อยไปมาก เพราะรางวัลจับตามลำดับ</p>}
        {msg && <p className={msg.ok ? "field-ok" : "field-error"} role="status">{msg.text}</p>}
        <div className="row rules-actions">
          <button className="btn btn-dark" disabled={busy || !dirty}>{busy ? "กำลังบันทึก…" : "บันทึกการตั้งค่า"}</button>
          {dirty && (
            <button type="button" className="btn btn-ghost" onClick={() => (setDirty(false), setMsg(null))}>ยกเลิกการแก้ไข</button>
          )}
        </div>
      </form>
    </section>
  );
}

/**
 * Restart the team total used for prize goals from ฿0 (only sales from now on count), or undo that.
 * Personal totals, tickets and receipts don't change.
 */
function GoalReset({ cid }: { cid: string }) {
  const { live, adopt, refresh } = useLive();
  const [step, setStep] = useState<"idle" | "confirm" | "busy">("idle");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!live) return null;
  const hasGoals = live.rules.prizes.some((p) => p.goal);

  const run = async (restart: boolean) => {
    setStep("busy");
    setMsg(null);
    try {
      const r = await api.resetGoal(cid, restart);
      adopt(r.live);
      setMsg({ ok: true, text: restart ? "รีเซ็ตเป้าแล้ว ยอดรวมทีมเริ่มนับใหม่จาก ฿0" : "กลับมานับยอดขายทั้งหมดแล้ว" });
    } catch (err) {
      setMsg({
        ok: false,
        text: err instanceof AmbiguousError ? `${errorText(err)} กดอีกครั้งได้อย่างปลอดภัย` : errorText(err),
      });
      refresh();
    } finally {
      setStep("idle");
    }
  };

  return (
    <section className="card goal-reset">
      <h2 className="section-title">เป้ายอดรวมทีม</h2>
      <p>
        ยอดรวมที่นับเป้าตอนนี้ <strong>{baht(live.total)}</strong>
        <span className="muted small">
          {" "}· {live.goal_since ? `นับตั้งแต่ ${sinceText(live.goal_since)}` : "นับยอดขายทั้งหมดตั้งแต่เริ่มแคมเปญ"}
        </span>
      </p>
      {!hasGoals && <p className="muted small">ตอนนี้ยังไม่มีรางวัลที่ตั้งเป้าไว้</p>}
      {step === "confirm" ? (
        <div className="confirm">
          <p>
            <strong>ยืนยันรีเซ็ตเป้า?</strong> ยอดรวมทีมจะเริ่มนับใหม่จาก ฿0 นับเฉพาะยอดขายหลังจากนี้
            รางวัลที่ยังไม่ได้จับและมีเป้าจะต้องทำยอดให้ถึงเป้าใหม่อีกครั้ง ยอดขาย ตั๋ว และใบเสร็จของแต่ละคนไม่เปลี่ยน
          </p>
          <div className="row">
            <button className="btn btn-dark" onClick={() => void run(true)}>รีเซ็ตเป้า</button>
            <button className="btn btn-ghost" onClick={() => setStep("idle")}>ยกเลิก</button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button className="btn btn-ghost" disabled={step === "busy"} onClick={() => (setStep("confirm"), setMsg(null))}>
            {step === "busy" ? "กำลังบันทึก…" : "รีเซ็ตเป้า (เริ่มนับจาก ฿0)"}
          </button>
          {live.goal_since && (
            <button type="button" className="linklike" disabled={step === "busy"} onClick={() => void run(false)}>
              ยกเลิกการรีเซ็ต นับยอดทั้งหมด
            </button>
          )}
        </div>
      )}
      {msg && <p className={msg.ok ? "field-ok" : "field-error"} role="status">{msg.text}</p>}
    </section>
  );
}

export function AdminPage({ campaign, myId }: { campaign: Campaign; myId: string }) {
  const { live } = useLive();
  const frozen = !!(live?.frozen_at ?? campaign.frozen_at);
  return (
    // Wide screens: left = running the draw (wheel, people), right = settings (goal, prizes, tickets).
    // Phones: one column ordered draw → goal → settings → roster (CSS `order`).
    <div className="stack admin">
      <div className="admin-col">
        <DrawPanel cid={campaign.id} />
        <Roster cid={campaign.id} frozen={frozen} myId={myId} />
      </div>
      <div className="admin-col">
        <GoalReset cid={campaign.id} />
        <RulesPanel cid={campaign.id} />
      </div>
    </div>
  );
}
