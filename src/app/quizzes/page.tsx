"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Stop } from "@/components/ui";

const MODE: Record<string, string> = { self: "Self-paced", live: "Live", both: "Live or self-paced" };
type Filter = "all" | "self" | "live";

export default function QuizLibrary() {
  const router = useRouter();
  const [quizzes, setQuizzes] = useState<any[] | null>(null);
  const [pin, setPin] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  useEffect(() => {
    (async () => {
      const r = await fetch("/api/quizzes");
      if (r.ok) setQuizzes((await r.json()).quizzes || []);
      else setQuizzes([]);
    })();
  }, []);

  const shown = (quizzes || []).filter((q) =>
    filter === "all" ? true : filter === "self" ? q.mode !== "live" : q.mode !== "self");

  return (
    <main>
      <div className="crumbs"><Link href="/">Overview</Link><span className="chev">›</span><span>Quizzes</span></div>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
        <h1 style={{ marginBottom: 0 }}>Quizzes<Stop /></h1>
        <Link className="btn" href="/quizzes/new">Create a quiz</Link>
      </div>
      <p className="lede" style={{ marginTop: 0 }}>Learn Zcash, beat the clock. Free to play, no wallet needed until you claim.</p>

      <div className="g-intro" style={{ marginTop: 22, alignItems: "stretch" }}>
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>At an event?</h3>
          <p className="muted" style={{ marginTop: 4 }}>Type the game PIN from the organizer&rsquo;s screen.</p>
          <form className="g-joinbox" onSubmit={(e) => { e.preventDefault(); if (pin.length === 6) router.push(`/play?pin=${pin}`); }}>
            <input inputMode="numeric" autoComplete="off" placeholder="Game PIN" aria-label="Game PIN" value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} />
            <button className="gold" disabled={pin.length !== 6}>Join</button>
          </form>
        </div>
        <Link href="/quizzes/new" className="g-card">
          <span className="pill gold">For organizers</span>
          <h3>Create a quiz →</h3>
          <p className="muted" style={{ margin: 0 }}>Write your own questions or draft them with AI from your slides, then host it live on a projector or let people play on their own. Add ZEC prizes if you like: no pool to set up first.</p>
        </Link>
      </div>

      <div className="g-filters">
        {(["all", "self", "live"] as Filter[]).map((f) => (
          <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
            {f === "all" ? "All" : f === "self" ? "Play on your own" : "Live games"}
          </button>
        ))}
      </div>

      {!quizzes ? (
        <p className="muted">Loading…</p>
      ) : shown.length === 0 ? (
        <div className="notice">No quizzes here yet. Check back soon.</div>
      ) : (
        <div className="g-cards">
          {shown.map((q) => (
            <Link key={q.id} href={`/quiz/${q.id}`} className="g-card">
              <div className="g-tags">
                <span className="pill">{MODE[q.mode] || "Self-paced"}</span>
                {q.scoring === "speed" && <span className="pill gold">Speed counts</span>}
              </div>
              <h3>{q.title}</h3>
              {q.description && <p className="muted" style={{ margin: "4px 0 0" }}>{q.description}</p>}
              <p className="mono muted" style={{ marginTop: 10, fontSize: 12 }}>
                {q.serve_count && q.serve_count < q.questions ? `${q.serve_count} of ${q.questions}` : q.questions} questions · {q.pass_pct}% to pass
              </p>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
