"""Test fixtures: a THROWAWAY PostgreSQL cluster per test session (own temp data dir and port) with the
unchanged contract applied, the backend running under the dedicated lucky_draw_api login, and MOCK
Supabase tokens (ES256, Supabase claim layout) verified by the production TokenVerifier.
"""

from __future__ import annotations

import shutil
import socket
import sys
import tempfile
import uuid
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "dev"))

from mock_auth import Issuer  # noqa: E402
from pgcluster import Cluster, fictional_users, new_secret  # noqa: E402

from app.accounts import AUTH_ERRORS  # noqa: E402
from app.auth import TokenVerifier  # noqa: E402
from app.config import Settings  # noqa: E402
from app.errors import ApiError  # noqa: E402
from app.main import create_app  # noqa: E402

AUTH_BASE = "http://mock-auth.invalid"


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="session")
def cluster():
    tmp = Path(tempfile.mkdtemp(prefix="lucky_draw_test_"))
    c = Cluster(tmp / "pgdata", _free_port(), new_secret(), dbname="lucky_draw_test")
    c.init()
    c.start()
    api_password = new_secret()
    try:
        c.install(api_password)
        c.api_dsn = c.dsn(user="lucky_draw_api", password=api_password)
        yield c
    finally:
        c.stop()
        shutil.rmtree(tmp, ignore_errors=True)


@pytest.fixture(scope="session")
def users():
    return {u["key"]: {**u, "uuid": uuid.UUID(u["id"])} for u in fictional_users()["users"]}


@pytest.fixture(scope="session")
def issuer():
    return Issuer(AUTH_BASE)


class FakeAuthAdmin:
    """Stands in for the Supabase Auth Admin API: adds the row to the stub auth.users (as Supabase would)."""

    def __init__(self, cluster) -> None:
        self.dsn = cluster.dsn()
        self.created: dict[str, dict] = {}  # email -> {id, password, display_name}

    def create_user(self, email: str, password: str, display_name: str) -> uuid.UUID:
        if email in self.created:
            raise ApiError(*AUTH_ERRORS["email_exists"])
        new_id = uuid.uuid4()
        with psycopg.connect(self.dsn, autocommit=True) as conn:
            conn.execute("insert into auth.users(id, email) values (%s, %s)", (new_id, email))
        self.created[email] = {"id": new_id, "password": password, "display_name": display_name}
        return new_id


@pytest.fixture(scope="session")
def accounts(cluster):
    return FakeAuthAdmin(cluster)


@pytest.fixture(scope="session")
def settings(cluster):
    return Settings(database_url=cluster.api_dsn, supabase_url=AUTH_BASE, supabase_jwt_secret=None, cors_origins=())


@pytest.fixture(scope="session")
def verifier(issuer):
    return TokenVerifier(AUTH_BASE, key_resolver=lambda _token: issuer.public_key())


@pytest.fixture(scope="session")
def client(settings, verifier, accounts):
    with TestClient(create_app(settings, verifier, accounts)) as tc:
        yield tc


@pytest.fixture(scope="session")
def auth(issuer, users):
    def headers(key: str) -> dict:
        u = users[key]
        return {"Authorization": f"Bearer {issuer.token(u['id'], u['email'])}"}

    return headers


@pytest.fixture
def api_conn(cluster):
    """A connection as the backend login, autocommit: each call is its own transaction."""
    with psycopg.connect(cluster.api_dsn, autocommit=True, row_factory=dict_row) as conn:
        yield conn


class DB:
    """Direct calls to the contract functions as the backend login (actor ids as the API would pass them)."""

    def __init__(self, dsn: str, users: dict) -> None:
        self.dsn = dsn
        self.users = users
        self.org = users["organizer"]["uuid"]

    def connect(self):
        return psycopg.connect(self.dsn, autocommit=True, row_factory=dict_row)

    def one(self, query: str, params=()):
        with self.connect() as conn:
            return conn.execute(query, params).fetchone()

    def campaign(self, members: dict[str, list[str]] | None = None, title: str = "ทดสอบ") -> uuid.UUID:
        """members: key -> list of sale amounts (strings)."""
        cid = self.one("select lucky_draw.new_campaign(%s, %s) as id", (self.org, title))["id"]
        for key, amounts in (members or {}).items():
            u = self.users[key]
            self.one("select lucky_draw.set_member(%s,%s,%s,%s,%s)", (self.org, cid, u["uuid"], u["name"], u["team"]))
            for a in amounts:
                self.sale(cid, key, a)
        return cid

    def sale(self, cid, key: str, amount: str, req: uuid.UUID | None = None):
        return self.one(
            "select * from lucky_draw.record_sale(%s,%s,%s,%s::numeric)",
            (self.users[key]["uuid"], cid, req or uuid.uuid4(), Decimal(amount)),
        )

    def spin(self, cid, prize: int):
        return self.one("select * from lucky_draw.spin(%s,%s,%s::integer)", (self.org, cid, prize))

    def standing(self, cid, key: str):
        return self.one(
            "select * from lucky_draw.standings where campaign_id=%s and user_id=%s", (cid, self.users[key]["uuid"])
        )

    def progress(self, cid):
        return self.one("select * from lucky_draw.progress where campaign_id=%s", (cid,))

    def frozen_at(self, cid):
        return self.one("select frozen_at from lucky_draw.campaigns where id=%s", (cid,))["frozen_at"]


@pytest.fixture(scope="session")
def db(cluster, users):
    return DB(cluster.api_dsn, users)
