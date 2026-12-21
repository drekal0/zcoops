// Live hosted quiz games. The organizer's screen runs the game on a projector;
// players answer on their phones. Everyone polls (about once a second), which
// works on Vercel's serverless functions and on weak networks.
//
// The server owns everything that matters for money:
//  - the clock: a question closes on its own timer, whatever the host's laptop does
//  - the answer key: the host screen only gets the right answer and the answer
//    counts at the reveal, so the projector never gives it away early
//  - scoring: points are computed from server-measured time (scoring.ts)
//  - who passed: claim passes are minted once, when the game ends
//
// Joining: a 6-digit game PIN, and (by default) a 4-digit room code shown on
// the projector that changes every 10 seconds, so only people who can see the
// screen can join. A PIN shared in a group chat is not enough.
import { createHash, createHmac, randomBytes, randomInt } from "crypto";
import { db } from "@/lib/db";
import { newAttemptToken, newId } from "@/lib/ids";
import { pseudonymize } from "@/lib/hash";
import { fromZat, toZat } from "@/lib/zat";
import { feeEstimateZat, fundingEnforced, poolFunding } from "./ledger";
import { allocate, checkRule, describeRule, maxPayout, parseRule, type RewardRule } from "./rewards";
import {
  CLOSE_GRACE_MS, DEFAULT_NEXT_DELAY, DEFAULT_TIME_LIMIT, isNextDelay, isTimeLimit, MAX_POINTS, passTarget, passes, pointsFor,
} from "./scoring";

export const ROOM_CODE_WINDOW_MS = 10_000;
export const MAX_PLAYERS = 300;
export const LEADERBOARD_SIZE = 5;
export const NICK_MIN = 2;
export const NICK_MAX = 20;

type Plan = { qid: string; order: number[] }[];
type State = "lobby" | "question" | "reveal" | "scores" | "finished";
export type LiveError = { ok: false; status: number; error: string };
const fail = (status: number, error: string): LiveError => ({ ok: false, status, error });

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const secs = (ms: number) => Math.floor(ms / 1000);

function shuffled<T>(a: T[]): T[] {
  const out = a.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// --- Nicknames -----------------------------------------------------------------

const ADJ = ["Shielded", "Swift", "Quiet", "Brave", "Lucky", "Golden", "Nimble", "Clever", "Steady", "Bright",
  "Private", "Calm", "Bold", "Keen", "Sunny", "Gentle", "Rapid", "Wise", "Merry", "Cosmic"];
const ANIMAL = ["Heron", "Zebra", "Okapi", "Ibis", "Gazelle", "Lion", "Sunbird", "Pangolin", "Kudu", "Hornbill",
  "Cheetah", "Gecko", "Meerkat", "Oryx", "Lemur", "Falcon", "Tortoise", "Hyrax", "Serval", "Weaver"];

export function randomNickname(): string {
  return `${ADJ[randomInt(ADJ.length)]} ${ANIMAL[randomInt(ANIMAL.length)]}`;
}

// A short block list; the host can also remove anyone from the lobby.
const BLOCKED = /(fuck|shit|bitch|cunt|nigg|fag|rape|porn|dick|pussy|whore|slut|nazi|hitler)/i;

export function checkNickname(raw: unknown): { ok: true; nickname: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) {
    return { ok: true, nickname: randomNickname() };
  }
  if (typeof raw !== "string") return { ok: false, error: "Nickname must be text." };
  const n = raw.trim().replace(/\s+/g, " ");
  if (n.length < NICK_MIN || n.length > NICK_MAX) return { ok: false, error: `Nicknames are ${NICK_MIN} to ${NICK_MAX} characters.` };
  if (!/^[\p{L}\p{N} ._-]+$/u.test(n)) return { ok: false, error: "Use letters, numbers, spaces, dots, dashes or underscores." };
  if (BLOCKED.test(n.replace(/[\s._-]/g, ""))) return { ok: false, error: "Please pick a different nickname." };
  return { ok: true, nickname: n };
}

// --- Room code -------------------------------------------------------------------

export function roomCodeAt(secret: string, nowMs: number): string {
  const w = Math.floor(nowMs / ROOM_CODE_WINDOW_MS);
  const h = createHmac("sha256", secret).update(String(w)).digest();
  return String(h.readUInt32BE(0) % 10000).padStart(4, "0");
}

/** The current code, or the one just before it (it may have changed mid-typing). */
function roomCodeOk(secret: string, code: unknown, nowMs: number): boolean {
  if (typeof code !== "string" || !/^\d{4}$/.test(code)) return false;
  return code === roomCodeAt(secret, nowMs) || code === roomCodeAt(secret, nowMs - ROOM_CODE_WINDOW_MS);
}

// --- Loading -----------------------------------------------------------------------

async function loadSession(id: string) {
  const r = await db().execute({ sql: `SELECT * FROM live_sessions WHERE id = ?`, args: [id] });
  return (r.rows[0] as any) ?? null;
}

async function loadQuiz(id: string) {
  const r = await db().execute({ sql: `SELECT * FROM quizzes WHERE id = ?`, args: [id] });
  return (r.rows[0] as any) ?? null;
}

async function loadQuestion(qid: string) {
  const r = await db().execute({
    sql: `SELECT id, prompt, options, correct_index, explanation, qtype, time_limit FROM quiz_questions WHERE id = ?`,
    args: [qid],
  });
  return (r.rows[0] as any) ?? null;
}

const limitOf = (q: any) => (isTimeLimit(Number(q?.time_limit)) ? Number(q.time_limit) : DEFAULT_TIME_LIMIT);
/** This game's timer for a question: the host's override for the game, else the question's own. */
const limitFor = (s: any, q: any) => (s?.time_limit != null && isTimeLimit(Number(s.time_limit)) ? Number(s.time_limit) : limitOf(q));
/** Seconds between questions in this game; 0 means the host presses Next. */
const delayOf = (s: any) => (isNextDelay(Number(s?.next_delay)) ? Number(s.next_delay) : DEFAULT_NEXT_DELAY);

// --- Prizes ------------------------------------------------------------------------
/** ZEC prizes apply when the quiz unlocks claims from a pool. */
const rewardsOn = (quiz: any) => !!quiz?.pool_id && Number(quiz.gates_claims) === 1;

async function loadPool(id: string) {
  const r = await db().execute({ sql: `SELECT * FROM pools WHERE id = ?`, args: [id] });
  return (r.rows[0] as any) ?? null;
}

/**
 * Can the pool pay the most this game could pay out with `players` in it?
 * Checks the ledger (when the wallet keeps one) and the pool's max claims.
 */
async function prizeCheck(quiz: any, rule: RewardRule, players: number) {
  const pool = await loadPool(String(quiz.pool_id));
  const flat = String(pool?.amount_per_claim ?? "0");
  const worst = maxPayout(rule, players, flat);
  const used = Number(((await db().execute({
    sql: `SELECT COUNT(*) AS n FROM claims WHERE pool_id = ? AND status IN ('queued','sending','sent','unknown')`, args: [quiz.pool_id],
  })).rows[0] as any).n);
  const claimsLeft = Math.max(0, Number(pool?.max_claims ?? 0) - used);
  const enforced = fundingEnforced();
  let availableZat: bigint | null = null, shortZat = 0n;
  if (enforced && worst.zat > 0n) { // a game that pays nothing needs no funding (not even fee headroom)
    const f = await poolFunding(String(quiz.pool_id));
    // What's free after queued claims, minus fees for those plus this game's winners.
    availableZat = f.availableZat - f.queuedZat - feeEstimateZat(f.queuedCount + worst.winners);
    if (availableZat < worst.zat) shortZat = worst.zat - availableZat;
  }
  return {
    pool, flat, worst, claimsLeft, enforced, availableZat, shortZat,
    problem: !pool || pool.status !== "active" ? "The pool isn't active yet."
      : shortZat > 0n ? `The pool needs ${fromZat(shortZat)} ZEC more to cover these prizes. Use Fund pool, then start once it arrives.`
      : worst.winners > claimsLeft ? `The pool allows only ${claimsLeft} more claim${claimsLeft === 1 ? "" : "s"}, but up to ${worst.winners} players could win. Raise the pool's max claims or pick fewer winners.`
      : null,
  };
}

/** The state everyone sees: a question whose time is up is already a reveal. */
/**
 * The game's timeline, worked out from the clock so it runs itself:
 *   question open  -> opened_ms
 *   answers close  -> opened_ms + limit + CLOSE_GRACE_MS   (the reveal starts)
 *   next question  -> close + next_delay seconds           (or the podium after the last one)
 * next_delay 0 turns the countdown off: the reveal stays until the host presses Next.
 * An early reveal by the host shifts opened_ms so the same formula holds (answers
 * are closed by then, so opened_ms isn't needed for scoring any more).
 * The leaderboard ("scores") pauses the countdown until the host presses Next.
 * Advancing is a conditional UPDATE, so many phones polling at once move it once.
 */
function closeAt(s: any, q: any): number {
  return Number(s.opened_ms) + limitFor(s, q) * 1000 + CLOSE_GRACE_MS;
}

async function effective(s: any, nowMs: number): Promise<{ s: any; state: State; q: any | null; plan: Plan; nextAt: number | null }> {
  const plan: Plan = JSON.parse(String(s.plan));
  for (let step = 0; step < 2; step++) {
    const idx = Number(s.q_index);
    const q = idx >= 0 && idx < plan.length ? await loadQuestion(plan[idx].qid) : null;
    let state = String(s.state) as State;
    let nextAt: number | null = null;
    if ((state === "question" || state === "reveal") && q && s.opened_ms != null) {
      const close = closeAt(s, q);
      if (state === "question" && nowMs >= close) state = "reveal";
      if (state === "reveal" && delayOf(s) > 0) {
        nextAt = close + delayOf(s) * 1000;
        if (nowMs >= nextAt && step === 0) {
          const t = secs(nowMs);
          if (idx + 1 >= plan.length) {
            const r = await db().execute({
              sql: `UPDATE live_sessions SET state = 'finished', updated_at = ? WHERE id = ? AND q_index = ? AND state IN ('question','reveal')`,
              args: [t, s.id, idx],
            });
            if (r.rowsAffected > 0) await finalize(String(s.id), nowMs);
          } else {
            await db().execute({
              sql: `UPDATE live_sessions SET state = 'question', q_index = ?, opened_ms = ?, updated_at = ?
                    WHERE id = ? AND q_index = ? AND state IN ('question','reveal')`,
              args: [idx + 1, nowMs, t, s.id, idx],
            });
          }
          s = await loadSession(String(s.id));
          continue;
        }
      }
    }
    return { s, state, q, plan, nextAt };
  }
  throw new Error("unreachable");
}

// --- Host --------------------------------------------------------------------------

async function uniquePin(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const pin = String(randomInt(100000, 1000000));
    const r = await db().execute({ sql: `SELECT 1 FROM live_sessions WHERE pin = ? AND state != 'finished'`, args: [pin] });
    if (r.rows.length === 0) return pin;
  }
  throw new Error("could not allocate a game PIN");
}

/** Create a game. The caller has already checked the organizer may host this quiz. */
export async function createSession(quizId: string, opts: { roomCode?: boolean } = {}, nowMs = Date.now()) {
  const quiz = await loadQuiz(quizId);
  if (!quiz || quiz.status !== "active") return fail(404, "Quiz not found.");
  if (String(quiz.mode ?? "self") === "self") return fail(409, "This quiz is self-paced only. Turn on live play in its settings.");
  const qs = await db().execute({
    sql: `SELECT id, options, qtype FROM quiz_questions WHERE quiz_id = ? ORDER BY position ASC`, args: [quizId],
  });
  if (qs.rows.length === 0) return fail(409, "This quiz has no questions yet.");
  const all = qs.rows as any[];
  const want = quiz.serve_count ? Math.min(Number(quiz.serve_count), all.length) : all.length;
  // One shared order per game (the projector and every phone show the same A B C D).
  const plan: Plan = shuffled(all).slice(0, want).map((q) => {
    const n = (JSON.parse(String(q.options)) as string[]).length;
    const natural = Array.from({ length: n }, (_, i) => i);
    return { qid: String(q.id), order: String(q.qtype) === "tf" ? natural : shuffled(natural) };
  });
  const hostKey = randomBytes(24).toString("base64url");
  const id = newId("live");
  const t = secs(nowMs);
  await db().execute({
    sql: `INSERT INTO live_sessions (id, quiz_id, pool_id, pin, host_key_hash, room_secret, room_code, plan, next_delay, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    args: [id, quizId, quiz.pool_id ?? null, await uniquePin(), sha(hostKey), randomBytes(16).toString("hex"),
           opts.roomCode === false ? 0 : 1, JSON.stringify(plan), delayOf(quiz), t, t],
  });
  const s = await loadSession(id);
  return { ok: true as const, sessionId: id, hostKey, pin: String(s.pin) };
}

async function hostSession(id: string, hostKey: string) {
  const s = await loadSession(id);
  if (!s || typeof hostKey !== "string" || sha(hostKey) !== String(s.host_key_hash)) return null;
  return s;
}

export type HostAction = "start" | "reveal" | "scores" | "next" | "end" | "lock" | "unlock" | "kick" | "settings";

export async function hostAct(id: string, hostKey: string, action: HostAction, arg: { playerId?: string; qIndex?: number; timeLimit?: number | null; nextDelay?: number; rewardRule?: unknown } = {}, nowMs = Date.now()) {
  const s0 = await hostSession(id, hostKey);
  if (!s0) return fail(404, "Game not found.");
  const { s, state, q, plan } = await effective(s0, nowMs);
  const idx = Number(s.q_index);
  const t = secs(nowMs);
  const set = async (sql: string, args: any[]) =>
    db().execute({ sql: `UPDATE live_sessions SET ${sql}, updated_at = ? WHERE id = ?`, args: [...args, t, id] });

  if (state === "finished" && action !== "kick") return fail(409, "The game is over.");
  switch (action) {
    case "start": {
      if (state !== "lobby") return fail(409, "The game already started.");
      const quiz = await loadQuiz(String(s.quiz_id));
      if (rewardsOn(quiz)) {
        const n = Number(((await db().execute({ sql: `SELECT COUNT(*) AS n FROM live_players WHERE session_id = ? AND kicked = 0`, args: [id] })).rows[0] as any).n);
        const c = await prizeCheck(quiz, parseRule(s.reward_rule), n);
        if (c.problem) return fail(409, c.problem);
      }
      await set(`state = 'question', q_index = 0, opened_ms = ?`, [nowMs]);
      break;
    }
    case "reveal":
      if (state !== "question" && state !== "reveal") return fail(409, "No question is open.");
      if (state === "question" && q) {
        // Close now: shift the clock so the 5-second countdown starts from this moment.
        await set(`state = 'reveal', opened_ms = ?`, [nowMs - limitFor(s, q) * 1000 - CLOSE_GRACE_MS]);
      }
      break;
    case "scores":
      if (state !== "reveal") return fail(409, "Reveal the answer first.");
      await set(`state = 'scores'`, []);
      break;
    case "next":
      // The countdown may have moved on a moment ago: don't skip a second question.
      if (arg.qIndex != null && Number(arg.qIndex) !== idx) return fail(409, "The game already moved on.");
      if (state !== "reveal" && state !== "scores") return fail(409, "Finish this question first.");
      if (idx + 1 >= plan.length) {
        await set(`state = 'finished'`, []);
        await finalize(id, nowMs);
      } else {
        await set(`state = 'question', q_index = ?, opened_ms = ?`, [idx + 1, nowMs]);
      }
      break;
    case "end":
      if (state === "lobby") await set(`state = 'finished', q_index = -1`, []);
      else await set(`state = 'finished'`, []);
      await finalize(id, nowMs);
      break;
    case "lock":
      await set(`locked = 1`, []);
      break;
    case "unlock":
      await set(`locked = 0`, []);
      break;
    case "settings": {
      if (arg.timeLimit === undefined && arg.nextDelay === undefined && arg.rewardRule === undefined) {
        return fail(400, "Nothing to change.");
      }
      // The question timer is set before the game starts; the countdown can change any time.
      if (arg.timeLimit !== undefined) {
        if (state !== "lobby") return fail(409, "Set the question timer before starting the game.");
        if (arg.timeLimit !== null && !isTimeLimit(Number(arg.timeLimit))) return fail(400, "Pick one of the timer options.");
        await set(`time_limit = ?`, [arg.timeLimit === null ? null : Number(arg.timeLimit)]);
      }
      if (arg.nextDelay !== undefined) {
        if (!isNextDelay(Number(arg.nextDelay))) return fail(400, "Pick one of the countdown options.");
        await set(`next_delay = ?`, [Number(arg.nextDelay)]);
      }
      if (arg.rewardRule !== undefined) {
        // The sharing formula is fixed once the game starts, so nobody plays under one rule and is paid under another.
        if (state !== "lobby") return fail(409, "Prizes are locked once the game starts.");
        if (!rewardsOn(await loadQuiz(String(s.quiz_id)))) return fail(409, "This quiz doesn't pay out ZEC. Attach it to a pool and turn on Gate claims.");
        const r = checkRule(arg.rewardRule);
        if (!r.ok) return fail(400, r.error);
        await set(`reward_rule = ?`, [JSON.stringify(r.rule)]);
      }
      break;
    }
    case "kick":
      if (!arg.playerId) return fail(400, "playerId is required.");
      await db().execute({ sql: `UPDATE live_players SET kicked = 1 WHERE id = ? AND session_id = ?`, args: [arg.playerId, id] });
      break;
    default:
      return fail(400, "Unknown action.");
  }
  return { ok: true as const };
}

/** Mint each player's attempt (and claim pass if they passed a gating quiz). Idempotent. */
async function finalize(id: string, nowMs: number) {
  const s = await loadSession(id);
  const quiz = await loadQuiz(String(s.quiz_id));
  const plan: Plan = JSON.parse(String(s.plan));
  // Questions actually played (a host may end early).
  const played = Math.max(0, Math.min(plan.length, Number(s.q_index) + 1));
  const speed = String(quiz.scoring) === "speed";
  const passedOf = (p: any) => played > 0 && (speed
    ? passes(Number(p.points), played, Number(quiz.pass_pct))
    : (Number(p.correct) / played) * 100 >= Number(quiz.pass_pct));
  // Prizes: every remaining player, in final rank order, through the game's sharing formula.
  let prizes: Map<string, bigint> | null = null;
  if (rewardsOn(quiz)) {
    const ranked = (await playersOf(id)).map((p) => ({ id: String(p.id), points: Number(p.points), passed: passedOf(p) }));
    const pool = await loadPool(String(quiz.pool_id));
    prizes = allocate(parseRule(s.reward_rule), ranked, String(pool?.amount_per_claim ?? "0"));
  }
  const players = await db().execute({
    sql: `SELECT id, points, correct, ip_hash FROM live_players WHERE session_id = ? AND kicked = 0 AND attempt_id IS NULL`, args: [id],
  });
  for (const p of players.rows as any[]) {
    const passed = passedOf(p);
    const prize = prizes ? fromZat(prizes.get(String(p.id)) ?? 0n) : null;
    const attemptId = newId("qa");
    // Claim the binding first, so a racing second finalize never mints twice.
    const claim = await db().execute({
      sql: `UPDATE live_players SET attempt_id = ? WHERE id = ? AND attempt_id IS NULL`, args: [attemptId, p.id],
    });
    if (claim.rowsAffected === 0) continue;
    await db().execute({
      sql: `INSERT INTO quiz_attempts (id, quiz_id, pool_id, token, score, total, passed, ip_hash, reward, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?)`,
      args: [attemptId, String(quiz.id), quiz.pool_id ?? null, newAttemptToken(),
             speed ? Number(p.points) : Number(p.correct), speed ? played * MAX_POINTS : played,
             passed ? 1 : 0, p.ip_hash ?? null, prize, secs(nowMs)],
    });
  }
}

async function playersOf(id: string) {
  const r = await db().execute({
    // Ties on points go to whoever was faster on their right answers.
    sql: `SELECT p.id, p.nickname, p.points, p.correct, p.streak, p.attempt_id,
                 (SELECT COALESCE(SUM(a.elapsed_ms), 0) FROM live_answers a WHERE a.player_id = p.id AND a.correct = 1) AS speed_ms
          FROM live_players p WHERE p.session_id = ? AND p.kicked = 0
          ORDER BY p.points DESC, speed_ms ASC, p.joined_at ASC`,
    args: [id],
  });
  return r.rows as any[];
}

async function answersFor(id: string, idx: number) {
  const r = await db().execute({
    sql: `SELECT player_id, choice, points, correct FROM live_answers WHERE session_id = ? AND q_index = ?`, args: [id, idx],
  });
  return r.rows as any[];
}

function questionOut(q: any, item: { order: number[] }, s: any, state: State, nowMs: number) {
  const options = JSON.parse(String(q.options)) as string[];
  const limit = limitFor(s, q);
  return {
    prompt: String(q.prompt),
    options: item.order.map((o) => options[o]),
    qtype: String(q.qtype ?? "mcq"),
    timeLimit: limit,
    remainingMs: state === "question" ? Math.max(0, limit * 1000 - (nowMs - Number(s.opened_ms))) : 0,
  };
}

/** Everything the host screen draws. The answer key appears only from the reveal on. */
export async function hostView(id: string, hostKey: string, nowMs = Date.now()) {
  const s0 = await hostSession(id, hostKey);
  if (!s0) return fail(404, "Game not found.");
  const quiz = await loadQuiz(String(s0.quiz_id));
  const { s, state, q, plan, nextAt } = await effective(s0, nowMs);
  const idx = Number(s.q_index);
  const players = await playersOf(id);
  const out: any = {
    ok: true,
    state,
    pin: String(s.pin),
    title: String(quiz.title),
    locked: Number(s.locked) === 1,
    qIndex: idx,
    total: plan.length,
    scoring: String(quiz.scoring),
    passPct: Number(quiz.pass_pct),
    players: players.map((p) => ({ id: String(p.id), nickname: String(p.nickname), points: Number(p.points), streak: Number(p.streak) })),
  };
  if (Number(s.room_code) === 1 && state !== "finished") {
    out.roomCode = roomCodeAt(String(s.room_secret), nowMs);
    out.roomCodeChangesInMs = ROOM_CODE_WINDOW_MS - (nowMs % ROOM_CODE_WINDOW_MS);
  }
  if (q && state !== "lobby") {
    const item = plan[idx];
    out.question = questionOut(q, item, s, state, nowMs);
    const ans = await answersFor(id, idx);
    out.answered = ans.map((a) => String(a.player_id));
    if (state !== "question") {
      const counts = item.order.map(() => 0);
      for (const a of ans) if (a.choice !== null) counts[item.order.indexOf(Number(a.choice))]++;
      out.reveal = {
        correctChoice: item.order.indexOf(Number(q.correct_index)),
        counts,
        explanation: q.explanation ? String(q.explanation) : null,
      };
    }
  }
  if (nextAt != null) out.nextInMs = Math.max(0, nextAt - nowMs);
  out.settings = { timeLimit: s.time_limit == null ? null : Number(s.time_limit), nextDelay: delayOf(s) };
  if (rewardsOn(quiz)) {
    const rule = parseRule(s.reward_rule);
    const c = await prizeCheck(quiz, rule, players.length);
    out.rewards = {
      rule,
      summary: describeRule(rule, c.flat),
      flatAmount: c.flat,
      needZec: fromZat(c.worst.zat),
      winnersMax: c.worst.winners,
      enforced: c.enforced,
      availableZec: c.availableZat == null ? null : fromZat(c.availableZat < 0n ? 0n : c.availableZat),
      shortZec: c.shortZat > 0n ? fromZat(c.shortZat) : null,
      claimsLeft: c.claimsLeft,
      problem: state === "lobby" ? c.problem : null,
      poolId: String(quiz.pool_id),
      depositAddress: c.pool?.deposit_address ? String(c.pool.deposit_address) : null,
      network: c.pool?.network ? String(c.pool.network) : null,
    };
  }
  if (state === "finished" && rewardsOn(quiz)) {
    // Each player's prize, from the passes minted at the end.
    const r = await db().execute({
      sql: `SELECT p.id, a.reward FROM live_players p JOIN quiz_attempts a ON a.id = p.attempt_id WHERE p.session_id = ?`, args: [id],
    });
    const prize = new Map((r.rows as any[]).map((x) => [String(x.id), x.reward == null ? null : String(x.reward)]));
    out.players = out.players.map((p: any) => ({ ...p, prize: prize.get(p.id) ?? null }));
    out.paidCount = [...prize.values()].filter((z) => z != null && toZat(z) > 0n).length;
  }
  if (state === "scores" || state === "finished") out.leaderboard = out.players.slice(0, LEADERBOARD_SIZE);
  if (state === "finished") {
    const played = Math.max(0, Math.min(plan.length, idx + 1));
    out.passPoints = passTarget(played, Number(quiz.pass_pct));
    const r = await db().execute({
      sql: `SELECT COUNT(*) AS n FROM live_players p JOIN quiz_attempts a ON a.id = p.attempt_id WHERE p.session_id = ? AND a.passed = 1`,
      args: [id],
    });
    out.passedCount = Number((r.rows[0] as any).n);
  }
  return out;
}

// --- Players -------------------------------------------------------------------------

/** Find an open game by PIN (for the join screen). */
export async function findByPin(pin: string) {
  if (!/^\d{6}$/.test(String(pin))) return null;
  const r = await db().execute({
    sql: `SELECT s.id, s.room_code, s.locked, s.state, q.title FROM live_sessions s JOIN quizzes q ON q.id = s.quiz_id
          WHERE s.pin = ? AND s.state != 'finished' ORDER BY s.created_at DESC LIMIT 1`,
    args: [String(pin)],
  });
  const s = r.rows[0] as any;
  return s ? { sessionId: String(s.id), title: String(s.title), needsRoomCode: Number(s.room_code) === 1, locked: Number(s.locked) === 1 } : null;
}

export async function joinSession(pin: string, nickname: unknown, roomCode: unknown, ip: string, nowMs = Date.now()) {
  const found = await findByPin(pin);
  if (!found) return fail(404, "No open game with that PIN.");
  const s = await loadSession(found.sessionId);
  if (Number(s.locked) === 1) return fail(423, "The host has locked this game.");
  // Prize games close joining at Start: the prize budget was checked for the players in the lobby.
  if (String(s.state) !== "lobby" && rewardsOn(await loadQuiz(String(s.quiz_id)))) {
    return fail(409, "This game already started. Prize games can only be joined from the lobby.");
  }
  if (Number(s.room_code) === 1 && !roomCodeOk(String(s.room_secret), roomCode, nowMs)) {
    return fail(403, "That room code doesn't match. Use the 4-digit code on the screen right now.");
  }
  const count = await db().execute({ sql: `SELECT COUNT(*) AS n FROM live_players WHERE session_id = ? AND kicked = 0`, args: [s.id] });
  if (Number((count.rows[0] as any).n) >= MAX_PLAYERS) return fail(409, "This game is full.");

  const nick = checkNickname(nickname);
  if (!nick.ok) return fail(400, nick.error);
  const token = randomBytes(24).toString("base64url");
  const playerId = newId("plr");
  // A taken nickname gets a number: "Swift Heron 2".
  for (let n = 1; n < 50; n++) {
    const name = n === 1 ? nick.nickname : `${nick.nickname.slice(0, NICK_MAX - 3)} ${n}`;
    try {
      await db().execute({
        sql: `INSERT INTO live_players (id, session_id, nickname, token_hash, ip_hash, joined_at) VALUES (?,?,?,?,?,?)`,
        args: [playerId, String(s.id), name, sha(token), pseudonymize(ip), secs(nowMs)],
      });
      return { ok: true as const, sessionId: String(s.id), playerId, token, nickname: name };
    } catch (e: any) {
      if (!/UNIQUE/i.test(String(e?.message ?? e))) throw e;
    }
  }
  return fail(409, "Please pick a different nickname.");
}

async function player(id: string, token: string) {
  if (typeof token !== "string" || !token) return null;
  const r = await db().execute({
    sql: `SELECT * FROM live_players WHERE session_id = ? AND token_hash = ?`, args: [id, sha(token)],
  });
  return (r.rows[0] as any) ?? null;
}

export async function answerLive(id: string, token: string, qIndex: number, choice: number | null, nowMs = Date.now()) {
  const p = await player(id, token);
  if (!p) return fail(404, "You're not in this game.");
  if (Number(p.kicked) === 1) return fail(403, "The host removed you from this game.");
  const { s, state, q, plan } = await effective(await loadSession(id), nowMs);
  if (state !== "question" || Number(s.q_index) !== qIndex || !q) return fail(409, "This question is closed.");
  const item = plan[qIndex];
  const valid = choice !== null && Number.isInteger(choice) && choice >= 0 && choice < item.order.length;
  if (!valid) return fail(400, "Pick one of the answers.");
  const original = item.order[choice as number];
  const correct = original === Number(q.correct_index);
  const elapsed = nowMs - Number(s.opened_ms);
  const quiz = await loadQuiz(String(s.quiz_id));
  const pts = String(quiz.scoring) === "speed" ? pointsFor(correct, elapsed, limitFor(s, q)) : correct ? MAX_POINTS : 0;
  try {
    await db().execute({
      sql: `INSERT INTO live_answers (session_id, player_id, q_index, choice, elapsed_ms, points, correct) VALUES (?,?,?,?,?,?,?)`,
      args: [id, String(p.id), qIndex, original, elapsed, pts, correct ? 1 : 0],
    });
  } catch (e: any) {
    if (/UNIQUE|PRIMARY/i.test(String(e?.message ?? e))) return fail(409, "You already answered this question.");
    throw e;
  }
  await db().execute({
    sql: `UPDATE live_players SET points = points + ?, correct = correct + ?,
            streak = CASE WHEN ? = 1 THEN streak + 1 ELSE 0 END WHERE id = ?`,
    args: [pts, correct ? 1 : 0, correct ? 1 : 0, String(p.id)],
  });
  // The phone learns right/wrong only at the reveal, like everyone else.
  return { ok: true as const, locked: true };
}

/** Everything a phone draws. */
export async function playerView(id: string, token: string, nowMs = Date.now()) {
  const p = await player(id, token);
  if (!p) return fail(404, "You're not in this game.");
  if (Number(p.kicked) === 1) return { ok: true as const, state: "removed" as const };
  const s0 = await loadSession(id);
  const quiz = await loadQuiz(String(s0.quiz_id));
  const { s, state, q, plan, nextAt } = await effective(s0, nowMs);
  const idx = Number(s.q_index);
  const fresh = (await db().execute({ sql: `SELECT points, correct, streak, attempt_id FROM live_players WHERE id = ?`, args: [p.id] })).rows[0] as any;
  const out: any = {
    ok: true, state, nickname: String(p.nickname), points: Number(fresh.points), streak: Number(fresh.streak),
    qIndex: idx, total: plan.length, title: String(quiz.title), scoring: String(quiz.scoring),
  };
  if (q && (state === "question" || state === "reveal" || state === "scores")) {
    const item = plan[idx];
    out.question = questionOut(q, item, s, state, nowMs);
    const mine = (await db().execute({
      sql: `SELECT choice, points, correct FROM live_answers WHERE session_id = ? AND player_id = ? AND q_index = ?`,
      args: [id, String(p.id), idx],
    })).rows[0] as any;
    out.answered = !!mine;
    if (mine && mine.choice !== null) out.myChoice = item.order.indexOf(Number(mine.choice));
    if (state !== "question") {
      out.reveal = {
        correct: !!mine && Number(mine.correct) === 1,
        points: mine ? Number(mine.points) : 0,
        correctChoice: item.order.indexOf(Number(q.correct_index)),
        explanation: q.explanation ? String(q.explanation) : null,
      };
    }
  }
  if (nextAt != null) out.nextInMs = Math.max(0, nextAt - nowMs);
  if (state === "scores" || state === "finished") {
    const all = await playersOf(id);
    out.rank = all.findIndex((x) => String(x.id) === String(p.id)) + 1;
    out.playerCount = all.length;
  }
  if (state === "finished") {
    const played = Math.max(0, Math.min(plan.length, idx + 1));
    out.passPoints = passTarget(played, Number(quiz.pass_pct));
    out.correct = Number(fresh.correct);
    out.played = played;
    if (fresh.attempt_id) {
      const a = (await db().execute({ sql: `SELECT token, passed, redeemed_at, reward FROM quiz_attempts WHERE id = ?`, args: [fresh.attempt_id] })).rows[0] as any;
      out.passed = Number(a?.passed) === 1;
      if (rewardsOn(quiz)) {
        // A prize game decides who's paid by its formula; older games: everyone who passed.
        const prize = a?.reward == null ? null : String(a.reward);
        const wins = prize == null ? out.passed : toZat(prize) > 0n;
        if (prize != null) out.prize = prize;
        if (wins) {
          if (a.redeemed_at) out.claimUsed = true;
          else { out.claimToken = String(a.token); out.poolId = String(quiz.pool_id); }
        }
      }
    }
  }
  return out;
}
