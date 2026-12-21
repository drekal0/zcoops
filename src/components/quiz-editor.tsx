"use client";
// The quiz editor: AI drafting, quiz settings, questions with timers and types.
// Used on the pool admin page and on the stand-alone Create quiz page. The
// caller decides where a finished quiz goes (submit) and how drafts are made.
import { useState } from "react";
import { DEFAULT_NEXT_DELAY, DEFAULT_TF_TIME_LIMIT, DEFAULT_TIME_LIMIT, NEXT_DELAYS, passGuide, TIME_LIMITS } from "@/domain/scoring";

export type QuizPayload = Record<string, unknown>;
export type SubmitResult = { ok: true; message?: string } | { ok: false; error: string };

export function QuizEditor({ submit, generate, submitLabel = "Create quiz", showGates = true, defaultGates = false, resetOnSuccess = true }: {
  submit: (payload: QuizPayload) => Promise<SubmitResult>;
  /** Make an AI draft: a fetch to a generate endpoint ({ ok, draft } or { reason }). */
  generate: (body: Record<string, unknown>) => Promise<Response>;
  submitLabel?: string;
  showGates?: boolean;
  defaultGates?: boolean;
  resetOnSuccess?: boolean;
}) {
  // Quizzes
  type QQ = { prompt: string; options: string[]; correctIndex: number; explanation: string; qtype: "mcq" | "tf"; timeLimit: number };
  const blankQ = (): QQ => ({ prompt: "", options: ["", "", "", ""], correctIndex: 0, explanation: "", qtype: "mcq", timeLimit: DEFAULT_TIME_LIMIT });
  const [quizTitle, setQuizTitle] = useState("");
  const [quizDesc, setQuizDesc] = useState("");
  const [quizPassPct, setQuizPassPct] = useState("70");
  const [quizGates, setQuizGates] = useState(!!defaultGates);
  const [quizQuestions, setQuizQuestions] = useState<QQ[]>([blankQ()]);
  const [quizMode, setQuizMode] = useState<"self" | "live" | "both">("both");
  const [quizScoring, setQuizScoring] = useState<"speed" | "accuracy">("speed");
  const [quizServe, setQuizServe] = useState("");
  const [quizRuns, setQuizRuns] = useState("3");
  const [quizDelay, setQuizDelay] = useState<number>(DEFAULT_NEXT_DELAY);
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
  function setType(qi: number, qtype: "mcq" | "tf") {
    setQuizQuestions((qs) => qs.map((q, idx) => idx !== qi ? q : qtype === "tf"
      ? { ...q, qtype, options: ["True", "False"], correctIndex: q.correctIndex > 1 ? 0 : q.correctIndex, timeLimit: q.timeLimit === DEFAULT_TIME_LIMIT ? DEFAULT_TF_TIME_LIMIT : q.timeLimit }
      : { ...q, qtype, options: ["", "", "", ""], correctIndex: 0, timeLimit: q.timeLimit === DEFAULT_TF_TIME_LIMIT ? DEFAULT_TIME_LIMIT : q.timeLimit }));
  }
  async function submitQuiz() {
    setQuizMsg(null); setQuizErr(null); setQuizBusy(true);
    try {
      const payload = {
        title: quizTitle, description: quizDesc, passPct: Number(quizPassPct),
        gatesClaims: showGates ? quizGates : !!defaultGates,
        // Unused answer boxes are dropped (keeping the marked one even if blank, so the server can say so).
        questions: quizQuestions.map((q) => {
          const keep = q.options.map((o, i) => ({ o, i })).filter(({ o, i }) => o.trim() || i === q.correctIndex);
          return { ...q, options: keep.map((k) => k.o), correctIndex: keep.findIndex((k) => k.i === q.correctIndex) };
        }),
        mode: quizMode, scoring: quizScoring, serveCount: quizServe.trim() ? Number(quizServe) : null,
        maxRuns: Number(quizRuns) || 3,
        nextDelay: quizDelay,
      };
      const r = await submit(payload);
      if (!r.ok) { setQuizErr(r.error); return; }
      if (r.message) setQuizMsg(r.message);
      if (resetOnSuccess) {
        setQuizTitle(""); setQuizDesc(""); setQuizPassPct("70"); setQuizGates(!!defaultGates); setQuizQuestions([blankQ()]);
        setQuizServe(""); setQuizRuns("3"); setQuizDelay(DEFAULT_NEXT_DELAY);
      }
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
      const r = await generate({
        topic: genTopic, count: Number(genCount), difficulty: genDifficulty,
        sourceText: genSource || undefined, pdfBase64: genPdfB64 || undefined,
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
        qtype: "mcq" as const, timeLimit: DEFAULT_TIME_LIMIT,
      })));
      setGenMsg(`Drafted ${draft.questions.length} question(s). Review and edit below, then Create quiz.`);
    } catch (e: any) { setGenErr(e.message); } finally { setGenBusy(false); }
  }


  return (
    <>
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
          {showGates && (
          <label className="row" style={{ gap: 8, cursor: "pointer", marginTop: 18 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={quizGates} onChange={(e) => setQuizGates(e.target.checked)} />
            <span>Gate claims — passing unlocks a claim from this pool</span>
          </label>
          )}
        </div>
        <div className="row" style={{ marginTop: 4, gap: 16, alignItems: "flex-end" }}>
          <div style={{ minWidth: 190 }}>
            <label>How people play</label>
            <select value={quizMode} onChange={(e) => setQuizMode(e.target.value as any)}>
              <option value="both">Live or on their own</option>
              <option value="live">Live only (you host it)</option>
              <option value="self">On their own only</option>
            </select>
          </div>
          <div style={{ minWidth: 190 }}>
            <label>Scoring</label>
            <select value={quizScoring} onChange={(e) => setQuizScoring(e.target.value as any)}>
              <option value="speed">Right answers + speed</option>
              <option value="accuracy">Right answers only</option>
            </select>
          </div>
          <div>
            <label title="Serve a random subset to each player, so answers are harder to share">Questions per player</label>
            <input style={{ maxWidth: 110 }} value={quizServe} placeholder={`all ${quizQuestions.length}`}
              onChange={(e) => setQuizServe(e.target.value.replace(/\D/g, ""))} />
          </div>
          <div style={{ minWidth: 200 }}>
            <label title="After each answer is shown, how long before the next question opens by itself">Between questions</label>
            <select value={quizDelay} onChange={(e) => setQuizDelay(Number(e.target.value))}>
              {NEXT_DELAYS.map((d) => <option key={d} value={d}>{d === 0 ? "No countdown (press Next)" : `${d}-second countdown`}</option>)}
            </select>
          </div>
          <div style={{ minWidth: 200 }}>
            <label title="Sets the timer on every question below; you can still change single questions after">Time per question</label>
            <select value={new Set(quizQuestions.map((q) => q.timeLimit)).size === 1 ? quizQuestions[0].timeLimit : ""}
              onChange={(e) => { const t = Number(e.target.value); if (t) setQuizQuestions((qs) => qs.map((q) => ({ ...q, timeLimit: t }))); }}>
              <option value="" disabled>Mixed (set per question)</option>
              {TIME_LIMITS.map((t) => <option key={t} value={t}>{t < 60 ? `${t} seconds` : `${t / 60} minute${t === 60 ? "" : "s"}`} for all</option>)}
            </select>
          </div>
          {quizMode !== "live" && (
            <div>
              <label>Tries per day</label>
              <input style={{ maxWidth: 90 }} value={quizRuns} onChange={(e) => setQuizRuns(e.target.value.replace(/\D/g, ""))} />
            </div>
          )}
        </div>
        {(() => {
          const n = Math.min(quizQuestions.length, Number(quizServe) || quizQuestions.length);
          const pct = Math.min(100, Math.max(1, Number(quizPassPct) || 70));
          if (quizScoring === "accuracy") return <p className="muted" style={{ fontSize: 13.5, marginTop: 10 }}>To pass: {Math.ceil((n * pct) / 100)} of {n} right.</p>;
          const g = passGuide(n, pct);
          return (
            <p className="muted" style={{ fontSize: 13.5, marginTop: 10 }}>
              To pass: {g.target.toLocaleString()} of {g.max.toLocaleString()} points.{" "}
              {g.atAnySpeed > n ? `Needs ${g.atFullSpeed} right and quick answers.` : g.atAnySpeed === g.atFullSpeed ? `${g.atAnySpeed} right passes at any speed.` : `${g.atAnySpeed} right always passes; ${g.atFullSpeed} right passes if they're quick.`}
              {" "}Each right answer earns 750 to 1,000 points depending on speed.
            </p>
          );
        })()}

        {quizQuestions.map((q, qi) => (
          <div className="panel" key={qi} style={{ background: "var(--panel-2)", marginTop: 14 }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <strong>Question {qi + 1}</strong>
              {quizQuestions.length > 1 && (
                <button className="ghost" onClick={() => setQuizQuestions((qs) => qs.filter((_, i) => i !== qi))}>Remove</button>
              )}
            </div>
            <div className="row" style={{ gap: 16, alignItems: "flex-end" }}>
              <div>
                <label>Type</label>
                <select value={q.qtype} onChange={(e) => setType(qi, e.target.value as any)}>
                  <option value="mcq">Multiple choice</option>
                  <option value="tf">True or false</option>
                </select>
              </div>
              <div>
                <label>Timer</label>
                <select value={q.timeLimit} onChange={(e) => updateQ(qi, { timeLimit: Number(e.target.value) })}>
                  {TIME_LIMITS.map((t) => <option key={t} value={t}>{t < 60 ? `${t} seconds` : `${t / 60} minute${t === 60 ? "" : "s"}`}</option>)}
                </select>
              </div>
            </div>
            <label>Question <span className="muted">({q.prompt.length}/120 recommended, 200 max)</span></label>
            <input value={q.prompt} maxLength={200} onChange={(e) => updateQ(qi, { prompt: e.target.value })} placeholder="What does ZIP-317 define?" />
            <label style={{ marginTop: 8 }}>Answers (select the correct one)</label>
            <div className="grid" style={{ gap: 6 }}>
              {q.options.map((opt, oi) => (
                <div key={oi} style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <input type="radio" name={`correct-${qi}`} style={{ width: "auto", flex: "none" }} aria-label={`Answer ${String.fromCharCode(65 + oi)} is correct`}
                    checked={q.correctIndex === oi} onChange={() => updateQ(qi, { correctIndex: oi })} />
                  <span className={`g-l l${oi}`} style={{ width: 32, height: 32, fontSize: 15 }} aria-hidden="true">{String.fromCharCode(65 + oi)}</span>
                  <input value={opt} maxLength={100} readOnly={q.qtype === "tf"} onChange={(e) => setOption(qi, oi, e.target.value)}
                    placeholder={`Answer ${String.fromCharCode(65 + oi)}`} />
                  {q.qtype !== "tf" && q.options.length > 2 && (
                    <button className="ghost" onClick={() => removeOption(qi, oi)} style={{ padding: "6px 10px", flex: "none" }} aria-label="Remove answer">×</button>
                  )}
                </div>
              ))}
            </div>
            {q.qtype !== "tf" && q.options.length < 6 && (
              <button className="ghost" onClick={() => addOption(qi)} style={{ marginTop: 8 }}>+ option</button>
            )}
            <label style={{ marginTop: 10 }}>Explanation (shown after answering, optional)</label>
            <input value={q.explanation} maxLength={400} onChange={(e) => updateQ(qi, { explanation: e.target.value })} placeholder="Why that answer is right" />
          </div>
        ))}

        <div className="row" style={{ marginTop: 14 }}>
          <button className="ghost" onClick={() => setQuizQuestions((qs) => [...qs, blankQ()])}>+ question</button>
          <button onClick={submitQuiz} disabled={quizBusy}>{quizBusy ? "Working…" : submitLabel}</button>
        </div>
        {quizErr && <div className="notice err" style={{ marginTop: 12 }}>{quizErr}</div>}
        {quizMsg && <div className="notice ok" style={{ marginTop: 12 }}>{quizMsg}</div>}
    </>
  );
}
