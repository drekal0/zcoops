// Live hosted games: joining, room codes, the host's view never leaking the
// answer early, server-timed scoring, reveals, leaderboard, end-of-game passes.
import "./live-test-env";
import "dotenv/config";
import { readFileSync, rmSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import {
  answerLive, checkNickname, createSession, findByPin, hostAct, hostView, joinSession, playerView,
  roomCodeAt, ROOM_CODE_WINDOW_MS,
} from "@/domain/live";

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => (cond ? pass++ : (fail++, console.log("  ✗", name)));

async function quiz(id: string, opts: { mode?: string; gates?: boolean; poolId?: string | null; n?: number; passPct?: number; scoring?: string } = {}) {
  await db().execute({
    sql: `INSERT INTO quizzes (id, pool_id, title, pass_pct, gates_claims, status, mode, scoring, created_at)
          VALUES (?,?,?,?,?,'active',?,?,1)`,
    args: [id, opts.poolId ?? null, "Zcash Live", opts.passPct ?? 60, opts.gates ? 1 : 0, opts.mode ?? "live", opts.scoring ?? "speed"],
  });
  for (let i = 0; i < (opts.n ?? 3); i++) {
    await db().execute({
      sql: `INSERT INTO quiz_questions (id, quiz_id, position, prompt, options, correct_index, explanation, qtype, time_limit)
            VALUES (?,?,?,?,?,0,?, 'mcq', 20)`,
      args: [`${id}q${i}`, id, i, `Live question ${i}?`, JSON.stringify([`right${i}`, `wrongA${i}`, `wrongB${i}`, `wrongC${i}`]), `Because ${i}.`],
    });
  }
}
const right = (opts: string[]) => opts.findIndex((o) => o.startsWith("right"));
const wrongOf = (opts: string[]) => opts.findIndex((o) => o.startsWith("wrong"));

(async () => {
  // --- Nicknames ---------------------------------------------------------------
  const gen = checkNickname("");
  t("blank nickname -> a generated two-word name", gen.ok && /^[A-Z][a-z]+ [A-Z][a-z]+$/.test((gen as any).nickname));
  t("normal nickname kept", (checkNickname("  Dre  ") as any).nickname === "Dre");
  t("too short / too long refused", !checkNickname("a").ok && !checkNickname("x".repeat(21)).ok);
  t("symbols refused", !checkNickname("<script>").ok && !checkNickname("a@b").ok);
  t("blocked words refused, even split up", !checkNickname("sh.it head").ok);
  t("accented names allowed", checkNickname("Adébáyọ̀").ok || checkNickname("Adébáyọ").ok);

  rmSync("live-test.db", { force: true });
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
  await db().execute(`INSERT INTO pools (id, name, owner, network, amount_per_claim, max_claims, claim_mode, status, created_at) VALUES ('poolL','Live Pool','dre','testnet','0.001',50,'quiz','active',1)`);

  await quiz("selfonly", { mode: "self" });
  t("self-paced-only quiz can't be hosted live", !(await createSession("selfonly") as any).ok);

  await quiz("L", { gates: true, poolId: "poolL", n: 3, passPct: 60 });
  const T0 = 1_800_000_000_000;
  const g: any = await createSession("L", {}, T0);
  t("create game: 6-digit PIN and a host key", g.ok && /^\d{6}$/.test(g.pin) && typeof g.hostKey === "string");
  const found = await findByPin(g.pin);
  t("find by PIN, needs the room code", found?.sessionId === g.sessionId && !!found?.needsRoomCode);
  const secret = String(((await db().execute({ sql: `SELECT room_secret FROM live_sessions WHERE id=?`, args: [g.sessionId] })).rows[0] as any).room_secret);

  // --- Joining -------------------------------------------------------------------
  t("no room code: refused", (await joinSession(g.pin, "Ada", null, "1.1.1.1", T0) as any).status === 403);
  t("wrong room code: refused", (await joinSession(g.pin, "Ada", "0000" === roomCodeAt(secret, T0) ? "1111" : "0000", "1.1.1.1", T0) as any).status === 403);
  const ada: any = await joinSession(g.pin, "Ada", roomCodeAt(secret, T0), "1.1.1.1", T0);
  t("current room code: joined", ada.ok && ada.nickname === "Ada");
  const bob: any = await joinSession(g.pin, "", roomCodeAt(secret, T0 - ROOM_CODE_WINDOW_MS), "1.1.1.2", T0 + 100);
  t("the code from just before still works (changed mid-typing)", bob.ok && bob.nickname.includes(" "));
  t("a code two changes old is refused", (await joinSession(g.pin, "Eve", roomCodeAt(secret, T0 - 2 * ROOM_CODE_WINDOW_MS), "1.1.1.3", T0) as any).status === 403);
  const ada2: any = await joinSession(g.pin, "Ada", roomCodeAt(secret, T0), "1.1.1.4", T0);
  t("a taken nickname gets a number", ada2.ok && ada2.nickname === "Ada 2");
  t("wrong PIN", (await joinSession("000000", "Zed", "0000", "1.1.1.5", T0) as any).status === 404);
  await hostAct(g.sessionId, g.hostKey, "lock", {}, T0);
  t("locked game refuses joins", (await joinSession(g.pin, "Late", roomCodeAt(secret, T0), "1.1.1.6", T0) as any).status === 423);
  await hostAct(g.sessionId, g.hostKey, "unlock", {}, T0);
  const cy: any = await joinSession(g.pin, "Cy", roomCodeAt(secret, T0), "1.1.1.7", T0);
  t("unlocked: joins again", cy.ok);
  t("wrong host key can't see or run the game", !(await hostView(g.sessionId, "nope") as any).ok && !(await hostAct(g.sessionId, "nope", "start") as any).ok);

  const lobby: any = await hostView(g.sessionId, g.hostKey, T0 + 200);
  t("lobby: host sees 4 players, PIN, room code", lobby.state === "lobby" && lobby.players.length === 4 && /^\d{4}$/.test(lobby.roomCode));
  t("players can't answer in the lobby", (await answerLive(g.sessionId, ada.token, 0, 0, T0) as any).status === 409);

  // --- Question 0 -----------------------------------------------------------------
  const Q0 = T0 + 10_000;
  await hostAct(g.sessionId, g.hostKey, "start", {}, Q0);
  const hv: any = await hostView(g.sessionId, g.hostKey, Q0 + 500);
  t("question open: host sees the question and timer", hv.state === "question" && hv.question.timeLimit === 20 && hv.question.remainingMs === 19_500);
  t("question open: the host screen does NOT know the answer yet", !hv.reveal && !JSON.stringify(hv).includes("Because"));
  const pv: any = await playerView(g.sessionId, ada.token, Q0 + 500);
  t("question open: the phone gets the text, no answer key", pv.question.options.length === 4 && !pv.reveal && !JSON.stringify(pv).includes("Because"));
  const opts0 = pv.question.options;

  const a1: any = await answerLive(g.sessionId, ada.token, 0, right(opts0), Q0 + 1000);
  t("Ada answers fast", a1.ok);
  t("answering twice is refused", (await answerLive(g.sessionId, ada.token, 0, wrongOf(opts0), Q0 + 1200) as any).status === 409);
  t("an out-of-range choice is refused", (await answerLive(g.sessionId, bob.token, 0, 9, Q0 + 1300) as any).status === 400);
  await answerLive(g.sessionId, bob.token, 0, right(opts0), Q0 + 20_000);   // right, at the buzzer
  await answerLive(g.sessionId, ada2.token, 0, wrongOf(opts0), Q0 + 3000);  // wrong
  const midHost: any = await hostView(g.sessionId, g.hostKey, Q0 + 5000);
  t("host sees who has answered (not what)", midHost.answered.length === 3 && !midHost.reveal && !JSON.stringify(midHost).includes("Because"));
  const pvMine: any = await playerView(g.sessionId, ada.token, Q0 + 5000);
  t("the phone shows your locked-in choice, not right or wrong", pvMine.answered && pvMine.myChoice === right(opts0) && !pvMine.reveal);

  // Time runs out: the question closes on its own.
  const late: any = await answerLive(g.sessionId, cy.token, 0, right(opts0), Q0 + 23_000);
  t("after the timer (+slack) the question is closed for everyone", late.status === 409);
  const auto: any = await hostView(g.sessionId, g.hostKey, Q0 + 23_000);
  t("the server reveals on its own when time is up", auto.state === "reveal" && auto.reveal.correctChoice === right(opts0));
  t("reveal counts answers per option", auto.reveal.counts[right(opts0)] === 2 && auto.reveal.counts[wrongOf(opts0)] === 1);
  const pr: any = await playerView(g.sessionId, ada.token, Q0 + 23_000);
  t("reveal on the phone: right, 1000 points", pr.reveal.correct && pr.reveal.points === 1000 && /Because/.test(pr.reveal.explanation));
  const prB: any = await playerView(g.sessionId, bob.token, Q0 + 23_000);
  t("a right answer at the buzzer: 750", prB.reveal.correct && prB.reveal.points === 750);
  const prC: any = await playerView(g.sessionId, cy.token, Q0 + 23_000);
  t("no answer: 0, and the right option is shown", !prC.reveal.correct && prC.reveal.points === 0 && prC.reveal.correctChoice === right(opts0));

  await hostAct(g.sessionId, g.hostKey, "scores", {}, Q0 + 25_000);
  const sc: any = await hostView(g.sessionId, g.hostKey, Q0 + 25_000);
  t("scores: leaderboard by points", sc.leaderboard[0].nickname === "Ada" && sc.leaderboard[1].nickname === bob.nickname);
  t("streak counts up for fun", sc.players.find((p: any) => p.nickname === "Ada").streak === 1);
  const rk: any = await playerView(g.sessionId, ada.token, Q0 + 25_000);
  t("the phone shows your rank", rk.rank === 1 && rk.playerCount === 4);

  // --- Kick -----------------------------------------------------------------------
  await hostAct(g.sessionId, g.hostKey, "kick", { playerId: ada2.playerId }, Q0 + 26_000);
  t("a removed player sees that they were removed", (await playerView(g.sessionId, ada2.token) as any).state === "removed");

  // --- Questions 1 and 2, then the end -------------------------------------------------
  const Q1 = Q0 + 30_000;
  await hostAct(g.sessionId, g.hostKey, "next", {}, Q1);
  const o1 = (await playerView(g.sessionId, ada.token, Q1) as any).question.options;
  t("a removed player can't answer", (await answerLive(g.sessionId, ada2.token, 1, right(o1), Q1 + 500) as any).status === 403);
  await answerLive(g.sessionId, ada.token, 1, right(o1), Q1 + 1000);
  await answerLive(g.sessionId, bob.token, 1, wrongOf(o1), Q1 + 1000);
  await answerLive(g.sessionId, cy.token, 1, right(o1), Q1 + 1000);
  await hostAct(g.sessionId, g.hostKey, "reveal", {}, Q1 + 2000);
  t("host can reveal early (everyone answered)", (await hostView(g.sessionId, g.hostKey, Q1 + 2000) as any).state === "reveal");
  const Q2 = Q1 + 10_000;
  await hostAct(g.sessionId, g.hostKey, "next", {}, Q2);
  const o2 = (await playerView(g.sessionId, ada.token, Q2) as any).question.options;
  await answerLive(g.sessionId, ada.token, 2, right(o2), Q2 + 1000);
  await answerLive(g.sessionId, cy.token, 2, right(o2), Q2 + 1000);
  await hostAct(g.sessionId, g.hostKey, "reveal", {}, Q2 + 2000);
  await hostAct(g.sessionId, g.hostKey, "next", {}, Q2 + 3000);

  const fin: any = await hostView(g.sessionId, g.hostKey, Q2 + 3000);
  // Ada 3000, Cy 2000, Bob 750, target 1800 for 3 questions at 60%.
  t("finished: podium and pass count", fin.state === "finished" && fin.leaderboard[0].nickname === "Ada" && fin.passPoints === 1800 && fin.passedCount === 2);
  const fa: any = await playerView(g.sessionId, ada.token, Q2 + 3000);
  t("Ada passed and gets a claim pass", fa.passed && typeof fa.claimToken === "string" && fa.poolId === "poolL" && fa.rank === 1);
  const fb: any = await playerView(g.sessionId, bob.token, Q2 + 3000);
  t("Bob (750 < 1800) didn't pass: no claim pass", fb.passed === false && !fb.claimToken);
  const fk = (await db().execute({ sql: `SELECT attempt_id FROM live_players WHERE id = ?`, args: [ada2.playerId] })).rows[0] as any;
  t("a removed player gets no attempt at all", fk.attempt_id === null);
  t("the game can't be ended twice", !(await hostAct(g.sessionId, g.hostKey, "end", {}, Q2 + 4000) as any).ok);
  const att = await db().execute({ sql: `SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = 'L'`, args: [] });
  t("one attempt per remaining player, minted once", Number((att.rows[0] as any).n) === 3);
  t("a finished game's PIN no longer finds it", (await findByPin(g.pin)) === null);
  t("can't answer after the game", (await answerLive(g.sessionId, ada.token, 2, 0) as any).status === 409);

  // --- Ending early: only questions played count -------------------------------------
  await quiz("E", { n: 5, passPct: 60 });
  const e: any = await createSession("E", { roomCode: false }, T0);
  const ep: any = await joinSession(e.pin, "Solo", null, "2.2.2.2", T0);
  t("room code off: PIN alone joins", ep.ok);
  await hostAct(e.sessionId, e.hostKey, "start", {}, T0);
  const eo = (await playerView(e.sessionId, ep.token, T0) as any).question.options;
  await answerLive(e.sessionId, ep.token, 0, right(eo), T0 + 1000);
  await hostAct(e.sessionId, e.hostKey, "end", {}, T0 + 5000);
  const ef: any = await playerView(e.sessionId, ep.token, T0 + 5000);
  t("host ends after 1 of 5: judged on 1 question played", ef.played === 1 && ef.passPoints === 600 && ef.passed === true);
  t("a non-gating quiz gives no claim pass", !ef.claimToken);

  // --- The game runs itself: reveal at the buzzer, 5 s countdown, next question -------
  await quiz("A", { n: 2, passPct: 50 });
  const A: any = await createSession("A", { roomCode: false }, T0);
  const ap: any = await joinSession(A.pin, "Auto", null, "3.3.3.3", T0);
  await hostAct(A.sessionId, A.hostKey, "start", {}, T0);         // q0 opens at T0, 20 s timer
  const ao = (await playerView(A.sessionId, ap.token, T0) as any).question.options;
  t("answer a moment after the buzzer still counts (in flight)", (await answerLive(A.sessionId, ap.token, 0, right(ao), T0 + 20_800) as any).ok);
  t("still a question until buzzer + 1 s", (await hostView(A.sessionId, A.hostKey, T0 + 20_900) as any).state === "question");
  const r1: any = await hostView(A.sessionId, A.hostKey, T0 + 21_000);
  t("answer shows as soon as the time is up", r1.state === "reveal" && !!r1.reveal);
  t("with a 5-second countdown to the next question", r1.nextInMs === 5000);
  const pr1: any = await playerView(A.sessionId, ap.token, T0 + 23_000);
  t("phones see the same countdown", pr1.state === "reveal" && pr1.nextInMs === 3000);
  const n1: any = await playerView(A.sessionId, ap.token, T0 + 26_000);
  t("next question opens by itself after 5 s", n1.state === "question" && n1.qIndex === 1 && n1.question.remainingMs === 20_000);
  t("many pollers at once move it only once", (await hostView(A.sessionId, A.hostKey, T0 + 26_000) as any).qIndex === 1);
  t("a late manual Next can't skip a second question", (await hostAct(A.sessionId, A.hostKey, "next", { qIndex: 0 }, T0 + 26_100) as any).status === 409);
  // Host reveals early: the countdown starts from that moment.
  await hostAct(A.sessionId, A.hostKey, "reveal", {}, T0 + 30_000);
  const e1: any = await hostView(A.sessionId, A.hostKey, T0 + 30_000);
  t("early reveal: countdown starts now", e1.state === "reveal" && e1.nextInMs === 5000);
  t("answers are closed after an early reveal", (await answerLive(A.sessionId, ap.token, 1, 0, T0 + 30_500) as any).status === 409);
  t("pressing reveal again doesn't restart the countdown", (await hostAct(A.sessionId, A.hostKey, "reveal", {}, T0 + 32_000), (await hostView(A.sessionId, A.hostKey, T0 + 32_000) as any).nextInMs === 3000));
  // Leaderboard pauses the countdown.
  await hostAct(A.sessionId, A.hostKey, "scores", {}, T0 + 33_000);
  const ps: any = await hostView(A.sessionId, A.hostKey, T0 + 60_000);
  t("leaderboard pauses: still there long after", ps.state === "scores" && ps.nextInMs === undefined);
  await hostAct(A.sessionId, A.hostKey, "next", { qIndex: 1 }, T0 + 61_000);
  const afin: any = await playerView(A.sessionId, ap.token, T0 + 61_000);
  t("Next after the last question: podium; the in-flight answer earned the 750 floor, short of 1,000", afin.state === "finished" && afin.points === 750 && afin.passed === false && afin.played === 2);

  // Last question on autopilot ends the game and mints the passes.
  await quiz("Z", { n: 1, passPct: 50 });
  const Z: any = await createSession("Z", { roomCode: false }, T0);
  const zp: any = await joinSession(Z.pin, "Zed", null, "4.4.4.4", T0);
  await hostAct(Z.sessionId, Z.hostKey, "start", {}, T0);
  await answerLive(Z.sessionId, zp.token, 0, right((await playerView(Z.sessionId, zp.token, T0) as any).question.options), T0 + 1000);
  const zf: any = await playerView(Z.sessionId, zp.token, T0 + 26_000);
  t("after the last countdown the game finishes by itself", zf.state === "finished" && zf.passed === true);
  const zn = await db().execute({ sql: `SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = 'Z'`, args: [] });
  await hostView(Z.sessionId, Z.hostKey, T0 + 27_000);
  const zn2 = await db().execute({ sql: `SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = 'Z'`, args: [] });
  t("and mints the attempt exactly once", Number((zn.rows[0] as any).n) === 1 && Number((zn2.rows[0] as any).n) === 1);

  // --- Adjustable timers ---------------------------------------------------------------
  await quiz("S", { n: 3, passPct: 50 });
  await db().execute(`UPDATE quizzes SET next_delay = 10 WHERE id = 'S'`);
  const S: any = await createSession("S", { roomCode: false }, T0);
  const sp: any = await joinSession(S.pin, "Set", null, "5.5.5.5", T0);
  const sv: any = await hostView(S.sessionId, S.hostKey, T0);
  t("a game starts with the quiz's countdown and the questions' own timers", sv.settings.nextDelay === 10 && sv.settings.timeLimit === null);
  t("bad timer refused", (await hostAct(S.sessionId, S.hostKey, "settings", { timeLimit: 7 }, T0) as any).status === 400);
  t("bad countdown refused", (await hostAct(S.sessionId, S.hostKey, "settings", { nextDelay: 4 }, T0) as any).status === 400);
  t("players can't change settings", !(await hostAct(S.sessionId, sp.token, "settings", { nextDelay: 0 }, T0) as any).ok);
  await hostAct(S.sessionId, S.hostKey, "settings", { timeLimit: 10, nextDelay: 3 }, T0);
  t("host sets 10 s per question and a 3 s countdown in the lobby", ((await hostView(S.sessionId, S.hostKey, T0) as any).settings.timeLimit === 10));
  await hostAct(S.sessionId, S.hostKey, "start", {}, T0);
  const sq: any = await playerView(S.sessionId, sp.token, T0);
  t("phones get the host's timer", sq.question.timeLimit === 10 && sq.question.remainingMs === 10_000);
  t("question timer can't change mid-game", (await hostAct(S.sessionId, S.hostKey, "settings", { timeLimit: 30 }, T0 + 1000) as any).status === 409);
  const so = sq.question.options;
  await answerLive(S.sessionId, sp.token, 0, right(so), T0 + 10_000);
  t("speed points use the host's timer (at the 10 s buzzer: 750)", (await playerView(S.sessionId, sp.token, T0 + 10_000) as any).points === 750);
  const sr: any = await hostView(S.sessionId, S.hostKey, T0 + 11_000);
  t("reveal at the host's buzzer + 1 s, with the 3 s countdown", sr.state === "reveal" && sr.nextInMs === 3000);
  t("next question after 3 s", (await hostView(S.sessionId, S.hostKey, T0 + 14_000) as any).qIndex === 1);
  // Countdown off mid-game: the reveal waits for the host.
  await hostAct(S.sessionId, S.hostKey, "settings", { nextDelay: 0 }, T0 + 15_000);
  const off: any = await hostView(S.sessionId, S.hostKey, T0 + 14_000 + 11_000 + 60_000);
  t("countdown off: the answer stays up, no countdown", off.state === "reveal" && off.qIndex === 1 && off.nextInMs === undefined);
  const offP: any = await playerView(S.sessionId, sp.token, T0 + 90_000);
  t("phones see no countdown either", offP.state === "reveal" && offP.nextInMs === undefined);
  await hostAct(S.sessionId, S.hostKey, "next", { qIndex: 1 }, T0 + 90_000);
  t("host presses Next to go on", (await hostView(S.sessionId, S.hostKey, T0 + 90_000) as any).qIndex === 2);
  await hostAct(S.sessionId, S.hostKey, "settings", { nextDelay: 15 }, T0 + 90_500);
  t("countdown back on (15 s)", (await hostView(S.sessionId, S.hostKey, T0 + 90_000 + 11_000) as any).nextInMs === 15_000);

  rmSync("live-test.db", { force: true });
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
