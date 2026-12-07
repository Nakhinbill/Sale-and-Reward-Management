-- Standalone Supabase baseline. Run once as project owner in SQL Editor.
-- Requires auth.users. Creates only new app objects. An existing lucky_draw
-- schema causes the transaction to abort. No old migrations are required.
begin;
create schema lucky_draw;
set local search_path = pg_catalog, lucky_draw;
create role lucky_draw_backend nologin;
revoke all on schema lucky_draw from public, anon, authenticated;
create table lucky_draw.organizers (user_id uuid primary key references auth.users(id));
create table lucky_draw.campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  created_at timestamptz not null default clock_timestamp(),
  frozen_at timestamptz
);
create table lucky_draw.members (
  campaign_id uuid references lucky_draw.campaigns,
  user_id uuid references auth.users(id),
  display_name text not null check (btrim(display_name) <> ''),
  team text not null check (btrim(team) <> ''),
  primary key (campaign_id,user_id)
);
create table lucky_draw.sales (
  campaign_id uuid not null, user_id uuid not null, request_id uuid not null,
  amount numeric(14,2) not null check (amount > 0 and amount <> 'NaN'::numeric),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (campaign_id,user_id,request_id),
  foreign key (campaign_id,user_id) references lucky_draw.members
);
create table lucky_draw.draws (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null, prize_no integer not null check (prize_no between 1 and 3),
  prize_baht integer generated always as (case when prize_no=2 then 300 else 500 end) stored,
  winner_id uuid not null, pool jsonb not null,
  started_at timestamptz not null, reveal_at timestamptz not null,
  foreign key (campaign_id,winner_id) references lucky_draw.members,
  unique(campaign_id,prize_no), unique(campaign_id,winner_id)
);

create view lucky_draw.standings as
with totals as (
  select m.*, coalesce(sum(s.amount),0) as total
  from lucky_draw.members m left join lucky_draw.sales s using(campaign_id,user_id)
  group by m.campaign_id,m.user_id
)
select totals.*, case when total<25000 then 0 else 1+floor((total-25000)/18000)::bigint end as tickets,
       rank() over(partition by campaign_id order by total desc) as seller_rank from totals;
create view lucky_draw.progress as
select c.id as campaign_id, coalesce(sum(s.amount),0) as total,
       coalesce(sum(s.amount),0)>400000 as bonus_unlocked
from lucky_draw.campaigns c left join lucky_draw.sales s on s.campaign_id=c.id group by c.id;

-- Actor IDs below come exclusively from a verified backend login.
create function lucky_draw.require_organizer(actor uuid) returns void
language plpgsql set search_path = pg_catalog,lucky_draw,pg_temp as $$
begin
  if not exists(select from organizers where user_id=actor) then
    raise exception 'Organizer required' using errcode='42501';
  end if;
end $$;

create function lucky_draw.new_campaign(actor uuid, title text) returns uuid
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare result uuid;
begin
  perform require_organizer(actor);
  insert into campaigns(name) values(title) returning id into result;
  return result;
end $$;

create function lucky_draw.set_member(actor uuid, c uuid, employee uuid, label text, team_name text)
returns void language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
begin
  perform require_organizer(actor);
  perform 1 from campaigns where id=c and frozen_at is null for update;
  if not found then raise exception 'Campaign unavailable for changes'; end if;
  insert into members values(c,employee,label,team_name)
    on conflict(campaign_id,user_id) do update set display_name=excluded.display_name, team=excluded.team;
end $$;

create function lucky_draw.record_sale(actor uuid,c uuid,req uuid,value numeric) returns lucky_draw.sales
language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare camp campaigns; receipt sales;
begin
  select * into strict camp from campaigns where id=c for update;
  select * into receipt from sales where campaign_id=c and user_id=actor and request_id=req;
  if found then
    if receipt.amount is distinct from value then raise exception 'Request already used with another amount'; end if;
    return receipt;
  end if;
  if camp.frozen_at is not null then raise exception 'Sales are closed'; end if;
  if value <> round(value,2) then raise exception 'Use at most two decimal places'; end if;
  insert into sales(campaign_id,user_id,request_id,amount) values(c,actor,req,value) returning * into receipt;
  return receipt;
end $$;

-- Send the displayed prize number with each click, so a retry cannot advance the draw.
create function lucky_draw.spin(actor uuid,c uuid,requested_prize integer) returns lucky_draw.draws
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
revoke all on all tables in schema lucky_draw from public,anon,authenticated;
revoke all on all functions in schema lucky_draw from public,anon,authenticated;
grant usage on schema lucky_draw to lucky_draw_backend;
grant select on all tables in schema lucky_draw to lucky_draw_backend;
grant execute on function lucky_draw.new_campaign(uuid,text), lucky_draw.set_member(uuid,uuid,uuid,text,text),
  lucky_draw.record_sale(uuid,uuid,uuid,numeric), lucky_draw.spin(uuid,uuid,integer) to lucky_draw_backend;
commit;

-- Bootstrap after creating Auth users (replace placeholders before executing).
-- insert into lucky_draw.organizers(user_id) values ('<organizer-auth-uuid>');
-- Create a dedicated server login privately via SQL Editor, choosing a strong unique password:
-- create role lucky_draw_api login inherit password '<new-private-password>';
-- grant lucky_draw_backend to lucky_draw_api;
-- Use the new login ONLY in FastAPI. Browser uses Supabase Auth and FastAPI.
