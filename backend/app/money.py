"""Exact money handling. Amounts travel as decimal strings ("43000.00"), never as floats."""

from __future__ import annotations

import re
from decimal import Decimal

CENT = Decimal("0.01")
# numeric(14,2): at most 12 integer digits.
AMOUNT_RE = re.compile(r"^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$")

# The ticket price and prizes are per campaign (lucky_draw.campaigns.first_ticket_at / ticket_step and
# lucky_draw.prizes, db/006_flexible_rules.sql). ticket_window only *describes* the next threshold from the
# campaign's own values; ticket counts always come from lucky_draw.standings. tests/test_contract.py checks
# that the two agree.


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


def ticket_window(tickets: int, first_at: Decimal, step: Decimal) -> tuple[Decimal, Decimal]:
    """(threshold reached for the current ticket count, threshold for the next ticket)."""
    previous = Decimal(0) if tickets == 0 else first_at + step * (tickets - 1)
    return previous, first_at + step * tickets
