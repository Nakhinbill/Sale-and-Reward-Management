-- LOCAL ISOLATED DATABASE ONLY. Never run this in a Supabase project.
-- Supplies the few Supabase objects that db/001_lucky_draw_fresh.sql depends on, so the contract can be
-- applied unchanged to a plain PostgreSQL cluster: the anon/authenticated roles and auth.users.
begin;
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text unique,
  created_at timestamptz not null default now()
);
revoke all on schema auth from public;
commit;
