import "dotenv/config";
import { db } from "@/lib/db";
import { provisionPool, nextProvisioningPoolId } from "@/domain/pools";
import { drainClaimBatch, drainPayoutBatch, recoverInflight } from "@/domain/dispatch";

/**
 * Dispenser worker — the single most important piece of the backend.
 *
 * A single Zcash wallet CANNOT send concurrently: parallel sends race on note
 * selection and get stuck. So nothing is sent inside the HTTP request — rows
 * land as 'queued' and THIS worker drains them, one batch at a time.
 *
 * Each batch pays MANY recipients in ONE transaction (wallet.sendMany): one fee,
 * one confirmation for up to BATCH_MAX recipients (ZIP-317-efficient). Both the
 * claim queue and organizer payout batches flow through the same path.
 *
 * Run it as its own process (`npm run worker`), separate from the web tier, so
 * the wallet/keys live outside anything exposed to public traffic.
 */

const POLL_MS = 1500;
let running = true;

async function provisionNext(): Promise<boolean> {
  const poolId = await nextProvisioningPoolId();
  if (!poolId) return false;
  const res = await provisionPool(poolId);
  if (res.ok) console.log(`[dispenser] provisioned pool ${poolId}`);
  else console.error(`[dispenser] provision FAILED ${poolId}: ${res.error}`);
  return true;
}

async function loop() {
  console.log(
    `[dispenser] up. backend=${process.env.WALLET_BACKEND || "mock"} network=${process.env.WALLET_NETWORK || "regtest"} batchMax=${process.env.BATCH_MAX || 25}`
  );
  while (running) {
    let worked = false;
    try {
      // Provision new pools first (quickly claimable), then pay out, then claims.
      const provisioned = await provisionNext();

      const payout = await drainPayoutBatch();
      if (payout && payout.count > 0)
        console.log(`[dispenser] payout batch: ${payout.count} recipient(s) on pool ${payout.poolId} -> ${payout.txid}`);

      const claims = await drainClaimBatch();
      if (claims && claims.count > 0)
        console.log(`[dispenser] claim batch: ${claims.count} claim(s) on pool ${claims.poolId} -> ${claims.txid}`);

      worked = provisioned || !!payout || !!claims;
    } catch (e) {
      console.error("[dispenser] loop error:", e);
    }
    if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

process.on("SIGINT", () => { running = false; console.log("\n[dispenser] shutting down"); });
process.on("SIGTERM", () => { running = false; });

// Recover rows/pools orphaned mid-flight by a crash, then run.
(async () => {
  await recoverInflight();
  await db().execute(`UPDATE pools SET status='provisioning' WHERE status='provisioning_inflight'`);
  await loop();
  process.exit(0);
})();
