"""Thai-language API errors and the mapping from contract exceptions to HTTP responses."""

from __future__ import annotations

import psycopg
from psycopg import errors as pg


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


# Exact messages raised by db/001_lucky_draw_fresh.sql (and db/002_reset_draws.sql, which reuses them).
CONTRACT_ERRORS: dict[str, tuple[int, str, str]] = {
    "Organizer required": (403, "organizer_required", "เฉพาะผู้จัดกิจกรรมเท่านั้น"),
    "Campaign unavailable for changes": (
        409,
        "campaign_frozen",
        "แคมเปญนี้เริ่มจับรางวัลแล้ว จึงแก้ไขรายชื่อไม่ได้",
    ),
    "Request already used with another amount": (
        409,
        "request_conflict",
        "รหัสรายการนี้ถูกใช้กับยอดเงินอื่นแล้ว",
    ),
    "Sales are closed": (409, "sales_closed", "ปิดรับยอดขายแล้ว เพราะเริ่มจับรางวัลแล้ว"),
    "Use at most two decimal places": (422, "too_many_decimals", "ใส่ทศนิยมได้ไม่เกิน 2 ตำแหน่ง"),
    "Invalid prize order": (409, "invalid_prize_order", "ลำดับรางวัลไม่ตรงกับข้อมูลล่าสุด กรุณาลองใหม่"),
    "Spin still running": (409, "spin_running", "วงล้อยังหมุนอยู่ รอประกาศผลก่อน"),
    "Bonus locked": (409, "bonus_locked", "รางวัลนี้ยังไม่ปลดล็อก ยอดรวมยังไม่เกินเป้า"),
    "No eligible employees remain": (409, "no_eligible", "ไม่มีผู้มีสิทธิ์ลุ้นรางวัลเหลืออยู่"),
    # db/004_self_join.sql
    "No campaign yet": (404, "no_campaign", "ยังไม่มีแคมเปญ กรุณาติดต่อผู้จัดกิจกรรม"),
    # db/006_flexible_rules.sql
    "Invalid ticket price": (422, "invalid_ticket_price", "ราคาตั๋วต้องมากกว่า 0 บาท ทศนิยมไม่เกิน 2 ตำแหน่ง"),
    "Invalid prizes": (422, "invalid_prizes", "ต้องมีรางวัลอย่างน้อย 1 รางวัล และไม่เกิน 50 รางวัล"),
    "Cannot remove drawn prizes": (
        409,
        "prize_already_drawn",
        "ลบรางวัลที่จับไปแล้วไม่ได้ รีเซ็ตการจับรางวัลก่อน หรือเพิ่มรางวัลต่อท้ายแทน",
    ),
}


def from_db(exc: psycopg.Error) -> ApiError:
    message = (exc.diag.message_primary or "") if exc.diag else ""
    if message in CONTRACT_ERRORS:
        return ApiError(*CONTRACT_ERRORS[message])
    # A db/00x file not applied yet (e.g. db/007_admin_sales.sql: admin_set_sale, sales.edited_at, sale_changes).
    if isinstance(exc, (pg.UndefinedFunction, pg.UndefinedColumn, pg.UndefinedTable)):
        return ApiError(503, "feature_unavailable", "ฐานข้อมูลยังไม่รองรับฟังก์ชันนี้ กรุณาติดต่อผู้ดูแลระบบ")
    if isinstance(exc, pg.ForeignKeyViolation):
        return ApiError(404, "unknown_account", "ไม่พบบัญชีผู้ใช้นี้ใน Supabase Auth หรือไม่ได้อยู่ในแคมเปญ")
    if isinstance(exc, pg.NoDataFound):
        return ApiError(404, "campaign_not_found", "ไม่พบแคมเปญ")
    if isinstance(exc, (pg.CheckViolation, pg.NumericValueOutOfRange, pg.InvalidTextRepresentation)):
        return ApiError(422, "invalid_value", "ข้อมูลไม่ถูกต้อง")
    raise exc
