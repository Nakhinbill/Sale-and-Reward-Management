"""Server settings, read from environment variables (optionally from a dotenv file).

Precedence: real environment variables > the file named by LUCKY_DRAW_ENV_FILE > backend/.env.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key.strip(), value)


@dataclass(frozen=True)
class Settings:
    database_url: str
    supabase_url: str
    supabase_jwt_secret: str | None
    cors_origins: tuple[str, ...]
    db_pool_max: int = 10
    supabase_secret_key: str | None = None  # server only; lets organizers create accounts (app/accounts.py)


def load_settings() -> Settings:
    explicit = os.environ.get("LUCKY_DRAW_ENV_FILE")
    _load_dotenv(Path(explicit) if explicit else Path(__file__).resolve().parent.parent / ".env")

    missing = [k for k in ("DATABASE_URL", "SUPABASE_URL") if not os.environ.get(k)]
    if missing:
        raise RuntimeError(f"Missing required environment variables: {', '.join(missing)}")

    origins = tuple(o.strip().rstrip("/") for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip())
    return Settings(
        database_url=os.environ["DATABASE_URL"],
        supabase_url=os.environ["SUPABASE_URL"].rstrip("/"),
        supabase_jwt_secret=os.environ.get("SUPABASE_JWT_SECRET") or None,
        cors_origins=origins,
        db_pool_max=int(os.environ.get("DB_POOL_MAX", "10")),
        supabase_secret_key=os.environ.get("SUPABASE_SECRET_KEY") or None,
    )
