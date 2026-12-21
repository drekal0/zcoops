"use client";
// Self-paced quiz: a start screen, then one question per screen on the
// server's clock, the answer shown right after each pick, and a summary with
// the claim button when the quiz unlocks a pool. Live-mode quizzes offer
// "Host it live" here, and players join those at /play.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Stop } from "@/components/ui";
import { Clock, Options, PointsMeter, RUN_KEY, TimerBar, drop, load, pts, store, useCountdown, HOST_KEY } from "@/components/game";
import { passGuide } from "@/domain/scoring";
import { rememberedPool } from "@/lib/remembered";

type Info = {
  id: string; pool_id: string | null; title: string; description: string | null; pass_pct: number;
  gates_claims: boolean; status: string; mode: "self" | "live" | "both"; scoring: "speed" | "accuracy";
  questions: number; questionPool: number; maxRuns: number; approxSeconds: number; nextDelay: number;
};
type Q = { index: number; total: number; prompt: string; options: string[]; qtype: string; timeLimit: number; remainingMs: number };
type Reveal = { correct: boolean; late: boolean; points: number; correctChoice: number; explanation: string | null };
type Summary = {
  points: number; maxPoints: number; correct: number; total: number; passed: boolean; passPoints: number;
  scoring: string; claimToken?: string; poolId?: string; claimUsed?: boolean;
};
/** Saved per quiz in this browser. `at` is the last question shown, for the Resume button. */
type Seat = { runId: string; token: string; at?: number; total?: number };

function minutes(s: number) {
  if (s < 60) return `under a minute`;
  const m = Math.round(s / 60);
  return `about ${m} minute${m === 1 ? "" : "s"}`;
}

function PassLine({ n, pct, scoring }: { n: number; pct: number; scoring: string }) {
  if (scoring === "accuracy") return <>Get {Math.ceil((n * pct) / 100)} of {n} right.</>;
  const g = passGuide(n, pct);
  if (g.atAnySpeed > n) return <>Score {pts(g.target)} of {pts(g.max)} points. That takes {g.atFullSpeed} right answers, and speed matters.</>;
  if (g.atAnySpeed === g.atFullSpeed) return <>Score {pts(g.target)} of {pts(g.max)} points: {g.atAnySpeed} right answers pass at any speed.</>;
  return <>Score {pts(g.target)} of {pts(g.max)} points: {g.atAnySpeed} right answers always pass, or {g.atFullSpeed} if you&rsquo;re quick.</>;
}

export default function QuizPage({ params }: { params: { id: string } }) {
  const router = useRouter();
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [seat, setSeat] = useState<Seat | null>(null);
  const [q, setQ] = useState<Q | null>(null);
  const [stamp, setStamp] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [score, setScore] = useState(0);
  const [busy, setBusy] = useState(false);
  const [canHost, setCanHost] = useState(false);
  // An unfinished run from an earlier visit. We only offer it: opening it would start its clock.
  const [saved, setSaved] = useState<Seat | null>(null);

  const left = useCountdown(q?.remainingMs, stamp, !!q && !reveal);
  // After each answer (or time running out): 5 seconds, then the next question.
  const delayMs = (info?.nextDelay ?? 5) * 1000; // 0 = wait for Next
  const nextLeft = useCountdown(delayMs, reveal, !!reveal && !summary && delayMs > 0);

  const fetchCurrent = useCallback(async (s: Seat) => {
    const r = await fetch(`/api/quiz-runs/${s.runId}`, { headers: { "x-run-token": s.token }, cache: "no-store" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { drop(RUN_KEY(params.id)); setSeat(null); setQ(null); if (r.status !== 404) setErr(d.error || "Could not load the question."); return; }
    if (d.finished) { setSummary(d.summary); setQ(null); drop(RUN_KEY(params.id)); return; }
    store(RUN_KEY(params.id), { ...s, at: d.question.index, total: d.question.total });
    setQ(d.question); setStamp((x) => x + 1); setPicked(null); setReveal(null);
  }, [params.id]);

  useEffect(() => {
    (async () => {
      const r = await fetch(`/api/quizzes/${params.id}`, { cache: "no-store" });
      if (!r.ok) { setErr("Quiz not found."); return; }
      const i: Info = (await r.json()).quiz;
      setInfo(i);
      setCanHost(i.mode !== "self" && (!i.pool_id || !!rememberedPool(i.pool_id)));
      const prev = load<Seat>(RUN_KEY(params.id));
      if (prev && i.mode !== "live") setSaved(prev);
    })();
  }, [params.id, fetchCurrent]);

  async function resume() {
    if (!saved) return;
    setErr(null); setBusy(true);
    try { setSeat(saved); setSaved(null); await fetchCurrent(saved); } finally { setBusy(false); }
  }

  async function start() {
    setErr(null); setBusy(true); setSummary(null); setScore(0); setSaved(null);
    drop(RUN_KEY(params.id));
    try {
      const r = await fetch(`/api/quizzes/${params.id}/runs`, { method: "POST" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not start.");
      const s = { runId: d.runId, token: d.token };
      store(RUN_KEY(params.id), s); setSeat(s);
      await fetchCurrent(s);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  const answer = useCallback(async (choice: number | null) => {
    if (!seat || !q || reveal || busy) return;
    setBusy(true); setPicked(choice);
    try {
      const r = await fetch(`/api/quiz-runs/${seat.runId}/answer`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-run-token": seat.token },
        body: JSON.stringify({ index: q.index, choice }),
      });
      const d = await r.json();
      if (!r.ok) { await fetchCurrent(seat); return; } // already answered elsewhere: resync
      setReveal(d.reveal); setScore((s) => s + (d.reveal?.points ?? 0));
      if (d.finished) setSummary(d.summary);
    } finally { setBusy(false); }
  }, [seat, q, reveal, busy, fetchCurrent]);

  const advancing = useRef<unknown>(null);
  useEffect(() => {
    if (delayMs > 0 && reveal && !summary && seat && nextLeft <= 0 && advancing.current !== reveal) {
      advancing.current = reveal; // once per reveal
      fetchCurrent(seat);
    }
  }, [nextLeft, reveal, summary, seat, fetchCurrent, delayMs]);

  // Time's up: lock in "no answer" so the server moves on.
  useEffect(() => { if (q && !reveal && !busy && left <= 0 && stamp > 0) answer(null); }, [left, q, reveal, busy, stamp, answer]);

  async function hostLive() {
    if (!info) return;
    setErr(null); setBusy(true);
    try {
      const key = info.pool_id ? rememberedPool(info.pool_id)?.key : undefined;
      const r = await fetch(`/api/quizzes/${info.id}/live`, {
        method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "x-manage-key": key } : {}) },
        body: JSON.stringify({ roomCode: true }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not start a live game.");
      store(HOST_KEY(d.sessionId), d.hostKey);
      router.push(`/live/${d.sessionId}`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  }

  function again() { drop(RUN_KEY(params.id)); setSeat(null); setSummary(null); setReveal(null); setQ(null); start(); }

  if (err && !info) return <main><p className="notice err">{err}</p></main>;
  if (!info) return <main><p className="muted">Loading quiz…</p></main>;

  // ---------- Summary ----------
  if (summary) {
    const speed = summary.scoring === "speed";
    return (
      <main className="g-wrap">
        <div className="crumbs"><Link href="/quizzes">Quizzes</Link><span className="chev">›</span><span>{info.title}</span></div>
        {reveal && q && <LastReveal q={q} picked={picked} reveal={reveal} />}
        <div className={`g-result ${summary.passed ? "ok" : "no"}`} style={{ marginTop: 22 }}>
          <div>
            <div className="big">{summary.passed ? "You passed" : "Not this time"}</div>
            <div className="muted" style={{ marginTop: 4 }}>
              {summary.correct} of {summary.total} right{speed && <> · {pts(summary.points)} of {pts(summary.maxPoints)} points (needed {pts(summary.passPoints)})</>}
            </div>
          </div>
          <div className="row" style={{ marginLeft: "auto" }}>
            {summary.passed && summary.claimToken && summary.poolId && (
              <a className="btn" href={`/pools/${summary.poolId}?token=${encodeURIComponent(summary.claimToken)}`}>Claim your reward →</a>
            )}
            {summary.passed && summary.claimUsed && <span className="pill green">Reward already claimed</span>}
            {!summary.passed && info.mode !== "live" && <button onClick={again} disabled={busy}>Try again</button>}
            <Link className="btn ghost" href="/quizzes">More quizzes</Link>
          </div>
        </div>
        {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}
      </main>
    );
  }

  // ---------- Playing ----------
  if (q) {
    return (
      <main className="g-wrap">
        <div className="g-top">
          <span className="t">{info.title}</span>
          <span className="k">Question <b>{q.index + 1}</b> of {q.total}</span>
          {info.scoring === "speed" && <span className="k">Score <b>{pts(score)}</b></span>}
        </div>
        <TimerBar left={reveal ? 0 : left} limit={q.timeLimit} />
        <div className="g-q-row">
          <h2 className={`g-q${q.prompt.length > 110 ? " sm" : ""}`}>{q.prompt}</h2>
          {!reveal && <Clock left={left} />}
        </div>
        {!reveal && info.scoring === "speed" && <PointsMeter left={left} limit={q.timeLimit} />}
        <Options options={q.options} picked={picked} correct={reveal?.correctChoice ?? null} onPick={(i) => answer(i)} disabled={busy} />
        {reveal && (
          <div className={`g-result ${reveal.correct ? "ok" : "no"}`}>
            <div className="big">{reveal.correct ? `+${pts(reveal.points)}` : reveal.late || picked == null ? "Time's up" : "Not quite"}</div>
            <div className="why">{reveal.explanation || (reveal.correct ? "Correct." : "The right answer is highlighted.")}</div>
            <span className="row" style={{ marginLeft: "auto" }}>
              {delayMs > 0 && <span className="g-next">Next in <b>{nextLeft > 0 ? Math.ceil(nextLeft / 1000) : "…"}</b></span>}
              <button onClick={() => seat && fetchCurrent(seat)} autoFocus>{delayMs > 0 ? "Next now →" : "Next question →"}</button>
            </span>
          </div>
        )}
      </main>
    );
  }

  // ---------- Start screen ----------
  const selfOk = info.mode !== "live";
  return (
    <main className="g-wrap">
      <div className="crumbs"><Link href="/quizzes">Quizzes</Link><span className="chev">›</span><span>{info.title}</span></div>
      <div className="g-intro" style={{ marginTop: 10 }}>
        <div>
          <h1 style={{ marginBottom: 6 }}>{info.title}<Stop /></h1>
          {info.description && <p className="lede" style={{ marginTop: 0 }}>{info.description}</p>}
          <p style={{ color: "var(--text-2)", fontSize: 15.5 }}>
            One question at a time, against the clock. {info.scoring === "speed"
              ? "Each right answer is worth up to 1,000 points; the faster you answer, the more you keep (never less than 750)."
              : "Only right answers count; take the time you need within each timer."}
          </p>
          <div className="row" style={{ marginTop: 22 }}>
            {selfOk && saved && (
              <button className="gold" onClick={resume} disabled={busy}>
                Resume{saved.at != null && saved.total ? ` (question ${saved.at + 1} of ${saved.total})` : ""}
              </button>
            )}
            {selfOk && (
              <button className={saved ? "ghost" : "gold"} onClick={start} disabled={busy}>
                {busy ? "Starting…" : saved ? "Start over" : "Start quiz"}
              </button>
            )}
            {info.mode !== "self" && <Link className="btn ghost" href="/play">Join a live game</Link>}
            {canHost && <button className="ghost" onClick={hostLive} disabled={busy}>Host it live</button>}
          </div>
          {saved && selfOk && <p className="muted" style={{ marginTop: 12, fontSize: 13.5 }}>You have an unfinished try. Resuming continues it; starting over uses one of your {info.maxRuns} tries today.</p>}
          {info.mode === "live" && <p className="muted" style={{ marginTop: 14, fontSize: 14 }}>This quiz is played live. Join with the 6-digit PIN on the organizer&rsquo;s screen.</p>}
          {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}
        </div>
        <div className="panel" style={{ padding: "8px 22px" }}>
          <div className="g-facts">
            <div><span>Questions</span><span>{info.questions}{info.questionPool > info.questions ? ` (picked at random from ${info.questionPool})` : ""}</span></div>
            <div><span>Length</span><span>{minutes(info.approxSeconds)}</span></div>
            <div><span>To pass</span><span style={{ textAlign: "right" }}><PassLine n={info.questions} pct={info.pass_pct} scoring={info.scoring} /></span></div>
            <div><span>Between questions</span><span>{info.nextDelay > 0 ? `${info.nextDelay}-second countdown` : "Press Next when ready"}</span></div>
            {selfOk && <div><span>Tries</span><span>{info.maxRuns} per day</span></div>}
            {info.gates_claims && <div><span>Reward</span><span className="gold">Pass to unlock a ZEC claim</span></div>}
          </div>
        </div>
      </div>
    </main>
  );
}

function LastReveal({ q, picked, reveal }: { q: Q; picked: number | null; reveal: Reveal }) {
  return (
    <div style={{ marginTop: 10 }}>
      <h2 className="g-q sm" style={{ marginBottom: 14 }}>{q.prompt}</h2>
      <Options options={q.options} picked={picked} correct={reveal.correctChoice} />
      {reveal.explanation && <p className="muted" style={{ marginTop: 12 }}>{reveal.explanation}</p>}
    </div>
  );
}
