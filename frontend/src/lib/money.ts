// Exact baht handling on decimal strings. No floating point is used for any displayed amount.

const AMOUNT_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "43000.00" -> "฿43,000", "24999.99" -> "฿24,999.99". Pass cents:true to always show 2 decimals. */
export function baht(value: string, opts: { cents?: boolean } = {}): string {
  const [i, f = ""] = value.split(".");
  const frac = (f + "00").slice(0, 2);
  const showCents = opts.cents || frac !== "00";
  return `฿${group(i.replace(/^0+(?=\d)/, ""))}${showCents ? "." + frac : ""}`;
}

export type ParsedAmount = { ok: true; value: string } | { ok: false; error: string };

/** Validate what the employee typed. Commas and spaces are allowed as separators. */
export function parseAmountInput(raw: string): ParsedAmount {
  const s = raw.replace(/[\s,]/g, "");
  if (s === "") return { ok: false, error: "กรอกยอดขายเป็นตัวเลข" };
  if (/^\d*\.\d{3,}$/.test(s)) return { ok: false, error: "ใส่ทศนิยมได้ไม่เกิน 2 ตำแหน่ง" };
  if (!/^\d+(\.\d*)?$/.test(s)) return { ok: false, error: "กรอกได้เฉพาะตัวเลขบวก เช่น 12500 หรือ 12500.50" };
  const normalized = s.replace(/\.$/, "").replace(/^0+(?=\d)/, "");
  if (!AMOUNT_RE.test(normalized)) return { ok: false, error: "ยอดขายมากเกินไป" };
  if (/^0(\.0{1,2})?$/.test(normalized)) return { ok: false, error: "ยอดขายต้องมากกว่า 0 บาท" };
  return { ok: true, value: normalized };
}

/** Keep only characters that can form an amount, so the field never fills with junk. */
export function cleanTyping(raw: string): string {
  return raw.replace(/[^\d.,]/g, "").slice(0, 20);
}
