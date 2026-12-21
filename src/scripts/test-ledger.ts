import "./ledger-test-env";
import "dotenv/config";
import { readFileSync, rmSync } from "fs";
import { join } from "path";
import { db, now } from "@/lib/db";
import { toZat, fromZat } from "@/lib/zat";
import { setWalletForTests } from "@/wallet";
import {
  WalletSendError,
  type WalletAdapter, type Network, type ReceivedNote, type BatchDispenseRequest, type DispenseRequest,
} from "@/wallet/adapter";
import { createPool, provisionPool } from "@/domain/pools";
import { enqueueClaim } from "@/domain/claims";
import { generateCodes } from "@/domain/codes";
import { createPayoutBatch } from "@/domain/payouts";
import { scanDeposits } from "@/domain/deposits";
import { fundingEnforced, poolFunding, feeEstimateZat } from "@/domain/ledger";
import { drainClaimBatch, recoverInflight, dispatchTick, fitPrefix } from "@/domain/dispatch";
import { mintClaim } from "./mint-address";

/** A fake chain-backed treasury wallet: deposits, confirmations, send outcomes. */
class FakeChain implements WalletAdapter {
  network: Network = "regtest";
  tip = 1000;
  notes: ReceivedNote[] = [];
  spendableZat = 10n ** 12n;
  behavior: "ok" | "not_sent" | "not_sent_permanent" | "unknown_but_sent" | "unknown_not_sent" = "ok";
  journal = new Map<string, { txid: string; fee: number }>();
  sendCalls = 0;
  private idx = 0;
  private dep = 0;

  async deriveDepositAddress(_poolId: string) {
    const i = this.idx++;
    return { address: `uregtest1fakepool${i}`, ref: `a:${i + 1}` }; // account 0 = treasury
  }
  async getPoolBalance(): Promise<string> { throw new Error("ledger"); }
  async send(r: DispenseRequest) {
    return this.sendMany({ ...r, recipients: [{ toAddress: r.toAddress, amount: r.amount }] });
  }
  async sendMany(req: BatchDispenseRequest) {
    this.sendCalls++;
    const key = req.idempotencyKey!;
    const txid = `tx${this.sendCalls}`;
    switch (this.behavior) {
      case "ok": this.journal.set(key, { txid, fee: 15000 }); return { txid, feeZat: 15000 };
      case "not_sent": throw new WalletSendError("insufficient spendable", "not_sent");
      case "not_sent_permanent": throw new WalletSendError("rejected recipient", "not_sent", true);
      case "unknown_but_sent": this.journal.set(key, { txid, fee: 15000 }); throw new WalletSendError("timed out", "unknown");
      case "unknown_not_sent": throw new WalletSendError("timed out", "unknown");
    }
  }
  spendableCalls: (string | undefined)[] = [];
  async getWalletSpendable(ref?: string) { this.spendableCalls.push(ref); return fromZat(this.spendableZat); }
  async listReceived(from: number) {
    return { tipHeight: this.tip, notes: this.notes.filter((n) => n.height >= from) };
  }
  async lookupSend(key: string) {
    const j = this.journal.get(key);
    return j ? { state: "sent" as const, txid: j.txid, feeZat: j.fee } : { state: "not_found" as const };
  }
  deposit(ref: string, amount: string, height: number, scope: "external" | "internal" = "external") {
    this.notes.push({ txid: `dep${this.dep++}`, outputIndex: 0, valuePool: "orchard", amount, height, ref, scope });
  }
}

async function initDb() {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
}

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => cond ? pass++ : (fail++, console.log("  ✗", name));
const status = async (id: string) => String(((await db().execute({ sql: `SELECT status FROM claims WHERE id=?`, args: [id] })).rows[0] as any)?.status);
const avail = async (poolId: string) => fromZat((await poolFunding(poolId)).availableZat);
let ip = 0;
async function claim(poolId: string, code: string, n: number) {
  return enqueueClaim({ poolId, destAddress: mintClaim(5000 + n), ip: `10.7.${ip++}.1`, code });
}
async function insertQueued(poolId: string, n: number, ageSec: number) {
  for (let i = 0; i < n; i++) {
    await db().execute({
      sql: `INSERT INTO claims (id, pool_id, dest_hash, dest_address, ip_hash, amount, status, created_at)
            VALUES (?,?,?,?,?, '0.01', 'queued', ?)`,
      args: [`raw_${poolId}_${i}`, poolId, `h_${poolId}_${i}`, mintClaim(9000 + i + ip++), `iph${i}`, now() - ageSec + i],
    });
  }
}

(async () => {
  rmSync("ledger-test.db", { force: true });
  await initDb();

  // --- Exact money math ------------------------------------------------------
  t("toZat 0.01", toZat("0.01") === 1_000_000n);
  t("toZat 1", toZat("1") === 100_000_000n);
  t("toZat truncates past 8 places", toZat("0.123456789") === 12_345_678n);
  t("toZat from float-unsafe number", toZat(0.1) === 10_000_000n);
  t("fromZat pads", fromZat(1500n) === "0.00001500");
  t("ZIP-317 fee reserve, 1 output", feeEstimateZat(1) === 20_000n);
  const fp = fitPrefix([{ amount: "0.5" }, { amount: "0.3" }, { amount: "0.1" }], toZat("0.85"));
  t("fitPrefix stops at first unfundable row (FIFO)", fp.length === 2);

  // --- Ledger switches on with a scanning backend ----------------------------
  const chain = new FakeChain();
  setWalletForTests(chain);
  t("ledger enforced with a scanning backend", fundingEnforced());

  const mk = async (name: string) => {
    const p = await createPool({ name, owner: "dre", amountPerClaim: "0.01", maxClaims: 20, claimMode: "code" });
    await provisionPool(p.id);
    return { pool: p, codes: await generateCodes(p.id, 10) };
  };
  const A = await mk("Pool A"); // a:1
  const B = await mk("Pool B"); // a:2
  const C = await mk("Pool C"); // a:3

  // --- Unfunded pool refuses claims up front ---------------------------------
  const r0 = await claim(A.pool.id, A.codes[0], 0);
  t("unfunded pool rejects claim", !r0.ok && /waiting for funding/.test((r0 as any).reason));

  // --- Deposit crediting rules -----------------------------------------------
  chain.deposit("a:1", "0.05", 999);            // 2 confs: too fresh
  chain.deposit("a:1", "1.0", 900, "internal"); // change: never a deposit
  chain.deposit("a:99", "5.0", 900);            // not a pool's address (treasury top-up)
  await scanDeposits();
  t("unconfirmed deposit not credited", (await avail(A.pool.id)) === "0.00000000");
  const unmatched = await db().execute(`SELECT COUNT(*) n FROM pool_deposits WHERE amount = '5.00000000'`);
  t("unmatched address ignored", Number((unmatched.rows[0] as any).n) === 0);

  chain.tip = 1010; // now 12 confirmations
  await scanDeposits();
  t("confirmed deposit credited", (await avail(A.pool.id)) === "0.05000000");
  await scanDeposits();
  await scanDeposits();
  const depRows = await db().execute({ sql: `SELECT COUNT(*) n FROM pool_deposits WHERE pool_id=?`, args: [A.pool.id] });
  t("rescans never double-credit", Number((depRows.rows[0] as any).n) === 1 && (await avail(A.pool.id)) === "0.05000000");
  t("change note still not credited after confirming", (await poolFunding(A.pool.id)).depositedZat === toZat("0.05"));

  // --- Claims accepted once funded -------------------------------------------
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await claim(A.pool.id, A.codes[i + 1], 10 + i);
    t(`funded claim ${i} accepted`, r.ok);
    if (r.ok) ids.push(r.claimId);
  }

  // --- No head-of-line blocking: older but unfunded pool B is skipped --------
  await insertQueued(B.pool.id, 2, 5000); // oldest in the queue, zero funding
  const d1 = await drainClaimBatch();
  t("underfunded older pool skipped, funded pool paid", d1?.poolId === A.pool.id && d1?.count === 3);
  t("B claims still queued", (await status(`raw_${B.pool.id}_0`)) === "queued");
  t("paid claims sent", (await status(ids[0])) === "sent");

  // --- Fees are debited to the pool that sent -------------------------------
  const fees = await db().execute({ sql: `SELECT fee_zat FROM pool_fee_debits WHERE pool_id=?`, args: [A.pool.id] });
  t("real fee debited once", fees.rows.length === 1 && Number((fees.rows[0] as any).fee_zat) === 15000);
  t("available is exact after send + fee", (await avail(A.pool.id)) === "0.01985000");

  // --- Partial batch when only part of the queue fits ------------------------
  chain.deposit("a:3", "0.025", 1000);
  await scanDeposits();
  await insertQueued(C.pool.id, 4, 4000);
  const d2 = await drainClaimBatch();
  t("partial batch: only the fitting 2 of 4 sent", d2?.poolId === C.pool.id && d2?.count === 2);
  const cq = await db().execute({ sql: `SELECT COUNT(*) n FROM claims WHERE pool_id=? AND status='queued'`, args: [C.pool.id] });
  t("rest of C stays queued", Number((cq.rows[0] as any).n) === 2);

  // --- Low spendable (unconfirmed change): wait, don't fail ------------------
  const ra = await claim(A.pool.id, A.codes[4], 20);
  t("A claim accepted within headroom", ra.ok);
  const aId = (ra as any).claimId as string;
  chain.spendableZat = 1000n;
  const callsBefore = chain.sendCalls;
  const d3 = await drainClaimBatch();
  t("low spendable -> waiting, no send", d3?.waiting === "spendable" && chain.sendCalls === callsBefore);
  t("rows returned to queued", (await status(aId)) === "queued");
  t("spendable checked for THIS pool's account, not the whole wallet", chain.spendableCalls.at(-1) === "a:1");
  chain.spendableZat = 10n ** 12n;

  // --- Definitely-not-sent: retried later ------------------------------------
  chain.behavior = "not_sent";
  const d4 = await drainClaimBatch();
  t("not_sent -> retry, rows queued", d4?.waiting === "retry" && (await status(aId)) === "queued");

  // --- Unknown outcome that DID go out: parked, never re-sent, recovered ------
  chain.behavior = "unknown_but_sent";
  let threw = false;
  try { await drainClaimBatch(); } catch { threw = true; }
  t("unknown outcome surfaces as an error", threw);
  t("unknown rows parked", (await status(aId)) === "unknown");
  chain.behavior = "ok";
  const callsParked = chain.sendCalls;
  await drainClaimBatch();
  t("parked rows are NOT re-sent", chain.sendCalls === callsParked);
  const statsU = await poolFunding(A.pool.id);
  t("unknown counts as spent (no double-spend of budget)", statsU.spentZat === toZat("0.04"));
  const evSent = await recoverInflight();
  t("recovery settles to sent via the wallet journal", (await status(aId)) === "sent");
  t("recovery reports it as already sent, with the txid",
    evSent.length === 1 && evSent[0].outcome === "sent" && !!evSent[0].txid && evSent[0].kind === "claims" && evSent[0].count === 1);
  const feeRows = await db().execute({ sql: `SELECT COUNT(*) n FROM pool_fee_debits WHERE pool_id=?`, args: [A.pool.id] });
  t("recovered send's fee recorded exactly once", Number((feeRows.rows[0] as any).n) === 2);
  const destNulled = await db().execute({ sql: `SELECT dest_address FROM claims WHERE id=?`, args: [aId] });
  t("recovered claim drops dest address", (destNulled.rows[0] as any).dest_address === null);

  // --- Unknown outcome that did NOT go out: recovered back to queue ----------
  chain.deposit("a:1", "0.1", 1005);
  chain.tip = 1015;
  await scanDeposits();
  const rb = await claim(A.pool.id, A.codes[5], 30);
  const bId = (rb as any).claimId as string;
  chain.behavior = "unknown_not_sent";
  try { await drainClaimBatch(); } catch { /* expected */ }
  t("parked as unknown", (await status(bId)) === "unknown");
  chain.behavior = "ok";
  const evReq = await recoverInflight();
  t("never reached the wallet -> requeued", (await status(bId)) === "queued");
  t("recovery reports it as requeued", evReq.length === 1 && evReq[0].outcome === "requeued");
  t("a second recovery pass finds nothing open", (await recoverInflight()).length === 0);
  const d5 = await drainClaimBatch();
  t("requeued claim then sends once", d5?.count === 1 && (await status(bId)) === "sent");

  // --- Permanent rejection fails the rows ------------------------------------
  const rc = await claim(A.pool.id, A.codes[6], 40);
  chain.behavior = "not_sent_permanent";
  try { await drainClaimBatch(); } catch { /* expected */ }
  t("permanent rejection -> failed", (await status((rc as any).claimId)) === "failed");
  chain.behavior = "ok";

  // --- Full tick: credits deposits then pays the newly funded pool -----------
  chain.deposit("a:2", "0.05", 1010);
  chain.tip = 1020;
  await db().execute(`DELETE FROM dispatch_lock`);
  const tick = await dispatchTick("ledger-test");
  t("tick credited the new deposit", (tick.deposits?.credited ?? 0) >= 1);
  t("tick paid the newly funded pool B", tick.claims?.poolId === B.pool.id && tick.claims?.count === 2);

  // --- Payout batches must fit the pool's ledger -----------------------------
  const tooBig = await createPayoutBatch(C.pool.id, "airdrop", [{ address: mintClaim(7001), amount: "1" }]);
  t("payout batch larger than funds rejected", !tooBig.ok && /Not enough funds/.test((tooBig as any).reason));
  chain.deposit("a:3", "0.5", 1012);
  await scanDeposits();
  const fits = await createPayoutBatch(C.pool.id, "airdrop", [{ address: mintClaim(7002), amount: "0.2" }]);
  t("payout batch within funds accepted", fits.ok && (fits as any).totalAmount === "0.20000000");

  // --- Mock backend keeps legacy behaviour (no enforcement) -----------------
  setWalletForTests(null);
  t("mock backend: ledger off", !fundingEnforced());

  console.log(`\n${pass} passed, ${fail} failed`);
  rmSync("ledger-test.db", { force: true });
  process.exit(fail ? 1 : 0);
})();
