import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AmbiguousError, ApiError, api } from "../lib/api";
import { baht, cleanTyping, parseAmountInput } from "../lib/money";
import { draft, newUuid, pendingSale, type PendingSale } from "../lib/storage";
import type { Receipt, Standings } from "../lib/types";
import { useLive } from "../live";
import { BonusCard, TicketCard } from "./Meters";
import { Celebrate } from "./Celebrate";

const timeFmt = new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeStyle: "short" });
export const fmtTime = (iso: string) => timeFmt.format(new Date(iso.replace(/(\.\d{3})\d+/, "$1")));

type Status = "idle" | "sending" | "ambiguous";

export function SalesPage({ uid, cid, campaignFrozen }: { uid: string; cid: string; campaignFrozen: boolean }) {
  const { live, version } = useLive();
  const frozen = campaignFrozen || !!live?.frozen_at;

  const [input, setInput] = useState(() => draft.get(uid, cid));
  const [pending, setPending] = useState<PendingSale | null>(() => pendingSale.get(uid, cid));
  const [status, setStatus] = useState<Status>(() => (pendingSale.get(uid, cid) ? "ambiguous" : "idle"));
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [standings, setStandings] = useState<Standings | null>(null);
  const [totals, setTotals] = useState<"ok" | "loading" | "failed">("loading");
  const [celebrate, setCelebrate] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const ticketsRef = useRef<number | null>(null);

  /** Read standings (never re-sends a sale). Retries with backoff if the refresh fails. */
  const loadTotals = useCallback(
    async (opts: { celebrateFrom?: number | null; attempts?: number } = {}) => {
      setTotals("loading");
      const attempts = opts.attempts ?? 4;
      for (let i = 0; i < attempts; i++) {
        try {
          const s = await api.standings(cid);
          setStandings(s);
          setTotals("ok");
          const before = opts.celebrateFrom;
          if (before != null && s.me && s.me.tickets > before) setCelebrate(s.me.tickets - before);
          ticketsRef.current = s.me?.tickets ?? null;
          return;
        } catch {
          if (i < attempts - 1) await new Promise((r) => setTimeout(r, 800 * 2 ** i));
        }
      }
      setTotals("failed");
    },
    [cid],
  );

  useEffect(() => {
    void loadTotals({ attempts: 2 });
  }, [loadTotals, version]);

  // After a reload with an unresolved sale, check whether it was in fact saved.
  useEffect(() => {
    const p = pendingSale.get(uid, cid);
    if (!p) return;
    api
      .mySales(cid)
      .then(({ receipts }) => {
        const found = receipts.find((r) => r.request_id === p.request_id);
        if (found && pendingSale.get(uid, cid)?.request_id === p.request_id) {
          pendingSale.set(uid, cid, null);
          setPending(null);
          setStatus("idle");
          setReceipt(found);
        }
      })
      .catch(() => undefined);
  }, [uid, cid]);

  const onChange = (v: string) => {
    const cleaned = cleanTyping(v);
    setInput(cleaned);
    draft.set(uid, cid, cleaned);
    setError(null);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (status === "sending") return;
    let p = pending;
    if (!p) {
      if (frozen) return setError("ปิดรับยอดขายแล้ว เพราะเริ่มจับรางวัลแล้ว");
      const parsed = parseAmountInput(input);
      if (!parsed.ok) {
        setError(parsed.error);
        inputRef.current?.focus();
        return;
      }
      // A new, intentional sale: new request id, stored BEFORE sending so retries/reloads reuse it.
      p = { request_id: newUuid(), amount: parsed.value, created_at: Date.now() };
      pendingSale.set(uid, cid, p);
      setPending(p);
      // The amount now lives in the pending record; the draft is restored only on a definite rejection.
      setInput("");
      draft.set(uid, cid, "");
    }
    setStatus("sending");
    setError(null);
    const before = ticketsRef.current;
    try {
      const { receipt: saved } = await api.recordSale(cid, p.request_id, p.amount);
      pendingSale.set(uid, cid, null);
      setPending(null);
      setReceipt(saved);
      setInput("");
      draft.set(uid, cid, "");
      setStatus("idle");
      void loadTotals({ celebrateFrom: before });
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) {
        // Definite answer: the sale was not recorded. The typed amount stays in the field.
        pendingSale.set(uid, cid, null);
        setPending(null);
        setStatus("idle");
        setError(err.message);
        setInput(p.amount);
        draft.set(uid, cid, p.amount);
      } else {
        setStatus("ambiguous");
        setError(err instanceof AmbiguousError ? err.message : "ยังไม่ทราบผลการบันทึก");
      }
    }
  };

  const me = standings?.me;
  const locked = !!pending; // amount is fixed while its outcome is unknown

  return (
    <div className="stack">
      {frozen && (
        <div className="banner banner-closed" role="status">
          <strong>ปิดรับยอดขายแล้ว</strong> เริ่มจับรางวัลแล้ว จึงบันทึกยอดใหม่ไม่ได้
          {input && !pending ? " · ตัวเลขที่กรอกไว้ยังอยู่ด้านล่าง" : ""}
        </div>
      )}

      {me ? <TicketCard me={me} /> : <div className="ticket ticket-skeleton" aria-hidden="true" />}

      <form className="card sale-form" onSubmit={submit} noValidate>
        <label htmlFor="amount" className="field-label">
          ยอดขาย (บาท)
        </label>
        <div className={`amount-field ${error ? "has-error" : ""}`}>
          <span className="currency" aria-hidden="true">฿</span>
          <input
            id="amount"
            ref={inputRef}
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            placeholder="0.00"
            value={locked ? pending!.amount : input}
            onChange={(e) => onChange(e.target.value)}
            readOnly={locked || status === "sending"}
            aria-invalid={!!error}
            aria-describedby="amount-help"
          />
        </div>
        <p id="amount-help" className={error ? "field-error" : "field-help"} aria-live="polite">
          {error ?? (locked ? `รายการ ${baht(pending!.amount, { cents: true })} รอยืนยันผล` : "จำนวนเงินบวก ทศนิยมไม่เกิน 2 ตำแหน่ง")}
        </p>

        {status === "ambiguous" && pending && (
          <div className="notice notice-warn" role="alert">
            <strong>ยังไม่ทราบว่าบันทึกสำเร็จหรือไม่</strong>
            <p>กดปุ่มด้านล่างเพื่อส่งรายการเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ ถ้ารายการนี้ถูกบันทึกไปแล้ว</p>
          </div>
        )}

        <button className="btn btn-primary btn-xl" type="submit" disabled={status === "sending" || (frozen && !pending)}>
          {status === "sending" ? "กำลังบันทึก…" : pending ? "ส่งรายการเดิมอีกครั้ง" : "บันทึกยอดขาย"}
        </button>
      </form>

      {receipt && (
        <section className="card receipt" aria-live="polite" aria-label="ใบเสร็จล่าสุด">
          <div className="receipt-head">
            <span className="check" aria-hidden="true">✓</span>
            <div>
              <p className="receipt-title">บันทึกแล้ว {baht(receipt.amount, { cents: true })}</p>
              <p className="muted small">
                {fmtTime(receipt.recorded_at)} · เลขอ้างอิง {receipt.request_id.slice(0, 8).toUpperCase()}
              </p>
            </div>
          </div>
          {totals === "ok" && me && (
            <dl className="receipt-grid">
              <div><dt>ยอดสะสม</dt><dd>{baht(me.total)}</dd></div>
              <div><dt>ตั๋วทั้งหมด</dt><dd>{me.tickets} ใบ</dd></div>
              <div><dt>ถึงตั๋วถัดไป</dt><dd>อีก {baht(me.remaining_to_next)}</dd></div>
            </dl>
          )}
          {totals === "loading" && <p className="muted small">กำลังอัปเดตยอดสะสม…</p>}
          {totals === "failed" && (
            <div className="notice notice-warn">
              <p>บันทึกยอดขายเรียบร้อยแล้ว แต่โหลดยอดสะสมไม่สำเร็จ</p>
              <button type="button" className="btn btn-ghost" onClick={() => void loadTotals()}>
                โหลดยอดสะสมอีกครั้ง
              </button>
            </div>
          )}
        </section>
      )}

      {standings && <BonusCard progress={standings.progress} />}
      {celebrate > 0 && <Celebrate count={celebrate} onDone={() => setCelebrate(0)} />}
    </div>
  );
}
