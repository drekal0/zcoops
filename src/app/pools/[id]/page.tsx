"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { rememberedPool } from "@/lib/remembered";
import { Cube, fmtDate, fmtZec, MODE_LABEL, Ring, SplitRows, Stop, Strip, TONES } from "@/components/ui";

const TURNSTILE_SITEKEY = process.env.NEXT_PUBLIC_TURNSTILE_SITEKEY || "";

declare global {
  interface Window { turnstile?: any }
}

const claims = (n: number) => `${n} ${n === 1 ? "claim" : "claims"}`;

export default function ClaimPage({ params }: { params: { id: string } }) {
  const [pool, setPool] = useState<any>(null);
  const [stats, setStats] = useState<any>(null);
  const [addr, setAddr] = useState("");
  const [code, setCode] = useState("");
  const [attemptToken, setAttemptToken] = useState("");
  // A live-game winner's prize (null = the pool's usual amount), or why the pass can't be used.
  const [prize, setPrize] = useState<{ amount: string | null; reason?: string } | null>(null);
  const [captcha, setCaptcha] = useState("");
  const [state, setState] = useState<"idle" | "pending" | "sent" | "error">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  const [txid, setTxid] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  // Only the organizer's own browser remembers this pool, so only they see
  // the Manage button. Claimants never do.
  const [manages, setManages] = useState(false);
  useEffect(() => { setManages(!!rememberedPool(params.id)); }, [params.id]);
  const tsRef = useRef<HTMLDivElement>(null);
  const tsRendered = useRef(false);

  async function refresh() {
    const r = await fetch(`/api/pools/${params.id}/stats`);
    if (r.ok) { const d = await r.json(); setPool({ ...d.pool, gating_quiz: d.gating_quiz ?? null }); setStats(d.stats); }
  }
  useEffect(() => {
    refresh();
    // Prefill claim code from a QR / shared link (?code=ABCD2345)
    const sp = new URLSearchParams(window.location.search);
    const c = sp.get("code");
    if (c) setCode(c.toUpperCase());
    // Quiz-gated pools land back here with ?token=... after passing the quiz.
    const tok = sp.get("token");
    if (tok) {
      setAttemptToken(tok);
      fetch(`/api/pools/${params.id}/prize?token=${encodeURIComponent(tok)}`, { cache: "no-store" })
        .then((r) => r.json()).then((d) => setPrize(d.ok ? { amount: d.amount ?? null } : { amount: null, reason: d.reason }))
        .catch(() => {});
    }
  }, []);

  // Mount Cloudflare Turnstile for public pools when a sitekey is configured.
  useEffect(() => {
    if (!pool || pool.claim_mode !== "public" || !TURNSTILE_SITEKEY) return;
    const render = () => {
      if (window.turnstile && tsRef.current && !tsRendered.current) {
        tsRendered.current = true;
        window.turnstile.render(tsRef.current, {
          sitekey: TURNSTILE_SITEKEY,
          callback: (t: string) => setCaptcha(t),
          "expired-callback": () => setCaptcha(""),
          "error-callback": () => setCaptcha(""),
        });
      }
    };
    const id = "cf-turnstile";
    if (!document.getElementById(id)) {
      const s = document.createElement("script");
      s.id = id;
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true; s.defer = true; s.onload = render;
      document.head.appendChild(s);
    } else render();
  }, [pool]);

  async function claim() {
    setMsg(null); setState("pending");
    try {
      const res = await fetch("/api/claim", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poolId: params.id, destAddress: addr, code: code || undefined, captchaToken: captcha || undefined, attemptToken: attemptToken || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Claim failed");
      const id = data.claimId;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const s = await (await fetch(`/api/claim?id=${id}`)).json();
        if (s.status === "sent") { setTxid(s.txid); setState("sent"); refresh(); return; }
        if (s.status === "failed") throw new Error(s.error || "Send failed");
      }
      setState("pending"); setMsg("Still processing — your claim is queued.");
    } catch (e: any) { setState("error"); setMsg(e.message); }
  }

  if (!pool) return <main><div className="crumbs"><Link href="/pools">Pools</Link></div><span className="skel" style={{ width: 360, height: 56 }}>.</span></main>;

  const needsCaptcha = pool.claim_mode === "public" && !!TURNSTILE_SITEKEY;
  const pct = stats && pool.max_claims ? (stats.claimed / pool.max_claims) * 100 : 0;
  const how = pool.claim_mode === "code" ? "with your event code" : pool.claim_mode === "quiz" ? "by passing the quiz" : "to your address";

  async function share() {
    const url = pool.tag ? `${window.location.origin}/c/${pool.tag}` : `${window.location.origin}/pools/${pool.id}`;
    try { await navigator.clipboard.writeText(url); setShared(true); setTimeout(() => setShared(false), 1800); } catch {}
  }

  return (
    <main>
      <div className="crumbs"><Link href="/pools">Pools</Link><span className="chev">›</span><span>{pool.name}</span></div>
      <div className="title-row">
        <h1 style={{ marginBottom: 4 }}>{pool.name}<Stop /></h1>
        <div className="actions">
          {manages && (
            <Link href={`/pools/${pool.id}/admin`} className="btn" style={{ padding: "9px 16px", fontSize: 14.5 }}>
              Manage pool
            </Link>
          )}
          <button className="link" onClick={share}>{shared ? "Link copied" : "Share"}</button>
          <Link href="/pools">All pools ›</Link>
        </div>
      </div>
      <p className="muted" style={{ margin: 0 }}>{pool.created_at ? fmtDate(pool.created_at) : ""}</p>

      <div className="detail-head">
        <Cube pct={pct} size={150} />
        <div>
          <div className="k">Claim {fmtZec(prize?.amount ?? pool.amount_per_claim)} ZEC {prize?.amount ? "(your prize)" : how}</div>
          <div className="hash">pool/{pool.id}</div>
        </div>
        <span className="confirm">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.6 2.6L16 9.5" /></svg>
          {pool.status === "active" ? "Active" : String(pool.status).replace(/_/g, " ")} · {pool.network}
        </span>
      </div>

      {stats && (
        <Strip items={[
          { label: "Per claim", value: `${fmtZec(pool.amount_per_claim)} ZEC` },
          { label: "Claimed", value: stats.claimed, gold: stats.claimed > 0 },
          { label: "Remaining", value: stats.remaining },
          { label: "Unique wallets", value: stats.uniqueClaimers },
          { label: "Mode", value: MODE_LABEL[pool.claim_mode] ?? pool.claim_mode },
        ]} />
      )}

      {stats && (
        <div className="split" style={{ borderTop: 0, paddingTop: 4 }}>
          <div className="ring-wrap">
            <Ring pct={pct} />
            <div>
              <div className="k">Claim progress</div>
              <div className="t">{stats.claimed} of {pool.max_claims} claims</div>
              <div className="s">{stats.remaining === 0 ? "Fully claimed" : `${stats.remaining} left in this pool`}</div>
            </div>
          </div>
          <SplitRows
            title="Claim states"
            parts={[
              { label: "Sent", value: stats.sent, color: TONES.sent, display: claims(stats.sent) },
              { label: "In the queue", value: stats.pending, color: TONES.sending, display: claims(stats.pending) },
              { label: "Confirming", value: stats.unknown || 0, color: TONES.unknown, display: claims(stats.unknown || 0) },
              { label: "Remaining", value: stats.remaining, color: TONES.remaining, display: claims(stats.remaining) },
            ]}
            foot="Each claim counts once. Addresses are hashed, never shown."
          />
        </div>
      )}

      <div className="sec-head"><h2>Claim your ZEC</h2></div>
      <div className="narrow">
      {state === "sent" ? (
        <div className="notice ok">
          Sent! txid: <span className="mono" style={{ wordBreak: "break-all" }}>{txid}</span>
        </div>
      ) : pool.status !== "active" ? (
        <div className="notice">
          {pool.status === "provision_failed"
            ? "This pool failed to set up. Please contact the organizer."
            : String(pool.status).startsWith("provision")
            ? "This pool is being set up. Check back in a moment."
            : "This pool isn't active right now."}
        </div>
      ) : stats?.remaining === 0 ? (
        <div className="notice err">This pool is fully claimed.</div>
      ) : pool.claim_mode === "quiz" && !attemptToken ? (
        <div className="panel">
          <h3>Learn to earn</h3>
          <p className="muted" style={{ marginTop: 0 }}>Pass this event&apos;s Zcash quiz to unlock your claim.</p>
          {pool.gating_quiz ? (
            <a href={`/quiz/${pool.gating_quiz.id}?claimPool=${pool.id}`}>
              <button className="gold">Take the quiz ({pool.gating_quiz.pass_pct}% to pass)</button>
            </a>
          ) : (
            <div className="notice err" style={{ marginTop: 10 }}>No quiz is set up for this pool yet.</div>
          )}
        </div>
      ) : (
        <div className="panel">
          {pool.claim_mode === "quiz" && (prize?.reason
            ? <div className="notice err" style={{ marginBottom: 14 }}>{prize.reason}</div>
            : <div className="notice ok" style={{ marginBottom: 14 }}>
                {prize?.amount ? `You won ${fmtZec(prize.amount)} ZEC. Paste your address to claim it.` : "Quiz passed. Claim your reward below."}
              </div>)}
          <label style={{ marginTop: 0 }}>Your Zcash address</label>
          <input className="mono" placeholder="u1… / zs… / t1…" value={addr} onChange={(e) => setAddr(e.target.value)} />
          {pool.claim_mode === "code" && (
            <>
              <label>Claim code</label>
              <input className="mono" placeholder="ABCD2345" value={code} onChange={(e) => setCode(e.target.value)} />
            </>
          )}
          {needsCaptcha && <div ref={tsRef} style={{ marginTop: 16 }} />}
          {msg && <div className="notice err" style={{ marginTop: 14 }}>{msg}</div>}
          <div className="row" style={{ marginTop: 18 }}>
            <button className="gold" onClick={claim} disabled={state === "pending" || !addr || (needsCaptcha && !captcha)}>
              {state === "pending" ? "Sending…" : `Claim ${fmtZec(prize?.amount ?? pool.amount_per_claim)} ZEC`}
            </button>
            <a className="muted" style={{ fontSize: 14 }} href="https://zodl.com/download/" target="_blank" rel="noopener">No wallet yet? Get Zodl ↗</a>
          </div>
          {pool.has_claim_note && (
            <p className="muted" style={{ fontSize: 13.5, marginBottom: 0 }}>
              This payout includes a private note from the organizer. Read it in your wallet; shielded addresses only.
            </p>
          )}
        </div>
      )}
      </div>
    </main>
  );
}
