"use client";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import Link from "next/link";
import { Cube, fmtZec, MODE_LABEL, Ring, SplitRows, Stop, Strip, TONES } from "@/components/ui";
import { checkMemo, DEFAULT_CLAIM_MEMO, MEMO_MAX_BYTES } from "@/domain/memo";

export default function AdminDashboard({ params }: { params: { id: string } }) {
  const [key, setKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [data, setData] = useState<any>(null);
  const [count, setCount] = useState("50");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Batch payouts
  const [payoutLabel, setPayoutLabel] = useState("");
  const [payoutText, setPayoutText] = useState("");
  const [payoutBatches, setPayoutBatches] = useState<any[]>([]);
  const [payoutMsg, setPayoutMsg] = useState<string | null>(null);
  const [payoutErrors, setPayoutErrors] = useState<any[] | null>(null);
  const [payoutBusy, setPayoutBusy] = useState(false);

  // Quizzes
  type QQ = { prompt: string; options: string[]; correctIndex: number; explanation: string };
  const blankQ = (): QQ => ({ prompt: "", options: ["", ""], correctIndex: 0, explanation: "" });
  const [quizTitle, setQuizTitle] = useState("");
  const [quizDesc, setQuizDesc] = useState("");
  const [quizPassPct, setQuizPassPct] = useState("70");
  const [quizGates, setQuizGates] = useState(false);
  const [quizQuestions, setQuizQuestions] = useState<QQ[]>([blankQ()]);
  const [quizList, setQuizList] = useState<any[]>([]);
  const [quizMsg, setQuizMsg] = useState<string | null>(null);
  const [quizErr, setQuizErr] = useState<string | null>(null);
  const [quizBusy, setQuizBusy] = useState(false);

  // AI quiz generation (drafts into the manual editor below)
  const [genTopic, setGenTopic] = useState("");
  const [genCount, setGenCount] = useState("5");
  const [genDifficulty, setGenDifficulty] = useState("medium");
  const [genSource, setGenSource] = useState("");
  const [genPdfName, setGenPdfName] = useState<string | null>(null);
  const [genPdfB64, setGenPdfB64] = useState<string | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [genErr, setGenErr] = useState<string | null>(null);
  const [genMsg, setGenMsg] = useState<string | null>(null);

  // Claim memo: loaded once from the server, then owned by the editor so the
  // periodic refresh never overwrites what the organizer is typing.
  const [memoText, setMemoText] = useState("");
  const [memoLoaded, setMemoLoaded] = useState(false);
  const [memoSaved, setMemoSaved] = useState("");
  const [memoBusy, setMemoBusy] = useState(false);
  const [memoMsg, setMemoMsg] = useState<string | null>(null);
  const [memoErr, setMemoErr] = useState<string | null>(null);

  // Pick up the manage key from the URL (?key=...) — the create flow lands here
  // with it, and the manage link is what you share with co-organizers.
  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("key");
    if (k) setKey(k);
  }, []);

  async function load() {
    if (!key) return;
    const r = await fetch(`/api/pools/${params.id}/stats?key=${encodeURIComponent(key)}`);
    if (r.ok) {
      const d = await r.json();
      setData(d);
      if (d.memo && !memoLoaded) {
        setMemoText(d.memo.template || "");
        setMemoSaved(d.memo.template || "");
        setMemoLoaded(true);
      }
    }
  }

  async function saveMemo(next: string | null) {
    setMemoMsg(null); setMemoErr(null); setMemoBusy(true);
    try {
      const r = await fetch(`/api/pools/${params.id}/memo`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "x-manage-key": key },
        body: JSON.stringify({ memo: next }),
      });
      const d = await r.json();
      if (!r.ok) { setMemoErr(d.error || "Could not save the memo."); return; }
      const saved = d.memo || "";
      setMemoText(saved); setMemoSaved(saved);
      setMemoMsg(saved ? "Saved. Every claim sent from now on includes this memo." : "Memo removed. Claims are sent without one.");
    } catch (e: any) {
      setMemoErr(e.message || "Could not save the memo.");
    } finally {
      setMemoBusy(false);
    }
  }
  async function loadPayouts() {
    if (!key) return;
    const r = await fetch(`/api/pools/${params.id}/payouts?key=${encodeURIComponent(key)}`);
    if (r.ok) { const d = await r.json(); setPayoutBatches(d.batches || []); }
  }
  async function loadQuizzes() {
    if (!key) return;
    const r = await fetch(`/api/pools/${params.id}/quizzes?key=${encodeURIComponent(key)}`);
    if (r.ok) { const d = await r.json(); setQuizList(d.quizzes || []); }
  }
  useEffect(() => {
    load(); loadPayouts(); loadQuizzes();
    const t = setInterval(() => { load(); loadPayouts(); }, 4000); // live-ish dashboard
    return () => clearInterval(t);
  }, [key]);

  // Quiz builder helpers
  function updateQ(i: number, patch: Partial<QQ>) {
    setQuizQuestions((qs) => qs.map((q, idx) => (idx === i ? { ...q, ...patch } : q)));
  }
  function setOption(qi: number, oi: number, val: string) {
    setQuizQuestions((qs) => qs.map((q, idx) => idx === qi
      ? { ...q, options: q.options.map((o, j) => (j === oi ? val : o)) } : q));
  }
  function addOption(qi: number) {
    setQuizQuestions((qs) => qs.map((q, idx) => idx === qi && q.options.length < 6
      ? { ...q, options: [...q.options, ""] } : q));
  }
  function removeOption(qi: number, oi: number) {
    setQuizQuestions((qs) => qs.map((q, idx) => {
      if (idx !== qi || q.options.length <= 2) return q;
      const options = q.options.filter((_, j) => j !== oi);
      let correctIndex = q.correctIndex;
      if (oi === q.correctIndex) correctIndex = 0;
      else if (oi < q.correctIndex) correctIndex -= 1;
      return { ...q, options, correctIndex };
    }));
  }
  async function submitQuiz() {
    setQuizMsg(null); setQuizErr(null); setQuizBusy(true);
    try {
      const r = await fetch(`/api/pools/${params.id}/quizzes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-manage-key": key },
        body: JSON.stringify({
          title: quizTitle, description: quizDesc, passPct: Number(quizPassPct),
          gatesClaims: quizGates, questions: quizQuestions,
        }),
      });
      const d = await r.json();
      if (!r.ok) { setQuizErr(d.reason || d.error || "Could not create quiz."); return; }
      setQuizMsg(`Quiz created${quizGates ? " — this pool now unlocks claims by passing it." : "."}`);
      setQuizTitle(""); setQuizDesc(""); setQuizPassPct("70"); setQuizGates(false); setQuizQuestions([blankQ()]);
      loadQuizzes(); load();
    } catch (e: any) { setQuizErr(e.message); } finally { setQuizBusy(false); }
  }

  // Read a chosen PDF into base64 in the browser (the model reads it natively).
  async function onPickPdf(file: File | null) {
    setGenErr(null);
    if (!file) { setGenPdfName(null); setGenPdfB64(null); return; }
    if (file.type !== "application/pdf") { setGenErr("Please choose a PDF file."); return; }
    if (file.size > 4 * 1024 * 1024) { setGenErr("PDF is larger than 4MB — paste the key notes instead."); return; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    setGenPdfB64(btoa(binary));
    setGenPdfName(file.name);
  }

  async function generateDraft() {
    setGenErr(null); setGenMsg(null); setGenBusy(true);
    try {
      const r = await fetch(`/api/pools/${params.id}/quizzes/generate?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          topic: genTopic, count: Number(genCount), difficulty: genDifficulty,
          sourceText: genSource || undefined, pdfBase64: genPdfB64 || undefined,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) { setGenErr(d.reason || d.error || "Generation failed."); return; }
      const draft = d.draft;
      if (!quizTitle.trim()) setQuizTitle(draft.title || "");
      if (!quizDesc.trim()) setQuizDesc(draft.description || "");
      setQuizQuestions((draft.questions || []).map((q: any) => ({
        prompt: q.prompt || "",
        options: Array.isArray(q.options) && q.options.length >= 2 ? q.options.map((o: any) => String(o)) : ["", ""],
        correctIndex: Number.isInteger(q.correctIndex) ? q.correctIndex : 0,
        explanation: q.explanation || "",
      })));
      setGenMsg(`Drafted ${draft.questions.length} question(s). Review and edit below, then Create quiz.`);
    } catch (e: any) { setGenErr(e.message); } finally { setGenBusy(false); }
  }

  // Parse "address,amount" (comma or whitespace separated) lines into recipients.
  function parseRecipients(text: string) {
    const out: { address: string; amount: string }[] = [];
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.split(/[\s,]+/).filter(Boolean);
      out.push({ address: parts[0] ?? "", amount: parts[1] ?? "" });
    }
    return out;
  }

  async function submitPayout() {
    setPayoutMsg(null); setPayoutErrors(null); setPayoutBusy(true);
    try {
      const recipients = parseRecipients(payoutText);
      if (!recipients.length) { setPayoutMsg("Add at least one address,amount line."); return; }
      const r = await fetch(`/api/pools/${params.id}/payouts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-manage-key": key },
        body: JSON.stringify({ label: payoutLabel, recipients }),
      });
      const d = await r.json();
      if (!r.ok) {
        setPayoutMsg(d.reason || d.error || "Failed to create batch.");
        if (d.errors) setPayoutErrors(d.errors);
        return;
      }
      setPayoutMsg(`Queued ${d.itemCount} payout(s), ${d.totalAmount} ZEC total. The worker will send them shortly.`);
      setPayoutText(""); setPayoutLabel("");
      loadPayouts();
    } catch (e: any) {
      setPayoutMsg(e.message || "Failed.");
    } finally {
      setPayoutBusy(false);
    }
  }

  async function genCodes() {
    setErr(null); setCodes(null);
    const r = await fetch(`/api/pools/${params.id}/codes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-manage-key": key },
      body: JSON.stringify({ count: Number(count) }),
    });
    const d = await r.json();
    if (!r.ok) { setErr(d.error || "Failed"); return; }
    setCodes(d.codes);
  }

  // No key yet, or the key didn't unlock the manager view: ask for it.
  if (!key || (data && !data.recent && !data.deposit_address)) {
    return (
      <main>
        <div className="crumbs"><Link href="/pools">Pools</Link><span className="chev">›</span><span>Manage</span></div>
        <h1>Manage pool<Stop /></h1>
        <div className="panel narrow" style={{ marginTop: 18 }}>
          <label>Manage key</label>
          <input placeholder="Paste your manage key" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} />
          <p className="muted mono" style={{ marginTop: 8 }}>
            You got this when you created the pool. Or open your manage link directly.
          </p>
          <div style={{ marginTop: 12 }}>
            <button onClick={() => { setData(null); setKey(keyInput.trim()); }}>Unlock</button>
          </div>
          {key && data && !data.recent && (
            <div className="notice err" style={{ marginTop: 14 }}>That key doesn&apos;t manage this pool.</div>
          )}
        </div>
      </main>
    );
  }

  if (!data) return <main><span className="skel" style={{ width: 360, height: 56 }}>.</span></main>;

  const { pool, stats, codes: codeStats, recent } = data;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const claimUrl = `${origin}/pools/${pool.id}`;
  const manageUrl = `${origin}/pools/${pool.id}/admin?key=${encodeURIComponent(key)}`;

  return (
    <main>
      <div className="crumbs"><Link href="/pools">Pools</Link><span className="chev">›</span><Link href={`/pools/${pool.id}`}>{pool.name}</Link><span className="chev">›</span><span>Manage</span></div>
      <div className="title-row">
        <h1 style={{ marginBottom: 4 }}>{pool.name}<Stop /></h1>
        <div className="actions">
          <Link href={`/pools/${pool.id}`}>Claim page ›</Link>
        </div>
      </div>
      <p className="muted" style={{ margin: 0 }}>Organizer dashboard · {MODE_LABEL[pool.claim_mode] ?? pool.claim_mode} · {fmtZec(pool.amount_per_claim)} ZEC per claim</p>

      <div className="detail-head">
        <Cube pct={pool.max_claims ? (stats.claimed / pool.max_claims) * 100 : 0} size={150} />
        <div>
          <div className="k">Claim link · share with claimants</div>
          <div className="hash"><a href={`/pools/${pool.id}`}>{claimUrl}</a></div>
          <div className="k" style={{ marginTop: 18 }}>Manage link · keep secret, share only with co-organizers</div>
          <div className="hash gold">{manageUrl}</div>
        </div>
        <span className={`pill ${pool.status === "active" ? "green" : "gold"}`}>{String(pool.status).replace(/_/g, " ")} · {pool.network}</span>
      </div>

      <Strip items={[
        { label: "Claimed", value: stats.claimed, gold: stats.claimed > 0 },
        { label: "Remaining", value: stats.remaining },
        { label: "Unique wallets", value: stats.uniqueClaimers },
        { label: "Pending", value: stats.pending },
        { label: "Sent", value: stats.sent },
        ...(stats.failed > 0 ? [{ label: "Failed", value: <span style={{ color: "var(--red)" }}>{stats.failed}</span> }] : []),
      ]} />

      {data.funding?.enforced && (
        <div className="split" style={{ paddingTop: 4 }}>
          <div className="ring-wrap">
            <Ring pct={Number(data.funding.deposited) > 0 ? Math.max(0, (Number(data.funding.available) / Number(data.funding.deposited)) * 100) : 0} />
            <div>
              <div className="k">Funding left</div>
              <div className="t">{fmtZec(Math.max(0, Number(data.funding.available)))} ZEC available</div>
              <div className="s">of {fmtZec(data.funding.deposited)} ZEC deposited</div>
            </div>
          </div>
          <SplitRows
            title="Where the deposits went"
            parts={[
              { label: "Available", value: Number(data.funding.available), color: TONES.sent, display: `${fmtZec(data.funding.available)} ZEC` },
              { label: "Queued", value: Number(data.funding.queued), color: TONES.queued, display: `${fmtZec(data.funding.queued)} ZEC` },
              { label: "Paid out", value: Number(data.funding.spent), color: "var(--slate)", display: `${fmtZec(data.funding.spent)} ZEC` },
              { label: "Network fees", value: Number(data.funding.fees), color: TONES.sending, display: `${fmtZec(data.funding.fees, 5)} ZEC` },
            ]}
            foot="Queued is reserved from Available. Fees follow ZIP-317."
          />
        </div>
      )}

      <h2>Funding</h2>
      <div className="panel">
        {pool.status === "active" && data.deposit_address ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>Send ZEC to this address to fund the pool:</p>
            <div className="code" style={{ textAlign: "left", wordBreak: "break-all" }}>{data.deposit_address}</div>
            {data.funding?.enforced && (
              <>
                <div className="stats" style={{ marginTop: 14 }}>
                  <div className="stat"><div className="n mono">{Number(data.funding.available).toFixed(4)}</div><div className="l">Available ZEC</div></div>
                  <div className="stat"><div className="n mono">{Number(data.funding.deposited).toFixed(4)}</div><div className="l">Deposited</div></div>
                  <div className="stat"><div className="n mono">{Number(data.funding.spent).toFixed(4)}</div><div className="l">Paid out</div></div>
                  <div className="stat"><div className="n mono">{Number(data.funding.fees).toFixed(5)}</div><div className="l">Fees</div></div>
                </div>
                <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
                  Deposits are credited after confirmations (a few minutes). Queued payments:{" "}
                  <span className="mono">{data.funding.queued} ZEC</span>.
                </p>
                {data.funding.unknown_sends > 0 && (
                  <div className="notice err" style={{ marginTop: 10 }}>
                    {data.funding.unknown_sends} send(s) have an unconfirmed outcome. They are held (never re-sent)
                    until the wallet confirms whether they went out.
                  </div>
                )}
              </>
            )}
          </>
        ) : pool.status === "provision_failed" ? (
          <div className="notice err" style={{ margin: 0 }}>
            Provisioning failed{data.provision_error ? `: ${data.provision_error}` : ""}. Check the worker and wallet backend.
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>Provisioning the deposit address… this updates automatically once the worker picks it up.</p>
        )}
      </div>

      <h2>Claim memo</h2>
      <div className="panel">
        <p className="muted" style={{ marginTop: 0 }}>
          A note sent with every claim payout. It travels encrypted inside the shielded transaction, so only the claimant
          can read it in their wallet. Use <span className="mono">{"{pool}"}</span> and{" "}
          <span className="mono">{"{amount}"}</span> to fill in this pool&apos;s name and the amount.
        </p>
        {(() => {
          const check = checkMemo(memoText, { pool: pool.name, amount: pool.amount_per_claim });
          const bytes = check.bytes;
          const over = !check.ok;
          const dirty = memoText !== memoSaved;
          return (
            <>
              <textarea
                rows={4}
                maxLength={2000}
                placeholder={"Thanks for joining {pool}! Here's {amount} ZEC to get you started. Keep it shielded."}
                value={memoText}
                onChange={(e) => { setMemoText(e.target.value); setMemoMsg(null); setMemoErr(null); }}
              />
              <div className="row" style={{ justifyContent: "space-between", marginTop: 8 }}>
                <span className="mono" style={{ fontSize: 12.5, color: over ? "var(--red)" : bytes > MEMO_MAX_BYTES * 0.9 ? "var(--gold-ink)" : "var(--muted)" }}>
                  {bytes} / {MEMO_MAX_BYTES} bytes{memoText && bytes !== new TextEncoder().encode(memoText).length ? " after filling in placeholders" : ""}
                </span>
                <span className="muted" style={{ fontSize: 12.5 }}>Emoji and accented letters count as 2 to 4 bytes.</span>
              </div>
              {check.ok && check.rendered && check.rendered !== memoText && (
                <div className="notice" style={{ marginTop: 12 }}>
                  <div className="muted" style={{ fontSize: 12.5, marginBottom: 4 }}>Claimants will see:</div>
                  <div style={{ whiteSpace: "pre-wrap" }}>{check.rendered}</div>
                </div>
              )}
              {over && <div className="notice err" style={{ marginTop: 12 }}>{(check as any).error}</div>}
              {memoErr && <div className="notice err" style={{ marginTop: 12 }}>{memoErr}</div>}
              {memoMsg && <div className="notice ok" style={{ marginTop: 12 }}>{memoMsg}</div>}
              <div className="row" style={{ marginTop: 14 }}>
                <button className="gold" onClick={() => saveMemo(memoText)} disabled={memoBusy || over || !dirty}>
                  {memoBusy ? "Saving…" : "Save memo"}
                </button>
                {memoSaved && (
                  <button className="ghost" onClick={() => saveMemo(null)} disabled={memoBusy}>Remove memo</button>
                )}
                {memoText !== DEFAULT_CLAIM_MEMO && (
                  <button className="ghost" onClick={() => { setMemoText(DEFAULT_CLAIM_MEMO); setMemoMsg(null); setMemoErr(null); }} disabled={memoBusy}>
                    Use default
                  </button>
                )}
              </div>
              <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
                Applies to every claim sent after you save, including claims already waiting in the queue. Claimants with a
                transparent (t-) address are still paid, but without the memo. Batch payouts don&apos;t include it.
              </p>
            </>
          );
        })()}
      </div>

      <h2>Batch payouts</h2>
      <div className="panel">
        <p className="muted" style={{ marginTop: 0 }}>
          Pay many addresses at once (airdrops, bounties, winners). One line per recipient:
          <span className="mono"> address,amount</span>. Sends in batched transactions from this pool&apos;s balance.
        </p>
        {pool.status !== "active" && (
          <div className="notice err" style={{ marginBottom: 12 }}>Pool must be active (provisioned) before paying out.</div>
        )}
        <label>Batch label (optional)</label>
        <input placeholder="e.g. Hackathon winners" value={payoutLabel} onChange={(e) => setPayoutLabel(e.target.value)} />
        <label style={{ marginTop: 10 }}>Recipients</label>
        <textarea
          value={payoutText}
          onChange={(e) => setPayoutText(e.target.value)}
          placeholder={"u1address...,0.5\nt1address...,0.25"}
          rows={6}
          style={{ width: "100%", fontFamily: "var(--font-mono, monospace)", fontSize: 13, padding: 12,
                   background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 9 }}
        />
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={submitPayout} disabled={payoutBusy || pool.status !== "active"}>
            {payoutBusy ? "Queuing…" : "Queue batch payout"}
          </button>
          <span className="muted mono" style={{ fontSize: 12 }}>
            {parseRecipients(payoutText).filter((r) => r.address).length} recipient(s)
          </span>
        </div>
        {payoutMsg && <div className={`notice ${payoutErrors ? "err" : "ok"}`} style={{ marginTop: 12 }}>{payoutMsg}</div>}
        {payoutErrors && (
          <div className="panel" style={{ marginTop: 10, background: "var(--panel-2)" }}>
            <table>
              <thead><tr><th>Line</th><th>Address</th><th>Problem</th></tr></thead>
              <tbody>
                {payoutErrors.slice(0, 50).map((e: any, i: number) => (
                  <tr key={i}>
                    <td className="mono">{e.line}</td>
                    <td className="mono">{String(e.address).slice(0, 18)}{String(e.address).length > 18 ? "…" : ""}</td>
                    <td>{e.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {payoutBatches.length > 0 && (
          <>
            <h3 style={{ fontSize: 16, margin: "18px 0 8px" }}>Recent batches</h3>
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead><tr><th>Label</th><th>Recipients</th><th>Total</th><th>Status</th><th>Sent/Failed</th><th>Txid</th></tr></thead>
                <tbody>
                  {payoutBatches.map((b: any) => (
                    <tr key={b.id}>
                      <td>{b.label}</td>
                      <td className="mono">{b.item_count}</td>
                      <td className="mono">{b.total_amount}</td>
                      <td><span className={`pill ${b.status === "sent" ? "green" : b.status === "failed" ? "" : b.status === "partial" ? "gold" : "gold"}`}>{b.status}</span></td>
                      <td className="mono">{b.sent}/{b.failed}</td>
                      <td className="mono">{b.sample_txid ? String(b.sample_txid).slice(0, 14) + "…" : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <h2>Quizzes</h2>
      <div className="panel">
        <p className="muted" style={{ marginTop: 0 }}>
          Build a Zcash quiz for this event. Toggle <em>gate claims</em> to make passing it the way
          people unlock a claim (learn-to-earn). Attendees play at a shareable link.
        </p>

        {quizList.length > 0 && (
          <div style={{ overflowX: "auto", marginBottom: 16 }}>
            <table>
              <thead><tr><th>Title</th><th>Questions</th><th>Pass</th><th>Gates claims</th><th>Play</th></tr></thead>
              <tbody>
                {quizList.map((q: any) => (
                  <tr key={q.id}>
                    <td>{q.title}</td>
                    <td className="mono">{q.questions}</td>
                    <td className="mono">{q.pass_pct}%</td>
                    <td>{q.gates_claims ? <span className="pill green">yes</span> : <span className="pill">no</span>}</td>
                    <td><a className="mono" href={`/quiz/${q.id}`} target="_blank" rel="noopener">open ↗</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="panel" style={{ background: "var(--panel-2)", marginBottom: 6 }}>
          <h3 style={{ fontSize: 16, margin: "0 0 4px" }}>✨ Generate with AI</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Draft a Zcash quiz from a topic, pasted notes, or a PDF. You review and edit everything
            below before it&apos;s saved — nothing is published automatically.
          </p>
          <label>Topic</label>
          <input value={genTopic} onChange={(e) => setGenTopic(e.target.value)} placeholder="e.g. shielded vs transparent addresses" />
          <div className="row" style={{ marginTop: 10, gap: 16, alignItems: "flex-end" }}>
            <div>
              <label style={{ marginTop: 0 }}>Questions</label>
              <input style={{ maxWidth: 90 }} value={genCount} onChange={(e) => setGenCount(e.target.value)} />
            </div>
            <div>
              <label style={{ marginTop: 0 }}>Difficulty</label>
              <select value={genDifficulty} onChange={(e) => setGenDifficulty(e.target.value)}
                style={{ width: "100%", padding: "10px 12px", borderRadius: 8, background: "var(--panel)", color: "inherit", border: "1px solid var(--border)" }}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
          </div>
          <label style={{ marginTop: 10 }}>Source notes (optional)</label>
          <textarea value={genSource} onChange={(e) => setGenSource(e.target.value)} rows={4}
            placeholder="Paste workshop notes or docs to base the questions on…"
            style={{ width: "100%", padding: "10px 12px", borderRadius: 8, background: "var(--panel)", color: "inherit", border: "1px solid var(--border)", fontFamily: "inherit", resize: "vertical" }} />
          <label style={{ marginTop: 10 }}>Or attach a PDF (optional, max 4MB)</label>
          <div className="row" style={{ gap: 10, alignItems: "center" }}>
            <input type="file" accept="application/pdf" style={{ width: "auto" }}
              onChange={(e) => onPickPdf(e.target.files?.[0] || null)} />
            {genPdfName && <span className="muted" style={{ fontSize: 13 }}>{genPdfName}</span>}
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button onClick={generateDraft} disabled={genBusy}>{genBusy ? "Generating…" : "Generate draft"}</button>
          </div>
          {genErr && <div className="notice err" style={{ marginTop: 12 }}>{genErr}</div>}
          {genMsg && <div className="notice ok" style={{ marginTop: 12 }}>{genMsg}</div>}
        </div>

        <h3 style={{ fontSize: 16, margin: "6px 0 10px" }}>New quiz</h3>
        <label>Title</label>
        <input value={quizTitle} onChange={(e) => setQuizTitle(e.target.value)} placeholder="e.g. Zcash 101 for the workshop" />
        <label style={{ marginTop: 10 }}>Description (optional)</label>
        <input value={quizDesc} onChange={(e) => setQuizDesc(e.target.value)} placeholder="One line about the quiz" />
        <div className="row" style={{ marginTop: 10, alignItems: "center", gap: 16 }}>
          <div>
            <label style={{ marginTop: 0 }}>Pass %</label>
            <input style={{ maxWidth: 90 }} value={quizPassPct} onChange={(e) => setQuizPassPct(e.target.value)} />
          </div>
          <label className="row" style={{ gap: 8, cursor: "pointer", marginTop: 18 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={quizGates} onChange={(e) => setQuizGates(e.target.checked)} />
            <span>Gate claims — passing unlocks a claim from this pool</span>
          </label>
        </div>

        {quizQuestions.map((q, qi) => (
          <div className="panel" key={qi} style={{ background: "var(--panel-2)", marginTop: 14 }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <strong>Question {qi + 1}</strong>
              {quizQuestions.length > 1 && (
                <button className="ghost" onClick={() => setQuizQuestions((qs) => qs.filter((_, i) => i !== qi))}>Remove</button>
              )}
            </div>
            <label>Prompt</label>
            <input value={q.prompt} onChange={(e) => updateQ(qi, { prompt: e.target.value })} placeholder="What does ZIP-317 define?" />
            <label style={{ marginTop: 8 }}>Options (select the correct one)</label>
            <div className="grid" style={{ gap: 6 }}>
              {q.options.map((opt, oi) => (
                <div className="row" key={oi} style={{ gap: 8, alignItems: "center" }}>
                  <input type="radio" name={`correct-${qi}`} style={{ width: "auto" }}
                    checked={q.correctIndex === oi} onChange={() => updateQ(qi, { correctIndex: oi })} />
                  <input value={opt} onChange={(e) => setOption(qi, oi, e.target.value)}
                    placeholder={`Option ${String.fromCharCode(65 + oi)}`} />
                  {q.options.length > 2 && (
                    <button className="ghost" onClick={() => removeOption(qi, oi)} style={{ padding: "6px 10px" }}>×</button>
                  )}
                </div>
              ))}
            </div>
            {q.options.length < 6 && (
              <button className="ghost" onClick={() => addOption(qi)} style={{ marginTop: 8 }}>+ option</button>
            )}
            <label style={{ marginTop: 10 }}>Explanation (shown after answering, optional)</label>
            <input value={q.explanation} onChange={(e) => updateQ(qi, { explanation: e.target.value })} placeholder="Why that answer is right" />
          </div>
        ))}

        <div className="row" style={{ marginTop: 14 }}>
          <button className="ghost" onClick={() => setQuizQuestions((qs) => [...qs, blankQ()])}>+ question</button>
          <button onClick={submitQuiz} disabled={quizBusy}>{quizBusy ? "Creating…" : "Create quiz"}</button>
        </div>
        {quizErr && <div className="notice err" style={{ marginTop: 12 }}>{quizErr}</div>}
        {quizMsg && <div className="notice ok" style={{ marginTop: 12 }}>{quizMsg}</div>}
      </div>

      {codeStats && (
        <>
          <h2>Claim codes</h2>
          <div className="panel">
            <p className="mono">{codeStats.redeemed}/{codeStats.total} redeemed</p>
            <div className="row" style={{ marginTop: 8 }}>
              <input style={{ maxWidth: 120 }} value={count} onChange={(e) => setCount(e.target.value)} />
              <button className="ghost" onClick={genCodes}>Generate codes</button>
            </div>
            {err && <div className="notice err" style={{ marginTop: 12 }}>{err}</div>}
            {codes && (
              <>
                <div className="row" style={{ justifyContent: "space-between", marginTop: 14 }}>
                  <p className="muted mono" style={{ margin: 0 }}>Save these now — they won&apos;t be shown again. Print &amp; hand out at your booth:</p>
                  <button className="ghost" onClick={() => window.print()}>Print QR sheet</button>
                </div>
                <div className="qrsheet">
                  {codes.map((c) => (
                    <div className="qrcard" key={c}>
                      <QRCodeSVG value={`${claimUrl}?code=${c}`} size={116} bgColor="#ffffff" fgColor="#0f1115" level="M" includeMargin />
                      <div className="code" style={{ marginTop: 8 }}>{c}</div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}

      {recent && (
        <>
          <h2>Recent claims</h2>
          <div className="panel" style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>Claim</th><th>Status</th><th>Txid</th><th>When</th></tr></thead>
              <tbody>
                {recent.map((c: any) => (
                  <tr key={c.id}>
                    <td className="mono">{c.id.slice(0, 12)}…</td>
                    <td><span className={`pill ${c.status === "sent" ? "green" : c.status === "failed" ? "" : "gold"}`}>{c.status}</span></td>
                    <td className="mono">{c.txid ? c.txid.slice(0, 16) + "…" : "—"}</td>
                    <td className="muted">{new Date(c.created_at * 1000).toLocaleTimeString()}</td>
                  </tr>
                ))}
                {recent.length === 0 && <tr><td colSpan={4} className="muted">No claims yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
}
