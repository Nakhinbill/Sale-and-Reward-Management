"""Helpers for an ISOLATED local PostgreSQL cluster (its own data directory and port).

Used by dev/localstack.py (persistent local stack) and backend/tests (throwaway cluster per test run).
Never points at a hosted Supabase project.
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parent.parent
CONTRACT = ROOT / "db" / "001_lucky_draw_fresh.sql"
ADDITIONS = [ROOT / "db" / "002_reset_draws.sql", ROOT / "db" / "003_draw_exclusions.sql",
             ROOT / "db" / "004_self_join.sql", ROOT / "db" / "005_rls_and_optional_team.sql",
             ROOT / "db" / "006_flexible_rules.sql", ROOT / "db" / "007_admin_sales.sql"]  # in order
STUB = ROOT / "db" / "local" / "00_supabase_stub.sql"
USERS_FILE = ROOT / "dev" / "fictional_users.json"


def pg_bin(tool: str) -> str:
    candidates = []
    if os.environ.get("PG_BIN"):
        candidates.append(Path(os.environ["PG_BIN"]))
    candidates += [Path(f"C:/Program Files/PostgreSQL/{v}/bin") for v in (18, 17, 16, 15)]
    exe = tool + (".exe" if os.name == "nt" else "")
    for c in candidates:
        if (c / exe).is_file():
            return str(c / exe)
    found = shutil.which(tool)
    if found:
        return found
    raise RuntimeError(f"PostgreSQL tool {tool!r} not found; set PG_BIN to the PostgreSQL bin directory")


def fictional_users() -> dict:
    return json.loads(USERS_FILE.read_text(encoding="utf-8"))


@dataclass
class Cluster:
    datadir: Path
    port: int
    superpass: str
    dbname: str = "lucky_draw_local"

    def dsn(self, user: str = "postgres", password: str | None = None, db: str | None = None) -> str:
        pw = self.superpass if password is None else password
        return f"host=127.0.0.1 port={self.port} dbname={db or self.dbname} user={user} password={pw}"

    # ---------------------------------------------------------------- lifecycle
    def init(self) -> None:
        if self.datadir.exists() and any(self.datadir.iterdir()):
            raise RuntimeError(f"{self.datadir} already contains a cluster; refusing to overwrite")
        self.datadir.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", delete=False, suffix=".pw") as f:
            f.write(self.superpass)
            pwfile = f.name
        try:
            subprocess.run(
                [pg_bin("initdb"), "-D", str(self.datadir), "-U", "postgres", "-E", "UTF8", "--no-locale",
                 "--auth=scram-sha-256", f"--pwfile={pwfile}"],
                check=True, capture_output=True, text=True,
            )
        finally:
            os.unlink(pwfile)
        with open(self.datadir / "postgresql.conf", "a", encoding="utf-8") as conf:
            conf.write(f"\nlisten_addresses = '127.0.0.1'\nport = {self.port}\ntimezone = 'Asia/Bangkok'\n")

    def is_running(self) -> bool:
        r = subprocess.run([pg_bin("pg_ctl"), "-D", str(self.datadir), "status"], capture_output=True, text=True)
        return r.returncode == 0

    def start(self) -> None:
        if self.is_running():
            return
        log = self.datadir.parent / f"{self.datadir.name}.log"
        # No pipes: the long-lived postgres would inherit them and subprocess.run would wait forever for EOF.
        # Windows: CREATE_NO_WINDOW gives postgres its own hidden console, so no console window pops up
        # (closing such a window kills backends with 0xC000013A) and Ctrl+C in our console is not forwarded.
        r = subprocess.run(
            [pg_bin("pg_ctl"), "-D", str(self.datadir), "-l", str(log), "-w", "-t", "60", "start"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if r.returncode != 0:
            raise RuntimeError(f"pg_ctl start failed; see {log}")

    def stop(self) -> None:
        if self.is_running():
            subprocess.run([pg_bin("pg_ctl"), "-D", str(self.datadir), "-m", "fast", "-w", "stop"],
                           check=True, capture_output=True, text=True)

    # ---------------------------------------------------------------- schema
    def psql_file(self, path: Path, db: str | None = None) -> None:
        env = {**os.environ, "PGPASSWORD": self.superpass, "PGCLIENTENCODING": "UTF8"}
        subprocess.run(
            [pg_bin("psql"), "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", str(self.port),
             "-U", "postgres", "-d", db or self.dbname, "-f", str(path)],
            check=True, capture_output=True, text=True, env=env,
        )

    def install(self, api_password: str) -> None:
        """Create the database, apply the stub + the unchanged contract, then run its bootstrap comments."""
        with psycopg.connect(self.dsn(db="postgres"), autocommit=True) as conn:
            conn.execute(sql.SQL("create database {}").format(sql.Identifier(self.dbname)))
        self.psql_file(STUB)
        self.psql_file(CONTRACT)
        for path in ADDITIONS:
            self.psql_file(path)
        users = fictional_users()["users"]
        organizer = next(u for u in users if u["key"] == "organizer")
        with psycopg.connect(self.dsn()) as conn:
            for u in users:
                conn.execute("insert into auth.users(id, email) values (%s, %s)", (u["id"], u["email"]))
            # The commented bootstrap block at the end of the contract, with placeholders filled in:
            conn.execute("insert into lucky_draw.organizers(user_id) values (%s)", (organizer["id"],))
            conn.execute(sql.SQL("create role lucky_draw_api login inherit password {}").format(sql.Literal(api_password)))
            conn.execute("grant lucky_draw_backend to lucky_draw_api")


def new_secret() -> str:
    return secrets.token_urlsafe(24)
