import { db, now } from "@/lib/db";
import { newId } from "@/lib/ids";
import { getPool } from "./pools";
import { validateZcashAddress } from "@/wallet/address";
import { config } from "@/lib/config";
import type { Network } from "@/wallet/adapter";
import { fundingEnforced, poolFunding, feeEstimateZat } from "./ledger";
import { sumZat, fromZat } from "@/lib/zat";

/**
 * Payouts — organizer-initiated bulk disbursement (airdrops, bounties, winner
 * payouts), distinct from the code-gated claim flow. An organizer submits a list
 * of (address, amount) recipients; they land as a batch of `queued` payout rows
 * and the dispenser worker pays them in multi-output transactions.
 *
 * Like createPool, this NEVER touches the wallet — the web tier stays node-free.
 * Balance sufficiency is enforced by the worker at send time, not here (the web
 * tier can't see on-chain balance). Recipients are the organizer's own ledger,
 * so unlike claims we keep the address (it's their record of who they paid).
 */

export interface PayoutRecipientInput {
  address: string;
  amount: string | number;
}

export interface CreateBatchOk {
  ok: true;
  batchId: string;
  itemCount: number;
  totalAmount: string;
}
export interface CreateBatchErr {
  ok: false;
  reason: string;
  // Per-line problems, so the UI can point at the exact bad rows.
  errors?: { line: number; address: string; reason: string }[];
}

function parseAmount(a: string | number): number | null {
  const n = typeof a === "number" ? a : Number(String(a).trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * Validate every recipient, then insert the batch + queued payout rows in one
 * transaction. All-or-nothing: if any row is invalid, nothing is written and the
 * per-line errors come back so the organizer can fix them.
 */
export async function createPayoutBatch(
  poolId: string,
  label: string,
  recipients: PayoutRecipientInput[]
): Promise<CreateBatchOk | CreateBatchErr> {
  const pool = await getPool(poolId);
  if (!pool) return { ok: false, reason: "Pool not found." };
  if (pool.status !== "active")
    return { ok: false, reason: "Pool must be active (provisioned) before paying out." };

  if (!Array.isArray(recipients) || recipients.length === 0)
    return { ok: false, reason: "No recipients provided." };
  if (recipients.length > config.dispatch.maxPayoutRecipients)
    return { ok: false, reason: `Too many recipients (max ${config.dispatch.maxPayoutRecipients} per batch).` };

  const errors: { line: number; address: string; reason: string }[] = [];
  const clean: { address: string; amount: string }[] = [];

  recipients.forEach((r, i) => {
    const line = i + 1;
    const address = String(r.address ?? "").trim();
    if (!address) { errors.push({ line, address, reason: "Missing address." }); return; }

    const addrCheck = validateZcashAddress(address, pool.network as Network);
    if (!addrCheck.ok) { errors.push({ line, address, reason: addrCheck.reason }); return; }

    const amt = parseAmount(r.amount);
    if (amt === null) { errors.push({ line, address, reason: "Invalid amount." }); return; }
    if (amt < config.dispatch.minAmount) {
      errors.push({ line, address, reason: `Below minimum (${config.dispatch.minAmount} ZEC).` });
      return;
    }
    clean.push({ address, amount: String(r.amount).trim() });
  });

  if (errors.length) return { ok: false, reason: `${errors.length} recipient(s) invalid.`, errors };

  // Exact total (zatoshis), never float arithmetic for money.
  const totalZat = sumZat(clean.map((c) => c.amount));

  // Shared-treasury backends: the pool's ledger must cover the whole batch plus
  // the fees of the transactions it will be split into.
  if (fundingEnforced()) {
    const f = await poolFunding(pool.id);
    const chunk = config.dispatch.batchMax;
    let feesZat = 0n;
    for (let i = 0; i < clean.length; i += chunk) feesZat += feeEstimateZat(Math.min(chunk, clean.length - i));
    const roomZat = f.availableZat - f.queuedZat;
    if (totalZat + feesZat > roomZat) {
      return {
        ok: false,
        reason: `Not enough funds in this pool: the batch needs ${fromZat(totalZat + feesZat)} ZEC (incl. ~${fromZat(feesZat)} fees) but ${fromZat(roomZat > 0n ? roomZat : 0n)} ZEC is available. Deposit more to the pool's address first.`,
      };
    }
  }

  const batchId = newId("pb");
  const ts = now();
  const totalStr = fromZat(totalZat);

  const tx = await db().transaction("write");
  try {
    await tx.execute({
      sql: `INSERT INTO payout_batches (id, pool_id, label, item_count, total_amount, status, created_at)
            VALUES (?,?,?,?,?, 'queued', ?)`,
      args: [batchId, pool.id, label.trim() || "Untitled batch", clean.length, totalStr, ts],
    });
    for (const rec of clean) {
      await tx.execute({
        sql: `INSERT INTO payouts (id, batch_id, pool_id, dest_address, amount, status, created_at)
              VALUES (?,?,?,?,?, 'queued', ?)`,
        args: [newId("po"), batchId, pool.id, rec.address, rec.amount, ts],
      });
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }

  return { ok: true, batchId, itemCount: clean.length, totalAmount: totalStr };
}

/** Batches for a pool, newest first, with live sent/failed/pending counts. */
export async function listPayoutBatches(poolId: string, limit = 20) {
  const r = await db().execute({
    sql: `SELECT b.id, b.label, b.item_count, b.total_amount, b.status, b.created_at,
                 SUM(CASE WHEN p.status='sent'   THEN 1 ELSE 0 END) AS sent,
                 SUM(CASE WHEN p.status='failed' THEN 1 ELSE 0 END) AS failed,
                 SUM(CASE WHEN p.status IN ('queued','sending','unknown') THEN 1 ELSE 0 END) AS pending,
                 MAX(p.txid) AS a_txid
          FROM payout_batches b LEFT JOIN payouts p ON p.batch_id = b.id
          WHERE b.pool_id = ?
          GROUP BY b.id
          ORDER BY b.created_at DESC
          LIMIT ?`,
    args: [poolId, limit],
  });
  return r.rows.map((row: any) => ({
    id: row.id,
    label: row.label,
    item_count: Number(row.item_count),
    total_amount: row.total_amount,
    status: row.status,
    created_at: Number(row.created_at),
    sent: Number(row.sent ?? 0),
    failed: Number(row.failed ?? 0),
    pending: Number(row.pending ?? 0),
    sample_txid: row.a_txid ?? null,
  }));
}

/** Aggregate payout stats for a pool (for the dashboard). */
export async function payoutStats(poolId: string) {
  const r = await db().execute({
    sql: `SELECT
            COUNT(*) AS items,
            SUM(CASE WHEN status='sent'   THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN status IN ('queued','sending') THEN 1 ELSE 0 END) AS pending
          FROM payouts WHERE pool_id = ?`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  return {
    items: Number(row?.items ?? 0),
    sent: Number(row?.sent ?? 0),
    failed: Number(row?.failed ?? 0),
    pending: Number(row?.pending ?? 0),
  };
}
