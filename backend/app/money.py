"""Exact money handling. Amounts travel as decimal strings ("43000.00"), never as floats."""

from __future__ import annotations

import re
from decimal import Decimal

CENT = Decimal("0.01")
# numeric(14,2): at most 12 integer digits.
AMOUNT_RE = re.compile(r"^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$")

# These mirror lucky_draw.standings (tickets) and the generated lucky_draw.draws.prize_baht column.
# They are used only to *describe* the next threshold / upcoming prize; ticket counts, bonus status and
# saved prize values are always read from the database. tests/test_contract.py checks they agree.
FIRST_TICKET_AT = Decimal("25000")
TICKET_STEP = Decimal("18000")
BONUS_TARGET = Decimal("400000")
PRIZE_BAHT = {1: 500, 2: 300, 3: 500}


def parse_amount(text: str) -> Decimal | None:
    """Return the amount if it is a positive baht value with at most two decimals, else None."""
    cleaned = text.strip().replace(",", "")
    if not AMOUNT_RE.match(cleaned):
        return None
    value = Decimal(cleaned)
    return value if value > 0 else None


def money(value: Decimal | int | None) -> str:
    """Serialize exactly, always with two decimals, never in exponent notation."""
    return format(Decimal(value or 0).quantize(CENT), "f")


def ticket_window(tickets: int) -> tuple[Decimal, Decimal]:
    """(threshold reached for the current ticket count, threshold for the next ticket)."""
    previous = Decimal(0) if tickets == 0 else FIRST_TICKET_AT + TICKET_STEP * (tickets - 1)
    return previous, FIRST_TICKET_AT + TICKET_STEP * tickets
