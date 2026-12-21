// Speed + accuracy scoring and self-paced quiz runs (server-timed, server-graded).
import "./quizplay-test-env";
import "dotenv/config";
import { readFileSync, rmSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import { GRACE_MS, MAX_POINTS, NETWORK_SLACK_MS, passGuide, passTarget, passes, pointsFor, SPEED_FLOOR } from "@/domain/scoring";
import { answerQuestion, currentQuestion, startRun } from "@/domain/quizrun";

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => (cond ? pass++ : (fail++, console.log("  ✗", name)));

let qn = 0;
async function makeQuiz(opts: { scoring?: string; mode?: string; serve?: number | null; maxRuns?: number; passPct?: number; gates?: boolean; poolId?: string | null; n?: number; tf?: boolean } = {}) {
  const id = `quiz${qn++}`;
  await db().execute({
    sql: `INSERT INTO quizzes (id, pool_id, title, pass_pct, gates_claims, status, mode, scoring, serve_count, max_runs, created_at)
          VALUES (?,?,?,?,?, 'active', ?,?,?,?, 1)`,
    args: [id, opts.poolId ?? null, "Zcash basics", opts.passPct ?? 60, opts.gates ? 1 : 0, opts.mode ?? "self",
           opts.scoring ?? "speed", opts.serve ?? null, opts.maxRuns ?? 50],
  });
  const n = opts.n ?? 4;
  for (let i = 0; i < n; i++) {
    const tf = opts.tf && i === 0;
    await db().execute({
      sql: `INSERT INTO quiz_questions (id, quiz_id, position, prompt, options, correct_index, explanation, qtype, time_limit)
            VALUES (?,?,?,?,?,?,?,?,?)`,
      args: [`${id}q${i}`, id, i, `Question ${i}?`,
             JSON.stringify(tf ? ["True", "False"] : [`right${i}`, `wrongA${i}`, `wrongB${i}`, `wrongC${i}`]),
             0, `Because ${i}.`, tf ? "tf" : "mcq", tf ? 10 : 20],
    });
  }
  return id;
}

/** Index of the right answer as shown in this run (options all start with "right"). */
const rightShown = (opts: string[]) => opts.findIndex((o) => o.startsWith("right") || o === "True");

(async () => {
  // --- Scoring ---------------------------------------------------------------------
  t("wrong answer: 0", pointsFor(false, 100, 20) === 0);
  t("instant correct: 1000", pointsFor(true, 0, 20) === MAX_POINTS);
  t("within the grace period: still 1000", pointsFor(true, GRACE_MS, 20) === MAX_POINTS);
  t("correct at the buzzer: 750 (the floor)", pointsFor(true, 20_000, 20) === MAX_POINTS * SPEED_FLOOR);
  t("halfway through the counted time: 875", pointsFor(true, GRACE_MS + (20_000 - GRACE_MS) / 2, 20) === 875);
  t("faster always earns at least as much", pointsFor(true, 4000, 20) > pointsFor(true, 9000, 20));
  t("just after the timer (in network slack): floor", pointsFor(true, 20_000 + NETWORK_SLACK_MS - 1, 20) === 750);
  t("beyond the slack: 0 (late)", pointsFor(true, 20_000 + NETWORK_SLACK_MS + 1, 20) === 0);
  t("negative or bogus time: 0", pointsFor(true, -5, 20) === 0 && pointsFor(true, NaN, 20) === 0);
  t("pass target 10 q at 60% = 6000", passTarget(10, 60) === 6000 && passes(6000, 10, 60) && !passes(5999, 10, 60));
  const g = passGuide(10, 60);
  t("pass guide 10 q @60%: 8 correct at any speed, 6 at full speed", g.atAnySpeed === 8 && g.atFullSpeed === 6 && g.max === 10_000);
  t("pass guide 5 q @100%: needs all 5 at full speed, can't be guaranteed slowly", (() => { const x = passGuide(5, 100); return x.atFullSpeed === 5 && x.atAnySpeed === 6; })());
  t("no questions never passes", !passes(0, 0, 0));

  // --- Runs ------------------------------------------------------------------------------
  rmSync("quizplay-test.db", { force: true });
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);

  const Q = await makeQuiz({ n: 4, passPct: 60 });
  const T0 = 1_800_000_000_000;
  const st: any = await startRun(Q, "1.1.1.1", T0);
  t("start run", st.ok && st.total === 4 && st.passPoints === 2400 && st.maxPoints === 4000 && typeof st.token === "string");

  const q0: any = await currentQuestion(st.runId, st.token, T0 + 100);
  const payload = JSON.stringify(q0);
  t("served question carries no answer key or explanation",
    q0.ok && !/correct|explanation|Because/i.test(payload));
  t("served question has its timer", q0.question.timeLimit === 20 && q0.question.remainingMs === 20_000);
  const again: any = await currentQuestion(st.runId, st.token, T0 + 6100);
  t("refresh keeps the same question and clock (6 s used)", again.question.prompt === q0.question.prompt && again.question.remainingMs === 14_000);

  const r0: any = await answerQuestion(st.runId, st.token, 0, rightShown(q0.question.options), T0 + 100 + 1000);
  t("fast correct answer: 1000 points", r0.ok && r0.reveal.correct && r0.reveal.points === 1000);
  t("reveal points at the right option as shown", r0.reveal.correctChoice === rightShown(q0.question.options));
  t("reveal includes the explanation after answering", /Because/.test(String(r0.reveal.explanation)));
  const dup: any = await answerQuestion(st.runId, st.token, 0, 0, T0 + 1200);
  t("answering the same question twice is refused", !dup.ok && dup.status === 409);

  const q1: any = await currentQuestion(st.runId, st.token, T0 + 10_000);
  const wrong = q1.question.options.findIndex((o: string) => o.startsWith("wrong"));
  const r1: any = await answerQuestion(st.runId, st.token, 1, wrong, T0 + 12_000);
  t("wrong answer: 0 points, and the right one is revealed", r1.ok && !r1.reveal.correct && r1.reveal.points === 0 && r1.reveal.correctChoice === rightShown(q1.question.options));

  const q2: any = await currentQuestion(st.runId, st.token, T0 + 20_000);
  const r2: any = await answerQuestion(st.runId, st.token, 2, rightShown(q2.question.options), T0 + 20_000 + 30_000);
  t("a correct answer after the timer and slack scores 0 and is marked late", r2.ok && r2.reveal.late && r2.reveal.points === 0 && !r2.reveal.correct);

  const q3: any = await currentQuestion(st.runId, st.token, T0 + 60_000);
  const r3: any = await answerQuestion(st.runId, st.token, 3, rightShown(q3.question.options), T0 + 60_000 + 20_000);
  t("last answer finishes the run", r3.ok && r3.finished && r3.reveal.points === 750);
  t("1000 + 0 + 0 + 750 = 1750 < 2400: failed", r3.summary.points === 1750 && r3.summary.passed === false && r3.summary.correct === 2);
  const att = await db().execute({ sql: `SELECT score, total, passed FROM quiz_attempts WHERE quiz_id = ?`, args: [Q] });
  t("attempt recorded once with points", att.rows.length === 1 && Number((att.rows[0] as any).score) === 1750 && Number((att.rows[0] as any).total) === 4000);
  const after: any = await answerQuestion(st.runId, st.token, 3, 0, T0 + 90_000);
  t("no answers after the run ends", !after.ok);
  t("wrong token can't read or answer", !(await currentQuestion(st.runId, "nope") as any).ok && !(await answerQuestion(st.runId, "nope", 0, 0) as any).ok);

  // --- A passing, claim-gating run ------------------------------------------------------
  await db().execute(`INSERT INTO pools (id, name, owner, network, amount_per_claim, max_claims, claim_mode, status, created_at) VALUES ('poolQ','Quiz Pool','dre','testnet','0.001',10,'quiz','active',1)`);
  const G = await makeQuiz({ n: 3, passPct: 60, gates: true, poolId: "poolQ" });
  const sg: any = await startRun(G, "2.2.2.2", T0);
  let last: any;
  for (let i = 0; i < 3; i++) {
    const q: any = await currentQuestion(sg.runId, sg.token, T0 + i * 30_000);
    last = await answerQuestion(sg.runId, sg.token, i, rightShown(q.question.options), T0 + i * 30_000 + 2000);
  }
  t("all correct and fast: passes", last.finished && last.summary.passed && last.summary.points >= 2900);
  t("passing a gating quiz returns a claim pass", typeof last.summary.claimToken === "string" && last.summary.poolId === "poolQ");
  const refresh: any = await currentQuestion(sg.runId, sg.token, T0 + 200_000);
  t("refresh after passing gives the SAME claim pass back", refresh.finished && refresh.summary.claimToken === last.summary.claimToken);
  await db().execute({ sql: `UPDATE quiz_attempts SET redeemed_at = 1 WHERE token = ?`, args: [last.summary.claimToken] });
  const used: any = await currentQuestion(sg.runId, sg.token, T0 + 300_000);
  t("once claimed, the pass is not handed out again", used.summary.claimUsed === true && !used.summary.claimToken);

  // --- Anti-sharing: subsets and shuffles -----------------------------------------------
  const S = await makeQuiz({ n: 9, serve: 3 });
  const seen = new Set<string>(); let orders = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const r: any = await startRun(S, `9.9.9.${i}`, T0);
    t(`subset run ${i}: serves 3 of 9`, r.total === 3);
    const q: any = await currentQuestion(r.runId, r.token, T0);
    seen.add(q.question.prompt); orders.add(q.question.options.join("|"));
  }
  t("different players get different questions", seen.size > 3);
  t("different players get different option orders", orders.size > 1);
  const TF = await makeQuiz({ n: 1, tf: true });
  const tr: any = await startRun(TF, "3.3.3.3", T0);
  const tq: any = await currentQuestion(tr.runId, tr.token, T0);
  t("True/False keeps its order and a 10 s timer", tq.question.options.join() === "True,False" && tq.question.timeLimit === 10);

  // --- Limits and modes -------------------------------------------------------------------------
  const L = await makeQuiz({ maxRuns: 2 });
  const a1: any = await startRun(L, "4.4.4.4", T0), a2: any = await startRun(L, "4.4.4.4", T0 + 1000);
  const a3: any = await startRun(L, "4.4.4.4", T0 + 2000);
  t("tries per device per day are capped", a1.ok && a2.ok && a1.triesLeft === 1 && a2.triesLeft === 0 && !a3.ok && a3.status === 429 && a3.retryAfter > 0);
  t("another device still has its tries", (await startRun(L, "5.5.5.5", T0 + 3000) as any).ok);
  t("the cap resets after a day", (await startRun(L, "4.4.4.4", T0 + 86_401_000) as any).ok);
  const LV = await makeQuiz({ mode: "live" });
  const lv: any = await startRun(LV, "6.6.6.6", T0);
  t("live-only quiz can't be played self-paced", !lv.ok && lv.status === 409);
  t("'both' quiz can be played self-paced", (await startRun(await makeQuiz({ mode: "both" }), "7.7.7.7", T0) as any).ok);

  // --- Accuracy scoring (existing quizzes) ---------------------------------------------------
  const A = await makeQuiz({ scoring: "accuracy", n: 2, passPct: 50 });
  const ar: any = await startRun(A, "8.8.8.8", T0);
  const aq0: any = await currentQuestion(ar.runId, ar.token, T0);
  const ap0: any = await answerQuestion(ar.runId, ar.token, 0, rightShown(aq0.question.options), T0 + 19_000);
  t("accuracy scoring: a slow correct answer still earns full points", ap0.reveal.points === 1000);
  const aq1: any = await currentQuestion(ar.runId, ar.token, T0 + 30_000);
  const ap1: any = await answerQuestion(ar.runId, ar.token, 1, (rightShown(aq1.question.options) + 1) % 4, T0 + 31_000);
  t("accuracy scoring: passes on share of correct answers (1 of 2 at 50%)", ap1.summary.passed === true);

  rmSync("quizplay-test.db", { force: true });
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
