-- One running campaign that employees join themselves. Run once as project owner in SQL Editor, AFTER
-- db/001_lucky_draw_fresh.sql, db/002_reset_draws.sql and db/003_draw_exclusions.sql. Safe to re-run.
--
-- * If there is no campaign yet, one is created ("ลุ้นโชคยอดขาย"). Rename it with
--   update lucky_draw.campaigns set name='...';
-- * The current campaign is the most recently created one.
-- * lucky_draw.join_current(actor, name, team) enrolls the signed-in user in the current campaign and returns
--   its id. Joining again is a no-op that keeps the existing name/team (the organizer may have edited them).
--   Joining works at any time; someone who joins after sales close just has no tickets.
begin;
set local search_path = pg_catalog, lucky_draw;

insert into lucky_draw.campaigns(name)
  select 'ลุ้นโชคยอดขาย' where not exists (select from lucky_draw.campaigns);

create or replace function lucky_draw.join_current(actor uuid, label text, team_name text) returns uuid
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare c uuid;
begin
  select id into c from campaigns order by created_at desc, id desc limit 1;
  if c is null then raise exception 'No campaign yet'; end if;
  insert into members(campaign_id,user_id,display_name,team) values(c,actor,btrim(label),btrim(team_name))
    on conflict(campaign_id,user_id) do nothing;
  return c;
end $$;

revoke all on function lucky_draw.join_current(uuid,text,text) from public, anon, authenticated;
grant execute on function lucky_draw.join_current(uuid,text,text) to lucky_draw_backend;
commit;
