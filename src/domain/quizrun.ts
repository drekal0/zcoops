// Self-paced quiz runs: one question at a time, timed and graded on the server.
//
// Why this shape (real ZEC rides on passing):
//  - the answer key never leaves the server before a question is answered,
//    and only that question's answer is revealed
//  - each run gets its own question order, its own option order and, when the
//    quiz has a bigger pool than it serves, its own random subset, so answers
//    shared in a group chat don't line up
//  - a question's clock starts when the server SERVES it; refreshing the page
//    resumes the same question with the time already used, never a fresh clock
//  - tries per device per day are capped (quizzes.max_runs)
import { createHash, randomBytes, randomInt } from "crypto";
import { db } from "@/lib/db";
import { newAttemptToken, newId } from "@/lib/ids";
import { pseudonymize } from "@/lib/hash";
import { DEFAULT_TIME_LIMIT, isLate, isTimeLimit, MAX_POINTS, passTarget, passes, pointsFor } from "./scoring";

type PlanItem = { qid: string; order: number[] }; // order[shownIndex] = original option index
type AnswerRec = { qid: string; choice: number | null; elapsedMs: number; points: number; correct: boolean };

export type ServedQuestion = {
  index: number;
  total: number;
  prompt: string;
  options: string[];
  qtype: string;
  timeLimit: number;
  /** Milliseconds the player still has, measured by the server. */
  remainingMs: number;
};

export type RunError = { ok: false; status: number; error: string; retryAfter?: number };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function shuffled<T>(a: T[]): T[] {
  const out = a.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function loadQuiz(quizId: string) {
  const r = await db().execute({ sql: `SELECT * FROM quizzes WHERE id = ?`, args: [quizId] });
  return (r.rows[0] as any) ?? null;
}

async function loadQuestions(quizId: string) {
  const r = await db().execute({
    sql: `SELECT id, prompt, options, correct_index, explanation, qtype, time_limit
          FROM quiz_questions WHERE quiz_id = ? ORDER BY position ASC`,
    args: [quizId],
  });
  const map = new Map<string, any>();
  for (const q of r.rows as any[]) map.set(String(q.id), q);
  return map;
}

/** Start a run. Returns the secret token the player keeps to answer and resume. */
export async function startRun(quizId: string, ip: string, nowMs = Date.now()) {
  const quiz = await loadQuiz(quizId);
  if (!quiz || quiz.status !== "active") return { ok: false, status: 404, error: "Quiz not found." } as RunError;
  if (String(quiz.mode) === "live") {
    return { ok: false, status: 409, error: "This quiz is played live. Join with the game PIN on the organizer's screen." } as RunError;
  }
  const qs = await loadQuestions(quizId);
  if (qs.size === 0) return { ok: false, status: 409, error: "This quiz has no questions yet." } as RunError;

  // Tries per device per day.
  const ipHash = pseudonymize(ip);
  const maxRuns = Math.max(1, Number(quiz.max_runs ?? 3));
  const since = Math.floor(nowMs / 1000) - 86400;
  const c = await db().execute({
    sql: `SELECT COUNT(*) AS n, MIN(created_at) AS first FROM quiz_runs WHERE quiz_id = ? AND ip_hash = ? AND created_at > ?`,
    args: [quizId, ipHash, since],
  });
  const used = Number((c.rows[0] as any)?.n ?? 0);
  if (used >= maxRuns) {
    const first = Number((c.rows[0] as any)?.first ?? since);
    return {
      ok: false, status: 429,
      error: `You've used all ${maxRuns} tries for this quiz today. Come back tomorrow.`,
      retryAfter: Math.max(60, first + 86400 - Math.floor(nowMs / 1000)),
    } as RunError;
  }

  // Questions for this run: a random subset when the pool is bigger, in random order.
  const all = Array.from(qs.values());
  const want = quiz.serve_count ? Math.min(Number(quiz.serve_count), all.length) : all.length;
  const picked = shuffled(all).slice(0, want);
  const plan: PlanItem[] = picked.map((q) => {
    const n = (JSON.parse(String(q.options)) as string[]).length;
    // True/False keeps its natural order; everything else is shuffled.
    const order = String(q.qtype) === "tf" ? Array.from({ length: n }, (_, i) => i) : shuffled(Array.from({ length: n }, (_, i) => i));
    return { qid: String(q.id), order };
  });

  const token = randomBytes(24).toString("base64url");
  const id = newId("run");
  const t = Math.floor(nowMs / 1000);
  await db().execute({
    sql: `INSERT INTO quiz_runs (id, quiz_id, pool_id, token_hash, ip_hash, plan, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?)`,
    args: [id, quizId, quiz.pool_id ?? null, sha(token), ipHash, JSON.stringify(plan), t, t],
  });
  return {
    ok: true as const,
    runId: id,
    token,
    total: plan.length,
    scoring: String(quiz.scoring ?? "accuracy"),
    passPct: Number(quiz.pass_pct),
    passPoints: passTarget(plan.length, Number(quiz.pass_pct)),
    maxPoints: plan.length * MAX_POINTS,
    triesLeft: maxRuns - used - 1,
  };
}

async function loadRun(runId: string, token: string) {
  const r = await db().execute({ sql: `SELECT * FROM quiz_runs WHERE id = ?`, args: [runId] });
  const run = r.rows[0] as any;
  if (!run || typeof token !== "string" || sha(token) !== String(run.token_hash)) return null;
  return run;
}

function limitOf(q: any): number {
  const n = Number(q.time_limit);
  return isTimeLimit(n) ? n : DEFAULT_TIME_LIMIT;
}

/**
 * Serve the current question. The first call for a question starts its clock;
 * later calls (refresh, reconnect) return the same question with the time left.
 */
export async function currentQuestion(runId: string, token: string, nowMs = Date.now()) {
  const run = await loadRun(runId, token);
  if (!run) return { ok: false, status: 404, error: "Run not found." } as RunError;
  if (run.status === "finished") return { ok: true as const, finished: true as const, summary: await summary(run) };

  const plan: PlanItem[] = JSON.parse(String(run.plan));
  const i = Number(run.current);
  const item = plan[i];
  const qs = await loadQuestions(String(run.quiz_id));
  const q = qs.get(item.qid);
  if (!q) return { ok: false, status: 409, error: "This question was removed from the quiz." } as RunError;

  let opened = run.opened_ms == null ? null : Number(run.opened_ms);
  if (opened == null) {
    opened = nowMs;
    // Only the first serve sets the clock (guards against a racing second tab).
    await db().execute({
      sql: `UPDATE quiz_runs SET opened_ms = ?, updated_at = ? WHERE id = ? AND current = ? AND opened_ms IS NULL`,
      args: [opened, Math.floor(nowMs / 1000), runId, i],
    });
    const again = await db().execute({ sql: `SELECT opened_ms FROM quiz_runs WHERE id = ?`, args: [runId] });
    opened = Number((again.rows[0] as any).opened_ms);
  }
  const options = JSON.parse(String(q.options)) as string[];
  const limit = limitOf(q);
  const served: ServedQuestion = {
    index: i,
    total: plan.length,
    prompt: String(q.prompt),
    options: item.order.map((o) => options[o]),
    qtype: String(q.qtype ?? "mcq"),
    timeLimit: limit,
    remainingMs: Math.max(0, limit * 1000 - (nowMs - opened)),
  };
  return { ok: true as const, finished: false as const, question: served };
}

/**
 * Answer the current question. `choice` is the index as SHOWN to the player
 * (null = time ran out). Returns the reveal for that question only.
 */
export async function answerQuestion(runId: string, token: string, index: number, choice: number | null, nowMs = Date.now()) {
  const run = await loadRun(runId, token);
  if (!run) return { ok: false, status: 404, error: "Run not found." } as RunError;
  if (run.status === "finished") return { ok: false, status: 409, error: "This run is already finished." } as RunError;
  if (Number(run.current) !== index) return { ok: false, status: 409, error: "That question was already answered." } as RunError;
  if (run.opened_ms == null) return { ok: false, status: 409, error: "Open the question before answering." } as RunError;

  const plan: PlanItem[] = JSON.parse(String(run.plan));
  const item = plan[index];
  const q = (await loadQuestions(String(run.quiz_id))).get(item.qid);
  if (!q) return { ok: false, status: 409, error: "This question was removed from the quiz." } as RunError;

  const limit = limitOf(q);
  const elapsedMs = nowMs - Number(run.opened_ms);
  const validChoice = choice !== null && Number.isInteger(choice) && choice >= 0 && choice < item.order.length;
  const late = isLate(elapsedMs, limit);
  const original = validChoice && !late ? item.order[choice as number] : null;
  const correct = original !== null && original === Number(q.correct_index);

  const quiz = await loadQuiz(String(run.quiz_id));
  const speed = String(quiz?.scoring) === "speed";
  const points = speed ? pointsFor(correct, elapsedMs, limit) : correct ? MAX_POINTS : 0;

  const answers: AnswerRec[] = JSON.parse(String(run.answers));
  answers.push({ qid: item.qid, choice: original, elapsedMs, points, correct });
  const nextIndex = index + 1;
  const finished = nextIndex >= plan.length;

  // Advance only if nobody else answered this question first (double tap, two tabs).
  const up = await db().execute({
    sql: `UPDATE quiz_runs SET current = ?, opened_ms = NULL, points = points + ?, correct = correct + ?,
            answers = ?, status = ?, updated_at = ?
          WHERE id = ? AND current = ? AND status = 'active'`,
    args: [nextIndex, points, correct ? 1 : 0, JSON.stringify(answers), finished ? "finished" : "active",
           Math.floor(nowMs / 1000), runId, index],
  });
  if (up.rowsAffected === 0) return { ok: false, status: 409, error: "That question was already answered." } as RunError;

  const reveal = {
    correct,
    late,
    points,
    /** The right answer, as an index into the options this player saw. */
    correctChoice: item.order.indexOf(Number(q.correct_index)),
    explanation: q.explanation ? String(q.explanation) : null,
  };
  if (!finished) return { ok: true as const, finished: false as const, reveal };

  const fresh = (await db().execute({ sql: `SELECT * FROM quiz_runs WHERE id = ?`, args: [runId] })).rows[0] as any;
  const done = await finishRun(fresh, quiz, nowMs);
  return { ok: true as const, finished: true as const, reveal, summary: done };
}

/** Mint the attempt (and the claim pass when the quiz gates a pool). */
async function finishRun(run: any, quiz: any, nowMs: number) {
  if (run.attempt_id) return summary(run);
  const plan: PlanItem[] = JSON.parse(String(run.plan));
  const total = plan.length;
  const points = Number(run.points);
  const speed = String(quiz.scoring) === "speed";
  const passed = speed
    ? passes(points, total, Number(quiz.pass_pct))
    : total > 0 && (Number(run.correct) / total) * 100 >= Number(quiz.pass_pct);
  const gates = Number(quiz.gates_claims) === 1 && !!quiz.pool_id;
  const token = newAttemptToken();
  const attemptId = newId("qa");
  await db().execute({
    sql: `INSERT INTO quiz_attempts (id, quiz_id, pool_id, token, score, total, passed, ip_hash, created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`,
    args: [attemptId, String(quiz.id), quiz.pool_id ?? null, token, speed ? points : Number(run.correct),
           speed ? total * MAX_POINTS : total, passed ? 1 : 0, run.ip_hash ?? null, Math.floor(nowMs / 1000)],
  });
  // Bind the attempt to the run exactly once.
  await db().execute({
    sql: `UPDATE quiz_runs SET passed = ?, attempt_id = ? WHERE id = ? AND attempt_id IS NULL`,
    args: [passed ? 1 : 0, attemptId, String(run.id)],
  });
  return summary({ ...run, passed: passed ? 1 : 0, attempt_id: attemptId });
}

/**
 * The end-of-run result. Only reached through the run's secret token, so a
 * passing player who refreshes still gets their (unused) claim pass back.
 */
async function summary(run: any) {
  const quiz = await loadQuiz(String(run.quiz_id));
  const plan: PlanItem[] = JSON.parse(String(run.plan));
  const total = plan.length;
  const out: {
    points: number; maxPoints: number; correct: number; total: number; passed: boolean;
    passPoints: number; scoring: string; claimToken?: string; poolId?: string; claimUsed?: boolean;
  } = {
    points: Number(run.points),
    maxPoints: total * MAX_POINTS,
    correct: Number(run.correct),
    total,
    passed: Number(run.passed) === 1,
    passPoints: passTarget(total, Number(quiz?.pass_pct ?? 70)),
    scoring: String(quiz?.scoring ?? "accuracy"),
  };
  const gates = quiz && Number(quiz.gates_claims) === 1 && !!quiz.pool_id;
  if (out.passed && gates && run.attempt_id) {
    const a = await db().execute({ sql: `SELECT token, redeemed_at FROM quiz_attempts WHERE id = ?`, args: [String(run.attempt_id)] });
    const att = a.rows[0] as any;
    if (att?.redeemed_at) out.claimUsed = true;
    else if (att) { out.claimToken = String(att.token); out.poolId = String(quiz.pool_id); }
  }
  return out;
}
