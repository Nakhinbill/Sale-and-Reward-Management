-- Organizers can see and correct anyone's sales. Run once as project owner in SQL Editor, AFTER db/001 … db/006.
-- Safe to re-run.
--
-- * lucky_draw.admin_set_sale(actor, campaign, employee, request_id, amount) adds, changes or (amount null)
--   deletes one receipt of a campaign member. Keyed by request_id, so repeating a call is harmless: an add
--   retried after a lost reply can't create a second receipt. A changed receipt keeps its recorded_at (so a
--   goal reset still treats it as the old sale it is) and gets edited_at; a new one is recorded now.
-- * Every change is logged in lucky_draw.sale_changes (old amount, new amount, who, when). A deleted receipt
--   has new_amount null; an added one has old_amount null.
-- * Totals, tickets and the team total follow at once (they are views). Saved draws keep their pool snapshot.
begin;
set local search_path = pg_catalog, lucky_draw;

alter table lucky_draw.sales add column if not exists edited_at timestamptz; -- null: never changed by an organizer

create table if not exists lucky_draw.sale_changes (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references lucky_draw.campaigns on delete cascade,
  user_id uuid not null,
  request_id uuid not null,
  old_amount numeric(14,2),
  new_amount numeric(14,2),
  changed_by uuid not null,
  changed_at timestamptz not null default clock_timestamp()
);
create index if not exists sale_changes_by_receipt on lucky_draw.sale_changes(campaign_id, user_id, request_id);

create or replace function lucky_draw.admin_set_sale(actor uuid, c uuid, employee uuid, req uuid, value numeric)
returns lucky_draw.sales language plpgsql security definer set search_path = pg_catalog,lucky_draw,pg_temp as $$
declare camp campaigns; before sales; after sales;
begin
  perform require_organizer(actor);
  select * into strict camp from campaigns where id=c for update; -- serializes with record_sale and spin
  if value is not null and value <> round(value,2) then raise exception 'Use at most two decimal places'; end if;
  select * into before from sales where campaign_id=c and user_id=employee and request_id=req for update;
  if value is null then
    if before.request_id is null then return null; end if;
    delete from sales where campaign_id=c and user_id=employee and request_id=req;
  elsif before.request_id is null then
    insert into sales(campaign_id,user_id,request_id,amount) values(c,employee,req,value) returning * into after;
  elsif before.amount = value then
    return before;
  else
    update sales set amount=value, edited_at=clock_timestamp()
      where campaign_id=c and user_id=employee and request_id=req returning * into after;
  end if;
  insert into sale_changes(campaign_id,user_id,request_id,old_amount,new_amount,changed_by)
    values(c,employee,req,before.amount,value,actor);
  return after;
end $$;

revoke all on table lucky_draw.sale_changes from public, anon, authenticated;
revoke all on function lucky_draw.admin_set_sale(uuid,uuid,uuid,uuid,numeric) from public, anon, authenticated;
grant select on table lucky_draw.sale_changes to lucky_draw_backend;
grant execute on function lucky_draw.admin_set_sale(uuid,uuid,uuid,uuid,numeric) to lucky_draw_backend;
alter table lucky_draw.sale_changes enable row level security;
drop policy if exists backend_reads on lucky_draw.sale_changes;
create policy backend_reads on lucky_draw.sale_changes for select to lucky_draw_backend using (true);
commit;
