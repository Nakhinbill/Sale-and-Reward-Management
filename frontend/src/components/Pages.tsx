import { useEffect, useState } from "react";
import { api, errorText } from "../lib/api";
import { parseTs } from "../lib/clock";
import { baht } from "../lib/money";
import type { Receipt, StandingRow } from "../lib/types";
import { useLive, useServerNow, useStandings } from "../live";
import { BonusCard } from "./Meters";
import { fmtTime } from "./SalesPage";

/** Individual leaderboard across all teams with shared ranks. Top two and your row stand out. */
export function LeaderboardPage({ cid }: { cid: string }) {
  const { data, error } = useStandings(cid);
  if (!data) return <p className="muted center">{error ?? "กำลังโหลด…"}</p>;
  return (
    <div className="stack">
      <section className="card">
        <h2 className="section-title">อันดับยอดขายรายบุคคล</h2>
        <p className="muted small">รวมทุกทีม · ยอดเท่ากันได้อันดับเดียวกัน</p>
        <LeaderboardTable rows={data.rows} />
      </section>
      <BonusCard progress={data.progress} />
    </div>
  );
}

/**
 * The ranking table. With `limit`, shows only the first rows, plus the signed-in user's own row (after a
 * gap marker) when it falls below the cut.
 */
export function LeaderboardTable({ rows, limit }: { rows: StandingRow[]; limit?: number }) {
  if (rows.length === 0) return <p className="muted">ยังไม่มีรายชื่อในแคมเปญ</p>;
  const shown = limit ? rows.slice(0, limit) : rows;
  const mine = limit ? rows.slice(limit).find((r) => r.is_me) : undefined;
  return (
    <table className="board">
      <thead>
        <tr>
          <th scope="col">อันดับ</th>
          <th scope="col">ชื่อ / ทีม</th>
          <th scope="col" className="num">ยอดขาย</th>
          <th scope="col" className="num">ตั๋ว</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((r) => <BoardRow key={r.user_id} r={r} />)}
        {mine && (
          <>
            <tr className="board-gap" aria-hidden="true"><td colSpan={4}>⋯</td></tr>
            <BoardRow r={mine} />
          </>
        )}
      </tbody>
    </table>
  );
}

function BoardRow({ r }: { r: StandingRow }) {
  return (
    <tr className={`${r.rank <= 2 ? `top top-${r.rank}` : ""} ${r.is_me ? "is-me" : ""} ${r.excluded ? "is-out" : ""}`}>
      <td>
        <span className="rank" aria-label={`อันดับ ${r.rank}`}>{r.rank}</span>
      </td>
      <td className="who">
        <span className="who-name">{r.display_name}</span>
        {r.is_me && <span className="me-tag">คุณ</span>}
        {r.excluded && <span className="out-tag" title="ไม่อยู่ในวงล้อ และไม่นับรวมในยอดรวมทีม">ไม่ร่วมลุ้น</span>}
        {r.team && <span className="who-team">{r.team}</span>}
      </td>
      <td className="num">{baht(r.total)}</td>
      <td className="num">{r.tickets}</td>
    </tr>
  );
}

/** The employee's own immutable receipts. */
export function ReceiptsPage({ cid }: { cid: string }) {
  const { version } = useLive();
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.mySales(cid).then(
      (r) => alive && (setReceipts(r.receipts), setError(null)),
      (e) => alive && setError(errorText(e)),
    );
    return () => {
      alive = false;
    };
  }, [cid, version]);

  if (!receipts) return <p className="muted center">{error ?? "กำลังโหลด…"}</p>;
  return (
    <section className="card">
      <h2 className="section-title">ใบเสร็จของฉัน</h2>
      <p className="muted small">รายการที่บันทึกแล้วแก้ไขหรือลบไม่ได้</p>
      {receipts.length === 0 ? (
        <p className="muted">ยังไม่มีรายการ</p>
      ) : (
        <ul className="receipt-list">
          {receipts.map((r) => (
            <li key={r.request_id}>
              <div>
                <strong>{baht(r.amount, { cents: true })}</strong>
                <span className="muted small">เลขอ้างอิง {r.request_id.slice(0, 8).toUpperCase()}</span>
              </div>
              <time className="muted small" dateTime={r.recorded_at}>{fmtTime(r.recorded_at)}</time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Result history, so people who missed a live draw can still see every saved winner. */
export function ResultsPage() {
  const { draws, replay } = useLive();
  const now = useServerNow(1000);
  return (
    <section className="card">
      <h2 className="section-title">ผลการจับรางวัล</h2>
      {draws.length === 0 ? (
        <p className="muted">ยังไม่มีการจับรางวัล · แคมเปญยังเปิดรับยอดขาย</p>
      ) : (
        <ol className="results">
          {draws.map((d) => {
            const revealed = now >= parseTs(d.reveal_at);
            return (
              <li key={d.id}>
                <div className="result-prize">
                  <span>{d.prize_name}</span>
                  <strong>{baht(String(d.prize_baht))}</strong>
                </div>
                <div className="result-winner">
                  {revealed ? (
                    <>
                      <strong>{d.winner_name}</strong>
                      <span className="muted small">{d.winner_team ? `${d.winner_team} · ` : ""}{fmtTime(d.started_at)}</span>
                    </>
                  ) : (
                    <span className="muted">กำลังหมุน…</span>
                  )}
                </div>
                <button className="btn btn-ghost btn-sm" onClick={() => replay(d.id)}>
                  ดูวงล้อ
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
