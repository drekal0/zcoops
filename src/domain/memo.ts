// Claim memos: an organizer-written note attached to every claim payout.
//
// A Zcash memo travels encrypted inside the shielded output, so only the
// claimant can read it. Rules:
//   - at most 512 bytes once encoded as UTF-8 (ZIP-302); emoji and accented
//     letters take 2 to 4 bytes each, so the limit is bytes, not characters
//   - only addresses with a shielded receiver can receive one; transparent-only
//     claimants are paid without it (the sidecar re-checks this authoritatively)
//   - {pool} and {amount} are filled in at send time

export const MEMO_MAX_BYTES = 512;

export const MEMO_PLACEHOLDERS = ["{pool}", "{amount}"] as const;

/**
 * New pools start with this memo. {pool} is the pool's name, which organizers
 * usually set to their event, e.g. "Thank you for joining us @ ETHSafari 2026".
 * They can edit it or clear it at creation or any time later.
 */
export const DEFAULT_CLAIM_MEMO = "Thank you for joining us @ {pool}";

/**
 * The memo for a pool being created: the default when the creator didn't
 * mention a memo at all; exactly what they sent otherwise (null or blank means
 * they chose no memo).
 */
export function memoForNewPool(raw: unknown): unknown {
  return raw === undefined ? DEFAULT_CLAIM_MEMO : raw;
}

export interface MemoContext {
  pool: string;
  amount: string;
}

const enc = new TextEncoder();

export function memoBytes(text: string): number {
  return enc.encode(text).length;
}

/** Fill in {pool} and {amount}. Returns null for an empty or missing template. */
export function renderMemo(template: string | null | undefined, ctx: MemoContext): string | null {
  if (!template) return null;
  const out = template.replace(/\{pool\}/g, ctx.pool).replace(/\{amount\}/g, trimAmount(ctx.amount));
  return out.trim() ? out : null;
}

/** "0.00100000" -> "0.001" for display inside a memo. */
function trimAmount(amount: string): string {
  if (!amount.includes(".")) return amount;
  return amount.replace(/0+$/, "").replace(/\.$/, "");
}

export type MemoCheck =
  | { ok: true; memo: string | null; rendered: string | null; bytes: number }
  | { ok: false; error: string; bytes: number };

/**
 * Validate a template for one pool. The pool's name and per-claim amount are
 * fixed, so the rendered memo is exactly what every claimant will receive and
 * its size is known now. Null/blank clears the memo.
 */
export function checkMemo(template: unknown, ctx: MemoContext): MemoCheck {
  if (template === null || template === undefined) return { ok: true, memo: null, rendered: null, bytes: 0 };
  if (typeof template !== "string") return { ok: false, error: "Memo must be text.", bytes: 0 };
  const memo = template.replace(/\r\n/g, "\n");
  if (!memo.trim()) return { ok: true, memo: null, rendered: null, bytes: 0 };
  // NUL would end a text memo early in some wallets.
  if (memo.includes("\u0000")) return { ok: false, error: "Memo contains an invalid character.", bytes: 0 };
  const rendered = renderMemo(memo, ctx);
  const bytes = rendered ? memoBytes(rendered) : 0;
  if (bytes > MEMO_MAX_BYTES) {
    return {
      ok: false,
      bytes,
      error: `Memo is ${bytes} bytes after filling in {pool} and {amount}; the limit is ${MEMO_MAX_BYTES}.`,
    };
  }
  return { ok: true, memo, rendered, bytes };
}

/**
 * Whether an address can carry a memo. Transparent (t1/t3/tm/t2) and TEX
 * addresses cannot. Unified and Sapling addresses can if they have a shielded
 * receiver, which the sidecar checks precisely; here we only rule out the
 * obviously transparent ones so the request stays honest.
 */
export function canReceiveMemo(address: string): boolean {
  const a = address.trim().toLowerCase();
  if (/^(t1|t3|tm|t2)/.test(a)) return false;
  if (a.startsWith("tex1") || a.startsWith("textest1")) return false;
  return true;
}
