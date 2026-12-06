import { db, now } from "@/lib/db";
import { wallet } from "@/wallet";
import { config } from "@/lib/config";
import type { BatchRecipient } from "@/wallet/adapter";

/**
 * Batch dispatch — the worker's send path for both claims and payouts.
 *
 * A single Zcash wallet can't send concurrently, so this stays single-flight:
 * one batch at a time. But each batch pays MANY recipients in ONE transaction
 * (wallet.sendMany), which is the ZIP-317-efficient path — one fee, one change
 * note, one confirmation for up to `batchMax` recipients.
 *
 * Both claims and payouts spend from a single pool's account, so a batch is
 * always scoped to one pool: we take the oldest queued row, then up to
 * `batchMax` more rows from that same pool.
 */

type DrainResult = { poolId: string; count: number; txid: string } | null;

/** Oldest pool that has queued rows of this kind, or null. */
async function nextPoolWithQueued(table: "claims" | "payouts"): Promise<string | null> {
  const r = await db().execute(
    `SELECT pool_id FROM ${table} WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`
  );
  return (r.rows[0] as any)?.pool_id ?? null;
}

/**
 * Lock up to `batchMax` queued rows for one pool to 'sending' and return them.
 * Locking before sending stops a second worker from double-paying the same rows.
 */
async function lockBatch(table: "claims" | "payouts", poolId: string, limit: number) {
  const client = db();
  const sel = await client.execute({
    sql: `SELECT id, dest_address, amount FROM ${table}
          WHERE pool_id = ? AND status = 'queued'
          ORDER BY created_at ASC LIMIT ?`,
    args: [poolId, limit],
  });
  const rows = sel.rows as any[];
  const locked: { id: string; dest_address: string; amount: string }[] = [];
  for (const row of rows) {
    const lock = await client.execute({
      sql: `UPDATE ${table} SET status = 'sending' WHERE id = ? AND status = 'queued'`,
      args: [row.id],
    });
    if (lock.rowsAffected > 0) {
      locked.push({ id: String(row.id), dest_address: String(row.dest_address), amount: String(row.amount) });
    }
  }
  return locked;
}

async function poolAccount(poolId: string): Promise<{ fromAddress: string; fromRef: string } | null> {
  const r = await db().execute({
    sql: `SELECT deposit_address, wallet_ref FROM pools WHERE id = ?`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  if (!row?.deposit_address) return null;
  return { fromAddress: String(row.deposit_address), fromRef: String(row.wallet_ref ?? "") };
}

/**
 * Drain one batch of queued CLAIMS for a single pool.
 * On success: rows -> 'sent' with the shared txid, dest_address nulled (claimant
 * privacy — we kept it only long enough to build the tx).
 */
export async function drainClaimBatch(limit = config.dispatch.batchMax): Promise<DrainResult> {
  const poolId = await nextPoolWithQueued("claims");
  if (!poolId) return null;

  const acct = await poolAccount(poolId);
  const locked = await lockBatch("claims", poolId, limit);
  if (!locked.length) return { poolId, count: 0, txid: "" };

  const client = db();
  if (!acct) {
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE claims SET status='failed', error='pool not provisioned' WHERE id=?`,
        args: [row.id],
      });
    }
    return { poolId, count: 0, txid: "" };
  }

  const recipients: BatchRecipient[] = locked.map((r) => ({ toAddress: r.dest_address, amount: r.amount }));
  try {
    const { txid } = await wallet().sendMany({
      poolId, fromRef: acct.fromRef, fromAddress: acct.fromAddress, recipients,
    });
    const ts = now();
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE claims SET status='sent', txid=?, sent_at=?, dest_address=NULL WHERE id=?`,
        args: [txid, ts, row.id],
      });
    }
    return { poolId, count: locked.length, txid };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 500);
    for (const row of locked) {
      await client.execute({ sql: `UPDATE claims SET status='failed', error=? WHERE id=?`, args: [msg, row.id] });
    }
    throw e;
  }
}

/**
 * Drain one batch of queued PAYOUTS for a single pool.
 * On success: rows -> 'sent' with the shared txid; dest_address is KEPT (it's the
 * organizer's record of who they paid). Batch status is reconciled after.
 */
export async function drainPayoutBatch(limit = config.dispatch.batchMax): Promise<DrainResult> {
  const poolId = await nextPoolWithQueued("payouts");
  if (!poolId) return null;

  const acct = await poolAccount(poolId);
  const locked = await lockBatch("payouts", poolId, limit);
  if (!locked.length) return { poolId, count: 0, txid: "" };

  const client = db();
  if (!acct) {
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE payouts SET status='failed', error='pool not provisioned' WHERE id=?`,
        args: [row.id],
      });
    }
    await reconcileBatches(locked.map((r) => r.id));
    return { poolId, count: 0, txid: "" };
  }

  const recipients: BatchRecipient[] = locked.map((r) => ({ toAddress: r.dest_address, amount: r.amount }));
  try {
    const { txid } = await wallet().sendMany({
      poolId, fromRef: acct.fromRef, fromAddress: acct.fromAddress, recipients,
    });
    const ts = now();
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE payouts SET status='sent', txid=?, sent_at=? WHERE id=?`,
        args: [txid, ts, row.id],
      });
    }
    await reconcileBatches(locked.map((r) => r.id));
    return { poolId, count: locked.length, txid };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 500);
    for (const row of locked) {
      await client.execute({ sql: `UPDATE payouts SET status='failed', error=? WHERE id=?`, args: [msg, row.id] });
    }
    await reconcileBatches(locked.map((r) => r.id));
    throw e;
  }
}

/** Recompute each affected batch's status from its items. */
async function reconcileBatches(payoutIds: string[]) {
  if (!payoutIds.length) return;
  const client = db();
  const ph = payoutIds.map(() => "?").join(",");
  const bidsR = await client.execute({
    sql: `SELECT DISTINCT batch_id FROM payouts WHERE id IN (${ph})`,
    args: payoutIds,
  });
  for (const row of bidsR.rows as any[]) {
    const batchId = String(row.batch_id);
    const c = await client.execute({
      sql: `SELECT
              SUM(CASE WHEN status='sent'   THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN status IN ('queued','sending') THEN 1 ELSE 0 END) AS pending
            FROM payouts WHERE batch_id = ?`,
      args: [batchId],
    });
    const s = c.rows[0] as any;
    const sent = Number(s.sent ?? 0), failed = Number(s.failed ?? 0), pending = Number(s.pending ?? 0);
    let status = "sending";
    if (pending === 0) {
      if (failed === 0) status = "sent";
      else if (sent === 0) status = "failed";
      else status = "partial";
    }
    await client.execute({ sql: `UPDATE payout_batches SET status=? WHERE id=?`, args: [status, batchId] });
  }
}

/** Startup recovery: return any 'sending' rows (orphaned by a crash) to 'queued'. */
export async function recoverInflight() {
  await db().execute(`UPDATE claims  SET status='queued' WHERE status='sending'`);
  await db().execute(`UPDATE payouts SET status='queued' WHERE status='sending'`);
}
