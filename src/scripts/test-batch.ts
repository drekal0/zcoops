import "dotenv/config";
import { readFileSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import { createPool, provisionPool } from "@/domain/pools";
import { enqueueClaim } from "@/domain/claims";
import { createPayoutBatch, listPayoutBatches, payoutStats } from "@/domain/payouts";
import { drainClaimBatch, drainPayoutBatch } from "@/domain/dispatch";
import { generateCodes } from "@/domain/codes";
import { mintClaim } from "./mint-address";

async function initDb() {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
}

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => cond ? pass++ : (fail++, console.log("  ✗", name));

(async () => {
  await initDb();

  // --- Batched CLAIMS: many claims, one tx ---
  const pool = await createPool({ name: "Batch Pool", owner: "dre", amountPerClaim: "0.01", maxClaims: 10, claimMode: "code" });
  await provisionPool(pool.id);
  const codes = await generateCodes(pool.id, 5);
  for (let i = 0; i < 5; i++) {
    const r = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(100 + i), ip: `10.0.0.${i}`, code: codes[i] });
    t(`claim ${i} queued`, r.ok);
  }
  const claimDrain = await drainClaimBatch();
  t("claim batch drained", !!claimDrain && claimDrain.count === 5);
  t("claim batch shares ONE txid", !!claimDrain?.txid);
  const sentClaims = await db().execute(`SELECT txid, status, dest_address FROM claims WHERE pool_id='${pool.id}'`);
  const txids = new Set(sentClaims.rows.map((r: any) => r.txid));
  t("all 5 claims share the same txid", txids.size === 1);
  t("all claims marked sent", (sentClaims.rows as any[]).every((r) => r.status === "sent"));
  t("claim dest_address nulled after send (privacy)", (sentClaims.rows as any[]).every((r) => r.dest_address === null));

  // --- PAYOUTS: validation ---
  const good = [
    { address: mintClaim(1), amount: "0.5" },
    { address: mintClaim(2), amount: "0.25" },
    { address: mintClaim(3), amount: "1" },
  ];
  const badAddr = await createPayoutBatch(pool.id, "bad addr", [{ address: "not-an-address", amount: "1" }]);
  t("payout rejects invalid address", !badAddr.ok);
  const badAmt = await createPayoutBatch(pool.id, "bad amt", [{ address: mintClaim(9), amount: "0" }]);
  t("payout rejects zero amount", !badAmt.ok);
  const dust = await createPayoutBatch(pool.id, "dust", [{ address: mintClaim(9), amount: "0.00001" }]);
  t("payout rejects dust (below min)", !dust.ok);

  // --- PAYOUTS: happy path, batched send ---
  const created = await createPayoutBatch(pool.id, "Winners", good);
  t("valid payout batch created", created.ok);
  t("batch item count = 3", created.ok && created.itemCount === 3);
  t("batch total = 1.75", created.ok && created.totalAmount === "1.75000000");

  const payoutDrain = await drainPayoutBatch();
  t("payout batch drained", !!payoutDrain && payoutDrain.count === 3);
  const poStats = await payoutStats(pool.id);
  t("3 payouts sent", poStats.sent === 3);
  t("0 payouts pending", poStats.pending === 0);

  const batches = await listPayoutBatches(pool.id);
  t("batch status reconciled to 'sent'", batches[0]?.status === "sent");
  t("payout keeps dest_address (organizer ledger)", await (async () => {
    const r = await db().execute(`SELECT dest_address FROM payouts WHERE pool_id='${pool.id}' LIMIT 1`);
    return (r.rows[0] as any)?.dest_address != null;
  })());

  // --- network mismatch rejected ---
  const mainnetAddr = await createPayoutBatch(pool.id, "wrong net", [{ address: "u1mainnetlike", amount: "1" }]);
  t("payout rejects malformed/wrong-network address", !mainnetAddr.ok);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
