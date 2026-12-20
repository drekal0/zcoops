// Claim memos: rules, rendering, storage, and that the worker actually hands
// the memo to the wallet for every claim (and never for transparent ones).
import "./memo-test-env";
import "dotenv/config";
import { readFileSync, rmSync } from "fs";
import { join } from "path";
import { db, now } from "@/lib/db";
import { setWalletForTests } from "@/wallet";
import type { WalletAdapter, Network, BatchDispenseRequest, DispenseRequest } from "@/wallet/adapter";
import { createPool, provisionPool, setClaimMemo, getPool } from "@/domain/pools";
import { createPayoutBatch } from "@/domain/payouts";
import { drainClaimBatch, drainPayoutBatch } from "@/domain/dispatch";
import { checkMemo, renderMemo, canReceiveMemo, memoBytes, memoForNewPool, DEFAULT_CLAIM_MEMO, MEMO_MAX_BYTES } from "@/domain/memo";
import { mintClaim, mintSapling, mintTransparentTest } from "./mint-address";

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => (cond ? pass++ : (fail++, console.log("  ✗", name)));

/** Records every sendMany so we can see exactly what reached the wallet. */
class RecordingWallet implements WalletAdapter {
  network: Network = "regtest";
  sends: BatchDispenseRequest[] = [];
  private i = 0;
  async deriveDepositAddress() { const i = this.i++; return { address: `uregtest1memo${i}`, ref: `a:${i + 1}` }; }
  async getPoolBalance() { return "100"; }
  async send(r: DispenseRequest) { return this.sendMany({ ...r, recipients: [{ toAddress: r.toAddress, amount: r.amount }] }); }
  async sendMany(req: BatchDispenseRequest) { this.sends.push(req); return { txid: `tx${this.sends.length}` }; }
}

async function initDb() {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
}

let seq = 0;
async function queueClaim(poolId: string, addr: string, amount = "0.001") {
  const id = `c${seq++}`;
  await db().execute({
    sql: `INSERT INTO claims (id, pool_id, dest_hash, dest_address, ip_hash, amount, status, created_at)
          VALUES (?,?,?,?,?,?, 'queued', ?)`,
    args: [id, poolId, `h${id}`, addr, `ip${id}`, amount, now() + seq],
  });
  return id;
}

(async () => {
  // --- Rules -----------------------------------------------------------------
  const ctx = { pool: "ETHSafari Booth", amount: "0.00100000" };
  t("render fills {pool} and {amount} (trailing zeros trimmed)",
    renderMemo("Thanks for visiting {pool}! Here's {amount} ZEC.", ctx) === "Thanks for visiting ETHSafari Booth! Here's 0.001 ZEC.");
  t("render repeats placeholders", renderMemo("{pool}/{pool}", ctx) === "ETHSafari Booth/ETHSafari Booth");
  t("render: empty template is no memo", renderMemo("", ctx) === null && renderMemo(null, ctx) === null);
  t("render: whole-number amount unchanged", renderMemo("{amount}", { pool: "p", amount: "1" }) === "1");

  t("bytes count UTF-8, not characters", memoBytes("€") === 3 && memoBytes("🛡️") === 7 && memoBytes("abc") === 3);
  const c512 = checkMemo("z".repeat(512), ctx);
  t("exactly 512 bytes is allowed", c512.ok && c512.bytes === 512);
  const c513 = checkMemo("z".repeat(513), ctx);
  t("513 bytes is refused with the size in the message", !c513.ok && /513 bytes/.test((c513 as any).error));
  const cMulti = checkMemo("€".repeat(171), ctx); // 513 bytes, 171 characters
  t("multi-byte text over 512 bytes is refused", !cMulti.ok);
  // 264-byte template that renders to 34 x 15 + 60 = 570 bytes.
  const tpl = "{pool}".repeat(34) + "z".repeat(60);
  const cPh = checkMemo(tpl, ctx);
  t("the limit applies AFTER placeholders are filled in", memoBytes(tpl) < 512 && !cPh.ok && cPh.bytes === 570);
  t("blank or null clears the memo", (() => { const a = checkMemo("   ", ctx), b = checkMemo(null, ctx); return a.ok && a.memo === null && b.ok && b.memo === null; })());
  t("non-text is refused", !checkMemo(42, ctx).ok);
  t("NUL is refused", !checkMemo("a\u0000b", ctx).ok);
  t("CRLF normalised to LF", (() => { const r = checkMemo("a\r\nb", ctx); return r.ok && r.memo === "a\nb"; })());

  t("unified address can receive a memo", canReceiveMemo(mintClaim(1)));
  t("sapling address can receive a memo", canReceiveMemo(mintSapling("regtest")));
  t("transparent tm address cannot", !canReceiveMemo(mintTransparentTest()));
  t("transparent t1/t3 cannot", !canReceiveMemo("t1abc") && !canReceiveMemo("t3abc"));
  t("TEX address cannot", !canReceiveMemo("tex1abc") && !canReceiveMemo("textest1abc"));
  t("MEMO_MAX_BYTES is the ZIP-302 size", MEMO_MAX_BYTES === 512);

  // --- Default memo for new pools ---------------------------------------------
  t("no memo mentioned -> the default", memoForNewPool(undefined) === DEFAULT_CLAIM_MEMO);
  t("explicit blank -> no memo (the creator cleared it)", (() => { const c = checkMemo(memoForNewPool(""), ctx); return c.ok && c.memo === null; })());
  t("explicit null -> no memo", (() => { const c = checkMemo(memoForNewPool(null), ctx); return c.ok && c.memo === null; })());
  t("a custom memo is kept as written", memoForNewPool("hi {pool}") === "hi {pool}");
  t("default renders with the pool name",
    renderMemo(DEFAULT_CLAIM_MEMO, { pool: "ETHSafari 2026", amount: "0.01" }) === "Thank you for joining us @ ETHSafari 2026");
  // Pool names are free text: even a very long name must keep the default valid or refuse clearly.
  t("default fits for any reasonable pool name", checkMemo(DEFAULT_CLAIM_MEMO, { pool: "x".repeat(400), amount: "1" }).ok);

  // --- Storage + worker --------------------------------------------------------
  rmSync("memo-test.db", { force: true });
  await initDb();
  const w = new RecordingWallet();
  setWalletForTests(w);

  const memoTpl = "Welcome to {pool}! Your {amount} ZEC is shielded.";
  const P = await createPool({ name: "Ibadan Sprint", owner: "dre", amountPerClaim: "0.001", maxClaims: 10, claimMode: "code", claimMemo: memoTpl });
  await provisionPool(P.id);
  t("memo stored at creation", (await getPool(P.id))?.claim_memo === memoTpl);

  const ua = mintClaim(77), zs = mintSapling("regtest"), tm = mintTransparentTest();
  await queueClaim(P.id, ua);
  await queueClaim(P.id, zs);
  await queueClaim(P.id, tm);
  const r1 = await drainClaimBatch();
  t("claim batch sent", !!r1 && r1.count === 3 && w.sends.length === 1);
  const recips = w.sends[0].recipients;
  const want = "Welcome to Ibadan Sprint! Your 0.001 ZEC is shielded.";
  t("unified claimant gets the rendered memo", recips.find((r) => r.toAddress === ua)?.memo === want);
  t("sapling claimant gets the rendered memo", recips.find((r) => r.toAddress === zs)?.memo === want);
  t("transparent claimant is paid, without a memo", (() => { const r = recips.find((x) => x.toAddress === tm); return !!r && r.memo === undefined && r.amount === "0.001"; })());

  // Changing the memo applies to claims sent afterwards, including queued ones.
  await queueClaim(P.id, mintClaim(78));
  await setClaimMemo(P.id, "Updated note for {pool}");
  await drainClaimBatch();
  t("a changed memo applies to the next batch", w.sends[1].recipients[0].memo === "Updated note for Ibadan Sprint");

  // Clearing it stops memos entirely.
  await setClaimMemo(P.id, null);
  await queueClaim(P.id, mintClaim(79));
  await drainClaimBatch();
  t("cleared memo: no memo field at all", !("memo" in w.sends[2].recipients[0]));

  // A pool without a memo never sends one.
  const Q = await createPool({ name: "Plain Pool", owner: "dre", amountPerClaim: "0.002", maxClaims: 5, claimMode: "code" });
  await provisionPool(Q.id);
  await queueClaim(Q.id, mintClaim(80), "0.002");
  await drainClaimBatch();
  t("pool without memo sends none", !("memo" in w.sends[3].recipients[0]));

  // Batch payouts are not claims: they never carry the claim memo.
  await setClaimMemo(P.id, "Claim-only note");
  const batch = await createPayoutBatch(P.id, "winners", [{ address: mintClaim(81), amount: "0.001" }] as any);
  if ((batch as any).ok === false) console.log("   payout batch:", batch);
  await drainPayoutBatch();
  const last = w.sends[w.sends.length - 1];
  t("batch payouts carry no claim memo", w.sends.length === 5 && last.recipients.every((r) => r.memo === undefined));

  rmSync("memo-test.db", { force: true });
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
