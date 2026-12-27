// What a QR code or a link carries, as ZKAPriv reads it: the bare address, or
// `zoka:<address>?amount=<coins>`.

export interface PaymentText {
  address: string;
  amount?: string;
}

/** The longest text read from a QR or a link: a full address and change. */
const MAX_TEXT = 10_000;

export function parsePaymentText(text: string): PaymentText {
  const trimmed = text.trim().slice(0, MAX_TEXT);
  const body = trimmed.toLowerCase().startsWith("zoka:") ? trimmed.slice(5) : trimmed;
  // Use indexOf rather than split(sep, 2), which drops everything after a
  // second `?` or `=` (bug bounty, 26/12/2026).
  const q = body.indexOf("?");
  const rawAddress = q === -1 ? body : body.slice(0, q);
  const query = q === -1 ? "" : body.slice(q + 1);
  const address = rawAddress.replace(/^\/\//, "").replace(/\s+/g, "");
  const amount = query
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=");
      return eq === -1 ? [part, undefined] : [part.slice(0, eq), part.slice(eq + 1)];
    })
    .find(([key]) => key === "amount")?.[1];
  return amount ? { address, amount: decodePart(amount) } : { address };
}

/**
 * `%31` as `1`. A broken escape (`%E0`, `%`) stays as it came, for the
 * amount check to refuse with its message: `decodeURIComponent` threw on
 * it and the whole scan or link failed without a word (bug bounty, 26/12).
 */
function decodePart(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** A `zoka:` link to pay `address`, as the QR of a request carries it. */
export function paymentLink(address: string, amount?: string): string {
  return amount ? `zoka:${address}?amount=${encodeURIComponent(amount)}` : `zoka:${address}`;
}

/** `zqtest1abcd…wxyz`: enough of an address to recognise it. */
export function middle(text: string, keep = 10): string {
  return text.length <= keep * 2 + 1 ? text : `${text.slice(0, keep)}…${text.slice(-keep)}`;
}
