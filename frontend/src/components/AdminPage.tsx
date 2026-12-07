import { useEffect, useState, type FormEvent } from "react";
import { AmbiguousError, api, errorText } from "../lib/api";
import { parseTs } from "../lib/clock";
import { baht } from "../lib/money";
import type { Campaign, Eligible, Member } from "../lib/types";
import { useLive, useServerNow } from "../live";
import { prizeLabel } from "./DrawOverlay";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function CreateCampaign({ onCreated }: { onCreated: (c: Campaign) => void }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const c = await api.createCampaign(title.trim());
      setTitle("");
      onCreated(c);
    } catch (err) {
      setMsg(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2 className="section-title">สร้างแคมเปญใหม่</h2>
      <label className="field-label" htmlFor="ctitle">ชื่อแคมเปญ</label>
      <div className="row">
        <input id="ctitle" className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)}
          placeholder="เช่น ลุ้นโชคยอดขาย ธันวาคม" />
        <button className="btn btn-dark" disabled={busy || !title.trim()}>สร้าง</button>
      </div>
      {msg && <p className="field-error">{msg}</p>}
    </form>
  );
}

function Roster({ cid, frozen, myId }: { cid: string; frozen: boolean; myId: string }) {
  const { version, refresh } = useLive();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [form, setForm] = useState({ user_id: "", display_name: "", team: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api.members(cid).then((r) => alive && setMembers(r.members), (e) => alive && setMsg({ ok: false, text: errorText(e) }));
    return () => {
      alive = false;
    };
  }, [cid, version]);

  const teams = [...new Set((members ?? []).map((m) => m.team))];
  const valid = UUID_RE.test(form.user_id.trim()) && form.display_name.trim() && form.team.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.setMember(cid, form.user_id.trim().toLowerCase(), form.display_name.trim(), form.team.trim());
      setMsg({ ok: true, text: `บันทึก ${form.display_name.trim()} (${form.team.trim()}) แล้ว` });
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
    <section className="card">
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
            สร้างบัญชีใน Supabase Dashboard › Authentication › Users แล้วคัดลอก UUID มาวาง (หรือให้พนักงานเข้าสู่ระบบแล้วส่ง "รหัสผู้ใช้" มาให้)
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
              <label className="field-label" htmlFor="team">ทีม</label>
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
            <tr><th>ชื่อ / ทีม</th><th className="num">ยอดขาย</th><th className="num">ตั๋ว</th></tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.user_id} onClick={() => !frozen && setForm({ user_id: m.user_id, display_name: m.display_name, team: m.team })}
                className={frozen ? "" : "clickable"} title={m.user_id}>
                <td className="who"><span className="who-name">{m.display_name}</span><span className="who-team">{m.team}</span></td>
                <td className="num">{baht(m.total)}</td>
                <td className="num">{m.tickets}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {members && members.length === 0 && <p className="muted">ยังไม่มีรายชื่อ</p>}
    </section>
  );
}

const STATE_TEXT: Record<string, string> = {
  no_eligible: "ยังไม่มีผู้มีสิทธิ์ (ต้องมียอดขายอย่างน้อย ฿25,000 จึงได้ตั๋วใบแรก และไม่ถูกนำออกจากวงล้อ) แคมเปญยังเปิดรับยอดขายตามปกติ",
  all_won: "ผู้มีสิทธิ์ทุกคนได้รับรางวัลหรือถูกนำออกจากวงล้อแล้ว ไม่มีผู้เหลือให้จับรางวัลถัดไป ปุ่มหมุนจึงถูกปิด",
  bonus_locked: "จับรางวัลครบแล้ว: รางวัลโบนัสไม่ปลดล็อกเพราะยอดรวมไม่เกิน ฿400,000",
  complete: "จับรางวัลครบทั้ง 3 รางวัลแล้ว",
};

function DrawPanel({ cid }: { cid: string }) {
  const { live, draws, version, announce, adopt, refresh } = useLive();
  const now = useServerNow(250);
  const [eligible, setEligible] = useState<{ eligible: Eligible[]; total_tickets: number; excluded: Eligible[] } | null>(null);
  const [toggling, setToggling] = useState<string | null>(null); // user_id being taken out / put back
  const [exMsg, setExMsg] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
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
  const firstSpin = draws.length === 0;

  const spin = async () => {
    if (!canSpin || displayedPrize == null) return;
    if (firstSpin && !confirming && unsure == null) return setConfirming(true);
    setConfirming(false);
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
      setConfirming(false);
      adopt(r.live);
      setResetMsg({ ok: true, text: `รีเซ็ตแล้ว ล้างผลการจับรางวัล ${r.cleared} รายการ และเปิดรับยอดขายอีกครั้ง` });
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

  const prizes = [1, 2, 3].map((n) => ({ n, draw: draws.find((d) => d.prize_no === n) }));
  const total = eligible?.total_tickets ?? 0;

  return (
    <section className="card draw-panel">
      <h2 className="section-title">จับรางวัล</h2>
      <ol className="prize-steps">
        {prizes.map(({ n, draw }) => {
          const revealed = draw && now >= parseTs(draw.reveal_at);
          const lockedBonus = n === 3 && !live.bonus_unlocked;
          const isNext = !draw && n === live.next.prize_no;
          return (
            <li key={n} className={`${draw ? "done" : ""} ${isNext ? "next" : ""} ${lockedBonus ? "locked" : ""}`}>
              <span className="step-name">{prizeLabel(n)}</span>
              <span className="step-baht">{n === 2 ? "฿300" : "฿500"}</span>
              <span className="step-state">
                {draw ? (revealed ? draw.winner_name : "กำลังหมุน…") : lockedBonus ? "🔒 ต้องเกินยอด ฿400,000" : isNext ? "ถัดไป" : "—"}
              </span>
            </li>
          );
        })}
      </ol>

      {displayedPrize != null && (state === "ready" || state === "revealing" || unsure != null) && (
        <div className="current-prize">
          <p className="eyebrow">รางวัลที่กำลังจะหมุน</p>
          <p className="current-prize-name">{prizeLabel(displayedPrize)} · {baht(String(live.next.prize_baht ?? (displayedPrize === 2 ? 300 : 500)))}</p>
        </div>
      )}

      {eligible && eligible.eligible.length > 0 && (state === "ready" || state === "revealing") && (
        <>
          <h3 className="sub-title">ผู้มีสิทธิ์ลุ้น {eligible.eligible.length} คน · {total} ตั๋ว</h3>
          <table className="board compact">
            <thead><tr><th>ชื่อ / ทีม</th><th className="num">ตั๋ว</th><th className="num">โอกาส</th><th aria-label="นำออก" /></tr></thead>
            <tbody>
              {eligible.eligible.map((e) => (
                <tr key={e.user_id}>
                  <td className="who"><span className="who-name">{e.display_name}</span><span className="who-team">{e.team}</span></td>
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
          </p>
        </>
      )}

      {eligible && eligible.excluded.length > 0 && state !== "complete" && (
        <div className="excluded">
          <h3 className="sub-title">นำออกจากวงล้อแล้ว {eligible.excluded.length} คน</h3>
          <ul className="excluded-list">
            {eligible.excluded.map((e) => (
              <li key={e.user_id}>
                <span className="who"><span className="who-name">{e.display_name}</span><span className="who-team">{e.team} · {e.tickets} ตั๋ว</span></span>
                <button type="button" className="btn btn-ghost btn-sm" disabled={toggling != null} onClick={() => setExcluded(e, false)}>
                  {toggling === e.user_id ? "กำลังบันทึก…" : "นำกลับเข้าวงล้อ"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {exMsg && <p className="field-error" role="alert">{exMsg}</p>}

      {STATE_TEXT[state] && unsure == null && <p className="notice" role="status">{STATE_TEXT[state]}</p>}
      {state === "revealing" && waitMs > 0 && <p className="notice">รอวงล้อหยุดก่อน อีก {Math.ceil(waitMs / 1000)} วินาที</p>}
      {firstSpin && state === "ready" && !confirming && (
        <p className="notice notice-warn">การหมุนครั้งแรกจะ <strong>ปิดรับยอดขายทันที</strong> และใช้ตั๋วตามยอดขาย ณ ตอนนั้น</p>
      )}
      {unsure != null && (
        <p className="notice notice-warn" role="alert">
          ยังไม่ทราบผลการหมุน{prizeLabel(unsure)} กดหมุนอีกครั้งได้อย่างปลอดภัย ระบบจะส่ง{prizeLabel(unsure)}เดิม และไม่หมุนซ้ำถ้าบันทึกไปแล้ว
        </p>
      )}
      {msg && <p className="field-error" role="alert">{msg}</p>}

      {confirming ? (
        <div className="confirm">
          <p><strong>ยืนยันปิดรับยอดขายและหมุน{prizeLabel(displayedPrize ?? 1)}?</strong> หลังจากนี้พนักงานบันทึกยอดเพิ่มไม่ได้</p>
          <div className="row">
            <button className="btn btn-primary btn-xl" onClick={spin} disabled={busy}>หมุนวงล้อ</button>
            <button className="btn btn-ghost" onClick={() => setConfirming(false)}>ยกเลิก</button>
          </div>
        </div>
      ) : (
        <button className="btn btn-primary btn-xl spin-btn" onClick={spin} disabled={!canSpin}>
          {busy ? "กำลังหมุน…" : unsure != null ? `หมุนวงล้อ (ลองอีกครั้ง ${prizeLabel(unsure)})` : "หมุนวงล้อ"}
        </button>
      )}

      {(draws.length > 0 || resetMsg) && (
        <div className="reset-draws">
          {resetting === "confirm" ? (
            <div className="confirm">
              <p>
                <strong>ยืนยันรีเซ็ตการจับรางวัล?</strong> ผลรางวัลทั้งหมด ({draws.length} รายการ) จะถูกล้าง
                ทุกคนกลับมามีสิทธิ์ลุ้นอีกครั้ง เริ่มหมุนใหม่จาก{prizeLabel(1)} และเปิดรับยอดขายจนกว่าจะหมุนครั้งถัดไป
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

export function AdminPage({ campaign, myId, onCreated }: { campaign: Campaign | null; myId: string; onCreated: (c: Campaign) => void }) {
  const { live } = useLive();
  const frozen = !!(live?.frozen_at ?? campaign?.frozen_at);
  return (
    <div className="stack admin">
      {campaign && <DrawPanel cid={campaign.id} />}
      {campaign && <Roster cid={campaign.id} frozen={frozen} myId={myId} />}
      <CreateCampaign onCreated={onCreated} />
    </div>
  );
}
