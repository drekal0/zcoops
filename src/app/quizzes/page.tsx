"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Stop } from "@/components/ui";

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
      <div className="crumbs"><Link href="/">Overview</Link><span className="chev">›</span><span>Quizzes</span></div>
      <h1>Quiz library<Stop /></h1>
      <p className="lede" style={{ marginTop: 0 }}>Test your knowledge of the Zcash ecosystem. Free to play, no wallet needed.</p>

      {!quizzes ? (
        <p className="muted">Loading…</p>
      ) : quizzes.length === 0 ? (
        <div className="notice" style={{ marginTop: 16 }}>No library quizzes yet. Check back soon.</div>
      ) : (
        <div className="grid" style={{ gap: 14, marginTop: 24, gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))" }}>
          {quizzes.map((q) => (
            <a key={q.id} href={`/quiz/${q.id}`} className="panel" style={{ display: "block", textDecoration: "none" }}>
              <i style={{ display: "block", width: 28, height: 6, borderRadius: 2, background: "var(--gold)", marginBottom: 14 }} />
              <h3>{q.title}</h3>
              {q.description && <p className="muted" style={{ margin: "6px 0 0" }}>{q.description}</p>}
              <p className="mono muted" style={{ marginTop: 8, fontSize: 12 }}>{q.questions} questions · {q.pass_pct}% to pass</p>
            </a>
          ))}
        </div>
      )}
    </main>
  );
}
