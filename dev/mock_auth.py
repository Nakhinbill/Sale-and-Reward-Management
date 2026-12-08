"""MOCK Supabase Auth for local development and tests. NOT a security boundary; never deploy.

Implements just enough of Supabase Auth (GoTrue) for supabase-js email/password sign-in and for the
backend's JWKS verification: ES256-signed access tokens with Supabase's claim layout, published at
/auth/v1/.well-known/jwks.json. Accounts come from dev/fictional_users.json.
Also: the Admin API's create-user call (needs the mock secret key below; the user is also written to the local
database's auth.users when the local stack exists) and PUT /user for changing a password.

Run (from backend/):  uv run python ../dev/mock_auth.py --port 54321
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import secrets
import time
import uuid
from pathlib import Path

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

ROOT = Path(__file__).resolve().parent.parent
USERS = json.loads((ROOT / "dev" / "fictional_users.json").read_text(encoding="utf-8"))
MOCK_SECRET_KEY = "sb_secret_local_mock_not_a_real_key"  # dev/localstack.py puts it in .local/backend.env


def _b64(n: int) -> str:
    return base64.urlsafe_b64encode(n.to_bytes(32, "big")).rstrip(b"=").decode()


class Issuer:
    def __init__(self, base_url: str, key_path: Path | None = None) -> None:
        self.issuer = base_url.rstrip("/") + "/auth/v1"
        if key_path and key_path.is_file():
            self.key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
        else:
            self.key = ec.generate_private_key(ec.SECP256R1())
            if key_path:
                key_path.parent.mkdir(parents=True, exist_ok=True)
                key_path.write_bytes(
                    self.key.private_bytes(
                        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
                    )
                )
        nums = self.key.public_key().public_numbers()
        self.jwk = {"kty": "EC", "crv": "P-256", "x": _b64(nums.x), "y": _b64(nums.y)}
        self.kid = hashlib.sha256(json.dumps(self.jwk, sort_keys=True).encode()).hexdigest()[:16]
        self.jwk.update({"kid": self.kid, "alg": "ES256", "use": "sig", "key_ops": ["verify"]})

    def public_key(self):
        return self.key.public_key()

    def jwks(self) -> dict:
        return {"keys": [self.jwk]}

    def token(self, user_id: str, email: str = "", ttl: int = 3600, **overrides) -> str:
        now = int(time.time())
        claims = {
            "iss": self.issuer, "sub": user_id, "aud": "authenticated", "exp": now + ttl, "iat": now,
            "email": email, "phone": "", "role": "authenticated", "aal": "aal1",
            "amr": [{"method": "password", "timestamp": now}], "session_id": str(uuid.uuid4()),
            "is_anonymous": False, "app_metadata": {"provider": "email", "providers": ["email"]}, "user_metadata": {},
        }
        claims.update(overrides)
        return jwt.encode(claims, self.key, algorithm="ES256", headers={"kid": self.kid})


def create_app(issuer: Issuer, ttl: int = 3600, add_auth_user=None):
    """add_auth_user(id, email): optional hook that writes an admin-created account to the local auth.users."""
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    by_email = {u["email"]: u for u in USERS["users"]}
    by_id = {u["id"]: u for u in USERS["users"]}
    passwords = {u["id"]: USERS["password"] for u in USERS["users"]}
    refresh: dict[str, str] = {}

    def user_json(u: dict) -> dict:
        ts = "2026-12-01T00:00:00Z"
        return {
            "id": u["id"], "aud": "authenticated", "role": "authenticated", "email": u["email"], "phone": "",
            "email_confirmed_at": ts, "confirmed_at": ts, "last_sign_in_at": ts, "created_at": ts, "updated_at": ts,
            "app_metadata": {"provider": "email", "providers": ["email"]}, "user_metadata": {}, "identities": [],
            "is_anonymous": False,
        }

    def session(u: dict) -> dict:
        rt = secrets.token_urlsafe(24)
        refresh[rt] = u["id"]
        return {
            "access_token": issuer.token(u["id"], u["email"], ttl), "token_type": "bearer", "expires_in": ttl,
            "expires_at": int(time.time()) + ttl, "refresh_token": rt, "user": user_json(u),
        }

    def fail(status: int, code: str, msg: str):
        return JSONResponse(status_code=status, content={"code": status, "error_code": code, "msg": msg})

    @app.get("/auth/v1/.well-known/jwks.json")
    def jwks():
        return issuer.jwks()

    @app.post("/auth/v1/token")
    async def token(request: Request, grant_type: str):
        body = await request.json()
        if grant_type == "password":
            u = by_email.get(str(body.get("email", "")).lower())
            if not u or body.get("password") != passwords[u["id"]]:
                return fail(400, "invalid_credentials", "Invalid login credentials")
            return session(u)
        if grant_type == "refresh_token":
            uid = refresh.pop(str(body.get("refresh_token", "")), None)
            if not uid:
                return fail(400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found")
            return session(by_id[uid])
        return fail(400, "unsupported_grant_type", "unsupported grant type")

    @app.post("/auth/v1/signup")
    async def signup(request: Request):
        # Auto-confirmed and in memory only: these accounts vanish when the mock restarts, and they are NOT
        # in the local database's auth.users, so they can sign in but can't be added to a campaign.
        body = await request.json()
        email = str(body.get("email", "")).strip().lower()
        password = str(body.get("password", ""))
        if "@" not in email:
            return fail(400, "email_address_invalid", "Email address is invalid")
        if len(password) < 6:
            return fail(422, "weak_password", "Password should be at least 6 characters.")
        if email in by_email:
            return fail(422, "user_already_exists", "User already registered")
        u = {"id": str(uuid.uuid4()), "email": email}
        by_email[email] = by_id[u["id"]] = u
        passwords[u["id"]] = password
        return session(u)

    def caller(request: Request) -> dict | None:
        auth = request.headers.get("authorization", "")
        try:
            claims = jwt.decode(auth[7:], issuer.public_key(), algorithms=["ES256"], audience="authenticated")
            return by_id[claims["sub"]]
        except Exception:
            return None

    @app.get("/auth/v1/user")
    def user(request: Request):
        u = caller(request)
        return user_json(u) if u else fail(401, "bad_jwt", "invalid JWT")

    @app.put("/auth/v1/user")
    async def update_user(request: Request):
        u = caller(request)
        if not u:
            return fail(401, "bad_jwt", "invalid JWT")
        body = await request.json()
        if "password" in body:
            password = str(body["password"])
            if len(password) < 6:
                return fail(422, "weak_password", "Password should be at least 6 characters.")
            if password == passwords[u["id"]]:
                return fail(422, "same_password", "New password should be different from the old password.")
            passwords[u["id"]] = password
        return user_json(u)

    @app.post("/auth/v1/admin/users")
    async def admin_create_user(request: Request):
        if request.headers.get("apikey") != MOCK_SECRET_KEY:
            return fail(401, "no_authorization", "This endpoint requires a valid secret key")
        body = await request.json()
        email = str(body.get("email", "")).strip().lower()
        password = str(body.get("password", ""))
        if "@" not in email:
            return fail(400, "email_address_invalid", "Email address is invalid")
        if len(password) < 6:
            return fail(422, "weak_password", "Password should be at least 6 characters.")
        if email in by_email:
            return fail(422, "email_exists", "A user with this email address has already been registered")
        u = {"id": str(uuid.uuid4()), "email": email}
        if add_auth_user:
            add_auth_user(u["id"], email)
        by_email[email] = by_id[u["id"]] = u
        passwords[u["id"]] = password
        return user_json(u)

    @app.post("/auth/v1/logout")
    def logout():
        return Response(status_code=204)

    return app


if __name__ == "__main__":
    import uvicorn

    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=54321)
    parser.add_argument("--key", default=str(ROOT / ".local" / "mock_auth_key.pem"))
    parser.add_argument("--ttl", type=int, default=3600)
    args = parser.parse_args()
    base = f"http://127.0.0.1:{args.port}"
    print(f"MOCK Supabase Auth at {base} (issuer {base}/auth/v1) - local development only")

    add_auth_user = None
    state = ROOT / ".local" / "state.json"
    if state.is_file():  # the isolated local stack: admin-created accounts must exist in auth.users to be enrolled
        import psycopg

        from pgcluster import Cluster

        st = json.loads(state.read_text(encoding="utf-8"))
        dsn = Cluster(ROOT / ".local" / "pgdata", st["port"], st["superpass"]).dsn()

        def add_auth_user(user_id: str, email: str) -> None:
            with psycopg.connect(dsn, autocommit=True) as conn:
                conn.execute("insert into auth.users(id, email) values (%s, %s) on conflict do nothing", (user_id, email))

    app = create_app(Issuer(base, Path(args.key)), args.ttl, add_auth_user)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")
