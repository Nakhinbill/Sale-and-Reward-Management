  -- Backend reads under row level security, and an optional team. Run once as project owner in SQL Editor,
  -- AFTER db/001 … db/004. Safe to re-run.
  --
  -- * Supabase projects can have an `ensure_rls` event trigger that turns on RLS for every new table. With RLS
  --   on and no policy, lucky_draw_backend's direct reads (organizers, campaigns, members, …) return no rows:
  --   employees then never see the campaign they just joined. This file turns RLS on for every lucky_draw
  --   table (so every database behaves the same) and lets lucky_draw_backend read all rows. anon and
  --   authenticated still have no grants on the schema. Writes keep going through the security definer
  --   functions, which run as the table owner.
  -- * members.team may now be empty: employees join with just their name; the organizer can add a team.
  begin;
  set local search_path = pg_catalog, lucky_draw;

  do $$
  declare t regclass;
  begin
    for t in select c.oid::regclass from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'lucky_draw' and c.relkind in ('r', 'p')
    loop
      execute format('alter table %s enable row level security', t);
      execute format('drop policy if exists backend_reads on %s', t);
      execute format('create policy backend_reads on %s for select to lucky_draw_backend using (true)', t);
    end loop;
  end $$;

  alter table lucky_draw.members drop constraint if exists members_team_check;
  alter table lucky_draw.members alter column team set default '';
  commit;
