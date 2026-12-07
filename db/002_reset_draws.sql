-- Organizer reset of a campaign's lucky draw. Run once as project owner in SQL Editor, AFTER
-- db/001_lucky_draw_fresh.sql. Safe to re-run (create or replace). 001 itself is left unchanged.
--
-- lucky_draw.reset_draws(actor, campaign) deletes every saved draw of the campaign and reopens it
-- (frozen_at = null), returning it to the state before the first spin: sales and roster can change
-- again, everyone with tickets is eligible again, and the next spin is prize 1. It refuses while a
-- wheel is still revealing. Calling it when nothing was drawn is a no-op that returns 0, so a retry
-- after an ambiguous response is harmless.
begin;
set local search_path = pg_catalog, lucky_draw;

create or replace function lucky_draw.reset_draws(actor uuid, c uuid) returns integer
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare camp campaigns; cleared integer;
begin
  perform require_organizer(actor);
  select * into strict camp from campaigns where id=c for update;
  if exists(select from draws where campaign_id=c and reveal_at>clock_timestamp()) then
    raise exception 'Spin still running';
  end if;
  delete from draws where campaign_id=c;
  get diagnostics cleared = row_count;
  update campaigns set frozen_at=null where id=c;
  return cleared;
end $$;

revoke all on function lucky_draw.reset_draws(uuid,uuid) from public, anon, authenticated;
grant execute on function lucky_draw.reset_draws(uuid,uuid) to lucky_draw_backend;
commit;
