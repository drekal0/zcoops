import { db, now } from "@/lib/db";
import { wallet } from "@/wallet";
import { fromZat, sumZat } from "@/lib/zat";

/**
 * Per-pool ledger for the shared-treasury model.
 *
 *   available = deposited (credited on-chain deposits)
 *             − spent     (claims + payouts that went out, are going out,
 *                          or whose outcome is unknown — counted as spent)
 *             − fees      (network fees this pool's batches paid)
 *
 *   headroom  = available − queued − a fee reserve for one batch of the queue
 *               (what a NEW claim/payout can still take)
 *
 * Isolation between pools lives here, not in the wallet: dispatch only sends a
 * batch the pool's own `available` covers, so one pool can never spend ZEC that
 * another pool deposited. All math is exact bigint zatoshis.
 */

// ZIP-317: 5,000 zat per logical action, 2-action grace.
export const MARGINAL_FEE_ZAT = 5_000n;
const GRACE_ACTIONS = 2n;

/**
 * Conservative fee reserve for a batch paying `outputs` recipients: one action
 * per recipient, one for change, plus an allowance for spending a few notes.
 * The real fee (when the wallet reports it) replaces this after the send.
 */
export function feeEstimateZat(outputs: number): bigint {
  const actions = BigInt(Math.max(0, outputs)) + 1n + 2n;
  return MARGINAL_FEE_ZAT * (actions > GRACE_ACTIONS ? actions : GRACE_ACTIONS);
}

/** The ledger is enforced whenever the backend can report on-chain deposits. */
export function fundingEnforced(): boolean {
  return typeof wallet().listReceived === "function";
}

const SPENT = new Set(["sent", "sending", "unknown"]);

export interface PoolFunding {
  depositedZat: bigint;
  spentZat: bigint;
  feesZat: bigint;
  queuedZat: bigint;
  queuedCount: number;
  availableZat: bigint;
  headroomZat: bigint;
}

export async function poolFunding(poolId: string): Promise<PoolFunding> {
  const client = db();
  const dep = await client.execute({ sql: `SELECT amount FROM pool_deposits WHERE pool_id = ?`, args: [poolId] });
  const depositedZat = sumZat((dep.rows as any[]).map((r) => String(r.amount)));

  let spentZat = 0n, queuedZat = 0n, queuedCount = 0;
  for (const table of ["claims", "payouts"] as const) {
    const r = await client.execute({
      sql: `SELECT status, amount FROM ${table}
            WHERE pool_id = ? AND status IN ('queued','sending','sent','unknown')`,
      args: [poolId],
    });
    for (const row of r.rows as any[]) {
      const amt = sumZat([String(row.amount)]);
      if (SPENT.has(String(row.status))) spentZat += amt;
      else { queuedZat += amt; queuedCount++; }
    }
  }

  const f = await client.execute({
    sql: `SELECT COALESCE(SUM(fee_zat), 0) AS f FROM pool_fee_debits WHERE pool_id = ?`,
    args: [poolId],
  });
  const feesZat = BigInt(Number((f.rows[0] as any).f ?? 0));

  const availableZat = depositedZat - spentZat - feesZat;
  const headroomZat = availableZat - queuedZat - feeEstimateZat(queuedCount + 1);
  return { depositedZat, spentZat, feesZat, queuedZat, queuedCount, availableZat, headroomZat };
}

/** API-friendly view (ZEC strings). */
export async function fundingView(poolId: string) {
  const f = await poolFunding(poolId);
  const pend = await db().execute({
    sql: `SELECT COUNT(*) AS n FROM send_attempts WHERE pool_id = ? AND state = 'unknown'`,
    args: [poolId],
  });
  return {
    enforced: fundingEnforced(),
    deposited: fromZat(f.depositedZat),
    spent: fromZat(f.spentZat),
    fees: fromZat(f.feesZat),
    queued: fromZat(f.queuedZat),
    available: fromZat(f.availableZat),
    headroom: fromZat(f.headroomZat > 0n ? f.headroomZat : 0n),
    unknown_sends: Number((pend.rows[0] as any).n ?? 0),
  };
}

/** Debit a batch's network fee to the pool that sent it (idempotent per txid). */
export async function recordFee(poolId: string, txid: string, feeZat: bigint, estimated: boolean) {
  await db().execute({
    sql: `INSERT OR IGNORE INTO pool_fee_debits (txid, pool_id, fee_zat, estimated, created_at) VALUES (?,?,?,?,?)`,
    args: [txid, poolId, Number(feeZat), estimated ? 1 : 0, now()],
  });
}
