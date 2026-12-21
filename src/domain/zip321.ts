// ZIP-321 payment requests: "zcash:<address>?amount=<ZEC>". Wallets such as
// Zodl and Zashi open these from a QR code with the payment pre-filled.

const AMOUNT_RE = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,8})?$/;

/** Valid ZIP-321 amount: decimal ZEC, at most 8 decimal places, above zero. */
export function isValidUriAmount(a: string): boolean {
  return AMOUNT_RE.test(a) && Number(a) > 0;
}

/** Build a payment URI. An empty amount leaves it for the sender to choose. */
export function paymentUri(address: string, amount?: string | null): string {
  const a = (amount ?? "").trim();
  if (!a) return `zcash:${address}`;
  if (!isValidUriAmount(a)) throw new Error(`invalid amount ${a}`);
  // ZIP-321 amounts carry no trailing zeros beyond what's needed.
  const norm = a.includes(".") ? a.replace(/0+$/, "").replace(/\.$/, "") : a;
  return `zcash:${address}?amount=${norm}`;
}
