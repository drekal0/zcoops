"use client";
// The phone during a live game. It polls once a second; the host's screen shows
// the question too, but phones get the full text so nobody has to squint.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Avatar, Options, SEAT_KEY, TimerBar, drop, load, pts, useCountdown } from "@/components/game";

type Seat = { token: string; playerId: string; nickname: string };

export default function Phone({ params }: { params: { sessionId: string } }) {
  const [seat, setSeat] = useState<Seat | null | undefined>(undefined);
  const [v, setV] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const stamp = useRef(0);

  const poll = useCallback(async (s: Seat) => {
    try {
      const r = await fetch(`/api/live/${params.sessionId}/me`, { headers: { "x-player-token": s.token }, cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (r.status === 404) { drop(SEAT_KEY(params.sessionId)); setSeat(null); return; }
      if (!r.ok) { setErr(d.error || "Connection trouble, retrying…"); return; }
      setErr(null); stamp.current++; setV(d);
    } catch { setErr("Connection trouble, retrying…"); }
  }, [params.sessionId]);

  useEffect(() => { setSeat(load<Seat>(SEAT_KEY(params.sessionId))); }, [params.sessionId]);
  useEffect(() => {
    if (!seat) return;
    poll(seat);
    const t = setInterval(() => poll(seat), 1000);
    return () => clearInterval(t);
  }, [seat, poll]);

  const q = v?.question;
  const left = useCountdown(q?.remainingMs, `${v?.qIndex}:${stamp.current}`, v?.state === "question");
  const nextLeft = useCountdown(v?.nextInMs, stamp.current, v?.nextInMs != null);
  useEffect(() => { setPending(null); }, [v?.qIndex]);

  async function answer(choice: number) {
    if (!seat || !v || v.answered || sending) return;
    setSending(true); setPending(choice);
    try {
      const r = await fetch(`/api/live/${params.sessionId}/answer`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-player-token": seat.token },
        body: JSON.stringify({ qIndex: v.qIndex, choice }),
      });
      if (!r.ok) { const d = await r.json().catch(() => ({})); setErr(d.error || "That answer didn't go through."); setPending(null); }
      await poll(seat);
    } finally { setSending(false); }
  }

  if (seat === undefined) return <main className="g-phone"><p className="muted">Loading…</p></main>;
  if (seat === null) {
    return (
      <main className="g-phone g-wait">
        <div className="big">You&rsquo;re not in this game</div>
        <p className="muted">Join with the PIN on the organizer&rsquo;s screen.</p>
        <Link className="btn" href="/play">Join a game</Link>
      </main>
    );
  }
  if (!v) return <main className="g-phone"><p className="muted">Connecting…</p></main>;

  const me = (
    <div className="g-me">
      <span className="row" style={{ gap: 10 }}><Avatar name={v.nickname ?? seat.nickname} /> {v.nickname ?? seat.nickname}</span>
      {v.state !== "removed" && <span><b>{pts(v.points ?? 0)}</b> pts{v.streak > 1 ? ` · ${v.streak} in a row` : ""}</span>}
    </div>
  );

  let body: React.ReactNode;
  if (v.state === "removed") {
    body = <div className="g-wait"><div className="big">The host removed you</div><p className="muted">You can still play the quiz on your own later.</p></div>;
  } else if (v.state === "lobby") {
    body = <div className="g-wait"><Avatar name={v.nickname} lg /><div className="big">You&rsquo;re in!</div><p className="muted">See your name on the screen? The game starts soon.</p></div>;
  } else if (v.state === "question" && q) {
    const mine = v.answered ? v.myChoice ?? pending : pending;
    body = (
      <>
        <div className="g-top"><span className="t">Question {v.qIndex + 1} of {v.total}</span><span className="k"><b>{Math.ceil(left / 1000)}</b>s</span></div>
        <TimerBar left={left} limit={q.timeLimit} />
        <h2 className={`g-q${q.prompt.length > 90 ? " sm" : ""}`} style={{ marginBottom: 18 }}>{q.prompt}</h2>
        <Options options={q.options} picked={mine ?? null} onPick={answer} disabled={v.answered || sending || left <= 0} />
        {v.answered && <p className="muted" style={{ textAlign: "center", marginTop: 16 }}>Locked in. Look up at the screen.</p>}
      </>
    );
  } else if ((v.state === "reveal" || v.state === "scores") && q && v.reveal) {
    const r = v.reveal;
    body = (
      <>
        <div className={`g-result ${r.correct ? "ok" : "no"}`} style={{ marginTop: 0, marginBottom: 18 }}>
          <div className="big">{r.correct ? `+${pts(r.points)}` : v.myChoice == null ? "No answer" : "Not quite"}</div>
          <div className="why">{v.rank ? `You're #${v.rank} of ${v.playerCount}.` : r.correct ? "Nice and quick." : "The right answer is in green."}</div>
        </div>
        <h2 className="g-q sm" style={{ marginBottom: 14 }}>{q.prompt}</h2>
        <Options options={q.options} picked={v.myChoice ?? null} correct={r.correctChoice} />
        {r.explanation && <p className="muted" style={{ marginTop: 12 }}>{r.explanation}</p>}
        {v.nextInMs != null ? (
          <p className="g-next" style={{ textAlign: "center", marginTop: 16 }}>
            {v.qIndex + 1 >= v.total ? "Final results" : "Next question"} in <b>{nextLeft > 0 ? Math.ceil(nextLeft / 1000) : "…"}</b>
          </p>
        ) : v.state === "reveal" && (
          <p className="muted" style={{ textAlign: "center", marginTop: 16 }}>Next question coming up. Watch the screen.</p>
        )}
      </>
    );
  } else if (v.state === "finished") {
    body = (
      <div className="g-wait">
        <Avatar name={v.nickname} lg />
        <div className="big">{v.rank ? `#${v.rank} of ${v.playerCount}` : "Game over"}</div>
        <p className="muted">{v.correct ?? 0} of {v.played ?? 0} right · {pts(v.points ?? 0)} points</p>
        {v.prize != null && Number(v.prize) > 0 && <div className="big" style={{ color: "var(--gold-ink)", fontSize: 26 }}>You won {String(v.prize).replace(/0+$/, "").replace(/\.$/, "")} ZEC</div>}
        {v.prize != null && Number(v.prize) === 0 && <p className="muted">Not in the prize places this time.{v.passed ? " You still passed!" : ""}</p>}
        {v.prize == null && v.passed === true && <p className="notice ok" style={{ display: "inline-block" }}>You passed</p>}
        {v.prize == null && v.passed === false && <p className="notice" style={{ display: "inline-block" }}>Needed {pts(v.passPoints ?? 0)} points to pass</p>}
        <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
          {v.claimToken && v.poolId && <a className="btn" href={`/pools/${v.poolId}?token=${encodeURIComponent(v.claimToken)}`}>Claim your reward →</a>}
          {v.claimUsed && <span className="pill green">Reward already claimed</span>}
        </div>
      </div>
    );
  } else {
    body = <div className="g-wait"><div className="big">Get ready…</div></div>;
  }

  return (
    <main className="g-phone" style={{ paddingTop: 14 }}>
      <div className="muted" style={{ fontSize: 13 }}>{v.title}</div>
      {body}
      {me}
      {err && <div className="notice err" style={{ marginTop: 10 }}>{err}</div>}
    </main>
  );
}
