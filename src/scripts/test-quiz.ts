import "dotenv/config";
import { readFileSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import { createPool, provisionPool, getPool } from "@/domain/pools";
import { createQuiz, getQuizForPlay, gradeAttempt, getGatingQuiz } from "@/domain/quizzes";
import { enqueueClaim } from "@/domain/claims";
import { drainClaimBatch } from "@/domain/dispatch";
import { mintClaim } from "./mint-address";

async function initDb() {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
}

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => cond ? pass++ : (fail++, console.log("  ✗", name));

const QS = [
  { prompt: "ZEC max supply?", options: ["21M", "84M", "∞"], correctIndex: 0, explanation: "Capped at 21M." },
  { prompt: "Shielded (Sapling) prefix?", options: ["t1", "zs", "bc1"], correctIndex: 1 },
  { prompt: "ZF node?", options: ["Zebra", "Geth"], correctIndex: 0 },
];

function answers(quiz: any, picks: number[]): Record<string, number> {
  const a: Record<string, number> = {};
  quiz.questions.forEach((q: any, i: number) => { a[q.id] = picks[i]; });
  return a;
}

(async () => {
  await initDb();

  // --- global library quiz: play payload hides answers ---
  const lib = await createQuiz({ poolId: null, title: "Lib", passPct: 70, questions: QS });
  t("library quiz created", lib.ok);
  const libPlay = await getQuizForPlay((lib as any).quizId);
  t("play payload has questions", !!libPlay && libPlay.questions.length === 3);
  t("play payload hides correct answers", !!libPlay && !("correctIndex" in (libPlay.questions[0] as any)) && !("correct_index" in (libPlay.questions[0] as any)));

  // grade: all correct -> pass
  const gAll = await gradeAttempt((lib as any).quizId, answers(libPlay, [0, 1, 0]), "1.1.1.1");
  t("all-correct scores 3/3", gAll!.score === 3 && gAll!.total === 3);
  t("all-correct passes", gAll!.passed === true);
  t("library pass mints NO token (no gating)", gAll!.token === undefined);
  t("results include explanation", gAll!.results[0].explanation === "Capped at 21M.");

  // grade: 1/3 -> fail (33% < 70%)
  const gBad = await gradeAttempt((lib as any).quizId, answers(libPlay, [0, 0, 1]), "2.2.2.2");
  t("1/3 fails", gBad!.passed === false && gBad!.score === 1);

  // --- quiz-gated pool (learn-to-earn) ---
  const pool = await createPool({ name: "Quiz Pool", owner: "dre", amountPerClaim: "0.01", maxClaims: 5, claimMode: "public" });
  await provisionPool(pool.id);
  const gate = await createQuiz({ poolId: pool.id, title: "Gate", passPct: 70, gatesClaims: true, questions: QS });
  t("gating quiz created", gate.ok);

  const poolAfter = await getPool(pool.id);
  t("pool flipped to claim_mode=quiz", poolAfter!.claim_mode === "quiz");
  const gq = await getGatingQuiz(pool.id);
  t("getGatingQuiz finds it", gq?.id === (gate as any).quizId);

  const gatePlay = await getQuizForPlay((gate as any).quizId);

  // fail -> no token
  const failAttempt = await gradeAttempt((gate as any).quizId, answers(gatePlay, [1, 0, 1]), "3.3.3.3");
  t("failing gated attempt has no token", failAttempt!.token === undefined);

  // pass -> token
  const passAttempt = await gradeAttempt((gate as any).quizId, answers(gatePlay, [0, 1, 0]), "4.4.4.4");
  t("passing gated attempt mints a token", typeof passAttempt!.token === "string");
  t("token carries poolId", passAttempt!.poolId === pool.id);

  // claim without token -> rejected
  const noTok = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(1), ip: "5.5.5.5" });
  t("quiz pool rejects claim without a pass", !noTok.ok);

  // claim with a FAILING attempt's token -> rejected
  // (grab the failing attempt token from db)
  const failTokRow = await db().execute(`SELECT token FROM quiz_attempts WHERE passed=0 LIMIT 1`);
  const failTok = (failTokRow.rows[0] as any).token;
  const badTok = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(2), ip: "6.6.6.6", attemptToken: failTok });
  t("quiz pool rejects a non-passing token", !badTok.ok);

  // claim with the passing token -> accepted
  const ok = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(3), ip: "7.7.7.7", attemptToken: passAttempt!.token });
  t("quiz pool accepts a passing token", ok.ok);

  // reuse the same token -> rejected (single-use)
  const reuse = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(4), ip: "8.8.8.8", attemptToken: passAttempt!.token });
  t("passing token is single-use", !reuse.ok);

  // the accepted claim drains via the batch sender
  const drained = await drainClaimBatch();
  t("quiz-gated claim sends", !!drained && drained.count === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
