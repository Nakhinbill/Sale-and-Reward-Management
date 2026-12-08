"""Acceptance tests run directly against db/001_lucky_draw_fresh.sql as the lucky_draw_api login."""

from __future__ import annotations

import threading
import time
import uuid
from decimal import Decimal

import psycopg
import pytest

from app.money import PRIZE_BAHT, ticket_window


def raises_db(message: str):
    return pytest.raises(psycopg.Error, match=message)


# ------------------------------------------------------------------ tickets and bonus
def test_two_sales_make_43000_and_two_tickets(db):
    cid = db.campaign({"emp_a": ["20000", "23000"]})
    s = db.standing(cid, "emp_a")
    assert s["total"] == Decimal("43000.00")
    assert s["tickets"] == 2


def test_24999_99_has_no_ticket(db):
    cid = db.campaign({"emp_a": ["24999.99"]})
    assert db.standing(cid, "emp_a")["tickets"] == 0


@pytest.mark.parametrize("tickets", [0, 1, 2, 5])
def test_backend_threshold_mirror_matches_view(db, tickets):
    _, upcoming = ticket_window(tickets)
    cid = db.campaign({"emp_a": [str(upcoming - Decimal("0.01"))]})
    assert db.standing(cid, "emp_a")["tickets"] == tickets
    db.sale(cid, "emp_a", "0.01")
    assert db.standing(cid, "emp_a")["tickets"] == tickets + 1


def test_bonus_locked_at_400000_unlocked_at_400000_01(db):
    cid = db.campaign({"emp_a": ["250000"], "emp_b": ["150000"]})
    p = db.progress(cid)
    assert p["total"] == Decimal("400000.00") and p["bonus_unlocked"] is False
    db.sale(cid, "emp_b", "0.01")
    p = db.progress(cid)
    assert p["total"] == Decimal("400000.01") and p["bonus_unlocked"] is True


def test_shared_ranks(db):
    cid = db.campaign({"emp_a": ["30000"], "emp_b": ["30000"], "emp_c": ["10000"]})
    ranks = {k: db.standing(cid, k)["seller_rank"] for k in ("emp_a", "emp_b", "emp_c")}
    assert ranks == {"emp_a": 1, "emp_b": 1, "emp_c": 3}


# ------------------------------------------------------------------ record_sale
def test_same_request_returns_same_receipt(db):
    cid = db.campaign({"emp_a": []})
    req = uuid.uuid4()
    first = db.sale(cid, "emp_a", "1500.50", req)
    again = db.sale(cid, "emp_a", "1500.50", req)
    assert first == again
    assert db.standing(cid, "emp_a")["total"] == Decimal("1500.50")
    with raises_db("Request already used with another amount"):
        db.sale(cid, "emp_a", "1500.51", req)


def test_request_id_is_scoped_to_account(db):
    cid = db.campaign({"emp_a": [], "emp_b": []})
    req = uuid.uuid4()
    db.sale(cid, "emp_a", "100", req)
    db.sale(cid, "emp_b", "200", req)
    assert db.standing(cid, "emp_a")["total"] == Decimal("100")
    assert db.standing(cid, "emp_b")["total"] == Decimal("200")


def test_sale_validation(db):
    cid = db.campaign({"emp_a": []})
    with raises_db("Use at most two decimal places"):
        db.sale(cid, "emp_a", "1.005")
    with pytest.raises(psycopg.errors.CheckViolation):
        db.sale(cid, "emp_a", "0")


def test_non_member_cannot_record_sale(db):
    cid = db.campaign({"emp_a": []})
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        db.sale(cid, "outsider", "100")


def test_retry_after_freezing_returns_receipt_but_new_sale_is_rejected(db):
    cid = db.campaign({"emp_a": []})
    req = uuid.uuid4()
    saved = db.sale(cid, "emp_a", "30000", req)
    db.spin(cid, 1)
    assert db.frozen_at(cid) is not None
    assert db.sale(cid, "emp_a", "30000", req) == saved  # ambiguous-response retry still resolves
    with raises_db("Sales are closed"):
        db.sale(cid, "emp_a", "100")


# ------------------------------------------------------------------ spin
def test_empty_pool_keeps_campaign_open(db):
    cid = db.campaign({"emp_a": ["24999.99"]})
    with raises_db("No eligible employees remain"):
        db.spin(cid, 1)
    assert db.frozen_at(cid) is None
    db.sale(cid, "emp_a", "0.01")  # still open for sales


def test_one_person_pool(db, users):
    cid = db.campaign({"emp_a": ["25000"], "emp_b": ["100"]})
    d = db.spin(cid, 1)
    assert d["winner_id"] == users["emp_a"]["uuid"]
    assert d["pool"] == [{"user_id": users["emp_a"]["id"], "name": users["emp_a"]["name"], "tickets": 1}]
    time.sleep(5.2)
    with raises_db("No eligible employees remain"):
        db.spin(cid, 2)


def test_prize_order_reveal_wait_bonus_and_no_repeat_winners(db):
    cid = db.campaign({"emp_a": ["150000"], "emp_b": ["150000"], "emp_c": ["100000.01"]})
    with raises_db("Invalid prize order"):
        db.spin(cid, 2)
    d1 = db.spin(cid, 1)
    assert db.spin(cid, 1)["id"] == d1["id"]  # retry of the displayed prize returns the saved draw
    with raises_db("Spin still running"):
        db.spin(cid, 2)
    time.sleep(5.2)
    d2 = db.spin(cid, 2)
    time.sleep(5.2)
    d3 = db.spin(cid, 3)
    winners = {d1["winner_id"], d2["winner_id"], d3["winner_id"]}
    assert len(winners) == 3
    assert [d1["prize_baht"], d2["prize_baht"], d3["prize_baht"]] == [PRIZE_BAHT[1], PRIZE_BAHT[2], PRIZE_BAHT[3]]
    # the winner stays in that spin's pool, pool is ordered by user_id and shrinks for later prizes
    for d in (d1, d2, d3):
        ids = [p["user_id"] for p in d["pool"]]
        assert str(d["winner_id"]) in ids and ids == sorted(ids)
    assert len(d1["pool"]) == 3 and len(d2["pool"]) == 2 and len(d3["pool"]) == 1
    assert (d1["reveal_at"] - d1["started_at"]).total_seconds() == 5


def test_bonus_prize_needs_more_than_400000(db):
    cid = db.campaign({"emp_a": ["200000"], "emp_b": ["200000"], "emp_c": ["25000"]})
    # 425,000 total -> unlocked; now a campaign at exactly 400,000:
    cid2 = db.campaign({"emp_a": ["200000"], "emp_b": ["175000"], "emp_c": ["25000"]})
    assert db.progress(cid)["bonus_unlocked"] and not db.progress(cid2)["bonus_unlocked"]
    db.spin(cid2, 1)
    time.sleep(5.2)
    db.spin(cid2, 2)
    time.sleep(5.2)
    with raises_db("Bonus locked"):
        db.spin(cid2, 3)


def test_simultaneous_organizer_clicks_create_one_draw(db):
    cid = db.campaign({"emp_a": ["25000"], "emp_b": ["43000"], "emp_c": ["61000"]})
    barrier = threading.Barrier(8)
    results, errors = [], []

    def click():
        try:
            barrier.wait()
            results.append(db.spin(cid, 1)["id"])
        except Exception as exc:  # pragma: no cover - reported below
            errors.append(exc)

    threads = [threading.Thread(target=click) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert not errors
    assert len(results) == 8 and len(set(results)) == 1
    assert db.one("select count(*) as n from lucky_draw.draws where campaign_id=%s", (cid,))["n"] == 1


# ------------------------------------------------------------------ sale vs first spin
def _wait_blocked(cluster, n: int, timeout: float = 10):
    deadline = time.time() + timeout
    with psycopg.connect(cluster.dsn(), autocommit=True) as mon:
        while time.time() < deadline:
            blocked = mon.execute(
                "select count(*) from pg_stat_activity where usename='lucky_draw_api' and wait_event_type='Lock'"
            ).fetchone()[0]
            if blocked >= n:
                return
            time.sleep(0.05)
    raise AssertionError("sessions did not block on the campaign lock")


@pytest.mark.parametrize("first", ["sale", "spin"])
def test_concurrent_sale_and_first_spin(db, cluster, users, first):
    cid = db.campaign({"emp_a": ["25000"], "emp_b": ["20000"]})
    outcome: dict = {}

    def do_sale():
        try:
            outcome["sale"] = db.sale(cid, "emp_b", "5000")
        except psycopg.Error as exc:
            outcome["sale_error"] = exc.diag.message_primary

    def do_spin():
        outcome["draw"] = db.spin(cid, 1)

    holder = psycopg.connect(cluster.dsn())  # superuser connection holding the campaign row lock
    holder.execute("select 1 from lucky_draw.campaigns where id=%s for update", (cid,))
    order = [do_sale, do_spin] if first == "sale" else [do_spin, do_sale]
    threads = []
    for i, fn in enumerate(order, start=1):
        t = threading.Thread(target=fn)
        t.start()
        threads.append(t)
        _wait_blocked(cluster, i)
    holder.rollback()
    holder.close()
    [t.join(15) for t in threads]

    pool = {p["user_id"]: p["tickets"] for p in outcome["draw"]["pool"]}
    if first == "sale":
        assert outcome["sale"]["recorded_at"] < db.frozen_at(cid)
        assert pool == {users["emp_a"]["id"]: 1, users["emp_b"]["id"]: 1}  # the sale counted
    else:
        assert outcome["sale_error"] == "Sales are closed"
        assert pool == {users["emp_a"]["id"]: 1}
        assert db.standing(cid, "emp_b")["total"] == Decimal("20000")


def test_concurrent_sale_and_spin_race_is_consistent(db, users):
    for _ in range(15):
        cid = db.campaign({"emp_a": ["25000"], "emp_b": ["20000"]})
        barrier = threading.Barrier(2)
        out: dict = {}

        def sale():
            barrier.wait()
            try:
                out["sale"] = db.sale(cid, "emp_b", "5000")
            except psycopg.Error as exc:
                out["err"] = exc.diag.message_primary

        def spin():
            barrier.wait()
            out["draw"] = db.spin(cid, 1)

        ts = [threading.Thread(target=sale), threading.Thread(target=spin)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        pool = {p["user_id"]: p["tickets"] for p in out["draw"]["pool"]}
        if "sale" in out:
            assert out["sale"]["recorded_at"] < db.frozen_at(cid) and pool.get(users["emp_b"]["id"]) == 1
        else:
            assert out["err"] == "Sales are closed" and users["emp_b"]["id"] not in pool


def test_selection_is_proportional_to_tickets(db, users):
    """600 independent first spins with 1/2/3 tickets: chi-square vs 1:2:3 (p > 0.001)."""
    counts = {"emp_a": 0, "emp_b": 0, "emp_c": 0}
    by_id = {users[k]["uuid"]: k for k in counts}
    with db.connect() as conn:
        for _ in range(600):
            cid = conn.execute("select lucky_draw.new_campaign(%s,'p') as id", (db.org,)).fetchone()["id"]
            for key, amount in (("emp_a", "25000"), ("emp_b", "43000"), ("emp_c", "61000")):
                u = users[key]
                conn.execute("select lucky_draw.set_member(%s,%s,%s,%s,%s)", (db.org, cid, u["uuid"], u["name"], u["team"]))
                conn.execute("select lucky_draw.record_sale(%s,%s,%s,%s::numeric)", (u["uuid"], cid, uuid.uuid4(), amount))
            winner = conn.execute("select winner_id from lucky_draw.spin(%s,%s,1)", (db.org, cid)).fetchone()["winner_id"]
            counts[by_id[winner]] += 1
    expected = {"emp_a": 100, "emp_b": 200, "emp_c": 300}
    chi2 = sum((counts[k] - expected[k]) ** 2 / expected[k] for k in counts)
    assert chi2 < 13.8, counts


# ------------------------------------------------------------------ privileges
def test_backend_login_cannot_write_tables_directly(db, users):
    cid = db.campaign({"emp_a": []})
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        db.one("insert into lucky_draw.sales(campaign_id,user_id,request_id,amount) values (%s,%s,%s,1)",
               (cid, users["emp_a"]["uuid"], uuid.uuid4()))
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        db.one("update lucky_draw.campaigns set frozen_at=null where id=%s", (cid,))


def test_employee_actor_cannot_use_organizer_functions(db, users):
    cid = db.campaign({"emp_a": ["30000"]})
    emp = users["emp_a"]["uuid"]
    for q, p in [
        ("select lucky_draw.new_campaign(%s,'x')", (emp,)),
        ("select lucky_draw.set_member(%s,%s,%s,'x','y')", (emp, cid, emp)),
        ("select * from lucky_draw.spin(%s,%s,1)", (emp, cid)),
    ]:
        with raises_db("Organizer required"):
            db.one(q, p)


def test_browser_roles_have_no_access(cluster):
    with psycopg.connect(cluster.dsn(), autocommit=True) as conn:
        for role in ("anon", "authenticated", "public"):
            r = conn.execute(
                """select has_schema_privilege(%(r)s,'lucky_draw','usage') as schema_usage,
                          has_function_privilege(%(r)s,'lucky_draw.record_sale(uuid,uuid,uuid,numeric)','execute') as sale,
                          has_function_privilege(%(r)s,'lucky_draw.spin(uuid,uuid,integer)','execute') as spin,
                          has_function_privilege(%(r)s,'lucky_draw.join_current(uuid,text,text)','execute') as joins""",
                {"r": role},
            ).fetchone()
            assert r == (False, False, False, False), role


# ------------------------------------------------------------------ reset_draws (db/002_reset_draws.sql)
def test_reset_draws_reopens_campaign_and_restarts_at_prize_1(db):
    cid = db.campaign({"emp_a": ["25000"], "emp_b": ["43000"]})
    assert db.one("select lucky_draw.reset_draws(%s,%s) as n", (db.org, cid))["n"] == 0  # nothing to clear
    first = db.spin(cid, 1)
    with raises_db("Spin still running"):
        db.one("select lucky_draw.reset_draws(%s,%s)", (db.org, cid))
    time.sleep(5.2)
    assert db.one("select lucky_draw.reset_draws(%s,%s) as n", (db.org, cid))["n"] == 1
    assert db.frozen_at(cid) is None
    assert db.one("select count(*) as n from lucky_draw.draws where campaign_id=%s", (cid,))["n"] == 0
    db.sale(cid, "emp_a", "100")  # sales are open again
    again = db.spin(cid, 1)  # prize order restarts and the previous winner is eligible again
    assert again["id"] != first["id"] and len(again["pool"]) == 2
    assert db.frozen_at(cid) is not None


def test_reset_draws_requires_organizer_and_campaign(db, users):
    cid = db.campaign({"emp_a": ["30000"]})
    with raises_db("Organizer required"):
        db.one("select lucky_draw.reset_draws(%s,%s)", (users["emp_a"]["uuid"], cid))
    with pytest.raises(psycopg.errors.NoDataFound):
        db.one("select lucky_draw.reset_draws(%s,%s)", (db.org, uuid.uuid4()))


def test_browser_roles_cannot_reset(cluster):
    with psycopg.connect(cluster.dsn(), autocommit=True) as conn:
        for role in ("anon", "authenticated", "public"):
            r = conn.execute(
                "select has_function_privilege(%(r)s,'lucky_draw.reset_draws(uuid,uuid)','execute') as v", {"r": role}
            ).fetchone()
            assert r == (False,), role


# ------------------------------------------------------------------ exclusions (db/003_draw_exclusions.sql)
def exclude(db, cid, key, take_out=True, actor=None):
    db.one("select lucky_draw.set_excluded(%s,%s,%s,%s)", (actor or db.org, cid, db.users[key]["uuid"], take_out))


def test_excluded_member_is_left_out_of_spin_pool(db, users):
    cid = db.campaign({"emp_a": ["25000"], "emp_b": ["43000"], "emp_c": ["61000"]})
    exclude(db, cid, "emp_b")
    exclude(db, cid, "emp_b")  # repeat is a no-op
    exclude(db, cid, "emp_c")
    exclude(db, cid, "emp_c", False)  # back in
    d = db.spin(cid, 1)
    pool = {p["user_id"] for p in d["pool"]}
    assert pool == {users["emp_a"]["id"], users["emp_c"]["id"]}
    assert d["winner_id"] != users["emp_b"]["uuid"]


def test_excluding_everyone_keeps_campaign_open_and_survives_reset(db):
    cid = db.campaign({"emp_a": ["25000"]})
    exclude(db, cid, "emp_a")
    with raises_db("No eligible employees remain"):
        db.spin(cid, 1)
    assert db.frozen_at(cid) is None
    exclude(db, cid, "emp_a", False)
    db.spin(cid, 1)
    exclude(db, cid, "emp_a")  # allowed after sales close
    time.sleep(5.2)
    db.one("select lucky_draw.reset_draws(%s,%s)", (db.org, cid))
    with raises_db("No eligible employees remain"):
        db.spin(cid, 1)


def test_set_excluded_requires_organizer_and_member(db, users):
    cid = db.campaign({"emp_a": ["30000"]})
    with raises_db("Organizer required"):
        exclude(db, cid, "emp_a", actor=users["emp_a"]["uuid"])
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        exclude(db, cid, "outsider")


def test_backend_and_browser_cannot_write_exclusions_directly(db, cluster, users):
    cid = db.campaign({"emp_a": []})
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        db.one("insert into lucky_draw.excluded(campaign_id,user_id) values (%s,%s)", (cid, users["emp_a"]["uuid"]))
    with psycopg.connect(cluster.dsn(), autocommit=True) as conn:
        for role in ("anon", "authenticated", "public"):
            r = conn.execute(
                """select has_function_privilege(%(r)s,'lucky_draw.set_excluded(uuid,uuid,uuid,boolean)','execute'),
                          has_table_privilege(%(r)s,'lucky_draw.excluded','select')""",
                {"r": role},
            ).fetchone()
            assert r == (False, False), role


# ------------------------------------------------------------------ RLS and optional team (db/005_rls_and_optional_team.sql)
def test_backend_reads_every_table_with_rls_on(cluster, api_conn):
    with psycopg.connect(cluster.dsn(), autocommit=True) as conn:
        no_rls = conn.execute(
            """select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'lucky_draw' and c.relkind = 'r' and not c.relrowsecurity"""
        ).fetchall()
    assert no_rls == []
    assert api_conn.execute("select count(*) as n from lucky_draw.organizers").fetchone()["n"] == 1


def test_startup_check_refuses_rls_without_a_backend_read_policy(cluster):
    from app.db import check_login, make_pool

    with psycopg.connect(cluster.dsn(), autocommit=True) as conn:
        conn.execute("drop policy backend_reads on lucky_draw.members")
        try:
            pool = make_pool(cluster.api_dsn, 1)
            pool.open(wait=True, timeout=10)
            try:
                with pytest.raises(RuntimeError, match=r"hides lucky_draw\.members from lucky_draw_backend"):
                    check_login(pool)
            finally:
                pool.close()
        finally:
            conn.execute("create policy backend_reads on lucky_draw.members for select to lucky_draw_backend using (true)")


def test_join_without_team(db, users):
    cid = db.campaign()  # the newest campaign is the current one
    emp = users["outsider"]["uuid"]
    assert db.one("select lucky_draw.join_current(%s,'ไม่มีทีม','') as id", (emp,))["id"] == cid
    row = db.one("select team from lucky_draw.members where campaign_id=%s and user_id=%s", (cid, emp))
    assert row["team"] == ""
