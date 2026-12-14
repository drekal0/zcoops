import "dotenv/config";
import { dispatchTick } from "@/domain/dispatch";

/**
 * Dispenser worker — the always-on host option (Railway, Fly, a VM).
 *
 * It now shares ONE code path with the serverless cron endpoint: both call
 * dispatchTick(), which takes the global dispatch lock, recovers orphans, and
 * drains one payout batch and one claim batch. Running this worker and the
 * cron endpoint against the same database at the same time is safe — the lock
 * serializes them — which makes a Railway-to-Vercel cutover a non-event.
 *
 * A single Zcash wallet still cannot send concurrently, and the lock is what
 * guarantees that regardless of how many tickers point at the database.
 */

const POLL_MS = 1500;
let running = true;
const holder = `worker-${process.pid}`;

async function loop() {
  console.log(
    `[dispenser] up. backend=${process.env.WALLET_BACKEND || "mock"} network=${process.env.WALLET_NETWORK || "regtest"} batchMax=${process.env.BATCH_MAX || 25}`
  );
  while (running) {
    let worked = false;
    try {
      const r = await dispatchTick(holder);
      if (r.skipped === "disabled") {
        console.log("[dispenser] DISPATCH_ENABLED=false — idling");
        await new Promise((res) => setTimeout(res, 30_000));
      } else if (r.skipped === "locked") {
        // Another ticker (cron or a second worker) holds the lock right now.
      } else {
        if (r.deposits && r.deposits.credited > 0)
          console.log(`[dispenser] credited ${r.deposits.credited} deposit(s) (tip ${r.deposits.tipHeight})`);
        if (r.payout && r.payout.count > 0)
          console.log(`[dispenser] payout batch: ${r.payout.count} recipient(s) on pool ${r.payout.poolId} -> ${r.payout.txid}`);
        if (r.claims && r.claims.count > 0)
          console.log(`[dispenser] claim batch: ${r.claims.count} claim(s) on pool ${r.claims.poolId} -> ${r.claims.txid}`);
        worked = r.provisioned || !!r.payout || !!r.claims;
      }
    } catch (e) {
      console.error("[dispenser] loop error:", e);
    }
    if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

process.on("SIGINT", () => { running = false; console.log("\n[dispenser] shutting down"); });
process.on("SIGTERM", () => { running = false; });

(async () => {
  await loop();
  process.exit(0);
})();
