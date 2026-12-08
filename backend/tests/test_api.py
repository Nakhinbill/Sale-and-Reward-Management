"""API tests: verified-token identity, access control on every route, exact money, next-action states."""

from __future__ import annotations

import threading
import time
import uuid

import jwt
import pytest


@pytest.fixture
def campaign(client, auth, users):
    """Create a campaign through the API and enroll the given members."""

    def make(members: dict[str, list[str]] | None = None) -> str:
        r = client.post("/api/campaigns", json={"title": "แคมเปญทดสอบ API"}, headers=auth("organizer"))
        assert r.status_code == 201, r.text
        cid = r.json()["id"]
        for key, amounts in (members or {}).items():
            u = users[key]
            r = client.put(f"/api/campaigns/{cid}/members/{u['id']}", json={"display_name": u["name"], "team": u["team"]},
                           headers=auth("organizer"))
            assert r.status_code == 200, r.text
            for a in amounts:
                sale(client, auth, cid, key, a)
        return cid

    return make


def sale(client, auth, cid, key, amount, req=None):
    r = client.post(f"/api/campaigns/{cid}/sales", json={"request_id": str(req or uuid.uuid4()), "amount": amount},
                    headers=auth(key))
    assert r.status_code == 200, r.text
    return r.json()["receipt"]


# ------------------------------------------------------------------ authentication
def test_requires_bearer_token(client, campaign):
    cid = campaign()
    assert client.get("/api/me").status_code == 401
    assert client.get(f"/api/campaigns/{cid}/live").status_code == 401
    assert client.get("/api/me", headers={"Authorization": "Bearer nonsense"}).status_code == 401


@pytest.mark.parametrize(
    "overrides",
    [{"aud": "anon"}, {"iss": "https://evil.example/auth/v1"}, {"exp": 1_000_000}, {"role": "anon"},
     {"is_anonymous": True}],
)
def test_rejects_wrong_claims(client, issuer, users, overrides):
    token = issuer.token(users["organizer"]["id"], **overrides)
    assert client.get("/api/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_rejects_forged_hs256_and_foreign_keys(client, users):
    claims = {"sub": users["organizer"]["id"], "aud": "authenticated", "role": "authenticated",
              "iss": "http://mock-auth.invalid/auth/v1", "exp": int(time.time()) + 600}
    forged = jwt.encode(claims, "guessed-secret", algorithm="HS256")
    assert client.get("/api/me", headers={"Authorization": f"Bearer {forged}"}).status_code == 401
    from mock_auth import Issuer

    other = Issuer("http://mock-auth.invalid").token(users["organizer"]["id"])  # right claims, wrong key
    assert client.get("/api/me", headers={"Authorization": f"Bearer {other}"}).status_code == 401


def test_actor_comes_only_from_token(client, auth, users, campaign):
    cid = campaign({"emp_a": [], "emp_b": []})
    body = {"request_id": str(uuid.uuid4()), "amount": "100", "actor": users["emp_b"]["id"]}
    r = client.post(f"/api/campaigns/{cid}/sales", json=body, headers=auth("emp_a"))
    assert r.status_code == 422  # unknown fields are rejected outright
    me = client.get("/api/me", headers=auth("emp_a")).json()
    assert me["user_id"] == users["emp_a"]["id"] and me["is_organizer"] is False


# ------------------------------------------------------------------ access control
def test_unauthorized_roster_receipt_and_draw_access(client, auth, users, campaign):
    cid = campaign({"emp_a": ["30000"], "emp_b": ["40000"]})
    out = auth("outsider")
    for path in ("members", "sales/mine", "standings", "live", "eligible"):
        r = client.get(f"/api/campaigns/{cid}/{path}", headers=out)
        assert r.status_code == 403, (path, r.text)
    # employees cannot read the roster or eligibility list, nor perform organizer actions
    emp = auth("emp_a")
    assert client.get(f"/api/campaigns/{cid}/members", headers=emp).status_code == 403
    assert client.get(f"/api/campaigns/{cid}/eligible", headers=emp).status_code == 403
    assert client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=emp).status_code == 403
    assert client.post("/api/campaigns", json={"title": "x"}, headers=emp).status_code == 403
    r = client.put(f"/api/campaigns/{cid}/members/{users['emp_c']['id']}", json={"display_name": "x", "team": "y"},
                   headers=emp)
    assert r.status_code == 403
    # outsider cannot sell or spin; organizer who is not enrolled cannot sell either
    assert client.post(f"/api/campaigns/{cid}/sales", json={"request_id": str(uuid.uuid4()), "amount": "1"},
                       headers=out).status_code == 403
    assert client.post(f"/api/campaigns/{cid}/sales", json={"request_id": str(uuid.uuid4()), "amount": "1"},
                       headers=auth("organizer")).status_code == 403
    assert client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=out).status_code == 403
    # receipts are always the caller's own
    mine = client.get(f"/api/campaigns/{cid}/sales/mine", headers=emp).json()["receipts"]
    assert [r["amount"] for r in mine] == ["30000.00"]
    # campaign list only shows joined campaigns to employees
    assert cid not in [c["id"] for c in client.get("/api/me", headers=out).json()["campaigns"]]
    assert cid in [c["id"] for c in client.get("/api/me", headers=emp).json()["campaigns"]]
    # unknown campaign ids do not leak existence to non-organizers
    assert client.get(f"/api/campaigns/{uuid.uuid4()}/live", headers=emp).status_code == 403
    assert client.get(f"/api/campaigns/{uuid.uuid4()}/live", headers=auth("organizer")).status_code == 404


def test_set_member_unknown_auth_account(client, auth, campaign):
    cid = campaign()
    r = client.put(f"/api/campaigns/{cid}/members/{uuid.uuid4()}", json={"display_name": "ไม่มีตัวตน", "team": "A"},
                   headers=auth("organizer"))
    assert r.status_code == 404 and r.json()["code"] == "unknown_account"


def test_employee_joins_the_current_campaign_themselves(client, auth, users, campaign):
    campaign()  # an older campaign is not the current one
    cid = campaign({"emp_a": []})
    out, org = auth("outsider"), auth("organizer")
    assert client.post("/api/join", json={"display_name": "คนใหม่"}).status_code == 401
    assert client.post("/api/join", json={"display_name": " "}, headers=out).status_code == 422
    r = client.post("/api/join", json={"display_name": " คนใหม่ "}, headers=out)  # no team needed
    assert r.status_code == 200, r.text
    assert r.json() == {"campaign_id": cid}
    # the backend can read the new membership back even though every table has RLS on (db/005)
    mine = client.get("/api/me", headers=out).json()["campaigns"]
    assert [(c["id"], c["is_member"], c["display_name"], c["team"]) for c in mine] == [(cid, True, "คนใหม่", "")]
    sale(client, auth, cid, "outsider", "100")
    # joining again is harmless and keeps the name the organizer set
    client.put(f"/api/campaigns/{cid}/members/{users['outsider']['id']}", json={"display_name": "ชื่อจริง", "team": "ทีมจริง"},
               headers=org)
    r = client.post("/api/join", json={"display_name": "อื่น", "team": "อื่น"}, headers=out)
    assert r.json() == {"campaign_id": cid}
    row = next(m for m in client.get(f"/api/campaigns/{cid}/members", headers=org).json()["members"]
               if m["user_id"] == users["outsider"]["id"])
    assert (row["display_name"], row["team"], row["total"]) == ("ชื่อจริง", "ทีมจริง", "100.00")


# ------------------------------------------------------------------ sales and standings
def test_sale_flow_43000_two_tickets(client, auth, campaign):
    cid = campaign({"emp_a": []})
    r1 = sale(client, auth, cid, "emp_a", "20000")
    r2 = sale(client, auth, cid, "emp_a", "23,000")
    assert r1["amount"] == "20000.00" and r2["amount"] == "23000.00" and r1["request_id"] != r2["request_id"]
    me = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_a")).json()["me"]
    assert me == {"total": "43000.00", "tickets": 2, "rank": 1, "next_ticket_at": "61000.00",
                  "remaining_to_next": "18000.00", "step_progress": 0.0, "excluded": False}


def test_money_is_exact(client, auth, campaign):
    cid = campaign({"emp_a": ["0.10", "0.20"], "emp_b": ["24999.99"]})
    s = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_b")).json()
    assert s["rows"][0]["total"] == "24999.99" and s["me"]["tickets"] == 0 and s["me"]["remaining_to_next"] == "0.01"
    assert s["progress"]["total"] == "25000.29"
    assert [r["total"] for r in s["rows"]] == ["24999.99", "0.30"]


@pytest.mark.parametrize("amount", ["0", "0.00", "-5", "1.234", "abc", "1e5", "1000000000000", " ", "NaN"])
def test_invalid_amounts(client, auth, campaign, amount):
    cid = campaign({"emp_a": []})
    r = client.post(f"/api/campaigns/{cid}/sales", json={"request_id": str(uuid.uuid4()), "amount": amount},
                    headers=auth("emp_a"))
    assert r.status_code == 422


def test_amount_must_be_a_string(client, auth, campaign):
    cid = campaign({"emp_a": []})
    r = client.post(f"/api/campaigns/{cid}/sales", json={"request_id": str(uuid.uuid4()), "amount": 100.1},
                    headers=auth("emp_a"))
    assert r.status_code == 422


def test_ambiguous_retry_reuses_request_id(client, auth, campaign):
    cid = campaign({"emp_a": []})
    req = uuid.uuid4()
    first = sale(client, auth, cid, "emp_a", "1234.50", req)
    assert sale(client, auth, cid, "emp_a", "1234.50", req) == first
    r = client.post(f"/api/campaigns/{cid}/sales", json={"request_id": str(req), "amount": "999"}, headers=auth("emp_a"))
    assert r.status_code == 409 and r.json()["code"] == "request_conflict"
    assert len(client.get(f"/api/campaigns/{cid}/sales/mine", headers=auth("emp_a")).json()["receipts"]) == 1


def test_leaderboard_shared_ranks_and_me(client, auth, campaign):
    cid = campaign({"emp_a": ["50000"], "emp_b": ["50000"], "emp_c": ["10000"]})
    rows = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_c")).json()["rows"]
    assert [r["rank"] for r in rows] == [1, 1, 3]
    assert [r["is_me"] for r in rows] == [False, False, True]


def test_bonus_boolean_from_server(client, auth, campaign):
    cid = campaign({"emp_a": ["400000"]})
    p = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_a")).json()["progress"]
    goal = {"prize_no": 3, "name": "รางวัลโบนัส", "baht": 500, "goal": "400000.00", "position": 1.0}
    assert p == {"total": "400000.00", "since": None, "target": "400000.00", "bonus_unlocked": False, "ratio": 1.0,
                 "goals": [{**goal, "unlocked": False}]}
    sale(client, auth, cid, "emp_a", "0.01")
    p = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_a")).json()["progress"]
    assert p["bonus_unlocked"] is True and p["total"] == "400000.01" and p["goals"] == [{**goal, "unlocked": True}]


# ------------------------------------------------------------------ live state / spin
def live(client, auth, cid, key="organizer"):
    r = client.get(f"/api/campaigns/{cid}/live", headers=auth(key))
    assert r.status_code == 200, r.text
    return r.json()


def test_no_one_qualifies_keeps_campaign_open(client, auth, campaign):
    cid = campaign({"emp_a": ["24999.99"]})
    assert live(client, auth, cid)["next"]["state"] == "no_eligible"
    r = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=auth("organizer"))
    assert r.status_code == 409 and r.json()["code"] == "no_eligible"
    assert live(client, auth, cid)["frozen_at"] is None
    sale(client, auth, cid, "emp_a", "0.01")
    assert live(client, auth, cid)["next"] == {"state": "ready", "prize_no": 1, "prize_baht": 500,
                                                "prize_name": "รางวัลที่ 1", "goal": None,
                                                "available_at": None, "remaining_eligible": 1}


def test_full_draw_flow_with_all_winners(client, auth, users, campaign):
    cid = campaign({"emp_a": ["25000"], "emp_b": ["43000"], "emp_c": ["1000"]})  # 2 eligible, bonus locked
    org = auth("organizer")
    elig = client.get(f"/api/campaigns/{cid}/eligible", headers=org).json()
    assert elig["total_tickets"] == 3 and len(elig["eligible"]) == 2
    r = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=org)
    assert r.status_code == 200
    d1 = r.json()["draw"]
    assert d1["prize_baht"] == 500 and d1["winner_name"] in (users["emp_a"]["name"], users["emp_b"]["name"])
    assert d1["prize_name"] == "รางวัลที่ 1"
    # employees see the same saved draw; sales stay open while and after spinning
    for key in ("emp_a", "emp_c"):
        lv = live(client, auth, cid, key)
        assert lv["draws"][0] == d1 and lv["frozen_at"] is None
        assert lv["next"]["state"] == "revealing" and lv["next"]["prize_no"] == 2
    sale(client, auth, cid, "emp_a", "1")
    # retry of the displayed prize (ambiguous response) returns the same draw
    assert client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=org).json()["draw"]["id"] == d1["id"]
    r = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 2}, headers=org)
    assert r.status_code == 409 and r.json()["code"] == "spin_running"
    time.sleep(5.2)
    assert live(client, auth, cid)["next"]["state"] == "ready"
    d2 = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 2}, headers=org).json()["draw"]
    assert d2["prize_baht"] == 300 and d2["winner_id"] != d1["winner_id"]
    time.sleep(5.2)
    nxt = live(client, auth, cid)["next"]
    assert nxt["state"] == "all_won" and nxt["prize_no"] is None and nxt["remaining_eligible"] == 0
    # the roster stays editable after spinning
    r = client.put(f"/api/campaigns/{cid}/members/{users['emp_d']['id']}", json={"display_name": "x", "team": "y"},
                   headers=org)
    assert r.status_code == 200, r.text


def test_bonus_locked_state_after_two_prizes(client, auth, campaign):
    cid = campaign({"emp_a": ["25000"], "emp_b": ["25000"], "emp_c": ["25000"]})
    org = auth("organizer")
    client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=org)
    time.sleep(5.2)
    client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 2}, headers=org)
    time.sleep(5.2)
    nxt = live(client, auth, cid)["next"]
    assert (nxt["state"], nxt["prize_no"], nxt["goal"]) == ("bonus_locked", 3, "400000.00")
    r = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 3}, headers=org)
    assert r.status_code == 409 and r.json()["code"] == "bonus_locked"
    sale(client, auth, cid, "emp_c", "325000.01")  # sales are still open, so the bonus can still unlock
    assert live(client, auth, cid)["next"]["state"] == "ready"


def test_organizer_sets_ticket_price_and_prize_goals(client, auth, users, campaign):
    cid = campaign({"emp_a": ["30000"], "emp_b": ["150000"]})
    org, path = auth("organizer"), f"/api/campaigns/{cid}/rules"
    body = {
        "first_ticket_at": "10,000", "ticket_step": "5000",
        "prizes": [
            {"name": "รางวัลที่ 1", "baht": 1000},
            {"name": "โบนัส 200k", "baht": 500, "goal": "200000"},
            {"name": "โบนัส 400k", "baht": 800, "goal": "400000"},
        ],
    }
    assert client.put(path, json=body, headers=auth("emp_a")).status_code == 403
    for bad in ({**body, "ticket_step": "0"}, {**body, "prizes": []}, {**body, "prizes": [{"name": "x", "baht": 0}]},
                {**body, "prizes": [{"name": "x", "baht": 5, "goal": "-1"}]}, {**body, "extra": 1}):
        assert client.put(path, json=bad, headers=org).status_code == 422, bad
    r = client.put(path, json=body, headers=org)
    assert r.status_code == 200, r.text
    lv = r.json()["live"]
    assert lv["rules"]["first_ticket_at"] == "10000.00" and lv["rules"]["ticket_step"] == "5000.00"
    assert [(p["baht"], p["goal"], p["unlocked"]) for p in lv["rules"]["prizes"]] == [
        (1000, None, True), (500, "200000.00", False), (800, "400000.00", False)]
    assert lv["total"] == "180000.00" and lv["next"]["prize_baht"] == 1000
    s = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_a")).json()
    assert s["me"]["tickets"] == 5 and s["me"]["next_ticket_at"] == "35000.00"
    assert s["progress"]["target"] == "200000.00" and s["progress"]["ratio"] == 0.45
    assert [g["position"] for g in s["progress"]["goals"]] == [0.5, 1.0]
    # taking someone out of the wheel takes their sales out of the team total and them off the leaderboard;
    # the others are ranked among themselves
    client.put(f"/api/campaigns/{cid}/excluded/{users['emp_b']['id']}", json={"excluded": True}, headers=org)
    s = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_a")).json()
    assert s["progress"]["total"] == "30000.00"
    assert [(r["total"], r["rank"], r["is_me"]) for r in s["rows"]] == [("30000.00", 1, True)]
    assert s["me"]["rank"] == 1
    out = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_b")).json()
    assert users["emp_b"]["id"] not in [r["user_id"] for r in out["rows"]]
    assert out["me"]["excluded"] is True and out["me"]["rank"] is None and out["me"]["total"] == "150000.00"
    client.put(f"/api/campaigns/{cid}/excluded/{users['emp_b']['id']}", json={"excluded": False}, headers=org)
    s = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_a")).json()
    assert [(r["total"], r["rank"]) for r in s["rows"]] == [("150000.00", 1), ("30000.00", 2)]  # back on the board
    client.put(f"/api/campaigns/{cid}/excluded/{users['emp_b']['id']}", json={"excluded": True}, headers=org)
    # a saved draw keeps its prize when the list changes afterwards
    d1 = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=org).json()["draw"]
    r = client.put(path, json={**body, "prizes": [{"name": "ใหม่", "baht": 1}]}, headers=org)
    assert r.status_code == 200 and live(client, auth, cid)["draws"][0]["prize_baht"] == 1000 == d1["prize_baht"]


def test_simultaneous_api_spin_clicks(client, auth, campaign):
    cid = campaign({"emp_a": ["25000"], "emp_b": ["43000"]})
    barrier = threading.Barrier(5)
    ids, codes = [], []

    def click():
        barrier.wait()
        r = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=auth("organizer"))
        codes.append(r.status_code)
        ids.append(r.json()["draw"]["id"])

    ts = [threading.Thread(target=click) for _ in range(5)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert codes == [200] * 5 and len(set(ids)) == 1
    assert len(live(client, auth, cid)["draws"]) == 1


def test_organizer_can_reset_draws(client, auth, users, campaign):
    cid = campaign({"emp_a": ["25000"], "emp_b": ["43000"]})
    org = auth("organizer")
    path = f"/api/campaigns/{cid}/draws/reset"
    assert client.post(path, headers=auth("emp_a")).status_code == 403
    assert client.post(path, headers=auth("outsider")).status_code == 403
    first = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=org).json()["draw"]
    r = client.post(path, headers=org)
    assert r.status_code == 409 and r.json()["code"] == "spin_running"
    time.sleep(5.2)
    r = client.post(path, headers=org)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["cleared"] == 1 and body["live"]["draws"] == [] and body["live"]["frozen_at"] is None
    assert body["live"]["next"]["state"] == "ready" and body["live"]["next"]["prize_no"] == 1
    assert client.post(path, headers=org).json()["cleared"] == 0  # retry is harmless
    sale(client, auth, cid, "emp_a", "100")  # sales reopened
    again = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=org).json()["draw"]
    assert again["id"] != first["id"]


def test_organizer_can_take_people_out_of_the_wheel(client, auth, users, campaign):
    cid = campaign({"emp_a": ["25000"], "emp_b": ["43000"]})
    org = auth("organizer")
    path = f"/api/campaigns/{cid}/excluded/{users['emp_b']['id']}"
    assert client.put(path, json={"excluded": True}, headers=auth("emp_a")).status_code == 403
    r = client.put(path, json={"excluded": True}, headers=org)
    assert r.status_code == 200, r.text
    assert r.json()["live"]["excluded_count"] == 1 and r.json()["live"]["next"]["remaining_eligible"] == 1
    elig = client.get(f"/api/campaigns/{cid}/eligible", headers=org).json()
    assert [e["user_id"] for e in elig["eligible"]] == [users["emp_a"]["id"]] and elig["total_tickets"] == 1
    assert [e["user_id"] for e in elig["excluded"]] == [users["emp_b"]["id"]]
    d = client.post(f"/api/campaigns/{cid}/spin", json={"prize_no": 1}, headers=org).json()["draw"]
    assert d["winner_id"] == users["emp_a"]["id"] and len(d["pool"]) == 1
    time.sleep(5.2)
    assert live(client, auth, cid)["next"]["state"] == "all_won"
    client.put(path, json={"excluded": False}, headers=org)
    assert live(client, auth, cid)["next"]["state"] == "ready"
    r = client.put(f"/api/campaigns/{cid}/excluded/{users['outsider']['id']}", json={"excluded": True}, headers=org)
    assert r.status_code == 404


def test_organizer_restarts_the_team_total_for_goals(client, auth, campaign):
    cid = campaign({"emp_a": ["300000"], "emp_b": ["150000"]})
    org, path = auth("organizer"), f"/api/campaigns/{cid}/goal/reset"
    assert live(client, auth, cid)["total"] == "450000.00"
    assert client.post(path, json={}, headers=auth("emp_a")).status_code == 403
    r = client.post(path, json={}, headers=org)  # restart defaults to true
    assert r.status_code == 200, r.text
    lv = r.json()["live"]
    assert lv["total"] == "0.00" and lv["goal_since"] is not None and lv["bonus_unlocked"] is False
    sale(client, auth, cid, "emp_b", "1000")
    s = client.get(f"/api/campaigns/{cid}/standings", headers=auth("emp_b")).json()
    assert s["progress"]["total"] == "1000.00" and s["progress"]["since"] == lv["goal_since"]
    assert s["me"]["total"] == "151000.00" and s["me"]["tickets"] == 8  # personal totals untouched
    lv = client.post(path, json={"restart": False}, headers=org).json()["live"]  # undo: count everything
    assert lv["total"] == "451000.00" and lv["goal_since"] is None


def test_organizer_sees_and_corrects_anyones_sales(client, auth, users, campaign):
    cid = campaign({"emp_a": [], "emp_b": ["10000"]})
    first = sale(client, auth, cid, "emp_a", "30000")
    sale(client, auth, cid, "emp_a", "1000")
    org, emp = auth("organizer"), auth("emp_a")
    base = f"/api/campaigns/{cid}/members/{users['emp_a']['id']}/sales"
    one = f"{base}/{first['request_id']}"
    # only organizers
    assert client.get(base, headers=emp).status_code == 403
    assert client.put(one, json={"amount": "1"}, headers=emp).status_code == 403
    assert client.delete(one, headers=emp).status_code == 403
    r = client.get(base, headers=org)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["member"]["total"] == "31000.00" and body["member"]["tickets"] == 1
    assert [x["amount"] for x in body["receipts"]] == ["1000.00", "30000.00"]  # newest first
    assert all(x["edited_at"] is None for x in body["receipts"])
    # change an amount
    r = client.put(one, json={"amount": "43,000"}, headers=org)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["member"]["total"] == "44000.00" and body["member"]["tickets"] == 2
    changed = next(x for x in body["receipts"] if x["request_id"] == first["request_id"])
    assert changed["amount"] == "43000.00" and changed["edited_at"] is not None
    assert body["live"]["total"] == "54000.00"
    # the employee sees the corrected amount
    mine = client.get(f"/api/campaigns/{cid}/sales/mine", headers=emp).json()["receipts"]
    assert sorted(x["amount"] for x in mine) == ["1000.00", "43000.00"]
    # add one for them (retry-safe) and delete one
    new = f"{base}/{uuid.uuid4()}"
    for _ in range(2):
        assert client.put(new, json={"amount": "500"}, headers=org).json()["member"]["total"] == "44500.00"
    for _ in range(2):
        r = client.delete(one, headers=org)
        assert r.status_code == 200 and r.json()["member"]["total"] == "1500.00"
    # validation and unknown people
    assert client.put(new, json={"amount": "0"}, headers=org).status_code == 422
    assert client.put(new, json={"amount": "1.005"}, headers=org).status_code == 422
    other = f"/api/campaigns/{cid}/members/{users['outsider']['id']}/sales"
    assert client.get(other, headers=org).status_code == 404
    assert client.put(f"{other}/{uuid.uuid4()}", json={"amount": "1"}, headers=org).status_code == 404


# ------------------------------------------------------------------ organizer creates accounts
def test_organizer_creates_an_account_with_an_opening_sale(client, auth, issuer, accounts, campaign):
    cid = campaign({"emp_a": ["1000"]})
    url = f"/api/campaigns/{cid}/accounts"
    body = {"email": "  New.Person@Lucky.test ", "password": " pass word ", "display_name": " มานี มีนา ",
            "team": "ทีมใหม่", "amount": "43,000"}
    # only organizers
    assert client.post(url, json=body, headers=auth("emp_a")).status_code == 403
    assert "new.person@lucky.test" not in accounts.created
    r = client.post(url, json=body, headers=auth("organizer"))
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["email"] == "new.person@lucky.test"
    assert out["member"]["display_name"] == "มานี มีนา" and out["member"]["team"] == "ทีมใหม่"
    assert out["member"]["total"] == "43000.00" and out["member"]["tickets"] == 2
    assert [x["amount"] for x in out["receipts"]] == ["43000.00"]
    assert out["live"]["total"] == "44000.00"
    made = accounts.created["new.person@lucky.test"]
    assert made["password"] == " pass word " and made["display_name"] == "มานี มีนา"  # password kept as typed
    assert str(made["id"]) == out["member"]["user_id"]
    # the new person signs in and lands in the campaign with the sale already counted
    token = {"Authorization": f"Bearer {issuer.token(str(made['id']), 'new.person@lucky.test')}"}
    me = client.get("/api/me", headers=token).json()
    assert [c["id"] for c in me["campaigns"]] == [cid] and me["campaigns"][0]["is_member"]
    assert client.get(f"/api/campaigns/{cid}/standings", headers=token).json()["me"]["tickets"] == 2
    # same e-mail again: refused, nothing changes
    r = client.post(url, json={**body, "amount": None}, headers=auth("organizer"))
    assert r.status_code == 409 and r.json()["code"] == "email_exists"


def test_create_account_without_sale_and_validation(client, auth, campaign):
    cid = campaign()
    url = f"/api/campaigns/{cid}/accounts"
    org = auth("organizer")
    ok = {"email": "plain@lucky.test", "password": "secret1", "display_name": "ไม่มียอด"}
    for bad in ({**ok, "email": "not-an-email"}, {**ok, "password": "12345"}, {**ok, "display_name": "   "},
                {**ok, "amount": "0"}, {**ok, "amount": "1.005"}, {**ok, "actor": "x"}):
        r = client.post(url, json=bad, headers=org)
        assert r.status_code == 422, (bad, r.text)
    r = client.post(url, json=ok, headers=org)
    assert r.status_code == 201, r.text
    assert r.json()["member"]["total"] == "0.00" and r.json()["receipts"] == []
    assert client.post(f"/api/campaigns/{uuid.uuid4()}/accounts", json={**ok, "email": "x@lucky.test"},
                       headers=org).status_code == 404


def test_create_account_needs_the_secret_key(settings, verifier, auth, campaign):
    from fastapi.testclient import TestClient

    from app.main import create_app

    cid = campaign()
    with TestClient(create_app(settings, verifier)) as plain:
        r = plain.post(f"/api/campaigns/{cid}/accounts",
                       json={"email": "nokey@lucky.test", "password": "secret1", "display_name": "ก"},
                       headers=auth("organizer"))
    assert r.status_code == 409 and r.json()["code"] == "accounts_disabled"
