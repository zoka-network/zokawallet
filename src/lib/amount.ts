import { ATOMS, DECIMALS, MAX_SUPPLY_ATOMS, TICKER } from "../config";

// Amounts are atoms in a bigint: never a float, so 0.1 + 0.2 stays exact.

export class AmountError extends Error {}

/** "1,234.5" for 1_234_500_000 atoms: thousands grouped, trailing zeros cut. */
export function formatZka(atoms: bigint | number | string, minDecimals = 2): string {
  const value = BigInt(atoms);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs / ATOMS).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let fraction = (abs % ATOMS).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  if (fraction.length < minDecimals) fraction = fraction.padEnd(minDecimals, "0");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * What a person typed, in coins (ZKA or ZOKA), as atoms. One point or one
 * comma separates the decimals: "1.5" and "1,5" are both one and a half (the
 * field asks for a decimal keyboard, and a phone set to Spanish, say, has
 * only the comma there). Thousands separators are refused, never guessed:
 * "1,000" could be a thousand or one. Bug bounty (26/12/2026): commas and
 * spaces used to be dropped, so "1,5" paid 15 and "0,5" paid 5.
 */
export function parseZka(text: string): bigint {
  const clean = text.trim();
  if (!clean) throw new AmountError("Enter an amount");
  if (/\s/.test(clean)) throw new AmountError("Write the amount without spaces or thousands separators");
  if (clean.replace(/[^.,]/g, "").length > 1) {
    throw new AmountError("Use one decimal point or comma, and no thousands separators");
  }
  const match = /^(\d*)(?:([.,])(\d*))?$/.exec(clean);
  if (!match || (!match[1] && !match[3])) throw new AmountError("That is not an amount");
  const [, whole = "", separator = ".", fraction = ""] = match;
  if (fraction.length === 3 && /[1-9]/.test(whole)) {
    throw new AmountError(ambiguous(whole, separator, fraction));
  }
  if (fraction.length > DECIMALS) {
    throw new AmountError(`${TICKER} has ${DECIMALS} decimals at most`);
  }
  const atoms = BigInt(whole || "0") * ATOMS + BigInt(fraction.padEnd(DECIMALS, "0") || "0");
  if (atoms <= 0n) throw new AmountError("The amount must be more than zero");
  if (atoms > MAX_SUPPLY_ATOMS) throw new AmountError(`That is more ${TICKER} than will ever exist`);
  return atoms;
}

/**
 * "1,000" or "1.000": a thousand with a separator, or one with three
 * decimals. The message gives both ways to write it that cannot be misread.
 */
function ambiguous(whole: string, separator: string, fraction: string): string {
  const units = BigInt(whole).toString();
  const cut = fraction.replace(/0+$/, "");
  const decimals = !cut ? units : cut.length < 3 ? `${units}${separator}${cut}` : `${units}${separator}${fraction}0`;
  return `Write it without a thousands separator: ${units}${fraction}. If you meant decimals, write ${decimals}`;
}

/**
 * The atoms back as text a person would type (no grouping), which `parseZka`
 * reads back as the same atoms: three decimals get a fourth ("1234.5670"),
 * or "1234.567" would read as a thousands separator.
 */
export function atomsToInput(atoms: bigint): string {
  const text = formatZka(atoms, 0).replace(/,/g, "");
  return /^[1-9]\d*\.\d{3}$/.test(text) ? `${text}0` : text;
}

/**
 * The amount of a `zoka:` link (a QR, a pasted request) as the field's text.
 * A link is written by a program: digits and one decimal point, never a
 * thousands separator, so "1.234" there is one and a fraction. What is not
 * such a number stays as it came, for `parseZka` to explain.
 */
export function linkAmountToInput(amount: string): string {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(amount.trim());
  if (!match || (!match[1] && !match[2]) || (match[2] ?? "").length > DECIMALS) return amount;
  const atoms = BigInt(match[1] || "0") * ATOMS + BigInt((match[2] ?? "").padEnd(DECIMALS, "0") || "0");
  return atoms > 0n && atoms <= MAX_SUPPLY_ATOMS ? atomsToInput(atoms) : amount;
}

/** The UTF-8 length of a memo, which is what the payment limits. */
export function memoBytes(memo: string): number {
  return new TextEncoder().encode(memo).length;
}

/**
 * The bytes of the note a payment to an integrated address carries: its
 * customer code (`zoka-tag:<code>`) and, on the next line, the payer's note.
 */
export function tagNoteBytes(tag: string, note: string): number {
  return memoBytes(note ? `zoka-tag:${tag}\n${note}` : `zoka-tag:${tag}`);
}
