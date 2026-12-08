"""Create sign-in accounts for the organizer's "+ เพิ่มพนักงาน" form, through the Supabase Auth Admin API.

Needs SUPABASE_SECRET_KEY (an `sb_secret_…` key, or the legacy service_role key). It stays on the server:
the browser never sees it. Without it the route answers "accounts_disabled" and nothing else changes.
New accounts are confirmed at once (no e-mail is sent) and carry the display name in their user metadata,
the same way self sign-up does, so they also join the campaign by themselves on first sign-in.
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request
import uuid
from typing import Protocol

from .errors import ApiError

log = logging.getLogger("lucky_draw.accounts")


class AuthAdmin(Protocol):
    def create_user(self, email: str, password: str, display_name: str) -> uuid.UUID: ...


# Supabase Auth error codes -> (status, code, Thai message). 4xx: the account was definitely not created.
AUTH_ERRORS: dict[str, tuple[int, str, str]] = {
    "email_exists": (409, "email_exists", "อีเมลนี้มีบัญชีอยู่แล้ว (ถ้าเพิ่งกดสร้าง ให้ดูในรายชื่อด้านล่าง)"),
    "user_already_exists": (409, "email_exists", "อีเมลนี้มีบัญชีอยู่แล้ว (ถ้าเพิ่งกดสร้าง ให้ดูในรายชื่อด้านล่าง)"),
    "weak_password": (422, "weak_password", "รหัสผ่านไม่ปลอดภัยพอ กรุณาตั้งรหัสผ่านที่ยาวและเดายากขึ้น"),
    "email_address_invalid": (422, "invalid_email", "อีเมลไม่ถูกต้อง"),
    "validation_failed": (422, "invalid_email", "อีเมลหรือรหัสผ่านไม่ถูกต้อง"),
}


class SupabaseAuthAdmin:
    def __init__(self, supabase_url: str, secret_key: str, timeout: float = 10) -> None:
        self.url = supabase_url.rstrip("/") + "/auth/v1/admin/users"
        self.key = secret_key
        self.timeout = timeout

    def create_user(self, email: str, password: str, display_name: str) -> uuid.UUID:
        body = {"email": email, "password": password, "email_confirm": True,
                "user_metadata": {"display_name": display_name}}
        req = urllib.request.Request(
            self.url,
            data=json.dumps(body).encode(),
            method="POST",
            headers={"apikey": self.key, "Authorization": f"Bearer {self.key}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                return uuid.UUID(json.load(res)["id"])
        except urllib.error.HTTPError as exc:
            try:
                payload = json.load(exc)
            except Exception:
                payload = {}
            code = str(payload.get("error_code") or payload.get("code") or "")
            if code in AUTH_ERRORS:
                raise ApiError(*AUTH_ERRORS[code])
            if exc.code in (401, 403):
                log.error("Supabase Auth refused SUPABASE_SECRET_KEY (HTTP %s)", exc.code)
                raise ApiError(409, "accounts_disabled",
                               "เซิร์ฟเวอร์ตั้งค่า SUPABASE_SECRET_KEY ไม่ถูกต้อง จึงสร้างบัญชีไม่ได้ กรุณาติดต่อผู้ดูแลระบบ")
            if 400 <= exc.code < 500:
                log.warning("Supabase Auth rejected a new account: HTTP %s %s", exc.code, code)
                raise ApiError(422, "account_rejected", "Supabase Auth ไม่รับข้อมูลบัญชีนี้ กรุณาตรวจอีเมลและรหัสผ่าน")
            log.error("Supabase Auth admin API failed: HTTP %s", exc.code)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError, KeyError):
            log.exception("Supabase Auth admin API unreachable")
        # 5xx: we can't tell whether the account was created.
        raise ApiError(503, "auth_unavailable", "เชื่อมต่อระบบบัญชีผู้ใช้ไม่ได้ชั่วคราว กรุณาลองใหม่")
