-- Organizer control over who joins the wheel. Run once as project owner in SQL Editor, AFTER
-- db/001_lucky_draw_fresh.sql and db/002_reset_draws.sql. 001 itself is left unchanged.
--
-- * lucky_draw.excluded lists campaign members the organizer took out of the draw.
-- * lucky_draw.set_excluded(actor, campaign, employee, take_out) adds/removes one member. It works at any
--   time (also after sales close) and only affects spins that start afterwards: a saved draw keeps its
--   pool snapshot. Repeating the same call is a no-op.
-- * lucky_draw.spin is replaced by the 001 version plus one extra rule: excluded members are not in the
--   pool. Everything else (prize order, reveal wait, bonus, freezing, weighting) is unchanged.
-- Exclusions survive lucky_draw.reset_draws.
begin;
set local search_path = pg_catalog, lucky_draw;

create table lucky_draw.excluded (
  campaign_id uuid not null, user_id uuid not null,
  excluded_at timestamptz not null default clock_timestamp(),
  primary key (campaign_id,user_id),
  foreign key (campaign_id,user_id) references lucky_draw.members
);

create function lucky_draw.set_excluded(actor uuid, c uuid, employee uuid, take_out boolean) returns void
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare camp campaigns;
begin
  perform require_organizer(actor);
  select * into strict camp from campaigns where id=c for update; -- serializes with spin
  if take_out then
    insert into excluded(campaign_id,user_id) values(c,employee) on conflict do nothing;
  else
    delete from excluded where campaign_id=c and user_id=employee;
  end if;
end $$;

-- Same as db/001_lucky_draw_fresh.sql, except for the "not exists (... excluded ...)" line.
create or replace function lucky_draw.spin(actor uuid,c uuid,requested_prize integer) returns lucky_draw.draws
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare
  camp campaigns; result draws; previous draws; snapshot jsonb;
  chosen uuid; start_time timestamptz;
begin
  perform require_organizer(actor);
  select * into strict camp from campaigns where id=c for update;
  select * into result from draws where campaign_id=c and prize_no=requested_prize;
  if found then return result; end if;
  select * into previous from draws where campaign_id=c order by prize_no desc limit 1;
  if requested_prize is distinct from coalesce(previous.prize_no,0)+1
      or requested_prize not between 1 and 3 then raise exception 'Invalid prize order'; end if;
  if previous.reveal_at>clock_timestamp() then raise exception 'Spin still running'; end if;
  if requested_prize=3 and not (select bonus_unlocked from progress where campaign_id=c) then
    raise exception 'Bonus locked';
  end if;
  with eligible as materialized (
    select s.user_id,s.display_name,s.tickets,
      sum(s.tickets) over(order by s.user_id) as upper_bound
    from standings s where s.campaign_id=c and s.tickets>0
      and not exists(select from draws d where d.campaign_id=c and d.winner_id=s.user_id)
      and not exists(select from excluded x where x.campaign_id=c and x.user_id=s.user_id)
  ), pick as materialized (select floor(random()*max(upper_bound)) as pos from eligible)
  select jsonb_agg(jsonb_build_object('user_id',user_id,'name',display_name,'tickets',tickets) order by user_id),
         (select user_id from eligible,pick where upper_bound>pos order by upper_bound limit 1)
    into snapshot,chosen from eligible;
  if chosen is null then raise exception 'No eligible employees remain'; end if;
  start_time := clock_timestamp();
  if camp.frozen_at is null then update campaigns set frozen_at=start_time where id=c; end if;
  insert into draws(campaign_id,prize_no,winner_id,pool,started_at,reveal_at)
    values(c,requested_prize,chosen,snapshot,start_time,start_time+interval '5 seconds') returning * into result;
  return result;
end $$;

revoke all on table lucky_draw.excluded from public, anon, authenticated;
revoke all on function lucky_draw.set_excluded(uuid,uuid,uuid,boolean) from public, anon, authenticated;
grant select on table lucky_draw.excluded to lucky_draw_backend;
grant execute on function lucky_draw.set_excluded(uuid,uuid,uuid,boolean) to lucky_draw_backend;
commit;
