"use client";
// Join a live game: PIN, then a nickname (or one picked for you) and, when the
// host turned it on, the 4-digit room code that changes on the big screen.
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Stop } from "@/components/ui";
import { SEAT_KEY, load, store } from "@/components/game";

type Found = { sessionId: string; title: string; needsRoomCode: boolean; locked: boolean };

function Join() {
  const router = useRouter();
  const sp = useSearchParams();
  const [pin, setPin] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [nick, setNick] = useState("");
  const [room, setRoom] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function lookup(p: string) {
    setErr(null); setBusy(true);
    try {
      const r = await fetch(`/api/live/pin/${encodeURIComponent(p)}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "No open game with that PIN.");
      if (load(SEAT_KEY(d.sessionId))) { router.push(`/play/${d.sessionId}`); return; } // already seated
      if (d.locked) throw new Error("The host has locked this game.");
      setFound(d);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  useEffect(() => {
    const p = (sp.get("pin") || "").replace(/\D/g, "").slice(0, 6);
    if (p) { setPin(p); if (p.length === 6) lookup(p); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function join() {
    if (!found) return;
    setErr(null); setBusy(true);
    try {
      const r = await fetch(`/api/live/join`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin, nickname: nick.trim() || undefined, roomCode: room || undefined }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not join.");
      store(SEAT_KEY(d.sessionId), { token: d.token, playerId: d.playerId, nickname: d.nickname });
      router.push(`/play/${d.sessionId}`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  }

  return (
    <main className="g-phone" style={{ paddingTop: 30 }}>
      <h1 style={{ marginBottom: 6 }}>Join a game<Stop /></h1>
      {!found ? (
        <>
          <p className="muted" style={{ marginTop: 0 }}>Enter the 6-digit game PIN on the organizer&rsquo;s screen.</p>
          <form className="g-joinbox" onSubmit={(e) => { e.preventDefault(); if (pin.length === 6) lookup(pin); }}>
            <input inputMode="numeric" autoComplete="off" placeholder="123 456" value={pin} aria-label="Game PIN"
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} autoFocus />
            <button className="gold" disabled={pin.length !== 6 || busy}>Enter</button>
          </form>
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); join(); }}>
          <p className="lede" style={{ marginTop: 0 }}>{found.title}</p>
          <label htmlFor="nick">Nickname</label>
          <input id="nick" maxLength={20} placeholder="Leave blank and we'll pick one" value={nick} onChange={(e) => setNick(e.target.value)} autoFocus />
          {found.needsRoomCode && (
            <>
              <label htmlFor="room">Room code <span className="muted">(the 4 digits on the big screen, they change every few seconds)</span></label>
              <input id="room" inputMode="numeric" autoComplete="off" placeholder="0000" value={room}
                style={{ fontFamily: "var(--font-mono), monospace", fontSize: 22, letterSpacing: ".2em", textAlign: "center" }}
                onChange={(e) => setRoom(e.target.value.replace(/\D/g, "").slice(0, 4))} />
            </>
          )}
          <div className="row" style={{ marginTop: 18 }}>
            <button className="gold" disabled={busy || (found.needsRoomCode && room.length !== 4)}>{busy ? "Joining…" : "Join"}</button>
            <button type="button" className="ghost" onClick={() => { setFound(null); setErr(null); }}>Different PIN</button>
          </div>
        </form>
      )}
      {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}
    </main>
  );
}

export default function JoinPage() {
  return <Suspense fallback={<main className="g-phone"><p className="muted">Loading…</p></main>}><Join /></Suspense>;
}
