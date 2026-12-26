// AUDIT (local only): how the web wallet reads typed amounts.
import { describe, expect, it } from "vitest";
import { parseZka } from "./amount";

describe("audit: parseZka edge cases", () => {
  const ok = (text: string) => parseZka(text).toString();
  const bad = (text: string) => {
    try {
      parseZka(text);
      return "accepted";
    } catch (e) {
      return `refused: ${(e as Error).message}`;
    }
  };
  it("reports", () => {
    const rows: Record<string, string> = {};
    for (const t of ["-1", "1e3", "0", "0.000001", "0.0000001", "0.00000001", "1.23456789", "23000001", "18446744073709551616", "1,5", "0,5", "1 000", "1.5.", ".5", "5.", "NaN", "Infinity", "0x10", "１"]) {
      rows[t] = bad(t) === "accepted" ? `accepted: ${ok(t)} atoms` : bad(t);
    }
    console.log(JSON.stringify(rows, null, 1));
    expect(bad("-1")).toMatch(/refused/);
    expect(bad("1.23456789")).toMatch(/refused/);
    expect(bad("18446744073709551616")).toMatch(/refused/);
    expect(ok("0,5")).toBe("5000000"); // a decimal comma becomes 5 coins, not 0.5
  });
});
