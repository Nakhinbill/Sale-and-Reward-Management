-- Organizer-editable rules. Run once as project owner in SQL Editor, AFTER db/001 … db/005. Safe to re-run.
--
-- * Ticket price per campaign: campaigns.first_ticket_at (default ฿25,000) and campaigns.ticket_step
--   (default ฿18,000). lucky_draw.standings now reads them instead of fixed numbers.
-- * lucky_draw.prizes: the campaign's prize list, drawn in prize_no order. Each prize has a name, an amount
--   and an optional sales goal: it can only be drawn once the counted team total is MORE than the goal.
--   Existing and new campaigns start with the old rules (฿500, ฿300, bonus ฿500 over ฿400,000).
-- * lucky_draw.set_rules(actor, campaign, first_ticket_at, ticket_step, prizes jsonb) replaces the ticket price
--   and the whole prize list at any time. A saved draw keeps the prize name and amount it was drawn with
--   (draws.prize_baht is no longer computed; draws.prize_name is new). The list can't be made shorter than the
--   prizes already drawn.
-- * Spinning no longer closes sales: lucky_draw.spin stops setting campaigns.frozen_at, and every campaign is
--   reopened here. New sales count from the next spin (each draw keeps its own pool snapshot).
-- * People taken out of the wheel (lucky_draw.excluded) also no longer count towards the team total
--   (lucky_draw.progress) and so towards prize goals. Their sales and receipts stay.
-- * lucky_draw.reset_goal(actor, campaign, restart) restarts the team total from ฿0: with restart = true only
--   sales recorded from now on count towards prize goals (campaigns.goal_since); restart = false counts every
--   sale again (undo). Personal totals, tickets and receipts are never affected.
begin;
set local search_path = pg_catalog, lucky_draw;

-- ---------------------------------------------------------------- ticket price
alter table lucky_draw.campaigns
  add column if not exists first_ticket_at numeric(14,2) not null default 25000 check (first_ticket_at > 0),
  add column if not exists ticket_step numeric(14,2) not null default 18000 check (ticket_step > 0),
  add column if not exists goal_since timestamptz; -- null: every sale counts towards prize goals

-- ---------------------------------------------------------------- prize list
create table if not exists lucky_draw.prizes (
  campaign_id uuid not null references lucky_draw.campaigns on delete cascade,
  prize_no integer not null check (prize_no between 1 and 50),
  name text not null check (btrim(name) <> ''),
  baht integer not null check (baht > 0),
  goal numeric(14,2) check (goal > 0),
  primary key (campaign_id, prize_no)
);

create or replace function lucky_draw.default_prizes() returns trigger
language plpgsql set search_path = pg_catalog,lucky_draw,pg_temp as $$
begin
  insert into prizes(campaign_id,prize_no,name,baht,goal) values
    (new.id,1,'รางวัลที่ 1',500,null), (new.id,2,'รางวัลที่ 2',300,null), (new.id,3,'รางวัลโบนัส',500,400000)
  on conflict do nothing;
  return null;
end $$;

drop trigger if exists default_prizes on lucky_draw.campaigns;
create trigger default_prizes after insert on lucky_draw.campaigns
  for each row execute function lucky_draw.default_prizes();

insert into lucky_draw.prizes(campaign_id,prize_no,name,baht,goal)
select c.id, p.no, p.name, p.baht, p.goal
from lucky_draw.campaigns c
cross join (values (1,'รางวัลที่ 1',500,null::numeric), (2,'รางวัลที่ 2',300,null), (3,'รางวัลโบนัส',500,400000)) p(no,name,baht,goal)
where not exists (select from lucky_draw.prizes x where x.campaign_id = c.id);

-- ---------------------------------------------------------------- draws keep the prize they were drawn with
alter table lucky_draw.draws alter column prize_baht drop expression if exists;
alter table lucky_draw.draws drop constraint if exists draws_prize_no_check;
alter table lucky_draw.draws add constraint draws_prize_no_check check (prize_no between 1 and 50);
alter table lucky_draw.draws add column if not exists prize_name text;
update lucky_draw.draws set prize_name = case when prize_no = 3 then 'รางวัลโบนัส' else 'รางวัลที่ ' || prize_no end
  where prize_name is null;
alter table lucky_draw.draws alter column prize_name set not null;

-- ---------------------------------------------------------------- views
-- Same columns as db/001 (plus `excluded` at the end); tickets use the campaign's own ticket price.
create or replace view lucky_draw.standings as
with totals as (
  select m.*, coalesce(sum(s.amount),0) as total
  from lucky_draw.members m left join lucky_draw.sales s using(campaign_id,user_id)
  group by m.campaign_id,m.user_id
)
select totals.*,
       case when total < c.first_ticket_at then 0
            else 1+floor((total - c.first_ticket_at) / c.ticket_step)::bigint end as tickets,
       rank() over(partition by totals.campaign_id order by total desc) as seller_rank,
       exists(select from lucky_draw.excluded x
              where x.campaign_id = totals.campaign_id and x.user_id = totals.user_id) as excluded
from totals join lucky_draw.campaigns c on c.id = totals.campaign_id;

-- total = sales of everyone still in the wheel, since the last goal reset (if any);
-- bonus_unlocked = every prize goal is passed.
create or replace view lucky_draw.progress as
with t as (
  select c.id as campaign_id,
         coalesce((select sum(s.amount) from lucky_draw.sales s
                   where s.campaign_id = c.id
                     and (c.goal_since is null or s.recorded_at >= c.goal_since)
                     and not exists(select from lucky_draw.excluded x
                                    where x.campaign_id = s.campaign_id and x.user_id = s.user_id)), 0) as total
  from lucky_draw.campaigns c
)
select t.campaign_id, t.total,
       not exists(select from lucky_draw.prizes p
                  where p.campaign_id = t.campaign_id and p.goal is not null and t.total <= p.goal) as bonus_unlocked
from t;

-- ---------------------------------------------------------------- set_rules
create or replace function lucky_draw.set_rules(actor uuid, c uuid, first_at numeric, step numeric, prize_list jsonb)
returns void language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare camp campaigns; n integer; drawn integer;
begin
  perform require_organizer(actor);
  select * into strict camp from campaigns where id=c for update; -- serializes with spin and record_sale
  if first_at is null or step is null or first_at <= 0 or step <= 0
      or first_at <> round(first_at,2) or step <> round(step,2) then
    raise exception 'Invalid ticket price';
  end if;
  if prize_list is null or jsonb_typeof(prize_list) <> 'array' then raise exception 'Invalid prizes'; end if;
  n := jsonb_array_length(prize_list);
  if n < 1 or n > 50 then raise exception 'Invalid prizes'; end if;
  select coalesce(max(prize_no),0) into drawn from draws where campaign_id=c;
  if n < drawn then raise exception 'Cannot remove drawn prizes'; end if;
  update campaigns set first_ticket_at=first_at, ticket_step=step where id=c;
  delete from prizes where campaign_id=c;
  insert into prizes(campaign_id,prize_no,name,baht,goal)
    select c, e.ord::integer, btrim(e.v->>'name'), (e.v->>'baht')::integer, (e.v->>'goal')::numeric
    from jsonb_array_elements(prize_list) with ordinality as e(v,ord);
end $$;

-- ---------------------------------------------------------------- reset_goal
create or replace function lucky_draw.reset_goal(actor uuid, c uuid, restart boolean) returns timestamptz
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare camp campaigns; since timestamptz;
begin
  perform require_organizer(actor);
  select * into strict camp from campaigns where id=c for update; -- serializes with record_sale and spin
  update campaigns set goal_since = case when restart then clock_timestamp() end where id=c
    returning goal_since into since;
  return since;
end $$;

-- ---------------------------------------------------------------- spin
-- db/003's version, except: the prize (amount, name, goal) comes from lucky_draw.prizes, and sales stay open.
create or replace function lucky_draw.spin(actor uuid,c uuid,requested_prize integer) returns lucky_draw.draws
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare
  camp campaigns; result draws; previous draws; prize prizes; snapshot jsonb;
  chosen uuid; start_time timestamptz;
begin
  perform require_organizer(actor);
  select * into strict camp from campaigns where id=c for update;
  select * into result from draws where campaign_id=c and prize_no=requested_prize;
  if found then return result; end if;
  select * into previous from draws where campaign_id=c order by prize_no desc limit 1;
  select * into prize from prizes where campaign_id=c and prize_no=requested_prize;
  if prize.prize_no is null or requested_prize is distinct from coalesce(previous.prize_no,0)+1 then
    raise exception 'Invalid prize order';
  end if;
  if previous.reveal_at>clock_timestamp() then raise exception 'Spin still running'; end if;
  if prize.goal is not null and (select total from progress where campaign_id=c) <= prize.goal then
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
  insert into draws(campaign_id,prize_no,prize_baht,prize_name,winner_id,pool,started_at,reveal_at)
    values(c,requested_prize,prize.baht,prize.name,chosen,snapshot,start_time,start_time+interval '5 seconds')
    returning * into result;
  return result;
end $$;

-- Sales are no longer closed by spinning.
update lucky_draw.campaigns set frozen_at = null where frozen_at is not null;

-- ---------------------------------------------------------------- privileges and RLS (as db/005)
revoke all on table lucky_draw.prizes from public, anon, authenticated;
revoke all on function lucky_draw.set_rules(uuid,uuid,numeric,numeric,jsonb) from public, anon, authenticated;
revoke all on function lucky_draw.default_prizes() from public, anon, authenticated;
revoke all on function lucky_draw.reset_goal(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function lucky_draw.reset_goal(uuid,uuid,boolean) to lucky_draw_backend;
grant select on table lucky_draw.prizes to lucky_draw_backend;
grant select on lucky_draw.standings, lucky_draw.progress to lucky_draw_backend;
grant execute on function lucky_draw.set_rules(uuid,uuid,numeric,numeric,jsonb) to lucky_draw_backend;
alter table lucky_draw.prizes enable row level security;
drop policy if exists backend_reads on lucky_draw.prizes;
create policy backend_reads on lucky_draw.prizes for select to lucky_draw_backend using (true);
commit;
