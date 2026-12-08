"""Connection pool for the dedicated server login (a member of lucky_draw_backend).

* Default isolation (READ COMMITTED) is kept on purpose: the contract functions lock the campaign row
  and rely on each later statement seeing rows committed while they waited.
* prepare_threshold=None keeps the pool compatible with Supabase's transaction pooler (port 6543).
* All SQL is parameterized; schema names are always qualified.
"""

from __future__ import annotations

import logging

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

log = logging.getLogger("lucky_draw.db")


def make_pool(database_url: str, max_size: int) -> ConnectionPool:
    return ConnectionPool(
        database_url,
        min_size=1,
        max_size=max_size,
        open=False,
        kwargs={"prepare_threshold": None, "row_factory": dict_row, "application_name": "lucky_draw_api"},
        name="lucky_draw",
    )


def check_login(pool: ConnectionPool) -> dict:
    """Refuse to serve with a superuser / owner login or a login outside lucky_draw_backend."""
    with pool.connection() as conn:
        row = conn.execute(
            """
            select current_user as login, r.rolsuper as is_super, r.rolbypassrls as bypass_rls,
                   coalesce((select pg_has_role(current_user, b.oid, 'member')
                             from pg_catalog.pg_roles b where b.rolname = 'lucky_draw_backend'), false) as is_backend,
                   exists(select 1 from pg_catalog.pg_namespace where nspname = 'lucky_draw') as has_schema,
                   pg_catalog.current_setting('transaction_isolation') as isolation,
                   pg_catalog.to_regprocedure('lucky_draw.reset_draws(uuid,uuid)') is not null as has_reset,
                   pg_catalog.to_regclass('lucky_draw.excluded') is not null as has_exclusions,
                   pg_catalog.to_regprocedure('lucky_draw.join_current(uuid,text,text)') is not null as has_join,
                   pg_catalog.to_regclass('lucky_draw.prizes') is not null
                     and pg_catalog.to_regprocedure('lucky_draw.reset_goal(uuid,uuid,boolean)') is not null as has_rules,
                   pg_catalog.to_regprocedure('lucky_draw.admin_set_sale(uuid,uuid,uuid,uuid,numeric)') is not null
                     as has_admin_sales,
                   (select pg_catalog.array_agg(c.relname::text order by c.relname)
                    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
                    where n.nspname = 'lucky_draw' and c.relkind in ('r', 'p') and c.relrowsecurity
                      and not exists (select 1 from pg_catalog.pg_policy p
                                      where p.polrelid = c.oid and p.polcmd in ('r', '*')
                                        and (0::oid = any(p.polroles) or exists (
                                          select 1 from pg_catalog.pg_roles b
                                          where b.rolname = 'lucky_draw_backend' and b.oid = any(p.polroles))))
                   ) as rls_hidden
            from pg_catalog.pg_roles r where r.rolname = current_user
            """
        ).fetchone()
    problems = []
    if not row["has_schema"]:
        problems.append("schema lucky_draw is missing (run db/001_lucky_draw_fresh.sql)")
    if not row["is_backend"]:
        problems.append(f"login {row['login']!r} is not a member of lucky_draw_backend")
    if row["is_super"] or row["bypass_rls"]:
        problems.append(f"login {row['login']!r} is a superuser/bypassrls role; use the dedicated lucky_draw_api login")
    if row["isolation"] != "read committed":
        problems.append(f"default isolation is {row['isolation']!r}, expected 'read committed'")
    if row["rls_hidden"]:
        # Without a read policy the API sees empty tables: employees could never find their campaign.
        problems.append(
            "row level security hides lucky_draw." + ", lucky_draw.".join(row["rls_hidden"])
            + " from lucky_draw_backend (run db/005_rls_and_optional_team.sql)"
        )
    if problems:
        raise RuntimeError("Database login check failed: " + "; ".join(problems))
    if not row["has_reset"]:
        log.warning("lucky_draw.reset_draws is missing: run db/002_reset_draws.sql to enable draw resets")
    if not row["has_join"]:
        log.warning("lucky_draw.join_current is missing: run db/004_self_join.sql so employees can join themselves")
    if not row["has_admin_sales"]:
        log.warning("lucky_draw.admin_set_sale is missing: run db/007_admin_sales.sql so organizers can edit sales")
    if not row["has_exclusions"]:
        raise RuntimeError("Database check failed: table lucky_draw.excluded is missing (run db/003_draw_exclusions.sql)")
    if not row["has_rules"]:
        raise RuntimeError(
            "Database check failed: lucky_draw.prizes or lucky_draw.reset_goal is missing (run db/006_flexible_rules.sql)"
        )
    log.info("database login %s OK (member of lucky_draw_backend, read committed)", row["login"])
    return row
