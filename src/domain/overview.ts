// Platform-wide, aggregate-only numbers for the public Overview page.
// Nothing here identifies a claimant: no addresses, hashes, IPs or txids,
// only counts, sums and per-pool progress.
import { db } from "@/lib/db";
import { config } from "@/lib/config";

export type OverviewPool = {
  id: string; name: string; claim_mode: string; status: string;
  amount_per_claim: string; max_claims: number; created_at: number;
  claimed: number; sent: number; pending: number;
};

export async function overview(limit = 12) {
  const c = db();
  const [pools, claims, payouts, quizzes, recent, last] = await Promise.all([
    c.execute(`SELECT COUNT(*) AS n, SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active FROM pools`),
    c.execute(`SELECT
        SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN status IN ('queued','sending','unknown') THEN 1 ELSE 0 END) AS pending,
        COUNT(DISTINCT CASE WHEN status IN ('queued','sending','sent','unknown') THEN dest_hash END) AS wallets,
        SUM(CASE WHEN status='sent' THEN CAST(amount AS REAL) ELSE 0 END) AS zec
      FROM claims`),
    c.execute(`SELECT
        SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN status='sent' THEN CAST(amount AS REAL) ELSE 0 END) AS zec
      FROM payouts`),
    c.execute(`SELECT COUNT(*) AS n FROM quizzes`),
    c.execute({
      sql: `SELECT p.id, p.name, p.claim_mode, p.status, p.amount_per_claim, p.max_claims, p.created_at,
              (SELECT COUNT(*) FROM claims k WHERE k.pool_id = p.id AND k.status IN ('queued','sending','sent','unknown')) AS claimed,
              (SELECT COUNT(*) FROM claims k WHERE k.pool_id = p.id AND k.status = 'sent') AS sent,
              (SELECT COUNT(*) FROM claims k WHERE k.pool_id = p.id AND k.status IN ('queued','sending','unknown')) AS pending
            FROM pools p ORDER BY p.created_at DESC LIMIT ?`,
      args: [limit],
    }),
    c.execute(`SELECT MAX(sent_at) AS t FROM claims WHERE status='sent'`),
  ]);

  const p = pools.rows[0] as any, k = claims.rows[0] as any, b = payouts.rows[0] as any;
  const zecClaims = Number(k?.zec ?? 0), zecPayouts = Number(b?.zec ?? 0);
  const recentPools: OverviewPool[] = (recent.rows as any[]).map((r) => ({
    id: String(r.id), name: String(r.name), claim_mode: String(r.claim_mode), status: String(r.status),
    amount_per_claim: String(r.amount_per_claim), max_claims: Number(r.max_claims), created_at: Number(r.created_at),
    claimed: Number(r.claimed ?? 0), sent: Number(r.sent ?? 0), pending: Number(r.pending ?? 0),
  }));

  return {
    network: config.wallet.network,
    totals: {
      pools: Number(p?.n ?? 0),
      activePools: Number(p?.active ?? 0),
      claimsSent: Number(k?.sent ?? 0),
      claimsPending: Number(k?.pending ?? 0),
      wallets: Number(k?.wallets ?? 0),
      payoutsSent: Number(b?.sent ?? 0),
      zecDistributed: Math.round((zecClaims + zecPayouts) * 1e8) / 1e8,
      quizzes: Number((quizzes.rows[0] as any)?.n ?? 0),
      lastSentAt: (last.rows[0] as any)?.t ? Number((last.rows[0] as any).t) : null,
    },
    recentPools: recentPools.reverse(), // oldest → newest, so the chain reads left to right
  };
}
