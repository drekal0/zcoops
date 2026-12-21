"use client";
// Create a quiz without setting up a pool first.
//   New quiz   -> write it -> set the prize pool zcoops creates for it -> fund it (optional) -> host
//   Use my pool -> sign in with the pool's tag + PIN (or pick a remembered pool) -> write it -> host
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Stop } from "@/components/ui";
import { QuizEditor, type QuizPayload } from "@/components/quiz-editor";
import { QrBlock } from "@/components/qr";
import { HOST_KEY, store } from "@/components/game";
import { isValidUriAmount, paymentUri } from "@/domain/zip321";
import { rememberedPools, rememberPool, type RememberedPool } from "@/lib/remembered";

type Step = "start" | "signin" | "edit" | "pool" | "done";
type Target = { kind: "new" } | { kind: "pool"; id: string; key: string; name: string };
type Made = { quizId: string; poolId: string; key: string; poolName: string; isNew: boolean; amount?: string; maxClaims?: number };

const trimZec = (z: string) => (z.includes(".") ? z.replace(/0+$/, "").replace(/\.$/, "") : z);

export default function NewQuiz() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("start");
  const [target, setTarget] = useState<Target | null>(null);
  const [mine, setMine] = useState<RememberedPool[]>([]);
  const [draft, setDraft] = useState<QuizPayload | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Sign-in
  const [tag, setTag] = useState("");
  const [pin, setPin] = useState("");
  // Prize pool for a new quiz
  const [poolName, setPoolName] = useState("");
  const [amount, setAmount] = useState("0.01");
  const [maxClaims, setMaxClaims] = useState("50");

  useEffect(() => { setMine(rememberedPools()); }, []);

  async function signIn() {
    setErr(null); setBusy(true);
    try {
      const t = tag.trim().toUpperCase();
      const r = await fetch(`/api/c/${encodeURIComponent(t)}/login`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "That tag and PIN don't match.");
      const s = await (await fetch(`/api/pools/${d.poolId}/stats?key=${encodeURIComponent(d.manageKey)}`)).json();
      const name = String(s?.pool?.name ?? t);
      rememberPool({ id: d.poolId, key: d.manageKey, name, tag: t });
      setTarget({ kind: "pool", id: d.poolId, key: d.manageKey, name });
      setPin(""); setStep("edit");
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  async function submitToPool(payload: QuizPayload) {
    if (target?.kind !== "pool") return { ok: false as const, error: "No pool selected." };
    const r = await fetch(`/api/pools/${target.id}/quizzes`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-manage-key": target.key }, body: JSON.stringify(payload),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false as const, error: d.reason || d.error || "Could not create the quiz." };
    setMade({ quizId: d.quizId, poolId: target.id, key: target.key, poolName: target.name, isNew: false });
    setStep("done");
    return { ok: true as const };
  }

  async function createWithPool() {
    if (!draft) return;
    setErr(null); setBusy(true);
    try {
      const r = await fetch(`/api/quizzes/new`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quiz: draft, pool: { name: poolName, amountPerClaim: amount, maxClaims: Number(maxClaims) } }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Could not create the quiz.");
      rememberPool({ id: d.poolId, key: d.manageKey, name: d.poolName });
      setMade({ quizId: d.quizId, poolId: d.poolId, key: d.manageKey, poolName: d.poolName, isNew: true, amount, maxClaims: Number(maxClaims) });
      setStep("done");
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  const crumbs = (
    <div className="crumbs"><Link href="/quizzes">Quizzes</Link><span className="chev">›</span><span>Create a quiz</span></div>
  );

  if (step === "done" && made) return <main className="g-wrap">{crumbs}<Done made={made} router={router} /></main>;

  return (
    <main className="g-wrap">
      {crumbs}
      <h1 style={{ marginBottom: 6 }}>Create a quiz<Stop /></h1>

      {step === "start" && (
        <>
          <p className="lede" style={{ marginTop: 0 }}>Write a quiz, play it live on a projector or let people play on their own. Prizes in ZEC are optional.</p>
          <div className="g-cards" style={{ marginTop: 22 }}>
            <button className="g-card g-choice" onClick={() => { setTarget({ kind: "new" }); setStep("edit"); }}>
              <span className="pill gold">Start here</span>
              <h3>New quiz</h3>
              <p className="muted" style={{ margin: 0 }}>Write your questions first. When you finish, zcoops sets up a prize pool for this quiz, and you can fund it then or later.</p>
            </button>
            <button className="g-card g-choice" onClick={() => setStep("signin")}>
              <span className="pill">Have a pool?</span>
              <h3>Use my pool</h3>
              <p className="muted" style={{ margin: 0 }}>Sign in with your pool&rsquo;s tag and PIN, and the quiz pays its prizes from that pool.</p>
            </button>
          </div>
          {mine.length > 0 && (
            <div style={{ marginTop: 22 }}>
              <div className="muted" style={{ fontSize: 14, marginBottom: 8 }}>Or use a pool you manage on this browser:</div>
              <div className="row">
                {mine.map((p) => (
                  <button key={p.id} className="ghost" onClick={() => { setTarget({ kind: "pool", id: p.id, key: p.key, name: p.name }); setStep("edit"); }}>
                    {p.name}{p.tag ? ` · ${p.tag}` : ""}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {step === "signin" && (
        <form className="panel" style={{ maxWidth: 520, marginTop: 16 }} onSubmit={(e) => { e.preventDefault(); signIn(); }}>
          <h3 style={{ marginTop: 0 }}>Sign in with your pool</h3>
          <p className="muted" style={{ marginTop: 0 }}>Use the short tag and PIN you set in the pool&rsquo;s admin page under Share &amp; access.</p>
          <label htmlFor="tag">Pool tag</label>
          <input id="tag" autoComplete="off" placeholder="e.g. IBADAN" value={tag} onChange={(e) => setTag(e.target.value.replace(/[^A-Za-z0-9]/g, "").slice(0, 24))} autoFocus />
          <label htmlFor="pin">PIN</label>
          <input id="pin" type="password" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value)} />
          <div className="row" style={{ marginTop: 16 }}>
            <button className="gold" disabled={busy || tag.length < 3 || pin.length < 6}>{busy ? "Signing in…" : "Sign in"}</button>
            <button type="button" className="ghost" onClick={() => { setStep("start"); setErr(null); }}>Back</button>
          </div>
          <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>No tag or PIN yet? Open the pool with its manage link and set them under Share &amp; access.</p>
        </form>
      )}

      {(step === "edit" || step === "pool") && target && (
        <>
          <div className="notice" style={{ marginTop: 6 }}>
            {target.kind === "new"
              ? <>New quiz. After your questions you&rsquo;ll set up its prize pool.</>
              : <>Prizes come from <b>{target.name}</b>. Players unlock a claim from it by passing.</>}{" "}
            <button className="ghost" style={{ padding: "3px 10px", fontSize: 13, marginLeft: 6 }} onClick={() => { setStep("start"); setTarget(null); setDraft(null); }}>Change</button>
          </div>
          {/* Kept mounted (hidden) on the pool step, so going back keeps every question. */}
          <div className="panel" style={{ marginTop: 14, display: step === "edit" ? "block" : "none" }}>
            <QuizEditor
              submitLabel={target.kind === "new" ? "Next: prize pool →" : "Create quiz"}
              showGates={target.kind === "pool"} defaultGates resetOnSuccess={false}
              submit={async (payload) => {
                if (target.kind === "pool") return submitToPool(payload);
                if (!String(payload.title ?? "").trim()) return { ok: false, error: "Give the quiz a title." };
                setDraft(payload); setPoolName((n) => n || String(payload.title)); setStep("pool"); setErr(null);
                return { ok: true };
              }}
              generate={(body) => target.kind === "pool"
                ? fetch(`/api/pools/${target.id}/quizzes/generate?key=${encodeURIComponent(target.key)}`, {
                    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
                  })
                : fetch(`/api/quizzes/draft`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })}
            />
          </div>

          {step === "pool" && (
            <div className="panel" style={{ marginTop: 14, maxWidth: 640 }}>
              <h3 style={{ marginTop: 0 }}>Prize pool</h3>
              <p className="muted" style={{ marginTop: 0 }}>
                zcoops creates a pool to hold this quiz&rsquo;s ZEC. The amount below is what each player who passes gets.
                When you host it live you can switch to a podium, top N, a pot split by points, or no prizes.
              </p>
              <label htmlFor="pn">Pool name</label>
              <input id="pn" maxLength={80} value={poolName} onChange={(e) => setPoolName(e.target.value)} />
              <div className="row" style={{ gap: 16, alignItems: "flex-end" }}>
                <div style={{ flex: "1 1 180px" }}>
                  <label htmlFor="pa">Reward per winner</label>
                  <div className="g-zec"><input id="pa" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} /><span>ZEC</span></div>
                </div>
                <div style={{ flex: "1 1 180px" }}>
                  <label htmlFor="pm">Most winners</label>
                  <input id="pm" inputMode="numeric" value={maxClaims} onChange={(e) => setMaxClaims(e.target.value.replace(/\D/g, "").slice(0, 5))} />
                </div>
              </div>
              {isValidUriAmount(amount) && Number(maxClaims) > 0 && (
                <p className="muted" style={{ fontSize: 13.5 }}>Paying everyone could use up to {trimZec((Number(amount) * Number(maxClaims)).toFixed(8))} ZEC. You only fund what you want to give.</p>
              )}
              <div className="row" style={{ marginTop: 16 }}>
                <button className="gold" onClick={createWithPool} disabled={busy}>{busy ? "Creating…" : "Create quiz and prize pool"}</button>
                <button className="ghost" onClick={() => setStep("edit")}>Back to questions</button>
              </div>
            </div>
          )}
        </>
      )}
      {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}
    </main>
  );
}

function Done({ made, router }: { made: Made; router: ReturnType<typeof useRouter> }) {
  const [stats, setStats] = useState<any>(null);
  const [fund, setFund] = useState(() => made.amount ? trimZec((Number(made.amount) * Math.min(made.maxClaims ?? 10, 10)).toFixed(8)) : "");
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState("");
  useEffect(() => { setOrigin(window.location.origin); }, []);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const r = await fetch(`/api/pools/${made.poolId}/stats?key=${encodeURIComponent(made.key)}`, { cache: "no-store" });
      if (r.ok && !stop) setStats(await r.json());
    };
    tick();
    const t = setInterval(tick, 4000);
    return () => { stop = true; clearInterval(t); };
  }, [made]);

  async function host() {
    setErr(null);
    const r = await fetch(`/api/quizzes/${made.quizId}/live`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-manage-key": made.key }, body: JSON.stringify({ roomCode: true }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d.error || "Could not start a live game."); return; }
    store(HOST_KEY(d.sessionId), d.hostKey);
    router.push(`/live/${d.sessionId}`);
  }

  const manageLink = `${origin}/pools/${made.poolId}/admin?key=${made.key}`;
  const addr: string | null = stats?.deposit_address ?? null;
  const f = stats?.funding;
  const fundOk = fund && isValidUriAmount(fund);

  return (
    <>
      <h1 style={{ marginBottom: 6 }}>Your quiz is ready<Stop /></h1>
      <p className="lede" style={{ marginTop: 0 }}>Prizes come from <b>{made.poolName}</b>.</p>
      <div className="row" style={{ marginTop: 16 }}>
        <button className="gold" onClick={host}>Host it live now</button>
        <Link className="btn ghost" href={`/quiz/${made.quizId}`}>Open the quiz page</Link>
        <Link className="btn ghost" href={`/pools/${made.poolId}/admin`}>Manage the pool</Link>
      </div>
      {err && <div className="notice err" style={{ marginTop: 12 }}>{err}</div>}

      <div className="g-intro" style={{ marginTop: 26 }}>
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Fund the prize pool</h3>
          {!addr ? (
            <p className="muted">Setting up the pool&rsquo;s address. This takes a moment…</p>
          ) : (
            <>
              <p className="muted" style={{ marginTop: 0 }}>Send ZEC from any Zcash wallet. Add a little extra for network fees. It shows here once confirmed, usually a few minutes.</p>
              <label htmlFor="fa">Amount to send</label>
              <div className="g-zec" style={{ maxWidth: 240 }}><input id="fa" inputMode="decimal" value={fund} onChange={(e) => setFund(e.target.value.replace(/[^\d.]/g, ""))} /><span>ZEC</span></div>
              <div className="row" style={{ marginTop: 16, alignItems: "flex-start", gap: 22 }}>
                <QrBlock value={paymentUri(addr, fundOk ? fund : null)} size={170} filename="fund-quiz-pool" caption={fundOk ? `Send ${fund} ZEC` : "Send any amount"} />
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div className="muted" style={{ fontSize: 13 }}>Pool address</div>
                  <div className="mono" style={{ wordBreak: "break-all", marginTop: 4 }}>{addr}</div>
                  {f?.enforced && <p style={{ marginTop: 12 }}>In the pool: <b className="mono">{trimZec(String(f.deposited ?? "0"))} ZEC</b></p>}
                </div>
              </div>
            </>
          )}
          <p className="muted" style={{ fontSize: 13.5, marginBottom: 0 }}>
            Not funding yet? You can still host it: pick <b>No prizes</b> in the lobby&rsquo;s Rewards, or fund later from Manage the pool.
          </p>
        </div>

        {made.isNew && (
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Save your manage link</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              This browser remembers the pool (see My pools). To manage it from another device, keep this link private and safe,
              or set a short tag and PIN in the pool&rsquo;s admin page under Share &amp; access.
            </p>
            <div className="mono" style={{ wordBreak: "break-all", fontSize: 12.5, padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 9 }}>{manageLink}</div>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="ghost" onClick={async () => { try { await navigator.clipboard.writeText(manageLink); setCopied(true); } catch {} }}>{copied ? "Copied" : "Copy link"}</button>
              <Link className="btn ghost" href={`/pools/${made.poolId}/admin`}>Set tag and PIN</Link>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
