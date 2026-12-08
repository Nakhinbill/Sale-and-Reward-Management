"""FastAPI app for the Thai sales lucky draw.

Contract: db/001_lucky_draw_fresh.sql + db/002_reset_draws.sql + db/003_draw_exclusions.sql +
db/004_self_join.sql + db/005_rls_and_optional_team.sql + db/006_flexible_rules.sql + db/007_admin_sales.sql.
Writes go only through lucky_draw.new_campaign / set_member / record_sale / spin / reset_draws / set_excluded /
join_current / set_rules / reset_goal / admin_set_sale;
reads use the lucky_draw tables and views. Every campaign route checks that the verified caller is enrolled in
the campaign or is an organizer.
"""

from __future__ import annotations

import logging
import re
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from decimal import Decimal
from typing import Callable, TypeVar

import psycopg
from fastapi import Depends, FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .accounts import AuthAdmin, SupabaseAuthAdmin
from .auth import AuthError, TokenVerifier
from .config import Settings, load_settings
from .db import check_login, make_pool
from .errors import CONTRACT_ERRORS, ApiError, from_db
from .money import money, parse_amount, ticket_window

log = logging.getLogger("lucky_draw")
T = TypeVar("T")


# --------------------------------------------------------------------------- request bodies
class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CampaignIn(Body):
    title: str = Field(min_length=1, max_length=120)


class MemberIn(Body):
    display_name: str = Field(min_length=1, max_length=80)
    team: str = Field(default="", max_length=60)  # optional since db/005_rls_and_optional_team.sql


class SaleIn(Body):
    request_id: uuid.UUID
    amount: str = Field(min_length=1, max_length=32)

    @field_validator("amount")
    @classmethod
    def _amount(cls, value: str) -> str:
        if parse_amount(value) is None:
            raise ValueError("amount must be a positive baht value with at most two decimals")
        return value


class AdminSaleIn(Body):
    amount: str = Field(min_length=1, max_length=32)

    @field_validator("amount")
    @classmethod
    def _amount(cls, value: str) -> str:
        return _baht_text(value)  # type: ignore[return-value]


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class AccountIn(Body):
    """Organizer creates a sign-in account for someone and puts them in the campaign."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)  # keep the password exactly as typed
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=6, max_length=72)  # Supabase Auth: at least 6; bcrypt reads 72 bytes
    display_name: str = Field(min_length=1, max_length=80)
    team: str = Field(default="", max_length=60)
    amount: str | None = Field(default=None, max_length=32)  # optional opening sale

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        value = value.strip().lower()
        if not EMAIL_RE.match(value):
            raise ValueError("invalid e-mail address")
        return value

    @field_validator("display_name", "team")
    @classmethod
    def _strip(cls, value: str) -> str:
        return value.strip()

    @field_validator("display_name")
    @classmethod
    def _name(cls, value: str) -> str:
        if not value:
            raise ValueError("display name is required")
        return value

    @field_validator("amount")
    @classmethod
    def _amount(cls, value: str | None) -> str | None:
        return _baht_text(value.strip() if value else None, optional=True)


class SpinIn(Body):
    prize_no: int = Field(ge=1, le=50)


class ExcludedIn(Body):
    excluded: bool


class GoalResetIn(Body):
    restart: bool = True  # True: team total restarts from ฿0 now; False: count every sale again (undo)


def _baht_text(value: str | None, *, optional: bool = False) -> str | None:
    if optional and (value is None or value == ""):
        return None
    if value is None or parse_amount(value) is None:
        raise ValueError("must be a positive baht value with at most two decimals")
    return value


class PrizeIn(Body):
    name: str = Field(min_length=1, max_length=60)
    baht: int = Field(ge=1, le=100_000_000)
    goal: str | None = Field(default=None, max_length=32)  # sales goal that unlocks this prize; None = always

    @field_validator("goal")
    @classmethod
    def _goal(cls, value: str | None) -> str | None:
        return _baht_text(value, optional=True)


class RulesIn(Body):
    first_ticket_at: str = Field(min_length=1, max_length=32)
    ticket_step: str = Field(min_length=1, max_length=32)
    prizes: list[PrizeIn] = Field(min_length=1, max_length=50)

    @field_validator("first_ticket_at", "ticket_step")
    @classmethod
    def _price(cls, value: str) -> str:
        return _baht_text(value)  # type: ignore[return-value]


# --------------------------------------------------------------------------- serialization
def iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def campaign_out(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "created_at": iso(row["created_at"]),
        "frozen_at": iso(row["frozen_at"]),
    }


def receipt_out(row: dict) -> dict:
    return {
        "campaign_id": str(row["campaign_id"]),
        "request_id": str(row["request_id"]),
        "amount": money(row["amount"]),
        "recorded_at": iso(row["recorded_at"]),
        "edited_at": iso(row.get("edited_at")),  # set when an organizer changed the amount (db/007)
    }


def draw_out(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "prize_no": row["prize_no"],
        "prize_baht": row["prize_baht"],
        "prize_name": row["prize_name"],
        "winner_id": str(row["winner_id"]),
        "winner_name": row["winner_name"],
        "winner_team": row["winner_team"],
        "pool": [{"user_id": p["user_id"], "name": p["name"], "tickets": int(p["tickets"])} for p in row["pool"]],
        "started_at": iso(row["started_at"]),
        "reveal_at": iso(row["reveal_at"]),
    }


DRAWS_SQL = """
    select d.id, d.prize_no, d.prize_baht, d.prize_name, d.winner_id, d.pool, d.started_at, d.reveal_at,
           m.display_name as winner_name, m.team as winner_team
    from lucky_draw.draws d
    join lucky_draw.members m on m.campaign_id = d.campaign_id and m.user_id = d.winner_id
    where d.campaign_id = %(c)s
    order by d.prize_no
"""

ELIGIBLE_SQL = """
    select s.user_id, s.display_name, s.team, s.tickets
    from lucky_draw.standings s
    where s.campaign_id = %(c)s and s.tickets > 0
      and not exists (select 1 from lucky_draw.draws d
                      where d.campaign_id = s.campaign_id and d.winner_id = s.user_id)
      and not exists (select 1 from lucky_draw.excluded x
                      where x.campaign_id = s.campaign_id and x.user_id = s.user_id)
    order by s.user_id
"""

EXCLUDED_SQL = """
    select s.user_id, s.display_name, s.team, s.tickets
    from lucky_draw.excluded x
    join lucky_draw.standings s on s.campaign_id = x.campaign_id and s.user_id = x.user_id
    where x.campaign_id = %(c)s
    order by s.team, s.display_name, s.user_id
"""


PROGRESS_SQL = """
    select c.first_ticket_at, c.ticket_step, c.goal_since, p.total, p.bonus_unlocked
    from lucky_draw.campaigns c join lucky_draw.progress p on p.campaign_id = c.id
    where c.id = %(c)s
"""

PRIZES_SQL = """
    select prize_no, name, baht, goal from lucky_draw.prizes where campaign_id = %(c)s order by prize_no
"""


def load_rules(conn: psycopg.Connection, campaign_id: uuid.UUID) -> dict:
    """Ticket price, prize list and the counted team total (people taken out of the wheel don't count)."""
    head = conn.execute(PROGRESS_SQL, {"c": campaign_id}).fetchone()
    return {**head, "prizes": conn.execute(PRIZES_SQL, {"c": campaign_id}).fetchall()}


def unlocked(prize: dict, total: Decimal) -> bool:
    return prize["goal"] is None or total > prize["goal"]


def prize_out(prize: dict, total: Decimal) -> dict:
    return {
        "prize_no": prize["prize_no"],
        "name": prize["name"],
        "baht": prize["baht"],
        "goal": money(prize["goal"]) if prize["goal"] is not None else None,
        "unlocked": unlocked(prize, total),
    }


def rules_out(rules: dict) -> dict:
    return {
        "first_ticket_at": money(rules["first_ticket_at"]),
        "ticket_step": money(rules["ticket_step"]),
        "prizes": [prize_out(p, rules["total"]) for p in rules["prizes"]],
    }


def progress_out(rules: dict) -> dict:
    """Team total against every prize goal. `target` is the next goal not yet passed (else the last goal);
    `ratio` and each goal's `position` are relative to the biggest goal, for drawing one bar with markers."""
    total = rules["total"]
    goals = [p for p in rules["prizes"] if p["goal"] is not None]
    top = max((p["goal"] for p in goals), default=None)
    upcoming = min((p["goal"] for p in goals if total <= p["goal"]), default=top)
    return {
        "total": money(total),
        "since": iso(rules["goal_since"]),  # None: every sale counts; else only sales from this time on
        "target": money(upcoming) if upcoming is not None else None,
        "bonus_unlocked": rules["bonus_unlocked"],
        "ratio": float(min(total / top, 1)) if top else 1.0,
        "goals": [{**prize_out(p, total), "position": float(p["goal"] / top)} for p in goals],
    }


def next_action(server_time: datetime, rules: dict, draws: list[dict], remaining: int) -> dict:
    """What the organizer can do next, from saved prizes, the prize list and goals, remaining eligible people
    and reveal time. A prize whose goal isn't passed yet waits ("bonus_locked"): sales stay open, so it can
    still unlock."""
    last = draws[-1] if draws else None
    next_no = (last["prize_no"] if last else 0) + 1
    revealing = last is not None and last["reveal_at"] > server_time
    prize = next((p for p in rules["prizes"] if p["prize_no"] == next_no), None)
    if prize is None:
        state = "complete"
    elif remaining == 0:
        state = "no_eligible" if last is None else "all_won"
    elif not unlocked(prize, rules["total"]):
        state = "bonus_locked"
    elif revealing:
        state = "revealing"
    else:
        state = "ready"
    upcoming = prize if state in ("ready", "revealing", "bonus_locked") else None
    return {
        "state": state,
        "prize_no": upcoming["prize_no"] if upcoming else None,
        "prize_baht": upcoming["baht"] if upcoming else None,
        "prize_name": upcoming["name"] if upcoming else None,
        "goal": money(upcoming["goal"]) if upcoming and upcoming["goal"] is not None else None,
        "available_at": iso(last["reveal_at"]) if revealing else None,
        "remaining_eligible": remaining,
    }


# --------------------------------------------------------------------------- app factory
def create_app(settings: Settings | None = None, verifier: TokenVerifier | None = None,
               accounts: AuthAdmin | None = None) -> FastAPI:
    settings = settings or load_settings()
    verifier = verifier or TokenVerifier(settings.supabase_url, settings.supabase_jwt_secret)
    if accounts is None and settings.supabase_secret_key:
        accounts = SupabaseAuthAdmin(settings.supabase_url, settings.supabase_secret_key)
    pool: ConnectionPool = make_pool(settings.database_url, settings.db_pool_max)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        pool.open(wait=True, timeout=20)
        check_login(pool)
        try:
            yield
        finally:
            pool.close()

    app = FastAPI(title="Lucky Draw API", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.pool = pool

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(settings.cors_origins),
            allow_methods=["GET", "POST", "PUT", "DELETE"],
            allow_headers=["Authorization", "Content-Type"],
            max_age=600,
        )

    @app.middleware("http")
    async def no_store(request: Request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(ApiError)
    async def api_error(_: Request, exc: ApiError):
        return JSONResponse(status_code=exc.status, content={"code": exc.code, "message": exc.message})

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        fields = [".".join(str(p) for p in e["loc"][1:]) for e in exc.errors()]
        return JSONResponse(
            status_code=422,
            content={"code": "invalid_request", "message": "ข้อมูลที่ส่งมาไม่ถูกต้อง", "fields": fields},
        )

    # ------------------------------------------------------------------ helpers
    def actor_id(authorization: str | None = Header(default=None)) -> uuid.UUID:
        if not authorization or not authorization.lower().startswith("bearer "):
            raise ApiError(401, "unauthenticated", "กรุณาเข้าสู่ระบบ")
        try:
            return verifier.verify(authorization[7:].strip())
        except AuthError:
            raise ApiError(401, "unauthenticated", "เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบอีกครั้ง")

    def run(fn: Callable[[psycopg.Connection], T]) -> T:
        """One transaction per request; contract exceptions become Thai API errors."""
        try:
            with pool.connection() as conn:
                return fn(conn)
        except psycopg.OperationalError:
            log.exception("database unavailable")
            raise ApiError(503, "db_unavailable", "เชื่อมต่อฐานข้อมูลไม่ได้ชั่วคราว กรุณาลองใหม่")
        except psycopg.Error as exc:
            raise from_db(exc)

    def access(conn: psycopg.Connection, actor: uuid.UUID, campaign_id: uuid.UUID, need: str) -> dict:
        """need: 'reader' (member or organizer), 'member' or 'organizer'."""
        row = conn.execute(
            """
            select o.is_organizer, c.id, c.name, c.created_at, c.frozen_at,
                   m.display_name, m.team, (m.user_id is not null) as is_member
            from (select exists(select 1 from lucky_draw.organizers where user_id = %(a)s) as is_organizer) o
            left join lucky_draw.campaigns c on c.id = %(c)s
            left join lucky_draw.members m on m.campaign_id = c.id and m.user_id = %(a)s
            """,
            {"a": actor, "c": campaign_id},
        ).fetchone()
        allowed = {
            "reader": row["is_member"] or row["is_organizer"],
            "member": row["is_member"],
            "organizer": row["is_organizer"],
        }[need]
        if row["id"] is None:
            if row["is_organizer"]:
                raise ApiError(404, "campaign_not_found", "ไม่พบแคมเปญ")
            raise ApiError(403, "forbidden", "คุณไม่ได้อยู่ในแคมเปญนี้")
        if not allowed:
            if need == "organizer":
                raise ApiError(403, "organizer_required", "เฉพาะผู้จัดกิจกรรมเท่านั้น")
            raise ApiError(403, "forbidden", "คุณไม่ได้อยู่ในแคมเปญนี้")
        return row

    # ------------------------------------------------------------------ routes
    @app.get("/api/health")
    def health():
        def q(conn):
            return conn.execute("select clock_timestamp() as t").fetchone()["t"]

        return {"ok": True, "server_time": iso(run(q))}

    @app.get("/api/me")
    def me(actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            is_org = conn.execute(
                "select exists(select 1 from lucky_draw.organizers where user_id = %(a)s) as v", {"a": actor}
            ).fetchone()["v"]
            rows = conn.execute(
                """
                select c.id, c.name, c.created_at, c.frozen_at, m.display_name, m.team,
                       (m.user_id is not null) as is_member
                from lucky_draw.campaigns c
                left join lucky_draw.members m on m.campaign_id = c.id and m.user_id = %(a)s
                where m.user_id is not null or %(org)s
                order by c.created_at desc
                """,
                {"a": actor, "org": is_org},
            ).fetchall()
            now = conn.execute("select clock_timestamp() as t").fetchone()["t"]
            return is_org, rows, now

        is_org, rows, now = run(q)
        return {
            "user_id": str(actor),
            "is_organizer": is_org,
            "server_time": iso(now),
            "campaigns": [
                {
                    **campaign_out(r),
                    "is_member": r["is_member"],
                    "display_name": r["display_name"],
                    "team": r["team"],
                }
                for r in rows
            ],
        }

    @app.post("/api/campaigns", status_code=201)
    def create_campaign(body: CampaignIn, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            new_id = conn.execute(
                "select lucky_draw.new_campaign(%(a)s::uuid, %(t)s::text) as id", {"a": actor, "t": body.title}
            ).fetchone()["id"]
            return conn.execute(
                "select id, name, created_at, frozen_at from lucky_draw.campaigns where id = %(c)s", {"c": new_id}
            ).fetchone()

        return campaign_out(run(q))

    @app.post("/api/join")
    def join(body: MemberIn, actor: uuid.UUID = Depends(actor_id)):
        """Enroll the caller in the current campaign (db/004_self_join.sql). The team is optional and
        usually left out. Idempotent: an existing membership keeps its name and team."""

        def q(conn):
            return conn.execute(
                "select lucky_draw.join_current(%(a)s::uuid, %(n)s::text, %(t)s::text) as id",
                {"a": actor, "n": body.display_name, "t": body.team},
            ).fetchone()["id"]

        return {"campaign_id": str(run(q))}

    @app.get("/api/campaigns/{campaign_id}/members")
    def members(campaign_id: uuid.UUID, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            return conn.execute(
                """
                select s.user_id, s.display_name, s.team, s.total, s.tickets, s.excluded
                from lucky_draw.standings s where s.campaign_id = %(c)s
                order by s.team, s.display_name
                """,
                {"c": campaign_id},
            ).fetchall()

        return {
            "members": [
                {
                    "user_id": str(r["user_id"]),
                    "display_name": r["display_name"],
                    "team": r["team"],
                    "total": money(r["total"]),
                    "tickets": int(r["tickets"]),
                    "excluded": r["excluded"],
                }
                for r in run(q)
            ]
        }

    @app.put("/api/campaigns/{campaign_id}/members/{employee_id}")
    def set_member(campaign_id: uuid.UUID, employee_id: uuid.UUID, body: MemberIn, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            conn.execute(
                "select lucky_draw.set_member(%(a)s::uuid, %(c)s::uuid, %(e)s::uuid, %(n)s::text, %(t)s::text)",
                {"a": actor, "c": campaign_id, "e": employee_id, "n": body.display_name, "t": body.team},
            )

        run(q)
        return {"user_id": str(employee_id), "display_name": body.display_name, "team": body.team}

    @app.post("/api/campaigns/{campaign_id}/sales")
    def record_sale(campaign_id: uuid.UUID, body: SaleIn, actor: uuid.UUID = Depends(actor_id)):
        amount = parse_amount(body.amount)

        def q(conn):
            access(conn, actor, campaign_id, "member")
            return conn.execute(
                "select * from lucky_draw.record_sale(%(a)s::uuid, %(c)s::uuid, %(r)s::uuid, %(v)s::numeric)",
                {"a": actor, "c": campaign_id, "r": body.request_id, "v": amount},
            ).fetchone()

        return {"receipt": receipt_out(run(q))}

    @app.get("/api/campaigns/{campaign_id}/sales/mine")
    def my_sales(campaign_id: uuid.UUID, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            access(conn, actor, campaign_id, "reader")
            return conn.execute(
                """
                select campaign_id, request_id, amount, recorded_at from lucky_draw.sales
                where campaign_id = %(c)s and user_id = %(a)s order by recorded_at desc
                """,
                {"c": campaign_id, "a": actor},
            ).fetchall()

        return {"receipts": [receipt_out(r) for r in run(q)]}

    def member_sales(conn: psycopg.Connection, campaign_id: uuid.UUID, employee_id: uuid.UUID) -> dict:
        person = conn.execute(
            """
            select s.user_id, s.display_name, s.team, s.total, s.tickets, s.excluded
            from lucky_draw.standings s where s.campaign_id = %(c)s and s.user_id = %(e)s
            """,
            {"c": campaign_id, "e": employee_id},
        ).fetchone()
        if person is None:
            raise ApiError(404, "unknown_account", "ไม่พบพนักงานคนนี้ในแคมเปญ")
        receipts = conn.execute(
            """
            select campaign_id, request_id, amount, recorded_at, edited_at from lucky_draw.sales
            where campaign_id = %(c)s and user_id = %(e)s order by recorded_at desc, request_id
            """,
            {"c": campaign_id, "e": employee_id},
        ).fetchall()
        return {
            "member": {
                "user_id": str(person["user_id"]),
                "display_name": person["display_name"],
                "team": person["team"],
                "total": money(person["total"]),
                "tickets": int(person["tickets"]),
                "excluded": person["excluded"],
            },
            "receipts": [receipt_out(r) for r in receipts],
        }

    @app.get("/api/campaigns/{campaign_id}/members/{employee_id}/sales")
    def get_member_sales(campaign_id: uuid.UUID, employee_id: uuid.UUID, actor: uuid.UUID = Depends(actor_id)):
        """Organizer: one person's receipts, newest first, with their total and tickets."""

        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            return member_sales(conn, campaign_id, employee_id)

        return run(q)

    def admin_set_sale(campaign_id: uuid.UUID, employee_id: uuid.UUID, request_id: uuid.UUID,
                       actor: uuid.UUID, amount: Decimal | None) -> dict:
        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            conn.execute(
                "select lucky_draw.admin_set_sale(%(a)s::uuid, %(c)s::uuid, %(e)s::uuid, %(r)s::uuid, %(v)s::numeric)",
                {"a": actor, "c": campaign_id, "e": employee_id, "r": request_id, "v": amount},
            )
            return {**member_sales(conn, campaign_id, employee_id), "live": live_state(conn, campaign_id)}

        return run(q)

    @app.put("/api/campaigns/{campaign_id}/members/{employee_id}/sales/{request_id}")
    def put_member_sale(campaign_id: uuid.UUID, employee_id: uuid.UUID, request_id: uuid.UUID, body: AdminSaleIn,
                        actor: uuid.UUID = Depends(actor_id)):
        """Organizer: set the amount of one receipt, or add it (new request_id) for that person. Idempotent."""
        return admin_set_sale(campaign_id, employee_id, request_id, actor, parse_amount(body.amount))

    @app.delete("/api/campaigns/{campaign_id}/members/{employee_id}/sales/{request_id}")
    def delete_member_sale(campaign_id: uuid.UUID, employee_id: uuid.UUID, request_id: uuid.UUID,
                           actor: uuid.UUID = Depends(actor_id)):
        """Organizer: delete one receipt. Deleting it again is a no-op."""
        return admin_set_sale(campaign_id, employee_id, request_id, actor, None)

    @app.post("/api/campaigns/{campaign_id}/accounts", status_code=201)
    def create_account(campaign_id: uuid.UUID, body: AccountIn, actor: uuid.UUID = Depends(actor_id)):
        """Organizer: create a sign-in account (e-mail + password, confirmed at once), put it in this campaign
        and optionally record an opening sale for it. The person can change the password later themselves.
        Not idempotent across retries: repeating it after a lost reply answers email_exists, and the roster
        shows whether the first call went through."""
        if accounts is None:
            raise ApiError(409, "accounts_disabled",
                           "เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า SUPABASE_SECRET_KEY จึงสร้างบัญชีจากแอปไม่ได้ "
                           "ให้พนักงานสมัครเองที่หน้าเข้าสู่ระบบ หรือสร้างใน Supabase Dashboard")
        amount = parse_amount(body.amount) if body.amount else None

        def check(conn):  # fail before creating an account we couldn't enroll
            camp = access(conn, actor, campaign_id, "organizer")
            if camp["frozen_at"] is not None:
                raise ApiError(*CONTRACT_ERRORS["Campaign unavailable for changes"])

        run(check)
        new_id = accounts.create_user(body.email, body.password, body.display_name)
        log.info("organizer %s created account %s", actor, new_id)

        def enroll(conn):
            conn.execute(
                "select lucky_draw.set_member(%(a)s::uuid, %(c)s::uuid, %(e)s::uuid, %(n)s::text, %(t)s::text)",
                {"a": actor, "c": campaign_id, "e": new_id, "n": body.display_name, "t": body.team},
            )
            if amount is not None:
                conn.execute(
                    "select lucky_draw.admin_set_sale(%(a)s::uuid, %(c)s::uuid, %(e)s::uuid, %(r)s::uuid, %(v)s::numeric)",
                    {"a": actor, "c": campaign_id, "e": new_id, "r": uuid.uuid4(), "v": amount},
                )
            return {**member_sales(conn, campaign_id, new_id), "live": live_state(conn, campaign_id)}

        try:
            return {"email": body.email, **run(enroll)}
        except ApiError as exc:
            # The account exists now. Its display name is in its metadata, so it still joins the current
            # campaign by itself on first sign-in.
            raise ApiError(409, "account_not_enrolled",
                           f"สร้างบัญชี {body.email} แล้ว แต่ยังเพิ่มเข้าแคมเปญไม่ได้ ({exc.message}) "
                           "พนักงานจะเข้าร่วมแคมเปญเองเมื่อเข้าสู่ระบบครั้งแรก")

    @app.get("/api/campaigns/{campaign_id}/standings")
    def standings(campaign_id: uuid.UUID, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            camp = access(conn, actor, campaign_id, "reader")
            # The leaderboard leaves out people taken out of the wheel (ไม่ร่วมลุ้น) and ranks the rest among
            # themselves, so the numbering has no gaps. The caller's own card still works if they are out.
            rows = conn.execute(
                """
                select s.user_id, s.display_name, s.team, s.total, s.tickets, s.excluded,
                       rank() over (order by s.total desc) as board_rank
                from lucky_draw.standings s where s.campaign_id = %(c)s and not s.excluded
                order by board_rank, s.display_name, s.user_id
                """,
                {"c": campaign_id},
            ).fetchall()
            me_row = conn.execute(
                """
                select s.total, s.tickets, s.excluded from lucky_draw.standings s
                where s.campaign_id = %(c)s and s.user_id = %(a)s
                """,
                {"c": campaign_id, "a": actor},
            ).fetchone()
            return camp, rows, me_row, load_rules(conn, campaign_id)

        camp, rows, me_row, rules = run(q)
        board_rank = next((int(r["board_rank"]) for r in rows if r["user_id"] == actor), None)
        me_out = None
        if me_row:
            tickets = int(me_row["tickets"])
            reached, upcoming = ticket_window(tickets, rules["first_ticket_at"], rules["ticket_step"])
            span = upcoming - reached
            me_out = {
                "total": money(me_row["total"]),
                "tickets": tickets,
                "rank": board_rank,  # None when taken out of the wheel (not on the leaderboard)
                "next_ticket_at": money(upcoming),
                "remaining_to_next": money(upcoming - me_row["total"]),
                "step_progress": float(min(max((me_row["total"] - reached) / span, 0), 1)),
                "excluded": me_row["excluded"],
            }
        return {
            "campaign": campaign_out(camp),
            "rows": [
                {
                    "user_id": str(r["user_id"]),
                    "display_name": r["display_name"],
                    "team": r["team"],
                    "total": money(r["total"]),
                    "tickets": int(r["tickets"]),
                    "rank": int(r["board_rank"]),
                    "is_me": r["user_id"] == actor,
                    "excluded": r["excluded"],
                }
                for r in rows
            ],
            "me": me_out,
            "progress": progress_out(rules),
        }

    def live_state(conn: psycopg.Connection, campaign_id: uuid.UUID) -> dict:
        head = conn.execute(
            """
            select clock_timestamp() as server_time, c.frozen_at,
                   (select count(*) from lucky_draw.sales s where s.campaign_id = c.id) as sales_count,
                   (select coalesce(sum(s.amount), 0) from lucky_draw.sales s where s.campaign_id = c.id) as sales_sum,
                   (select count(*) from lucky_draw.members m where m.campaign_id = c.id) as member_count,
                   (select count(*) from lucky_draw.excluded x where x.campaign_id = c.id) as excluded_count
            from lucky_draw.campaigns c
            where c.id = %(c)s
            """,
            {"c": campaign_id},
        ).fetchone()
        rules = load_rules(conn, campaign_id)
        draws = conn.execute(DRAWS_SQL, {"c": campaign_id}).fetchall()
        remaining = len(conn.execute(ELIGIBLE_SQL, {"c": campaign_id}).fetchall())
        return {
            "campaign_id": str(campaign_id),
            "server_time": iso(head["server_time"]),
            "frozen_at": iso(head["frozen_at"]),
            "bonus_unlocked": rules["bonus_unlocked"],
            "total": money(rules["total"]),
            "goal_since": iso(rules["goal_since"]),
            "sales_count": int(head["sales_count"]),
            "sales_sum": money(head["sales_sum"]),  # every receipt, so an organizer's edit changes it too
            "member_count": int(head["member_count"]),
            "excluded_count": int(head["excluded_count"]),
            "rules": rules_out(rules),
            "draws": [draw_out(d) for d in draws],
            "next": next_action(head["server_time"], rules, draws, remaining),
        }

    @app.get("/api/campaigns/{campaign_id}/live")
    def live(campaign_id: uuid.UUID, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            access(conn, actor, campaign_id, "reader")
            return live_state(conn, campaign_id)

        return run(q)

    @app.get("/api/campaigns/{campaign_id}/eligible")
    def eligible(campaign_id: uuid.UUID, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            return (conn.execute(ELIGIBLE_SQL, {"c": campaign_id}).fetchall(),
                    conn.execute(EXCLUDED_SQL, {"c": campaign_id}).fetchall())

        def person(r: dict) -> dict:
            return {"user_id": str(r["user_id"]), "display_name": r["display_name"], "team": r["team"],
                    "tickets": int(r["tickets"])}

        rows, excluded = run(q)
        return {
            "eligible": [person(r) for r in rows],
            "total_tickets": sum(int(r["tickets"]) for r in rows),
            "excluded": [person(r) for r in excluded],
        }

    @app.put("/api/campaigns/{campaign_id}/excluded/{employee_id}")
    def set_excluded(campaign_id: uuid.UUID, employee_id: uuid.UUID, body: ExcludedIn,
                     actor: uuid.UUID = Depends(actor_id)):
        """Take a member out of (excluded=true) or back into (false) future spins. Idempotent."""

        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            conn.execute(
                "select lucky_draw.set_excluded(%(a)s::uuid, %(c)s::uuid, %(e)s::uuid, %(x)s::boolean)",
                {"a": actor, "c": campaign_id, "e": employee_id, "x": body.excluded},
            )
            return live_state(conn, campaign_id)

        return {"user_id": str(employee_id), "excluded": body.excluded, "live": run(q)}

    @app.put("/api/campaigns/{campaign_id}/rules")
    def set_rules(campaign_id: uuid.UUID, body: RulesIn, actor: uuid.UUID = Depends(actor_id)):
        """Replace the ticket price and the whole prize list (db/006_flexible_rules.sql). Allowed at any time;
        saved draws keep the prize they were drawn with. Idempotent."""
        prizes = [
            {"name": p.name, "baht": p.baht, "goal": str(parse_amount(p.goal)) if p.goal else None}
            for p in body.prizes
        ]

        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            conn.execute(
                "select lucky_draw.set_rules(%(a)s::uuid, %(c)s::uuid, %(f)s::numeric, %(s)s::numeric, %(p)s::jsonb)",
                {"a": actor, "c": campaign_id, "f": parse_amount(body.first_ticket_at),
                 "s": parse_amount(body.ticket_step), "p": Jsonb(prizes)},
            )
            return live_state(conn, campaign_id)

        return {"live": run(q)}

    @app.post("/api/campaigns/{campaign_id}/goal/reset")
    def reset_goal(campaign_id: uuid.UUID, body: GoalResetIn, actor: uuid.UUID = Depends(actor_id)):
        """Restart the team total used for prize goals from ฿0 (or, with restart=false, count every sale
        again). Personal totals and tickets don't change. Repeating it just moves the start to now."""

        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            conn.execute(
                "select lucky_draw.reset_goal(%(a)s::uuid, %(c)s::uuid, %(r)s::boolean)",
                {"a": actor, "c": campaign_id, "r": body.restart},
            )
            return live_state(conn, campaign_id)

        return {"live": run(q)}

    @app.post("/api/campaigns/{campaign_id}/spin")
    def spin(campaign_id: uuid.UUID, body: SpinIn, actor: uuid.UUID = Depends(actor_id)):
        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            saved = conn.execute(
                "select id from lucky_draw.spin(%(a)s::uuid, %(c)s::uuid, %(p)s::integer)",
                {"a": actor, "c": campaign_id, "p": body.prize_no},
            ).fetchone()
            state = live_state(conn, campaign_id)
            draw = next(d for d in state["draws"] if d["id"] == str(saved["id"]))
            return {"draw": draw, "live": state}

        return run(q)

    @app.post("/api/campaigns/{campaign_id}/draws/reset")
    def reset_draws(campaign_id: uuid.UUID, actor: uuid.UUID = Depends(actor_id)):
        """Delete every saved draw and reopen the campaign (db/002_reset_draws.sql). Idempotent."""

        def q(conn):
            access(conn, actor, campaign_id, "organizer")
            cleared = conn.execute(
                "select lucky_draw.reset_draws(%(a)s::uuid, %(c)s::uuid) as n", {"a": actor, "c": campaign_id}
            ).fetchone()["n"]
            return {"cleared": int(cleared), "live": live_state(conn, campaign_id)}

        return run(q)

    return app


def build() -> FastAPI:
    """Entry point: `uvicorn app.main:build --factory` (reads settings from the environment)."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    return create_app()
