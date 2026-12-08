import { useLive, usePrefersReducedMotion, useStandings } from "../live";
import { BonusCard } from "./Meters";
import { LeaderboardTable } from "./Pages";
import { RewardsHero } from "./RewardsPage";
import { SalesPage } from "./SalesPage";

const BOARD_ROWS = 10;

/**
 * Landing page: the spinning wheel fills the first screen; scrolling down reaches the leaderboard and
 * then the sale form (members only). Each section is the same component as on its own tab.
 */
export function HomePage({ uid, cid, isMember, frozen }: { uid: string; cid: string; isMember: boolean; frozen: boolean }) {
  const { live } = useLive();
  const { data, error } = useStandings(cid);
  const reduced = usePrefersReducedMotion();
  const closed = frozen || !!live?.frozen_at;

  const go = (id: string, focus?: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    if (focus) window.setTimeout(() => document.getElementById(focus)?.focus({ preventScroll: true }), reduced ? 0 : 450);
  };

  return (
    <div className="stack home">
      <RewardsHero data={data} error={error} className="home-hero">
        <div className="home-cta">
          {isMember && !closed && (
            <button type="button" className="btn btn-primary btn-xl" onClick={() => go("home-sale", "amount")}>
              บันทึกยอดขาย
            </button>
          )}
          <button type="button" className="scroll-cue" onClick={() => go("home-board")}>
            <span>ดูอันดับยอดขาย</span>
            <span className="scroll-cue-arrow" aria-hidden="true">⌄</span>
          </button>
        </div>
      </RewardsHero>

      <section id="home-board" className="card home-section" aria-labelledby="home-board-title">
        <div className="home-section-head">
          <h2 id="home-board-title" className="section-title">🏆 อันดับยอดขาย</h2>
          <a className="small home-more" href="#/board">ดูทั้งหมด</a>
        </div>
        <p className="muted small">รวมทุกทีม · ยอดเท่ากันได้อันดับเดียวกัน</p>
        {data ? <LeaderboardTable rows={data.rows} limit={BOARD_ROWS} /> : <p className="muted center">{error ?? "กำลังโหลด…"}</p>}
      </section>

      {isMember ? (
        <section id="home-sale" className="home-section" aria-labelledby="home-sale-title">
          <h2 id="home-sale-title" className="home-title">฿ บันทึกยอดขาย</h2>
          <SalesPage key={cid} uid={uid} cid={cid} campaignFrozen={frozen} />
        </section>
      ) : (
        data && <BonusCard progress={data.progress} />
      )}
    </div>
  );
}
