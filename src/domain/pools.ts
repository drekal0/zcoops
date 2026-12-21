import { db, now } from "@/lib/db";
import { timingSafeEqual } from "crypto";
import { newId, newManageKey } from "@/lib/ids";
import { wallet } from "@/wallet";
import { config } from "@/lib/config";

export type PoolStatus =
  | "provisioning"
  | "provisioning_inflight"
  | "active"
  | "paused"
  | "closed"
  | "provision_failed";

export interface Pool {
  id: string;
  name: string;
  owner: string;
  kind: "distribution" | "collection";
  network: string;
  deposit_address: string | null;
  wallet_ref: string | null;
  provision_error: string | null;
  amount_per_claim: string;
  max_claims: number;
  cooldown_seconds: number;
  claim_mode: "public" | "code" | "quiz";
  status: PoolStatus;
  manage_key: string;
  expires_at: number | null;
  claim_memo?: string | null;
  tag?: string | null;
  pin_hash?: string | null;
  created_at: number;
}

export interface CreatePoolInput {
  name: string;
  owner: string;
  amountPerClaim: string;
  maxClaims: number;
  cooldownSeconds?: number;
  claimMode?: "public" | "code";
  expiresAt?: number | null;
  /** Already validated with checkMemo. */
  claimMemo?: string | null;
}

/**
 * Create a pool WITHOUT touching the wallet. The web tier (Vercel) never reaches
 * the node: the pool starts as `provisioning` with no deposit address, and the
 * worker — which is the only process with wallet access — provisions the account
 * and flips it to `active` (see provisionPool + the dispenser).
 */
export async function createPool(input: CreatePoolInput): Promise<Pool> {
  const id = newId("pool");
  const pool: Pool = {
    id,
    name: input.name.trim(),
    owner: input.owner.trim(),
    kind: "distribution",
    network: config.wallet.network, // from env, no wallet() call
    deposit_address: null,
    wallet_ref: null,
    provision_error: null,
    amount_per_claim: input.amountPerClaim,
    max_claims: input.maxClaims,
    cooldown_seconds: input.cooldownSeconds ?? 0,
    claim_mode: input.claimMode ?? "public",
    status: "provisioning",
    manage_key: newManageKey(),
    expires_at: input.expiresAt ?? null,
    claim_memo: input.claimMemo ?? null,
    created_at: now(),
  };
  await db().execute({
    sql: `INSERT INTO pools
      (id,name,owner,kind,network,deposit_address,wallet_ref,amount_per_claim,max_claims,cooldown_seconds,claim_mode,status,manage_key,expires_at,claim_memo,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      pool.id, pool.name, pool.owner, pool.kind, pool.network, pool.deposit_address, pool.wallet_ref,
      pool.amount_per_claim, pool.max_claims, pool.cooldown_seconds,
      pool.claim_mode, pool.status, pool.manage_key, pool.expires_at, pool.claim_memo ?? null, pool.created_at,
    ],
  });
  return pool;
}

export async function getPool(id: string): Promise<Pool | null> {
  const r = await db().execute({ sql: `SELECT * FROM pools WHERE id = ?`, args: [id] });
  return (r.rows[0] as unknown as Pool) ?? null;
}

export async function listPools(): Promise<Pool[]> {
  const r = await db().execute(`SELECT * FROM pools ORDER BY created_at DESC`);
  return r.rows as unknown as Pool[];
}

/** Oldest pool awaiting provisioning, or null. Used by the worker. */
export async function nextProvisioningPoolId(): Promise<string | null> {
  const r = await db().execute(
    `SELECT id FROM pools WHERE status = 'provisioning' ORDER BY created_at ASC LIMIT 1`
  );
  return (r.rows[0] as any)?.id ?? null;
}

/**
 * Provision one pool: derive its deposit account/address from the wallet and
 * activate it. Runs ONLY on the worker (it's the wallet-holder). Locks the row
 * first so a second worker can't double-provision; a crash mid-provision is
 * recovered at worker startup (provisioning_inflight -> provisioning).
 */
export async function provisionPool(poolId: string): Promise<{ ok: boolean; error?: string }> {
  const client = db();
  const lock = await client.execute({
    sql: `UPDATE pools SET status = 'provisioning_inflight' WHERE id = ? AND status = 'provisioning'`,
    args: [poolId],
  });
  if (lock.rowsAffected === 0) return { ok: false, error: "not in provisioning state" };

  try {
    const deposit = await wallet().deriveDepositAddress(poolId);
    await client.execute({
      sql: `UPDATE pools SET deposit_address = ?, wallet_ref = ?, provision_error = NULL, status = 'active' WHERE id = ?`,
      args: [deposit.address, deposit.ref, poolId],
    });
    return { ok: true };
  } catch (e: any) {
    await client.execute({
      sql: `UPDATE pools SET status = 'provision_failed', provision_error = ? WHERE id = ?`,
      args: [String(e?.message ?? e).slice(0, 500), poolId],
    });
    return { ok: false, error: String(e?.message ?? e) };
  }
}


/** Constant-time check that `key` manages `poolId`. */
export async function verifyManageKey(poolId: string, key: string): Promise<boolean> {
  if (!key) return false;
  const r = await db().execute({ sql: `SELECT manage_key FROM pools WHERE id = ?`, args: [poolId] });
  const mk = (r.rows[0] as any)?.manage_key as string | undefined;
  if (!mk) return false;
  const a = Buffer.from(mk);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whitelist of fields safe to expose publicly (drops manage_key, deposit_address, owner, etc.). */
/** Set or clear a pool's claim memo. `memo` must already pass checkMemo. */
export async function setClaimMemo(poolId: string, memo: string | null): Promise<void> {
  await db().execute({ sql: `UPDATE pools SET claim_memo = ? WHERE id = ?`, args: [memo, poolId] });
}

export function toPublicPool(p: Pool) {
  return {
    id: p.id,
    name: p.name,
    network: p.network,
    kind: p.kind,
    amount_per_claim: p.amount_per_claim,
    max_claims: p.max_claims,
    claim_mode: p.claim_mode,
    status: p.status,
    expires_at: p.expires_at,
    created_at: p.created_at,
  };
}
