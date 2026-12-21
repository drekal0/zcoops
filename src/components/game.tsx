"use client";
// Pieces shared by the self-paced player, the live host screen and the live
// phone screen. The server owns the clock: every view carries `remainingMs`,
// and useCountdown only animates it locally between polls.
import { useEffect, useRef, useState } from "react";
import { pointsFor, MAX_POINTS } from "@/domain/scoring";

const AV = ["#9a6400", "#1d71b8", "#50555d", "#a98a4c", "#2f9e5f", "#23807a", "#b5562e", "#175d98"];

export function initials(name: string) {
  const w = name.trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? "?") + (w.length > 1 ? w[w.length - 1][0] : w[0]?.[1] ?? "")).toUpperCase();
}

export function avatarColor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return AV[h % AV.length];
}

export function Avatar({ name, lg }: { name: string; lg?: boolean }) {
  return <span className={`g-av${lg ? " lg" : ""}`} style={{ background: avatarColor(name) }} aria-hidden="true">{initials(name)}</span>;
}

/**
 * Counts down from the server's remainingMs. `stamp` changes when a new value
 * arrives. The base is reset during render (not in an effect), so the first
 * render of a new question already shows its full time.
 */
export function useCountdown(remainingMs: number | undefined, stamp: unknown, running = true) {
  const base = useRef<{ stamp: unknown; at: number; ms: number } | null>(null);
  if (!base.current || base.current.stamp !== stamp) {
    base.current = { stamp, at: typeof performance !== "undefined" ? performance.now() : 0, ms: remainingMs ?? 0 };
  }
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => tick((x) => x + 1), 100);
    return () => clearInterval(t);
  }, [running]);
  const b = base.current;
  return Math.max(0, b.ms - ((typeof performance !== "undefined" ? performance.now() : 0) - b.at));
}

export function TimerBar({ left, limit }: { left: number; limit: number }) {
  const pct = limit > 0 ? Math.max(0, Math.min(100, (left / (limit * 1000)) * 100)) : 0;
  return <div className={`g-timer${left < 5000 ? " low" : ""}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-label="Time left"><i style={{ width: `${pct}%` }} /></div>;
}

export function Clock({ left }: { left: number }) {
  return <div className="g-clock"><div className="n">{Math.ceil(left / 1000)}</div><div className="l">seconds</div></div>;
}

/** What a correct answer would earn right now. */
export function PointsMeter({ left, limit }: { left: number; limit: number }) {
  const elapsed = limit * 1000 - left;
  const pts = pointsFor(true, elapsed, limit);
  return (
    <div className="g-meter" title="Correct answers earn up to 1,000 points. The faster you answer, the more you keep, never less than 750.">
      <span>Worth</span><b>{pts.toLocaleString()}</b>
      <span className="bar"><i style={{ width: `${(pts / MAX_POINTS) * 100}%` }} /></span>
    </div>
  );
}

export const LETTERS = "ABCDEF";

/**
 * The answer tiles. Before the reveal: tap to pick. After: the right answer is
 * green, the player's wrong pick is red, everything else fades.
 */
export function Options({ options, picked, correct, counts, onPick, disabled }: {
  options: string[]; picked?: number | null; correct?: number | null; counts?: number[] | null;
  onPick?: (i: number) => void; disabled?: boolean;
}) {
  const long = options.some((o) => o.length > 42);
  const revealed = correct != null;
  const total = counts ? counts.reduce((a, b) => a + b, 0) : 0;
  return (
    <div className={`g-opts${long ? " one" : ""}`}>
      {options.map((o, i) => {
        let cls = "g-opt";
        if (revealed) cls += i === correct ? " right" : i === picked ? " wrong" : " dim";
        else if (i === picked) cls += " sel";
        return (
          <button key={i} className={cls} disabled={disabled || revealed || !onPick} onClick={() => onPick?.(i)}
            aria-pressed={i === picked}>
            <span className={`g-l l${i}`}>{LETTERS[i]}</span>
            <span className="txt">{o}</span>
            {revealed && counts && <span className="cnt">{counts[i]}</span>}
            {revealed && i === correct && <span className="mark" aria-label="correct">✓</span>}
            {revealed && i === picked && i !== correct && <span className="mark" aria-label="your answer, wrong">✕</span>}
            {revealed && counts && total > 0 && <i className="g-bar" style={{ width: `${(counts[i] / total) * 100}%`, background: i === correct ? "var(--green)" : "var(--line-strong)" }} />}
          </button>
        );
      })}
    </div>
  );
}

export function pts(n: number) {
  return Math.round(n).toLocaleString();
}

/** One saved seat per browser, so a reload drops the player back into the game. */
export const SEAT_KEY = (sessionId: string) => `zc-live-seat:${sessionId}`;
export const HOST_KEY = (sessionId: string) => `zc-live-host:${sessionId}`;
export const RUN_KEY = (quizId: string) => `zc-quiz-run:${quizId}`;

export function store(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} }
export function load<T>(key: string): T | null { try { const r = localStorage.getItem(key); return r ? JSON.parse(r) as T : null; } catch { return null; } }
export function drop(key: string) { try { localStorage.removeItem(key); } catch {} }
