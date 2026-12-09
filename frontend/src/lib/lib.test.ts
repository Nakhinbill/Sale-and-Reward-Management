import { describe, expect, it } from "vitest";
import { parseTs } from "./clock";
import { baht, parseAmountInput } from "./money";
import { finalRotation, pointerAngle, sectors, wheelAt } from "./wheel";

describe("money", () => {
  it("formats exact decimal strings", () => {
    expect(baht("43000.00")).toBe("฿43,000");
    expect(baht("24999.99")).toBe("฿24,999.99");
    expect(baht("400000.01")).toBe("฿400,000.01");
    expect(baht("0.30", { cents: true })).toBe("฿0.30");
    expect(baht("999999999999.99")).toBe("฿999,999,999,999.99");
  });

  it("validates typed amounts", () => {
    expect(parseAmountInput("20,000")).toEqual({ ok: true, value: "20000" });
    expect(parseAmountInput(" 1500.5 ")).toEqual({ ok: true, value: "1500.5" });
    expect(parseAmountInput("007")).toEqual({ ok: true, value: "7" });
    for (const bad of ["", "0", "0.00", "-5", "1.234", "abc", "1e5", "1000000000000", "1.2.3"]) {
      expect(parseAmountInput(bad).ok, bad).toBe(false);
    }
  });
});

describe("wheel", () => {
  it("gives every ticket its own slice, dealt round-robin in pool order", () => {
    const s = sectors([
      { user_id: "a", name: "A", tickets: 2 },
      { user_id: "b", name: "B", tickets: 3 },
    ]);
    expect(s.map((x) => x.user_id).join("")).toBe("ababb");
    expect(s.map((x) => [x.start, x.end])).toEqual([
      [0, 72],
      [72, 144],
      [144, 216],
      [216, 288],
      [288, 360],
    ]);
    expect(new Set(s.filter((x) => x.user_id === "a").map((x) => x.color)).size).toBe(1); // one colour per person
  });

  it("skips people without tickets", () => {
    expect(sectors([{ user_id: "a", name: "A", tickets: 0 }])).toEqual([]);
    expect(sectors([{ user_id: "a", name: "A", tickets: 0 }, { user_id: "b", name: "B", tickets: 2 }]).map((x) => x.user_id)).toEqual(["b", "b"]);
  });

  it("always lands the pointer inside one of the saved winner's slices", () => {
    for (let n = 1; n <= 40; n++) {
      const pool = Array.from({ length: n }, (_, i) => ({ user_id: `u${i}`, name: `N${i}`, tickets: 1 + ((i * 7) % 9) }));
      for (const w of pool) {
        const draw = { id: `draw-${n}-${w.user_id}`, pool, winner_id: w.user_id };
        const angle = pointerAngle(finalRotation(draw));
        const under = sectors(pool).find((s) => angle > s.start && angle < s.end);
        expect(under?.user_id).toBe(w.user_id);
      }
    }
  });

  it("is deterministic in server time and finishes at reveal", () => {
    const draw = {
      id: "d1", prize_no: 1, prize_baht: 500, prize_name: "รางวัลที่ 1", winner_id: "b", winner_name: "B", winner_team: "T",
      pool: [{ user_id: "a", name: "A", tickets: 2 }, { user_id: "b", name: "B", tickets: 1 }],
      started_at: "2026-12-08T10:00:00.123456+07:00", reveal_at: "2026-12-08T10:00:05.123456+07:00",
    };
    const start = parseTs(draw.started_at);
    expect(wheelAt(draw, start).rotation).toBe(0);
    expect(wheelAt(draw, start + 2500).revealed).toBe(false);
    const end = wheelAt(draw, start + 5000);
    expect(end.revealed).toBe(true);
    expect(end.rotation).toBe(finalRotation(draw));
    expect(wheelAt(draw, start + 60_000).rotation).toBe(finalRotation(draw)); // late arrival: saved result
  });

  it("parses microsecond timestamps", () => {
    expect(parseTs("2026-12-08T10:00:00.123456+07:00")).toBe(Date.UTC(2026, 11, 8, 3, 0, 0, 123));
  });
});
