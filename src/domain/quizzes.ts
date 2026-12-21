import { db, now } from "@/lib/db";
import { newId, newAttemptToken } from "@/lib/ids";
import { pseudonymize } from "@/lib/hash";
import { toZat } from "@/lib/zat";
import { DEFAULT_NEXT_DELAY, DEFAULT_TF_TIME_LIMIT, DEFAULT_TIME_LIMIT, isNextDelay, isTimeLimit, NEXT_DELAYS, TIME_LIMITS } from "./scoring";

/**
 * Quizzes — Zcash-ecosystem knowledge checks.
 *
 * A quiz is either a GLOBAL library quiz (pool_id null, anyone plays, no reward)
 * or attached to a POOL/event. A pool-attached quiz with gates_claims=1 is that
 * pool's learn-to-earn gate: a passing attempt mints a single-use token that the
 * claim flow consumes (see claims.ts, claim_mode 'quiz').
 *
 * Grading is server-side only — correct answers never leave the server in the
 * play payload. That keeps the door open to live multiplayer later (same grading
 * path, just driven in real time) without trusting the client.
 */

export interface QuizQuestionInput {
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
  /** "mcq" (2 to 6 options) or "tf" (exactly True/False). Default mcq. */
  qtype?: "mcq" | "tf";
  /** Seconds: one of 5 10 20 30 60 90 120 240. Default 20 (10 for true/false). */
  timeLimit?: number;
}

export type QuizMode = "self" | "live" | "both";
export type QuizScoring = "speed" | "accuracy";
export const QUESTION_MAX = 200;
export const OPTION_MAX = 100;
export const EXPLANATION_MAX = 400;
export const OPTIONS_MIN = 2;
export const OPTIONS_MAX = 6;

export interface CreateQuizInput {
  poolId?: string | null;
  title: string;
  description?: string;
  passPct?: number;
  gatesClaims?: boolean;
  questions: QuizQuestionInput[];
  /** How the organizer runs it. Default "self". */
  mode?: QuizMode;
  /** "speed" (default for new quizzes): points for correct answers plus speed. */
  scoring?: QuizScoring;
  /** Serve this many random questions per player (a bigger pool resists answer sharing). */
  serveCount?: number | null;
  /** Self-paced tries per device per day. Default 3. */
  maxRuns?: number;
  /** Seconds between questions (live and self-paced). 0 = press Next. Default 5. */
  nextDelay?: number;
}

export type CreateQuizResult =
  | { ok: true; quizId: string }
  | { ok: false; reason: string };

/**
 * Check a quiz without saving it. Used before creating a pool for a new quiz,
 * so a mistake in a question never leaves an empty pool behind.
 */
export function checkQuizInput(input: CreateQuizInput): { ok: true } | { ok: false; reason: string } {
  const r = validateQuiz(input);
  return r.ok ? { ok: true } : r;
}

function validateQuiz(input: CreateQuizInput) {
  const title = (input.title || "").trim();
  if (!title) return { ok: false as const, reason: "Title is required." };
  const questions = input.questions || [];
  if (!questions.length) return { ok: false as const, reason: "Add at least one question." };

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const n = `Question ${i + 1}`;
    if (!q.prompt || !q.prompt.trim()) return { ok: false as const, reason: `${n}: the question is empty.` };
    if (q.prompt.trim().length > QUESTION_MAX) return { ok: false as const, reason: `${n}: keep the question under ${QUESTION_MAX} characters so it fits the screen.` };
    if (q.qtype && q.qtype !== "mcq" && q.qtype !== "tf") return { ok: false as const, reason: `${n}: unknown question type.` };
    if (!Array.isArray(q.options) || q.options.length < OPTIONS_MIN)
      return { ok: false as const, reason: `${n}: needs at least ${OPTIONS_MIN} answers.` };
    if (q.qtype === "tf" && q.options.length !== 2) return { ok: false as const, reason: `${n}: true/false has exactly 2 answers.` };
    if (q.options.length > OPTIONS_MAX) return { ok: false as const, reason: `${n}: at most ${OPTIONS_MAX} answers.` };
    if (q.options.some((o) => !String(o).trim()))
      return { ok: false as const, reason: `${n}: an answer is blank.` };
    if (q.options.some((o) => String(o).trim().length > OPTION_MAX))
      return { ok: false as const, reason: `${n}: keep each answer under ${OPTION_MAX} characters.` };
    if (new Set(q.options.map((o) => String(o).trim().toLowerCase())).size !== q.options.length)
      return { ok: false as const, reason: `${n}: two answers are the same.` };
    if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= q.options.length)
      return { ok: false as const, reason: `${n}: mark which answer is right.` };
    if (q.timeLimit != null && !isTimeLimit(q.timeLimit))
      return { ok: false as const, reason: `${n}: timer must be one of ${TIME_LIMITS.join(", ")} seconds.` };
    if ((q.explanation || "").trim().length > EXPLANATION_MAX)
      return { ok: false as const, reason: `${n}: keep the explanation under ${EXPLANATION_MAX} characters.` };
  }
  const mode: QuizMode = input.mode === "live" || input.mode === "both" ? input.mode : "self";
  const scoring: QuizScoring = input.scoring === "accuracy" ? "accuracy" : "speed";
  const serveCount = input.serveCount == null || input.serveCount === 0 ? null : Math.round(Number(input.serveCount));
  if (serveCount !== null && (!Number.isInteger(serveCount) || serveCount < 1 || serveCount > questions.length))
    return { ok: false as const, reason: `Questions per player must be between 1 and ${questions.length}.` };
  const maxRuns = input.maxRuns == null ? 3 : Math.round(Number(input.maxRuns));
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 20) return { ok: false as const, reason: "Tries per day must be 1 to 20." };
  const nextDelay = input.nextDelay == null ? DEFAULT_NEXT_DELAY : Number(input.nextDelay);
  if (!isNextDelay(nextDelay)) return { ok: false as const, reason: `The countdown between questions must be one of ${NEXT_DELAYS.join(", ")} seconds.` };

  return { ok: true as const, title, questions, mode, scoring, serveCount, maxRuns, nextDelay };
}

export async function createQuiz(input: CreateQuizInput): Promise<CreateQuizResult> {
  const v = validateQuiz(input);
  if (!v.ok) return v;
  const { title, questions, mode, scoring, serveCount, maxRuns, nextDelay } = v;
  const passPct = Math.min(100, Math.max(1, Math.round(input.passPct ?? 70)));
  const gates = !!input.gatesClaims && !!input.poolId;
  const quizId = newId("qz");
  const ts = now();

  const tx = await db().transaction("write");
  try {
    // One gating quiz per pool: clear any previous gate, and flip the pool into
    // quiz claim-mode. (claim_mode is a free TEXT value — no schema change.)
    if (gates && input.poolId) {
      await tx.execute({
        sql: `UPDATE quizzes SET gates_claims = 0 WHERE pool_id = ? AND gates_claims = 1`,
        args: [input.poolId],
      });
    }

    await tx.execute({
      sql: `INSERT INTO quizzes (id, pool_id, title, description, pass_pct, gates_claims, status, mode, scoring, serve_count, max_runs, next_delay, created_at)
            VALUES (?,?,?,?,?,?, 'active', ?,?,?,?,?, ?)`,
      args: [quizId, input.poolId ?? null, title, (input.description || "").trim() || null, passPct, gates ? 1 : 0,
             mode, scoring, serveCount, maxRuns, nextDelay, ts],
    });

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      await tx.execute({
        sql: `INSERT INTO quiz_questions (id, quiz_id, position, prompt, options, correct_index, explanation, qtype, time_limit)
              VALUES (?,?,?,?,?,?,?,?,?)`,
        args: [newId("qq"), quizId, i, q.prompt.trim(), JSON.stringify(q.options.map((o) => String(o).trim())),
               q.correctIndex, (q.explanation || "").trim() || null, q.qtype === "tf" ? "tf" : "mcq",
               q.timeLimit != null ? Number(q.timeLimit) : q.qtype === "tf" ? DEFAULT_TF_TIME_LIMIT : DEFAULT_TIME_LIMIT],
      });
    }

    if (gates && input.poolId) {
      await tx.execute({ sql: `UPDATE pools SET claim_mode = 'quiz' WHERE id = ?`, args: [input.poolId] });
    }

    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
  return { ok: true, quizId };
}

/** Play payload — questions WITHOUT correct answers or explanations. */
export async function getQuizForPlay(quizId: string) {
  const qz = await db().execute({ sql: `SELECT * FROM quizzes WHERE id = ?`, args: [quizId] });
  const quiz = qz.rows[0] as any;
  if (!quiz) return null;
  const qs = await db().execute({
    sql: `SELECT id, position, prompt, options FROM quiz_questions WHERE quiz_id = ? ORDER BY position ASC`,
    args: [quizId],
  });
  return {
    id: quiz.id,
    pool_id: quiz.pool_id,
    title: quiz.title,
    description: quiz.description,
    pass_pct: Number(quiz.pass_pct),
    gates_claims: Number(quiz.gates_claims) === 1,
    status: quiz.status,
    questions: (qs.rows as any[]).map((q) => ({
      id: q.id,
      prompt: q.prompt,
      options: JSON.parse(q.options) as string[],
    })),
  };
}

/**
 * Public facts about a quiz for its start screen: no questions, so nobody can
 * look answers up before the clock starts (players get one question at a time
 * from a run or a live game).
 */
export async function getQuizInfo(quizId: string) {
  const qz = await db().execute({
    sql: `SELECT q.*, (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS n,
                 (SELECT SUM(time_limit) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS secs
          FROM quizzes q WHERE q.id = ?`,
    args: [quizId],
  });
  const q = qz.rows[0] as any;
  if (!q) return null;
  const pool = Number(q.n);
  const served = q.serve_count != null ? Math.min(pool, Number(q.serve_count)) : pool;
  return {
    id: String(q.id),
    pool_id: q.pool_id ? String(q.pool_id) : null,
    title: String(q.title),
    description: q.description ? String(q.description) : null,
    pass_pct: Number(q.pass_pct),
    gates_claims: Number(q.gates_claims) === 1,
    status: String(q.status),
    mode: String(q.mode ?? "self") as QuizMode,
    scoring: String(q.scoring ?? "accuracy") as QuizScoring,
    questions: served,
    questionPool: pool,
    maxRuns: Number(q.max_runs ?? 3),
    /** Seconds between questions; 0 = press Next. */
    nextDelay: isNextDelay(Number(q.next_delay)) ? Number(q.next_delay) : DEFAULT_NEXT_DELAY,
    /** Rough length, for "about 3 minutes". */
    approxSeconds: pool ? Math.round((Number(q.secs) / pool) * served) : 0,
  };
}

export interface GradeResult {
  score: number;
  total: number;
  passed: boolean;
  pass_pct: number;
  results: { questionId: string; correctIndex: number; yourIndex: number | null; correct: boolean; explanation: string | null }[];
  // Present only when the attempt passed AND the quiz gates a pool's claims.
  token?: string;
  poolId?: string;
}

/**
 * Grade an attempt. `answers` maps question id -> chosen option index.
 * Stores the attempt; if it passed and the quiz gates a pool, the returned token
 * is a single-use ticket the claim flow consumes.
 */
export async function gradeAttempt(
  quizId: string,
  answers: Record<string, number>,
  ip: string
): Promise<GradeResult | null> {
  const qz = await db().execute({ sql: `SELECT * FROM quizzes WHERE id = ?`, args: [quizId] });
  const quiz = qz.rows[0] as any;
  if (!quiz) return null;

  const qs = await db().execute({
    sql: `SELECT id, correct_index, explanation FROM quiz_questions WHERE quiz_id = ? ORDER BY position ASC`,
    args: [quizId],
  });
  const questions = qs.rows as any[];
  const total = questions.length;
  let score = 0;
  const results = questions.map((q) => {
    const your = answers[q.id];
    const yourIndex = Number.isInteger(your) ? Number(your) : null;
    const correct = yourIndex === Number(q.correct_index);
    if (correct) score++;
    return {
      questionId: String(q.id),
      correctIndex: Number(q.correct_index),
      yourIndex,
      correct,
      explanation: q.explanation ?? null,
    };
  });

  const passPct = Number(quiz.pass_pct);
  const passed = total > 0 && (score / total) * 100 >= passPct;
  const gates = Number(quiz.gates_claims) === 1 && !!quiz.pool_id;
  const token = newAttemptToken();
  const ts = now();

  await db().execute({
    sql: `INSERT INTO quiz_attempts (id, quiz_id, pool_id, token, score, total, passed, ip_hash, created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`,
    args: [newId("qa"), quizId, quiz.pool_id ?? null, token, score, total, passed ? 1 : 0,
           pseudonymize(ip), ts],
  });

  const out: GradeResult = { score, total, passed, pass_pct: passPct, results };
  if (passed && gates) { out.token = token; out.poolId = String(quiz.pool_id); }
  return out;
}

/** The gating quiz for a pool (gates_claims=1), or null. */
export async function getGatingQuiz(poolId: string) {
  const r = await db().execute({
    sql: `SELECT id, title, pass_pct FROM quizzes WHERE pool_id = ? AND gates_claims = 1 AND status = 'active' LIMIT 1`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  return row ? { id: String(row.id), title: String(row.title), pass_pct: Number(row.pass_pct) } : null;
}

/**
 * Consume a passing quiz token inside the claim transaction (quiz-gated claims).
 * Single-use: marks the attempt redeemed by the claim. `tx` is the open claim
 * write-transaction so consume + claim insert commit atomically.
 */
/**
 * What a quiz pass pays, or why it can't claim. A live prize game stores each
 * player's prize on the pass (`reward`); otherwise a passing attempt pays the
 * pool's amount per claim (`amount: null`).
 */
export async function attemptPrize(
  client: any, poolId: string, token: string
): Promise<{ ok: true; id: string; amount: string | null } | { ok: false; reason: string }> {
  if (!token) return { ok: false, reason: "A passing quiz attempt is required." };
  const r = await client.execute({
    sql: `SELECT a.id, a.passed, a.redeemed_at, a.reward
          FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id
          WHERE a.token = ? AND q.pool_id = ? AND q.gates_claims = 1`,
    args: [token, poolId],
  });
  const row = r.rows[0] as any;
  if (!row) return { ok: false, reason: "Invalid quiz pass." };
  if (row.redeemed_at) return { ok: false, reason: "This quiz pass was already used." };
  if (row.reward != null) {
    if (toZat(String(row.reward)) <= 0n) return { ok: false, reason: "This game's prizes went to other players." };
    return { ok: true, id: String(row.id), amount: String(row.reward) };
  }
  if (Number(row.passed) !== 1) return { ok: false, reason: "That attempt did not pass." };
  return { ok: true, id: String(row.id), amount: null };
}

export async function consumeAttemptToken(
  tx: any, poolId: string, token: string, claimId: string
): Promise<{ ok: boolean; reason?: string; amount?: string | null }> {
  const prize = await attemptPrize(tx, poolId, token);
  if (!prize.ok) return { ok: false, reason: prize.reason };
  const row = { id: prize.id };
  await tx.execute({
    sql: `UPDATE quiz_attempts SET redeemed_by = ?, redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL`,
    args: [claimId, now(), row.id],
  });
  return { ok: true, amount: prize.amount };
}

/** Library listing (global quizzes by default; or a pool's quizzes). */
export async function listQuizzes(opts: { poolId?: string | null; globalOnly?: boolean } = {}) {
  let sql = `SELECT q.id, q.pool_id, q.title, q.description, q.pass_pct, q.gates_claims, q.status, q.created_at,
                    q.mode, q.scoring, q.serve_count, q.max_runs, q.next_delay,
                    (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS questions
             FROM quizzes q`;
  const args: any[] = [];
  if (opts.globalOnly) {
    sql += ` WHERE q.pool_id IS NULL AND q.status = 'active'`;
  } else if (opts.poolId) {
    sql += ` WHERE q.pool_id = ?`;
    args.push(opts.poolId);
  }
  sql += ` ORDER BY q.created_at DESC`;
  const r = await db().execute({ sql, args });
  return (r.rows as any[]).map((q) => ({
    id: q.id, pool_id: q.pool_id, title: q.title, description: q.description,
    pass_pct: Number(q.pass_pct), gates_claims: Number(q.gates_claims) === 1,
    status: q.status, questions: Number(q.questions), created_at: Number(q.created_at),
    mode: String(q.mode ?? "self"), scoring: String(q.scoring ?? "accuracy"),
    serve_count: q.serve_count == null ? null : Number(q.serve_count), max_runs: Number(q.max_runs ?? 3),
    next_delay: q.next_delay == null ? DEFAULT_NEXT_DELAY : Number(q.next_delay),
  }));
}
