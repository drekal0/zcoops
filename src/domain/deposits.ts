import { db, now } from "@/lib/db";
import { wallet } from "@/wallet";
import { config } from "@/lib/config";

/**
 * Deposit scanner — credits on-chain deposits to pools.
 *
 * Runs inside the dispatch tick (under the global lock). Asks the wallet for
 * notes received since the cursor (minus a reorg window), and credits a note to
 * a pool only when ALL of these hold:
 *   - scope is "external"  (change and self-sends are never deposits)
 *   - it has >= DEPOSIT_MIN_CONF confirmations
 *   - its receiving address (ref = diversifier index) is a pool's deposit address
 * Notes to addresses that belong to no pool (e.g. the treasury's own top-up
 * address) are ignored. Credits are keyed per note, so rescans are idempotent.
 */

export interface ScanResult {
  tipHeight: number;
  scannedFrom: number;
  credited: number;
}

async function cursor(): Promise<number> {
  const r = await db().execute(`SELECT next_height FROM deposit_scan WHERE id = 1`);
  const row = r.rows[0] as any;
  return row ? Number(row.next_height) : config.deposits.startHeight;
}

export async function scanDeposits(): Promise<ScanResult | null> {
  const w = wallet();
  if (!w.listReceived) return null;

  const cur = await cursor();
  const from = Math.max(0, cur - config.deposits.reorgWindow);
  const { tipHeight, notes } = await w.listReceived(from);

  // Heights <= confirmedTop have at least minConfirmations confirmations.
  const confirmedTop = tipHeight - config.deposits.minConfirmations + 1;
  const eligible = notes.filter(
    (n) => n.scope === "external" && n.height > 0 && n.height <= confirmedTop && Number(n.amount) > 0
  );

  let credited = 0;
  if (eligible.length) {
    const refs = Array.from(new Set(eligible.map((n) => n.ref)));
    const ph = refs.map(() => "?").join(",");
    const pr = await db().execute({ sql: `SELECT id, wallet_ref FROM pools WHERE wallet_ref IN (${ph})`, args: refs });
    const poolByRef = new Map<string, string>((pr.rows as any[]).map((r) => [String(r.wallet_ref), String(r.id)]));

    for (const n of eligible) {
      const poolId = poolByRef.get(n.ref);
      if (!poolId) continue; // not a pool's deposit address
      const ins = await db().execute({
        sql: `INSERT OR IGNORE INTO pool_deposits
                (id, pool_id, txid, output_index, value_pool, amount, height, credited_at)
              VALUES (?,?,?,?,?,?,?,?)`,
        args: [`${n.txid}:${n.valuePool}:${n.outputIndex}`, poolId, n.txid, n.outputIndex, n.valuePool, n.amount, n.height, now()],
      });
      credited += ins.rowsAffected;
    }
  }

  // Advance past everything that is now fully confirmed. Anything newer (still
  // confirming) sits above the cursor and is picked up on a later scan.
  const next = Math.max(cur, confirmedTop + 1);
  await db().execute({
    sql: `INSERT INTO deposit_scan (id, next_height, tip_height, updated_at) VALUES (1, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET next_height = excluded.next_height,
            tip_height = excluded.tip_height, updated_at = excluded.updated_at`,
    args: [next, tipHeight, now()],
  });

  return { tipHeight, scannedFrom: from, credited };
}
