// Shared explorer-style visuals: isometric pool cube, donut ring, chain link,
// wave field, stat strip and split rows. Pure render functions (no hooks), so
// they can be used from any client page. Gradients live once in <CubeDefs/>,
// which the app chrome mounts on every page.
import React from "react";

export const TONES = {
  sent: "var(--gold)",
  queued: "var(--gold-soft)",
  sending: "var(--amber)",
  unknown: "var(--bronze)",
  failed: "var(--slate)",
  remaining: "var(--mist)",
};

export function CubeDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      <defs>
        <clipPath id="zc-clip" clipPathUnits="userSpaceOnUse"><circle cx="60" cy="60" r="47" /></clipPath>
        <linearGradient id="zc-liquid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffd25e" />
          <stop offset="1" stopColor="#e39a12" />
        </linearGradient>
        <linearGradient id="zc-liquid-2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f4b728" stopOpacity=".55" />
          <stop offset="1" stopColor="#c47d06" stopOpacity=".55" />
        </linearGradient>
        <radialGradient id="zc-shine" cx=".32" cy=".26" r=".5">
          <stop offset="0" stopColor="#fff" stopOpacity=".55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
    </svg>
  );
}

function wave(level: number, amp: number, phase: number) {
  let d = `M0,${level}`;
  for (let x = 0; x <= 120; x += 6) d += ` L${x},${(level + Math.sin(x / 13 + phase) * amp).toFixed(1)}`;
  return d + " L120,120 L0,120 Z";
}

/** Pool gauge: a round vessel whose gold liquid rises to `pct` (0 to 100). */
export function Cube({ pct = 0, size = 120, badge = true, label = "claimed" }: {
  pct?: number; size?: number; badge?: boolean; label?: string; glow?: boolean;
}) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  const level = 107 - (94 * p) / 100;
  const amp = p === 0 || p === 100 ? 0 : 2.6;
  const ticks = [25, 50, 75].map((t) => 107 - (94 * t) / 100);
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={`${p}% ${label}`}>
      <circle cx="60" cy="60" r="56" fill="none" stroke="var(--line-strong)" strokeWidth="1.5" strokeDasharray="2 4" />
      <circle cx="60" cy="60" r="47" fill="var(--vessel)" />
      <g clipPath="url(#zc-clip)">
        {p > 0 && <path d={wave(level + 2, amp * 1.2, 2.1)} fill="url(#zc-liquid-2)" />}
        {p > 0 && <path d={wave(level, amp, 0)} fill="url(#zc-liquid)" />}
        {ticks.map((y) => <line key={y} x1="13" x2="21" y1={y} y2={y} stroke="var(--tick)" strokeWidth="1.2" />)}
        <circle cx="60" cy="60" r="47" fill="url(#zc-shine)" />
      </g>
      <circle cx="60" cy="60" r="47" fill="none" stroke="var(--vessel-rim)" strokeWidth="2" />
      {badge && (
        <g fontFamily="var(--font-display), sans-serif" textAnchor="middle">
          <text x="60" y="64" fontSize="23" fontWeight="600" fill={p >= 45 ? "#1a1300" : "var(--text)"}>{p}%</text>
          <text x="60" y="78" fontSize="8.5" fontWeight="500" letterSpacing=".6" fill={p >= 30 ? "#3b2a00" : "var(--muted)"}>{label}</text>
        </g>
      )}
    </svg>
  );
}

/** Half-arc meter with a gold fill. */
export function Ring({ pct = 0, size = 150, label }: { pct?: number; size?: number; label?: string }) {
  const p = Math.max(0, Math.min(100, pct));
  const r = 54, len = Math.PI * r;
  const arc = "M10,70 A54,54 0 0 1 118,70";
  return (
    <svg width={size} height={size * 0.62} viewBox="0 0 128 80" role="img" aria-label={`${Math.round(p)}%`}>
      <path d={arc} fill="none" stroke="var(--line-strong)" strokeWidth="10" strokeLinecap="round" />
      <path d={arc} fill="none" stroke="var(--gold)" strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(len * p) / 100} ${len}`} />
      <text x="64" y="68" textAnchor="middle" fontSize="24" fontWeight="600" fill="var(--text)" fontFamily="var(--font-display), sans-serif">
        {label ?? `${Math.round(p)}%`}
      </text>
    </svg>
  );
}

export function ChainLink() {
  return <span className="gap" aria-hidden="true" />;
}

/** Ripples spreading across the hero, like a drop landing in a pool. */
export function Waves() {
  const rings = Array.from({ length: 11 }, (_, i) => (
    <ellipse key={i} cx="640" cy="250" rx={60 + i * 52} ry={22 + i * 19} fill="none" stroke="currentColor"
      strokeWidth={i % 3 === 0 ? 1.4 : 0.8} strokeDasharray={i % 2 ? "2 5" : undefined} opacity={1 - i * 0.075} />
  ));
  return (
    <svg className="waves" viewBox="0 0 900 340" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {rings}
      <circle cx="640" cy="250" r="7" fill="var(--gold)" opacity=".9" />
    </svg>
  );
}

// Headings carry a gold accent bar (see h1::before) instead of a trailing mark.
export function Stop() {
  return null;
}

export type StripItem = { label: string; value: React.ReactNode; sub?: React.ReactNode; gold?: boolean };
export function Strip({ items, left }: { items: StripItem[]; left?: boolean }) {
  return (
    <div className={`strip${left ? " left" : ""}`}>
      {items.map((it) => (
        <div key={it.label}>
          <div className="l">{it.label}</div>
          <div className={`v${it.gold ? " gold" : ""}`}>{it.value}</div>
          {it.sub && <div className="s">{it.sub}</div>}
        </div>
      ))}
    </div>
  );
}

export type SplitPart = { label: string; value: number; color: string; display?: React.ReactNode };
/** Explorer-style "transaction types" rows: swatch, label, count, share. */
export function SplitRows({ title, parts, unit = "", foot }: { title: string; parts: SplitPart[]; unit?: string; foot?: React.ReactNode }) {
  parts = parts.map((p) => ({ ...p, value: Math.max(0, Number(p.value) || 0) }));
  const total = parts.reduce((a, p) => a + p.value, 0);
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div className="rows">
      <div className="cap"><span>{title}</span></div>
      <div className="splitbar">
        {shown.map((p) => <i key={p.label} style={{ width: `${total ? (p.value / total) * 100 : 0}%`, background: p.color }} />)}
      </div>
      {(shown.length ? shown : parts.slice(0, 1)).map((p) => (
        <div className="r" key={p.label}>
          <i style={{ background: p.color }} />
          <span>{p.label}</span>
          <span className="c">{p.display ?? `${p.value}${unit}`}</span>
          <span className="p">{total ? Math.round((p.value / total) * 100) : 0}%</span>
        </div>
      ))}
      {foot && <div className="foot">{foot}</div>}
    </div>
  );
}

export function ago(ts?: number | null) {
  if (!ts) return "";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - Number(ts));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

export function fmtDate(ts?: number | null) {
  if (!ts) return "";
  const d = new Date(Number(ts) * 1000);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) +
    " · " + d.toISOString().slice(11, 19) + " UTC";
}

export function fmtZec(v: number | string, dp = 4) {
  const n = Number(v) || 0;
  return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: dp });
}

export const MODE_LABEL: Record<string, string> = { code: "Code-gated", public: "Public drip", quiz: "Learn to earn" };
