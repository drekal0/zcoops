"use client";
// The host's screen, made for a projector: lobby with the join link, PIN, QR
// and changing room code, then each question, the reveal with answer counts,
// the leaderboard, and a podium at the end. Polls once a second.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { Avatar, Clock, HOST_KEY, Options, TimerBar, load, pts, useCountdown } from "@/components/game";
import { NEXT_DELAYS, TIME_LIMITS } from "@/domain/scoring";
import { RewardsPanel } from "@/components/rewards-panel";
import { trim } from "@/domain/rewards";

const secsLabel = (t: number) => (t < 60 ? `${t} seconds` : `${t / 60} minute${t === 60 ? "" : "s"}`);
const delayLabel = (d: number) => (d === 0 ? "No countdown (I press Next)" : `${d}-second countdown`);

type Action = "start" | "reveal" | "scores" | "next" | "end" | "lock" | "unlock" | "kick" | "settings";

function spacedPin(pin: string) {
  return <>{pin.slice(0, 3)}<span> </span>{pin.slice(3)}</>;
}

export default function Host({ params }: { params: { sessionId: string } }) {
  const [key, setKey] = useState<string | null | undefined>(undefined);
  const [v, setV] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [origin, setOrigin] = useState("");
  const stamp = useRef(0);

  const poll = useCallback(async (k: string) => {
    try {
      const r = await fetch(`/api/live/${params.sessionId}/host`, { headers: { "x-host-key": k }, cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(r.status === 404 ? "This game wasn't started in this browser." : d.error || "Connection trouble, retrying…"); if (r.status === 404) setKey(null); return; }
      setErr(null); stamp.current++; setV(d);
    } catch { setErr("Connection trouble, retrying…"); }
  }, [params.sessionId]);

  useEffect(() => { setKey(load<string>(HOST_KEY(params.sessionId))); setOrigin(window.location.origin); }, [params.sessionId]);
  useEffect(() => {
    if (!key) return;
    poll(key);
    const t = setInterval(() => poll(key), 1000);
    return () => clearInterval(t);
  }, [key, poll]);

  const q = v?.question;
  const left = useCountdown(q?.remainingMs, `${v?.qIndex}:${stamp.current}`, v?.state === "question");
  const roomLeft = useCountdown(v?.roomCodeChangesInMs, stamp.current, !!v?.roomCode);
  const nextLeft = useCountdown(v?.nextInMs, stamp.current, v?.nextInMs != null);

  async function act(action: Action, playerId?: string, extra: Record<string, unknown> = {}) {
    if (!key) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/live/${params.sessionId}/host`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-host-key": key },
        // qIndex: if the countdown already moved on, the server ignores this Next.
        body: JSON.stringify({ action, playerId, qIndex: action === "next" ? v?.qIndex : undefined, ...extra }),
      });
      if (!r.ok && r.status !== 409) { const d = await r.json().catch(() => ({})); setErr(d.error || "That didn't work."); }
      await poll(key);
    } finally { setBusy(false); }
  }

  /** Save the sharing formula; returns the server's error text, if any. */
  async function saveRule(rule: unknown): Promise<string | null> {
    if (!key) return "No host key.";
    setBusy(true);
    try {
      const r = await fetch(`/api/live/${params.sessionId}/host`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-host-key": key },
        body: JSON.stringify({ action: "settings", rewardRule: rule }),
      });
      const d = await r.json().catch(() => ({}));
      await poll(key);
      return r.ok ? null : d.error || "Couldn't save the rewards.";
    } finally { setBusy(false); }
  }

  function fullscreen() {
    const el = document.documentElement;
    if (document.fullscreenElement) document.exitFullscreen?.(); else el.requestFullscreen?.();
  }

  if (key === undefined) return <main><p className="muted">Loading…</p></main>;
  if (key === null) {
    return (
      <main className="g-wrap g-wait">
        <div className="big">Host controls aren&rsquo;t in this browser</div>
        <p className="muted">Only the browser that started a game can run it. Players join at /play.</p>
        <Link className="btn" href="/quizzes">Back to quizzes</Link>
      </main>
    );
  }
  if (!v) return <main><p className="muted">{err || "Connecting…"}</p></main>;

  const joinUrl = `${origin}/play`;
  const players: any[] = v.players || [];
  const answered = (v.answered || []).length;

  const top = (
    <div className="g-top">
      <span className="t">{v.title}</span>
      {v.state !== "finished" && <span className="k">PIN <b>{v.pin}</b></span>}
      <span className="k"><b>{players.length}</b> player{players.length === 1 ? "" : "s"}</span>
      {v.state !== "lobby" && v.qIndex >= 0 && <span className="k">Question <b>{Math.min(v.qIndex + 1, v.total)}</b> of {v.total}</span>}
      {v.state !== "finished" && (
        <button className="ghost" onClick={() => act(v.locked ? "unlock" : "lock")} disabled={busy}
          title={v.locked ? "Let new players join" : "Stop new players joining"}>{v.locked ? "Unlock" : "Lock"}</button>
      )}
      {v.state !== "lobby" && v.state !== "finished" && v.settings && (
        <select aria-label="Countdown between questions" value={v.settings.nextDelay} disabled={busy}
          style={{ width: "auto", padding: "6px 10px", fontSize: 13.5 }}
          onChange={(e) => act("settings", undefined, { nextDelay: Number(e.target.value) })}>
          {NEXT_DELAYS.map((d) => <option key={d} value={d}>{d === 0 ? "Countdown off" : `Next after ${d}s`}</option>)}
        </select>
      )}
      <button className="ghost" onClick={fullscreen} title="Full screen">Full screen</button>
      {v.state !== "finished" && (
        <button className="ghost" onClick={() => { if (confirm("End the game for everyone now?")) act("end"); }} disabled={busy}>End</button>
      )}
    </div>
  );

  let body: React.ReactNode = null;

  if (v.state === "lobby") {
    body = (
      <>
        <div className="g-lobby">
          <div>
            <div className="g-join">Join at <span className="url">{joinUrl.replace(/^https?:\/\//, "")}</span></div>
            <div className="muted" style={{ marginTop: 16, fontSize: 14 }}>Game PIN</div>
            <div className="g-pin">{spacedPin(v.pin)}</div>
            {v.roomCode && (
              <div className="g-room">
                <span className="muted" style={{ fontSize: 13 }}>Room code</span>
                <b>{v.roomCode}</b>
                <small>changes in {Math.ceil(roomLeft / 1000)}s, so only people in the room can join</small>
              </div>
            )}
          </div>
          <div style={{ display: "flex", justifyContent: "center" }}>
            <div style={{ background: "#fff", padding: 14, borderRadius: 18, lineHeight: 0, border: "1px solid var(--line)" }}>
              <QRCodeSVG value={`${joinUrl}?pin=${v.pin}`} size={230} bgColor="#ffffff" fgColor="#0f1115" level="M" />
            </div>
          </div>
        </div>
        {v.settings && (
          <div className="g-settings">
            <div>
              <label htmlFor="tl">Time per question</label>
              <select id="tl" value={v.settings.timeLimit ?? ""} disabled={busy}
                onChange={(e) => act("settings", undefined, { timeLimit: e.target.value === "" ? null : Number(e.target.value) })}>
                <option value="">As set in the quiz</option>
                {TIME_LIMITS.map((t) => <option key={t} value={t}>{secsLabel(t)} for every question</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nd">Between questions</label>
              <select id="nd" value={v.settings.nextDelay} disabled={busy}
                onChange={(e) => act("settings", undefined, { nextDelay: Number(e.target.value) })}>
                {NEXT_DELAYS.map((d) => <option key={d} value={d}>{delayLabel(d)}</option>)}
              </select>
            </div>
          </div>
        )}
        {v.rewards && <RewardsPanel rewards={v.rewards} busy={busy} save={saveRule} />}
        <div className="row" style={{ marginTop: 26, justifyContent: "space-between" }}>
          <span className="muted">{players.length ? "Tap × to remove a nickname." : "Waiting for players…"}{v.locked && " · Locked: nobody new can join."}</span>
          <button className="gold" onClick={() => act("start")} disabled={busy || players.length === 0 || !!v.rewards?.problem}
            title={v.rewards?.problem || undefined}>Start game</button>
        </div>
        <div className="g-chips">
          {players.map((p) => (
            <span className="g-chip" key={p.id}>
              <Avatar name={p.nickname} /> {p.nickname}
              <button aria-label={`Remove ${p.nickname}`} onClick={() => act("kick", p.id)} disabled={busy}>×</button>
            </span>
          ))}
        </div>
      </>
    );
  } else if (v.state === "question" && q) {
    body = (
      <>
        <TimerBar left={left} limit={q.timeLimit} />
        <div className="g-q-row">
          <h2 className="g-q">{q.prompt}</h2>
          <Clock left={left} />
        </div>
        <Options options={q.options} />
        <div className="row" style={{ marginTop: 20, justifyContent: "space-between" }}>
          <span className="mono" style={{ fontSize: 15 }}><b>{answered}</b> of {players.length} answered</span>
          <button onClick={() => act("reveal")} disabled={busy}>{answered >= players.length && players.length ? "Show answer" : "Skip to answer"}</button>
        </div>
      </>
    );
  } else if (v.state === "reveal" && q && v.reveal) {
    const last = v.qIndex + 1 >= v.total;
    body = (
      <>
        <h2 className="g-q" style={{ marginBottom: 20 }}>{q.prompt}</h2>
        <Options options={q.options} correct={v.reveal.correctChoice} counts={v.reveal.counts} />
        {v.reveal.explanation && <p style={{ marginTop: 16, color: "var(--text-2)", fontSize: 17 }}>{v.reveal.explanation}</p>}
        <div className="row" style={{ marginTop: 20, justifyContent: "space-between" }}>
          {v.nextInMs != null
            ? <span className="g-next">{last ? "Final results" : "Next question"} in <b>{nextLeft > 0 ? Math.ceil(nextLeft / 1000) : "…"}</b></span>
            : <span className="muted">Countdown off: press Next when you&rsquo;re ready.</span>}
          <span className="row">
            <button className="ghost" onClick={() => act("scores")} disabled={busy} title="Shows the leaderboard and pauses the countdown">Leaderboard (pause)</button>
            <button onClick={() => act("next")} disabled={busy}>{v.nextInMs != null ? (last ? "Finish now" : "Next now →") : last ? "Finish" : "Next question →"}</button>
          </span>
        </div>
      </>
    );
  } else if (v.state === "scores") {
    const last = v.qIndex + 1 >= v.total;
    body = (
      <>
        <h2 className="g-q" style={{ textAlign: "center", marginBottom: 20 }}>Leaderboard</h2>
        <Board rows={v.leaderboard || []} />
        <div className="row" style={{ marginTop: 22, justifyContent: "center" }}>
          <button onClick={() => act("next")} disabled={busy}>{last ? "Finish" : "Next question →"}</button>
        </div>
      </>
    );
  } else if (v.state === "finished") {
    const lb: any[] = v.leaderboard || [];
    const order = [lb[1], lb[0], lb[2]];
    body = (
      <>
        <h2 className="g-q" style={{ textAlign: "center" }}>Final results</h2>
        {lb.length > 0 && (
          <div className="g-podium">
            {order.map((p, i) => p && (
              <div key={p.id} className={`p p${[2, 1, 3][i]}`}>
                <Avatar name={p.nickname} lg />
                <div className="nm">{p.nickname}</div>
                <div className="mono muted" style={{ marginBottom: 8 }}>{pts(p.points)}{p.prize && Number(p.prize) > 0 && <><br /><span className="g-prize">{trim(p.prize)} ZEC</span></>}</div>
                <div className="blk">{[2, 1, 3][i]}</div>
              </div>
            ))}
          </div>
        )}
        {lb.length > 3 && <Board rows={lb.slice(3)} start={4} />}
        <p className="muted" style={{ textAlign: "center", marginTop: 18 }}>
          {v.passedCount ?? 0} of {players.length} passed{v.passPoints ? ` (${pts(v.passPoints)} points needed)` : ""}.{" "}
          {v.rewards ? `${v.paidCount ?? 0} won ZEC (${v.rewards.summary}). Winners claim on their phone by pasting their address.` : "Players who passed see their claim button on their phone."}
        </p>
        <div className="row" style={{ justifyContent: "center" }}><Link className="btn ghost" href="/quizzes">Back to quizzes</Link></div>
      </>
    );
  }

  return (
    <main className="g-wrap">
      {top}
      {body}
      {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}
    </main>
  );
}

function Board({ rows, start = 1 }: { rows: any[]; start?: number }) {
  return (
    <div className="g-board">
      {rows.map((p, i) => (
        <div className="r" key={p.id}>
          <span className="rk">{start + i}</span><Avatar name={p.nickname} /><span>{p.nickname}{p.prize && Number(p.prize) > 0 && <span className="g-prize" style={{ marginLeft: 10, marginTop: 0 }}>{trim(p.prize)} ZEC</span>}</span><span className="pt">{pts(p.points)}</span>
        </div>
      ))}
    </div>
  );
}
