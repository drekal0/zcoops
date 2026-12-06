import "dotenv/config";
import { readFileSync } from "fs";
import { join } from "path";
import { db, now } from "@/lib/db";
import { createPool, provisionPool } from "@/domain/pools";
import { enqueueClaim } from "@/domain/claims";
import { createPayoutBatch } from "@/domain/payouts";
import { generateCodes } from "@/domain/codes";
import {
  dispatchTick,
  acquireDispatchLock,
  releaseDispatchLock,
} from "@/domain/dispatch";
import { mintClaim } from "./mint-address";

async function initDb() {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
}

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => cond ? pass++ : (fail++, console.log("  ✗", name));

(async () => {
  await initDb();
  // Clean lock state for a deterministic run.
  await db().execute(`DELETE FROM dispatch_lock`);

  // --- Lease-lock CAS semantics ---
  t("first acquire succeeds", await acquireDispatchLock("A", 90) === true);
  t("second holder is blocked while held", await acquireDispatchLock("B", 90) === false);
  t("same holder re-acquire is blocked while held", await acquireDispatchLock("A", 90) === false);

  await releaseDispatchLock("A");
  t("acquire succeeds after release", await acquireDispatchLock("B", 90) === true);

  // Expired lease is reclaimable by anyone.
  await db().execute({ sql: `UPDATE dispatch_lock SET locked_until = ? WHERE id = 1`, args: [now() - 5] });
  t("expired lease is reclaimable", await acquireDispatchLock("C", 90) === true);
  t("fresh holder blocks others again", await acquireDispatchLock("A", 90) === false);
  await releaseDispatchLock("C");

  // --- dispatchTick drains under its own lock (mock backend) ---
  const pool = await createPool({ name: "Cron Pool", owner: "dre", amountPerClaim: "0.01", maxClaims: 10, claimMode: "code" });
  await provisionPool(pool.id);
  const codes = await generateCodes(pool.id, 3);
  for (let i = 0; i < 3; i++) {
    await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(300 + i), ip: `10.9.0.${i}`, code: codes[i] });
  }
  await createPayoutBatch(pool.id, "airdrop", [
    { address: mintClaim(400), amount: "0.5" },
    { address: mintClaim(401), amount: "0.25" },
  ]);

  const r1 = await dispatchTick("tick-1");
  t("tick not skipped when lock is free", r1.skipped === undefined);
  t("tick drained the claim batch", !!r1.claims && r1.claims.count === 3);
  t("tick drained the payout batch", !!r1.payout && r1.payout.count === 2);

  const claimsAfter = await db().execute(`SELECT status, txid FROM claims WHERE pool_id = '${pool.id}'`);
  t("all claims sent", (claimsAfter.rows as any[]).every((x) => x.status === "sent"));
  t("claims share one txid", new Set((claimsAfter.rows as any[]).map((x) => x.txid)).size === 1);

  const payoutsAfter = await db().execute(`SELECT status, dest_address FROM payouts WHERE pool_id = '${pool.id}'`);
  t("all payouts sent", (payoutsAfter.rows as any[]).every((x) => x.status === "sent"));
  t("payout dest_address kept (organizer ledger)", (payoutsAfter.rows as any[]).every((x) => x.dest_address !== null));

  // Lock is released after a tick completes.
  t("lock released after tick", await acquireDispatchLock("after", 90) === true);
  await releaseDispatchLock("after");

  // --- tick bails out cleanly when another holder owns the lock ---
  await createPayoutBatch(pool.id, "second", [{ address: mintClaim(500), amount: "0.1" }]);
  await acquireDispatchLock("intruder", 90);
  const r2 = await dispatchTick("tick-2");
  t("tick skips when lock held elsewhere", r2.skipped === "locked");
  const stillQueued = await db().execute(`SELECT COUNT(*) c FROM payouts WHERE pool_id='${pool.id}' AND status='queued'`);
  t("blocked tick drained nothing", Number((stillQueued.rows[0] as any).c) === 1);
  await releaseDispatchLock("intruder");

  const r3 = await dispatchTick("tick-3");
  t("tick drains once lock is free again", !!r3.payout && r3.payout.count === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
