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
let lastLockNote = 0;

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
        // Another ticker (cron, a second worker, or a crashed earlier run of
        // this one) holds the lock. Leases expire on their own; say so, once
        // a minute, so a quiet worker after a crash isn't a mystery.
        const t = Math.floor(Date.now() / 1000);
        if (t - lastLockNote >= 60 && r.lock) {
          lastLockNote = t;
          const until = new Date(r.lock.until * 1000).toISOString().slice(11, 19);
          console.log(
            `[dispenser] waiting: dispatch lock held by ${r.lock.holder || "?"} until ${until} UTC ` +
              `(about ${Math.max(0, r.lock.until - t)}s). If that process crashed, recovery runs once the lease expires.`
          );
        }
      } else {
        lastLockNote = 0;
        for (const ev of r.recovered ?? []) {
          const what = ev.kind === "claims" ? "claim" : "payout";
          if (ev.outcome === "sent")
            console.log(`[recover] attempt ${ev.key}: the wallet already sent it -> ${ev.txid}. Marked ${ev.count} ${what}(s) sent; nothing re-sent.`);
          else if (ev.outcome === "requeued")
            console.log(`[recover] attempt ${ev.key}: never reached the wallet. Requeued ${ev.count} ${what}(s); they'll be sent once.`);
          else
            console.log(`[recover] attempt ${ev.key}: outcome not known yet. Holding ${ev.count} ${what}(s) as "unknown" until the wallet confirms.`);
        }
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
