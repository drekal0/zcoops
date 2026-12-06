"use client";
import { useEffect, useState } from "react";

export default function QuizLibrary() {
  const [quizzes, setQuizzes] = useState<any[] | null>(null);

  useEffect(() => {
    (async () => {
      const r = await fetch("/api/quizzes");
      if (r.ok) setQuizzes((await r.json()).quizzes || []);
      else setQuizzes([]);
    })();
  }, []);

  return (
    <main>
      <h1>Zcash quiz library</h1>
      <p className="muted">Test your knowledge of the Zcash ecosystem. Free to play, no wallet needed.</p>

      {!quizzes ? (
        <p className="muted">Loading…</p>
      ) : quizzes.length === 0 ? (
        <div className="notice" style={{ marginTop: 16 }}>No library quizzes yet. Check back soon.</div>
      ) : (
        <div className="grid" style={{ gap: 14, marginTop: 18 }}>
          {quizzes.map((q) => (
            <a key={q.id} href={`/quiz/${q.id}`} className="panel" style={{ display: "block", textDecoration: "none" }}>
              <div style={{ fontFamily: "var(--font-serif, Georgia), serif", fontSize: 22 }}>{q.title}</div>
              {q.description && <p className="muted" style={{ margin: "6px 0 0" }}>{q.description}</p>}
              <p className="mono muted" style={{ marginTop: 8, fontSize: 12 }}>{q.questions} questions · {q.pass_pct}% to pass</p>
            </a>
          ))}
        </div>
      )}
    </main>
  );
}
