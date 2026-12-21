import { db, now } from "@/lib/db";
import { wallet } from "@/wallet";
import { config } from "@/lib/config";
import { newId } from "@/lib/ids";
import { toZat } from "@/lib/zat";
import { WalletSendError, type BatchRecipient } from "@/wallet/adapter";
import { canReceiveMemo, renderMemo } from "@/domain/memo";
import { provisionPool, nextProvisioningPoolId } from "@/domain/pools";
import { fundingEnforced, poolFunding, feeEstimateZat, recordFee } from "@/domain/ledger";
import { scanDeposits, type ScanResult } from "@/domain/deposits";

/**
 * Dispatch — the send path for claims and payouts.
 *
 * Single-flight: a single Zcash wallet can't send concurrently, so every drain
 * runs under the global lease-lock (dispatchTick). Each batch pays many
 * recipients in ONE transaction (one fee, one confirmation).
 *
 * Funding (shared-treasury backends): a batch is only sent if the pool's own
 * ledger covers it (amounts + a fee reserve). An underfunded pool is skipped,
 * not waited on, so it never blocks other pools. If only part of a pool's queue
 * fits, the fitting FIFO prefix is sent.
 *
 * Exactly-once: before the wallet is called, the batch is journaled in
 * send_attempts under an idempotency key the wallet also records. Outcomes:
 *   sent      -> rows 'sent' with the txid, fee debited to the pool
 *   not_sent  -> definitely didn't go out: rows back to 'queued' (or 'failed'
 *                when the error is permanent)
 *   unknown   -> MAY have gone out: rows parked as 'unknown', never re-sent.
 *                Each tick asks the wallet (lookupSend) and settles them once
 *                it knows. Without lookupSend they wait for a human.
 */

type Kind = "claims" | "payouts";
type Row = { id: string; dest_address: string; amount: string };
type DrainResult = { poolId: string; count: number; txid: string; waiting?: "spendable" | "retry" } | null;

/** Pools with queued rows of this kind, oldest-waiting first. */
async function candidatePools(kind: Kind, limit = 50): Promise<string[]> {
  const r = await db().execute({
    sql: `SELECT pool_id, MIN(created_at) AS first FROM ${kind}
          WHERE status = 'queued' GROUP BY pool_id ORDER BY first ASC LIMIT ?`,
    args: [limit],
  });
  return (r.rows as any[]).map((x) => String(x.pool_id));
}

async function queuedRows(kind: Kind, poolId: string, limit: number): Promise<Row[]> {
  const r = await db().execute({
    sql: `SELECT id, dest_address, amount FROM ${kind}
          WHERE pool_id = ? AND status = 'queued' ORDER BY created_at ASC LIMIT ?`,
    args: [poolId, limit],
  });
  return (r.rows as any[]).map((x) => ({ id: String(x.id), dest_address: String(x.dest_address), amount: String(x.amount) }));
}

/** Largest FIFO prefix whose amounts plus a fee reserve fit in `availableZat`. */
export function fitPrefix<T extends { amount: string }>(rows: T[], availableZat: bigint): T[] {
  let sum = 0n;
  let k = 0;
  for (let i = 0; i < rows.length; i++) {
    const next = sum + toZat(rows[i].amount);
    if (next + feeEstimateZat(i + 1) > availableZat) break;
    sum = next;
    k = i + 1;
  }
  return rows.slice(0, k);
}

/** Flip queued rows to 'sending' (row-level guard against double-locking). */
async function lockRows(kind: Kind, rows: Row[]): Promise<Row[]> {
  const locked: Row[] = [];
  for (const row of rows) {
    const r = await db().execute({
      sql: `UPDATE ${kind} SET status = 'sending' WHERE id = ? AND status = 'queued'`,
      args: [row.id],
    });
    if (r.rowsAffected > 0) locked.push(row);
  }
  return locked;
}

async function setRows(kind: Kind, ids: string[], to: string, from: string[], error?: string) {
  if (!ids.length) return;
  const ph = ids.map(() => "?").join(",");
  const fph = from.map(() => "?").join(",");
  await db().execute({
    sql: `UPDATE ${kind} SET status = ?${error !== undefined ? ", error = ?" : ""}
          WHERE id IN (${ph}) AND status IN (${fph})`,
    args: [to, ...(error !== undefined ? [error] : []), ...ids, ...from],
  });
}

async function finalizeSent(kind: Kind, ids: string[], txid: string) {
  const ts = now();
  const ph = ids.map(() => "?").join(",");
  // Claims drop the destination after sending (claimant privacy). Payouts keep
  // it: it's the organizer's record of who they paid.
  const extra = kind === "claims" ? ", dest_address = NULL" : "";
  await db().execute({
    sql: `UPDATE ${kind} SET status = 'sent', txid = ?, sent_at = ?, error = NULL${extra}
          WHERE id IN (${ph}) AND status IN ('sending','unknown')`,
    args: [txid, ts, ...ids],
  });
}

async function journal(key: string, kind: Kind, poolId: string, ids: string[], totalZat: bigint) {
  const ts = now();
  await db().execute({
    sql: `INSERT INTO send_attempts (key, kind, pool_id, row_ids, total_zat, state, created_at, updated_at)
          VALUES (?,?,?,?,?, 'sending', ?, ?)`,
    args: [key, kind, poolId, JSON.stringify(ids), Number(totalZat), ts, ts],
  });
}

async function setAttempt(key: string, state: string, txid?: string, error?: string) {
  await db().execute({
    sql: `UPDATE send_attempts SET state = ?, txid = COALESCE(?, txid), error = ?, updated_at = ? WHERE key = ?`,
    args: [state, txid ?? null, error ?? null, now(), key],
  });
}

async function poolAccount(
  poolId: string
): Promise<{ fromAddress: string; fromRef: string; memoTemplate: string | null; poolName: string } | null> {
  const r = await db().execute({
    sql: `SELECT deposit_address, wallet_ref, name, amount_per_claim, claim_memo FROM pools WHERE id = ?`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  if (!row?.deposit_address) return null;
  // The memo template, rendered per claim so {amount} is what that claim pays (live prizes differ).
  return {
    fromAddress: String(row.deposit_address), fromRef: String(row.wallet_ref ?? ""),
    memoTemplate: row.claim_memo == null ? null : String(row.claim_memo), poolName: String(row.name),
  };
}

/** Claim payouts carry the pool's memo where the address can receive one. */
function toRecipients(kind: Kind, rows: Row[], template: string | null, poolName = ""): BatchRecipient[] {
  return rows.map((r) => {
    const rendered = kind === "claims" ? renderMemo(template, { pool: poolName, amount: r.amount }) : null;
    const memo = rendered && canReceiveMemo(r.dest_address) ? rendered : undefined;
    return memo ? { toAddress: r.dest_address, amount: r.amount, memo } : { toAddress: r.dest_address, amount: r.amount };
  });
}

async function sendLocked(kind: Kind, poolId: string, locked: Row[], enforced: boolean): Promise<DrainResult> {
  const w = wallet();
  const ids = locked.map((r) => r.id);

  const acct = await poolAccount(poolId);
  if (!acct) {
    await setRows(kind, ids, "failed", ["sending"], "pool not provisioned");
    if (kind === "payouts") await reconcileBatches(ids);
    return { poolId, count: 0, txid: "" };
  }

  const totalZat = locked.reduce((a, r) => a + toZat(r.amount), 0n);
  const feeReserve = feeEstimateZat(locked.length);

  // Fresh change is unspendable until it confirms, so a pool's account can be
  // briefly short right after its previous batch even when it holds enough.
  // Wait instead of failing. (Per pool: one pool's change never blocks another.)
  if (w.getWalletSpendable) {
    let spendable: bigint | null = null;
    try { spendable = toZat(await w.getWalletSpendable(acct.fromRef)); } catch { spendable = null; }
    if (spendable === null || spendable < totalZat + feeReserve) {
      await setRows(kind, ids, "queued", ["sending"]);
      return { poolId, count: 0, txid: "", waiting: "spendable" };
    }
  }

  const key = newId("snd");
  await journal(key, kind, poolId, ids, totalZat);
  console.log(`[dispatch] sending ${kind === "claims" ? "claim" : "payout"} batch: ${locked.length} on pool ${poolId} (attempt ${key})`);

  try {
    const res = await w.sendMany({
      poolId, fromRef: acct.fromRef, fromAddress: acct.fromAddress,
      recipients: toRecipients(kind, locked, acct.memoTemplate, acct.poolName),
      idempotencyKey: key,
    });
    await finalizeSent(kind, ids, res.txid);
    if (enforced) {
      const fee = res.feeZat != null ? BigInt(res.feeZat) : feeReserve;
      await recordFee(poolId, res.txid, fee, res.feeZat == null);
    }
    await setAttempt(key, "sent", res.txid);
    if (kind === "payouts") await reconcileBatches(ids);
    return { poolId, count: locked.length, txid: res.txid };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 500);
    if (e instanceof WalletSendError && e.kind === "not_sent") {
      if (e.permanent) await setRows(kind, ids, "failed", ["sending"], msg);
      else await setRows(kind, ids, "queued", ["sending"]);
      await setAttempt(key, "not_sent", undefined, msg);
      if (kind === "payouts") await reconcileBatches(ids);
      if (e.permanent) throw e;
      return { poolId, count: 0, txid: "", waiting: "retry" };
    }
    // Unknown outcome: it may have gone out. Park it, never re-send blindly.
    await setRows(kind, ids, "unknown", ["sending"], msg);
    await setAttempt(key, "unknown", undefined, msg);
    if (kind === "payouts") await reconcileBatches(ids);
    throw e;
  }
}

async function drain(kind: Kind, limit = config.dispatch.batchMax): Promise<DrainResult> {
  const enforced = fundingEnforced();
  const pools = await candidatePools(kind);
  if (!pools.length) return null;
  for (const poolId of pools) {
    let rows = await queuedRows(kind, poolId, limit);
    if (!rows.length) continue;
    if (enforced) {
      const f = await poolFunding(poolId);
      rows = fitPrefix(rows, f.availableZat);
      if (!rows.length) continue; // underfunded: let the next pool go
    }
    const locked = await lockRows(kind, rows);
    if (!locked.length) continue;
    return sendLocked(kind, poolId, locked, enforced);
  }
  return null;
}

/** Drain one batch of queued CLAIMS (oldest fundable pool first). */
export async function drainClaimBatch(limit = config.dispatch.batchMax): Promise<DrainResult> {
  return drain("claims", limit);
}

/** Drain one batch of queued PAYOUTS (oldest fundable pool first). */
export async function drainPayoutBatch(limit = config.dispatch.batchMax): Promise<DrainResult> {
  return drain("payouts", limit);
}

/** Recompute each affected payout batch's status from its items. */
async function reconcileBatches(payoutIds: string[]) {
  if (!payoutIds.length) return;
  const client = db();
  const ph = payoutIds.map(() => "?").join(",");
  const bidsR = await client.execute({ sql: `SELECT DISTINCT batch_id FROM payouts WHERE id IN (${ph})`, args: payoutIds });
  for (const row of bidsR.rows as any[]) {
    const batchId = String(row.batch_id);
    const c = await client.execute({
      sql: `SELECT
              SUM(CASE WHEN status='sent'   THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN status IN ('queued','sending','unknown') THEN 1 ELSE 0 END) AS pending
            FROM payouts WHERE batch_id = ?`,
      args: [batchId],
    });
    const s = c.rows[0] as any;
    const sent = Number(s.sent ?? 0), failed = Number(s.failed ?? 0), pending = Number(s.pending ?? 0);
    let status = "sending";
    if (pending === 0) status = failed === 0 ? "sent" : sent === 0 ? "failed" : "partial";
    await client.execute({ sql: `UPDATE payout_batches SET status=? WHERE id=?`, args: [status, batchId] });
  }
}

/**
 * Recovery — runs at the start of every tick, under the lock (so nothing else
 * is mid-send). Settles journaled sends whose outcome we don't yet know, then
 * returns pre-journal orphans to the queue.
 */
export type RecoveryEvent = {
  key: string;
  kind: Kind;
  count: number;
  outcome: "sent" | "requeued" | "unknown";
  txid?: string;
};

export async function recoverInflight(): Promise<RecoveryEvent[]> {
  const events: RecoveryEvent[] = [];
  const client = db();
  const w = wallet();
  await client.execute(`UPDATE pools SET status='provisioning' WHERE status='provisioning_inflight'`);

  const open = await client.execute(
    `SELECT key, kind, pool_id, row_ids, state FROM send_attempts WHERE state IN ('sending','unknown')`
  );
  for (const a of open.rows as any[]) {
    const kind = String(a.kind) as Kind;
    const ids: string[] = JSON.parse(String(a.row_ids));
    if (w.lookupSend) {
      let r: Awaited<ReturnType<NonNullable<typeof w.lookupSend>>>;
      try { r = await w.lookupSend(String(a.key)); } catch { r = { state: "unknown" }; }
      if (r.state === "sent" && r.txid) {
        await finalizeSent(kind, ids, r.txid);
        if (fundingEnforced()) {
          const fee = r.feeZat != null ? BigInt(r.feeZat) : feeEstimateZat(ids.length);
          await recordFee(String(a.pool_id), r.txid, fee, r.feeZat == null);
        }
        await setAttempt(String(a.key), "sent", r.txid);
        events.push({ key: String(a.key), kind, count: ids.length, outcome: "sent", txid: r.txid });
      } else if (r.state === "not_found") {
        // The wallet never saw this key: nothing went out. Safe to retry.
        await setRows(kind, ids, "queued", ["sending", "unknown"]);
        await setAttempt(String(a.key), "not_sent", undefined, "never reached the wallet");
        events.push({ key: String(a.key), kind, count: ids.length, outcome: "requeued" });
      } else {
        await setRows(kind, ids, "unknown", ["sending"]);
        await setAttempt(String(a.key), "unknown");
        events.push({ key: String(a.key), kind, count: ids.length, outcome: "unknown" });
      }
    } else if (String(a.state) === "sending") {
      // Backend keeps no send journal (mock / legacy): legacy behaviour, requeue.
      await setRows(kind, ids, "queued", ["sending"]);
      await setAttempt(String(a.key), "not_sent", undefined, "recovered without a wallet journal");
      events.push({ key: String(a.key), kind, count: ids.length, outcome: "requeued" });
    }
    if (kind === "payouts") await reconcileBatches(ids);
  }

  // Orphans from before the journal existed.
  await client.execute(`UPDATE claims  SET status='queued' WHERE status='sending'`);
  await client.execute(`UPDATE payouts SET status='queued' WHERE status='sending'`);
  return events;
}

// ---------------------------------------------------------------------------
// Global dispatch lock + unified tick
// ---------------------------------------------------------------------------

/**
 * Lease must exceed a tick's worst-case wall-clock. Real sends include proving,
 * so the zingolib backend gets a lease sized from its send timeout.
 */
export const LEASE_SECONDS =
  config.wallet.backend === "zingolib"
    ? Math.max(90, Math.ceil((2 * config.zingo.sendTimeoutMs + 4 * config.zingo.timeoutMs) / 1000) + 60)
    : 90;

export async function acquireDispatchLock(holder: string, leaseSeconds = LEASE_SECONDS): Promise<boolean> {
  const t = now();
  const r = await db().execute({
    sql: `INSERT INTO dispatch_lock (id, locked_until, holder, updated_at)
          VALUES (1, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            locked_until = excluded.locked_until,
            holder       = excluded.holder,
            updated_at   = excluded.updated_at
          WHERE dispatch_lock.locked_until IS NULL OR dispatch_lock.locked_until < ?`,
    args: [t + leaseSeconds, holder, t, t],
  });
  return r.rowsAffected > 0;
}

export async function releaseDispatchLock(holder: string): Promise<void> {
  await db().execute({ sql: `UPDATE dispatch_lock SET locked_until = NULL WHERE holder = ?`, args: [holder] });
}

/** "fetch failed (ECONNREFUSED 127.0.0.1:8787)" instead of a 20-line stack. */
export function shortError(e: any): string {
  const msg = String(e?.message ?? e);
  const c = e?.cause;
  const detail = c ? [c.code, c.address && c.port ? `${c.address}:${c.port}` : c.message].filter(Boolean).join(" ") : "";
  return detail ? `${msg} (${detail})` : msg;
}

async function provisionNext(): Promise<boolean> {
  const poolId = await nextProvisioningPoolId();
  if (!poolId) return false;
  const res = await provisionPool(poolId);
  if (!res.ok) console.error(`[dispatch] provision FAILED ${poolId}: ${res.error}`);
  return true;
}

export type TickResult = {
  skipped?: "locked" | "disabled";
  /** When skipped: "locked", who holds the lock and until when (unix seconds). */
  lock?: { holder: string; until: number } | null;
  recovered?: RecoveryEvent[];
  provisioned: boolean;
  payout: DrainResult;
  claims: DrainResult;
  deposits?: ScanResult | null;
};

/**
 * One unit of dispatch work — callable from the worker loop or a cron hit.
 * Lock → recover → credit deposits → provision one pool → one payout batch →
 * one claim batch → unlock.
 */
export async function dispatchTick(holder: string): Promise<TickResult> {
  if (!config.dispatch.enabled) return { skipped: "disabled", provisioned: false, payout: null, claims: null };
  const got = await acquireDispatchLock(holder);
  if (!got) {
    const r = await db().execute(`SELECT holder, locked_until FROM dispatch_lock WHERE id = 1`);
    const row = r.rows[0] as any;
    const lock = row ? { holder: String(row.holder ?? ""), until: Number(row.locked_until ?? 0) } : null;
    return { skipped: "locked", lock, provisioned: false, payout: null, claims: null };
  }
  try {
    const recovered = await recoverInflight();
    let deposits: ScanResult | null = null;
    try { deposits = await scanDeposits(); }
    catch (e) { console.error(`[dispatch] deposit scan skipped: ${shortError(e)}`); }
    const provisioned = await provisionNext();
    const payout = await drainPayoutBatch();
    const claims = await drainClaimBatch();
    return { provisioned, payout, claims, deposits, recovered };
  } finally {
    await releaseDispatchLock(holder);
  }
}
