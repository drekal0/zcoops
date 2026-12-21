// Live-game prizes end to end: the host picks a sharing formula, Start checks the
// pool can pay, the game ends, and each winner's claim pays their own prize.
import "./prizes-test-env";
import "dotenv/config";
import { readFileSync, rmSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import { setWalletForTests } from "@/wallet";
import type { BatchDispenseRequest, Network, WalletAdapter } from "@/wallet/adapter";
import { createPool, provisionPool } from "@/domain/pools";
import { createQuiz } from "@/domain/quizzes";
import { enqueueClaim } from "@/domain/claims";
import { drainClaimBatch } from "@/domain/dispatch";
import { answerLive, createSession, hostAct, hostView, joinSession, playerView } from "@/domain/live";
import { mintClaim } from "./mint-address";

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => (cond ? pass++ : (fail++, console.log("  ✗", name)));

/** A treasury wallet with a ledger (so funding is enforced) that records what it sends. */
class Chain implements WalletAdapter {
  network: Network = "regtest";
  sent: BatchDispenseRequest[] = [];
  private i = 0;
  async deriveDepositAddress() { const n = this.i++; return { address: `uregtest1prizepool${n}`, ref: `a:${n + 1}` }; }
  async getPoolBalance(): Promise<string> { throw new Error("ledger"); }
  async send(r: any) { return this.sendMany({ ...r, recipients: [{ toAddress: r.toAddress, amount: r.amount }] }); }
  async sendMany(req: BatchDispenseRequest) { this.sent.push(req); return { txid: `tx${this.sent.length}`, feeZat: 10000 }; }
  async getWalletSpendable() { return "1000"; }
  async listReceived() { return { tipHeight: 1, notes: [] }; }
  async lookupSend() { return { state: "not_found" as const }; }
}
const chain = new Chain();
setWalletForTests(chain);

async function fund(poolId: string, zec: string, n: number) {
  await db().execute({
    sql: `INSERT INTO pool_deposits (id, pool_id, txid, output_index, value_pool, amount, height, credited_at) VALUES (?,?,?,0,'orchard',?,1,1)`,
    args: [`dep${n}:orchard:0`, poolId, `dep${n}`, zec],
  });
}

const QS = [0, 1, 2].map((i) => ({ prompt: `Prize question ${i}?`, options: [`right${i}`, `wrong${i}`], correctIndex: 0, timeLimit: 20 }));
const right = (o: string[]) => o.findIndex((x) => x.startsWith("right"));
const wrong = (o: string[]) => o.findIndex((x) => x.startsWith("wrong"));

(async () => {
  rmSync("prizes-test.db", { force: true });
  for (const s of readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8").split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);

  const pool = await createPool({ name: "Ibadan Meetup", owner: "dre", amountPerClaim: "0.01", maxClaims: 10 });
  await provisionPool(pool.id);
  const qz: any = await createQuiz({ poolId: pool.id, title: "Prize quiz", gatesClaims: true, mode: "live", passPct: 50, questions: QS });
  const T0 = 1_800_000_000_000;
  const g: any = await createSession(qz.quizId, { roomCode: false }, T0);
  const names = ["Ada", "Bayo", "Chi", "Dayo", "Efe"];
  const P: any[] = [];
  for (const [i, n] of names.entries()) P.push(await joinSession(g.pin, n, null, `9.9.9.${i}`, T0));

  // --- Lobby: formula and funding ------------------------------------------------
  let hv: any = await hostView(g.sessionId, g.hostKey, T0);
  t("prize game: lobby shows the default (everyone who passes)", hv.rewards?.rule.kind === "flat" && hv.rewards.summary === "0.01 ZEC to everyone who passes");
  t("lobby shows what it needs: 5 players x 0.01", hv.rewards.needZec === "0.05000000" && hv.rewards.enforced === true);
  t("unfunded: Start is blocked with the shortfall", /needs .* ZEC more/.test(hv.rewards.problem ?? ""));
  t("the deposit address is there for the Fund pool QR", hv.rewards.depositAddress?.startsWith("uregtest1"));
  t("bad formula refused", (await hostAct(g.sessionId, g.hostKey, "settings", { rewardRule: { kind: "podium", places: ["0.01", "0.05", "0"] } }, T0) as any).status === 400);
  t("players can't set prizes", !(await hostAct(g.sessionId, P[0].token, "settings", { rewardRule: { kind: "split", pot: "9" } }, T0) as any).ok);
  await hostAct(g.sessionId, g.hostKey, "settings", { rewardRule: { kind: "podium", places: ["0.05", "0.03", "0.02"], others: "0.005" } }, T0);
  hv = await hostView(g.sessionId, g.hostKey, T0);
  t("podium + everyone else: needs 0.1 + 2 x 0.005 = 0.11", hv.rewards.rule.kind === "podium" && hv.rewards.needZec === "0.11000000" && hv.rewards.winnersMax === 5);
  t("Start refused while unfunded", (await hostAct(g.sessionId, g.hostKey, "start", {}, T0) as any).status === 409);
  await fund(pool.id, "0.05", 1);
  t("partly funded: still short", /needs 0\.06/.test(((await hostView(g.sessionId, g.hostKey, T0)) as any).rewards.problem ?? ""));
  await fund(pool.id, "0.07", 2); // 0.12 total covers 0.11 + fees
  hv = await hostView(g.sessionId, g.hostKey, T0);
  t("funded: no problem, available shown", hv.rewards.problem === null && Number(hv.rewards.availableZec) >= 0.11);
  await db().execute({ sql: `UPDATE pools SET max_claims = 4 WHERE id = ?`, args: [pool.id] });
  t("too few claims left under max claims: Start blocked", /allows only 4 more claims/.test(((await hostView(g.sessionId, g.hostKey, T0)) as any).rewards.problem ?? ""));
  await db().execute({ sql: `UPDATE pools SET max_claims = 10 WHERE id = ?`, args: [pool.id] });
  t("Start works once funded", (await hostAct(g.sessionId, g.hostKey, "start", {}, T0) as any).ok);
  t("prizes lock at Start", (await hostAct(g.sessionId, g.hostKey, "settings", { rewardRule: { kind: "flat" } }, T0 + 100) as any).status === 409);
  t("joining closes once a prize game starts", (await joinSession(g.pin, "Late", null, "9.9.9.99", T0 + 100) as any).status === 409);

  // --- Play: Ada fastest (3 right), Bayo & Chi tie on points (Chi faster), Dayo 1 right, Efe 0 ---
  const plan = [0, 1, 2];
  for (const qi of plan) {
    const open = T0 + qi * 100_000;
    if (qi > 0) await hostAct(g.sessionId, g.hostKey, "next", { qIndex: qi - 1 }, open);
    const opts = ((await playerView(g.sessionId, P[0].token, open)) as any).question.options;
    await answerLive(g.sessionId, P[0].token, qi, right(opts), open + 500);
    await answerLive(g.sessionId, P[1].token, qi, qi < 2 ? right(opts) : wrong(opts), open + 1200);
    await answerLive(g.sessionId, P[2].token, qi, qi < 2 ? right(opts) : wrong(opts), open + 900);
    await answerLive(g.sessionId, P[3].token, qi, qi === 0 ? right(opts) : wrong(opts), open + 1000);
    await answerLive(g.sessionId, P[4].token, qi, wrong(opts), open + 1000);
    await hostAct(g.sessionId, g.hostKey, "reveal", {}, open + 5000);
  }
  await hostAct(g.sessionId, g.hostKey, "next", { qIndex: 2 }, T0 + 300_000);
  hv = await hostView(g.sessionId, g.hostKey, T0 + 300_000);
  t("finished", hv.state === "finished");
  const byName = Object.fromEntries(hv.players.map((p: any) => [p.nickname, p]));
  t("tie on points broken by speed: Chi ranks above Bayo", hv.players.findIndex((p: any) => p.nickname === "Chi") < hv.players.findIndex((p: any) => p.nickname === "Bayo"));
  t("podium prizes: Ada 0.05, Chi 0.03, Bayo 0.02", byName.Ada.prize === "0.05000000" && byName.Chi.prize === "0.03000000" && byName.Bayo.prize === "0.02000000");
  t("Dayo didn't pass (1 of 3 at 50%): no 'everyone else' prize", byName.Dayo.prize === "0.00000000");
  t("Efe scored nothing: no prize", byName.Efe.prize === "0.00000000");
  t("host sees 3 paid", hv.paidCount === 3);

  // --- Phones and claims ------------------------------------------------------------
  const ada: any = await playerView(g.sessionId, P[0].token, T0 + 300_000);
  const dayo: any = await playerView(g.sessionId, P[3].token, T0 + 300_000);
  t("winner's phone: their prize and a claim button", ada.prize === "0.05000000" && !!ada.claimToken && ada.poolId === pool.id);
  t("non-winner's phone: no claim button", dayo.prize === "0.00000000" && !dayo.claimToken);
  const dayoTok = ((await db().execute({ sql: `SELECT a.token FROM live_players p JOIN quiz_attempts a ON a.id = p.attempt_id WHERE p.id = ?`, args: [P[3].playerId] })).rows[0] as any).token;
  const forged: any = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(301), ip: "1.2.3.4", attemptToken: dayoTok });
  t("a 0-prize pass can't claim, even sent by hand", !forged.ok && /prizes went to other players/.test(forged.reason));

  const claims: Record<string, any> = {};
  for (const [i, n] of [["0", "Ada"], ["2", "Chi"], ["1", "Bayo"]] as const) {
    const v: any = await playerView(g.sessionId, P[Number(i)].token, T0 + 300_000);
    claims[n] = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(400 + Number(i)), ip: "10.0.0.1", attemptToken: v.claimToken });
  }
  t("three winners claim on the same venue Wi-Fi", claims.Ada.ok && claims.Chi.ok && claims.Bayo.ok);
  const amt = async (id: string) => String(((await db().execute({ sql: `SELECT amount FROM claims WHERE id = ?`, args: [id] })).rows[0] as any).amount);
  t("each claim carries its own prize", (await amt(claims.Ada.claimId)) === "0.05000000" && (await amt(claims.Chi.claimId)) === "0.03000000" && (await amt(claims.Bayo.claimId)) === "0.02000000");
  t("a pass can't be used twice", !(await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(499), ip: "10.0.0.1", attemptToken: ada.claimToken }) as any).ok);
  t("after claiming, the phone says claimed", ((await playerView(g.sessionId, P[0].token, T0 + 300_000)) as any).claimUsed === true);

  await db().execute({ sql: `UPDATE pools SET claim_memo = ? WHERE id = ?`, args: ["You won {amount} ZEC @ {pool}", pool.id] });
  await drainClaimBatch();
  const sent = chain.sent.flatMap((r) => r.recipients);
  t("one batch pays all three their prizes", sent.length === 3 && sent.map((r) => r.amount).sort().join(",") === "0.02000000,0.03000000,0.05000000");
  t("each memo shows that winner's amount", sent.every((r) => r.memo === `You won ${r.amount.replace(/0+$/, "").replace(/\.$/, "")} ZEC @ Ibadan Meetup`));

  // --- Other formulas, quickly -------------------------------------------------------
  const g2: any = await createSession(qz.quizId, { roomCode: false }, T0);
  t("top N: valid", (await hostAct(g2.sessionId, g2.hostKey, "settings", { rewardRule: { kind: "top", n: 2, each: "0.01" } }, T0) as any).ok);
  t("split: valid, needs exactly the pot", (await hostAct(g2.sessionId, g2.hostKey, "settings", { rewardRule: { kind: "split", pot: "0.04", passOnly: false } }, T0) as any).ok
    && ((await hostView(g2.sessionId, g2.hostKey, T0)) as any).rewards.needZec === "0.00000000"); // no players yet
  const x: any = await joinSession(g2.pin, "Xu", null, "8.8.8.8", T0);
  t("split with 1 player needs the pot", ((await hostView(g2.sessionId, g2.hostKey, T0)) as any).rewards.needZec === "0.04000000");
  t("joining is fine in the lobby", x.ok);

  // No prizes: an unfunded pool can still host, and nobody gets a claim.
  const pool2 = await createPool({ name: "Unfunded", owner: "dre", amountPerClaim: "0.01", maxClaims: 10 });
  await provisionPool(pool2.id);
  const qz2: any = await createQuiz({ poolId: pool2.id, title: "Fun quiz", gatesClaims: true, mode: "live", passPct: 50, questions: QS.slice(0, 1) });
  const g4: any = await createSession(qz2.quizId, { roomCode: false }, T0);
  const n1: any = await joinSession(g4.pin, "Nia", null, "7.7.7.7", T0);
  t("unfunded pool, default formula: Start blocked", (await hostAct(g4.sessionId, g4.hostKey, "start", {}, T0) as any).status === 409);
  await hostAct(g4.sessionId, g4.hostKey, "settings", { rewardRule: { kind: "none" } }, T0);
  const nv: any = await hostView(g4.sessionId, g4.hostKey, T0);
  t("no prizes: costs nothing, no problem", nv.rewards.needZec === "0.00000000" && nv.rewards.problem === null);
  const st4: any = await hostAct(g4.sessionId, g4.hostKey, "start", {}, T0);
  t("no prizes: Start allowed on an unfunded pool", st4.ok);
  const o4 = ((await playerView(g4.sessionId, n1.token, T0)) as any).question.options;
  await answerLive(g4.sessionId, n1.token, 0, right(o4), T0 + 500);
  await hostAct(g4.sessionId, g4.hostKey, "reveal", {}, T0 + 2000);
  await hostAct(g4.sessionId, g4.hostKey, "next", { qIndex: 0 }, T0 + 3000);
  const nf: any = await playerView(g4.sessionId, n1.token, T0 + 3000);
  t("no prizes: a perfect player passes but gets no claim", nf.passed === true && !nf.claimToken && nf.prize === "0.00000000");

  // A library quiz (no pool) has no prizes at all.
  const lib: any = await createQuiz({ poolId: null, title: "Library", mode: "live", questions: QS });
  const g3: any = await createSession(lib.quizId, { roomCode: false }, T0);
  t("library quiz: no rewards panel", ((await hostView(g3.sessionId, g3.hostKey, T0)) as any).rewards === undefined);
  t("library quiz: prizes can't be set", (await hostAct(g3.sessionId, g3.hostKey, "settings", { rewardRule: { kind: "top", n: 1, each: "1" } }, T0) as any).status === 409);

  rmSync("prizes-test.db", { force: true });
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
