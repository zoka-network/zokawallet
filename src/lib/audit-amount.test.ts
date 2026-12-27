// Bug bounty (26/12/2026): how the web wallet reads typed amounts. The audit
// found that commas and spaces were dropped, so "1,5" paid 15 and "0,5" paid
// 5; this is now its regression test, with the audit's table as control.
import { describe, expect, it } from "vitest";
import { atomsToInput, linkAmountToInput, parseZka } from "./amount";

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

  it("reads a decimal comma as a decimal point", () => {
    expect(ok("1,5")).toBe("1500000");
    expect(ok("0,5")).toBe("500000");
    expect(ok("0,25")).toBe("250000");
    expect(ok(",5")).toBe("500000");
    expect(ok("0,500")).toBe("500000"); // a zero before it: decimals, whatever follows
    expect(ok("1,5000")).toBe("1500000");
    expect(ok("12,000001")).toBe("12000001");
    expect(ok("1.5")).toBe("1500000");
  });

  it("refuses what it would have to guess, saying how to write it", () => {
    expect(bad("1 000")).toBe("refused: Write the amount without spaces or thousands separators");
    expect(bad("1\u00a0000")).toMatch(/without spaces/); // a no-break space, as some keyboards group
    expect(bad("1.000,5")).toBe("refused: Use one decimal point or comma, and no thousands separators");
    expect(bad("1,000.5")).toMatch(/one decimal point or comma/);
    expect(bad("1,000,000")).toMatch(/one decimal point or comma/);
    expect(bad("1,000")).toBe("refused: Write it without a thousands separator: 1000. If you meant decimals, write 1");
    expect(bad("1.000")).toBe("refused: Write it without a thousands separator: 1000. If you meant decimals, write 1");
    expect(bad("2,500")).toBe("refused: Write it without a thousands separator: 2500. If you meant decimals, write 2,5");
    expect(bad("1.125")).toBe("refused: Write it without a thousands separator: 1125. If you meant decimals, write 1.1250");
    expect(bad("1,1234567")).toMatch(/6 decimals at most/);
  });

  it("gives the Max button and payment links text it reads back exactly", () => {
    expect(atomsToInput(1_234_567_000n)).toBe("1234.5670");
    expect(parseZka(atomsToInput(1_234_567_000n))).toBe(1_234_567_000n);
    expect(atomsToInput(567_000n)).toBe("0.567");
    // A link's amount is a program's: a point, never a thousands separator.
    expect(linkAmountToInput("1.234")).toBe("1.2340");
    expect(parseZka(linkAmountToInput("1.234"))).toBe(1_234_000n);
    expect(linkAmountToInput("2.5")).toBe("2.5");
    expect(linkAmountToInput("1,5")).toBe("1,5"); // not a link amount: left for parseZka
    expect(linkAmountToInput("abc")).toBe("abc");
  });

  it("reports (control: the audit's table)", () => {
    const rows: Record<string, string> = {};
    for (const t of ["-1", "1e3", "0", "0.000001", "0.0000001", "0.00000001", "1.23456789", "23000001", "18446744073709551616", "1,5", "0,5", "1 000", "1.5.", ".5", "5.", "NaN", "Infinity", "0x10", "１"]) {
      rows[t] = bad(t) === "accepted" ? `accepted: ${ok(t)} atoms` : bad(t);
    }
    console.log(JSON.stringify(rows, null, 1));
    expect(bad("-1")).toMatch(/refused/);
    expect(bad("1.23456789")).toMatch(/refused/);
    expect(bad("18446744073709551616")).toMatch(/refused/);
    expect(bad("1.5.")).toMatch(/refused/);
    expect(bad("１")).toMatch(/refused/);
    expect(ok("0,5")).toBe("500000"); // half a coin, not 5
    expect(bad("1 000")).toMatch(/refused/); // not 1000
  });
});
