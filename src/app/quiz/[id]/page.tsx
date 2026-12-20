"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Stop } from "@/components/ui";

export default function QuizPage({ params }: { params: { id: string } }) {
  const [quiz, setQuiz] = useState<any>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [claimPool, setClaimPool] = useState<string | null>(null);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    setClaimPool(sp.get("claimPool"));
    (async () => {
      const r = await fetch(`/api/quizzes/${params.id}`);
      if (r.ok) setQuiz((await r.json()).quiz);
      else setErr("Quiz not found.");
    })();
  }, []);

  function pick(qid: string, idx: number) {
    if (result) return; // locked after grading
    setAnswers((a) => ({ ...a, [qid]: idx }));
  }

  async function submit() {
    setErr(null); setBusy(true);
    try {
      const r = await fetch(`/api/quizzes/${params.id}/attempt`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not grade.");
      setResult(d);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  if (err && !quiz) return <main><p className="notice err">{err}</p></main>;
  if (!quiz) return <main><p className="muted">Loading quiz…</p></main>;

  const answered = Object.keys(answers).length;
  const resultById: Record<string, any> = {};
  if (result) for (const r of result.results) resultById[r.questionId] = r;

  return (
    <main>
      <div className="crumbs"><Link href="/quizzes">Quizzes</Link><span className="chev">›</span><span>{quiz.title}</span></div>
      <h1 style={{ marginBottom: 4 }}>{quiz.title}<Stop /></h1>
      {quiz.description && <p className="muted" style={{ marginTop: 0 }}>{quiz.description}</p>}
      <p className="mono muted">{quiz.questions.length} questions · {quiz.pass_pct}% to pass</p>

      {result && (
        <div className={`notice ${result.passed ? "ok" : "err"}`} style={{ marginTop: 10 }}>
          <strong>{result.passed ? "Passed!" : "Not quite."}</strong> You scored {result.score}/{result.total}
          {" "}({Math.round((result.score / result.total) * 100)}%). Needed {result.pass_pct}%.
          {result.passed && result.token && claimPool && (
            <div style={{ marginTop: 12 }}>
              <a href={`/pools/${claimPool}?token=${encodeURIComponent(result.token)}`}>
                <button>Claim your reward →</button>
              </a>
            </div>
          )}
          {!result.passed && (
            <div style={{ marginTop: 12 }}>
              <button className="ghost" onClick={() => { setResult(null); setAnswers({}); }}>Try again</button>
            </div>
          )}
        </div>
      )}

      <div className="grid" style={{ gap: 16, marginTop: 18 }}>
        {quiz.questions.map((q: any, qi: number) => {
          const res = resultById[q.id];
          return (
            <div className="panel" key={q.id}>
              <div style={{ fontWeight: 600, marginBottom: 12, fontSize: 16.5 }}><span className="gold" style={{ fontFamily: "var(--font-display)", marginRight: 6 }}>{qi + 1}.</span>{q.prompt}</div>
              <div className="grid" style={{ gap: 8 }}>
                {q.options.map((opt: string, oi: number) => {
                  const chosen = answers[q.id] === oi;
                  let cls = "opt";
                  if (res) {
                    if (oi === res.correctIndex) cls += " opt-correct";
                    else if (chosen && !res.correct) cls += " opt-wrong";
                  } else if (chosen) cls += " opt-chosen";
                  return (
                    <button key={oi} className={cls} onClick={() => pick(q.id, oi)} disabled={!!result}
                      style={{ textAlign: "left", width: "100%" }}>
                      {String.fromCharCode(65 + oi)}. {opt}
                    </button>
                  );
                })}
              </div>
              {res && res.explanation && (
                <p className="muted" style={{ marginTop: 10, fontSize: 14 }}>{res.explanation}</p>
              )}
            </div>
          );
        })}
      </div>

      {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}

      {!result && (
        <div className="row" style={{ marginTop: 18, alignItems: "center", gap: 12 }}>
          <button className="gold" onClick={submit} disabled={busy || answered < quiz.questions.length}>
            {busy ? "Grading…" : "Submit answers"}
          </button>
          <span className="muted mono" style={{ fontSize: 12 }}>{answered}/{quiz.questions.length} answered</span>
        </div>
      )}
    </main>
  );
}
