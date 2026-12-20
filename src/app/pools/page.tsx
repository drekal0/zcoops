"use client";
// Pools: explorer-style list of recent pools with claim progress.
import Link from "next/link";
import { useEffect, useState } from "react";
import { ago, Cube, fmtZec, MODE_LABEL, Stop } from "@/components/ui";

const FILTERS = [
  { k: "all", l: "All" },
  { k: "code", l: "Code-gated" },
  { k: "public", l: "Public drip" },
  { k: "quiz", l: "Learn to earn" },
];

export default function Pools() {
  const [pools, setPools] = useState<any[] | null>(null);
  const [f, setF] = useState("all");

  useEffect(() => {
    fetch("/api/overview?limit=40").then((r) => (r.ok ? r.json() : { recentPools: [] }))
      .then((d) => setPools([...(d.recentPools || [])].reverse())).catch(() => setPools([]));
  }, []);

  const shown = (pools || []).filter((p) => f === "all" || p.claim_mode === f);

  return (
    <main>
      <div className="crumbs"><Link href="/">Overview</Link><span className="chev">›</span><span>Pools</span></div>
      <div className="title-row">
        <h1>Pools<Stop /></h1>
        <div className="actions"><Link href="/create">+ Create pool</Link></div>
      </div>
      <p className="lede" style={{ marginTop: 0 }}>Every community pool on zcoops, newest first. Open one to claim or to see its progress.</p>

      <div className="tabs" style={{ margin: "22px 0 18px" }}>
        {FILTERS.map((x) => <button key={x.k} className={f === x.k ? "on" : ""} onClick={() => setF(x.k)}>{x.l}</button>)}
      </div>

      <div className="plist">
        <div className="hd">
          <span />
          <span>Pool</span>
          <span className="hide-sm">Per claim</span>
          <span className="hide-sm">Mode</span>
          <span className="hide-sm">Progress</span>
          <span style={{ textAlign: "right" }}>Claimed</span>
        </div>
        {!pools && [0, 1, 2].map((i) => <div key={i} style={{ padding: 18 }}><span className="skel" style={{ width: "60%" }}>.</span></div>)}
        {pools && shown.length === 0 && <p className="muted" style={{ padding: "18px 4px" }}>No pools here yet.</p>}
        {shown.map((p) => {
          const pct = p.max_claims ? (p.claimed / p.max_claims) * 100 : 0;
          return (
            <Link key={p.id} href={`/pools/${p.id}`}>
              <Cube pct={pct} size={52} badge={false} glow={false} />
              <span>
                <div className="nm">{p.name}</div>
                <div className="sm">{p.status === "active" ? `created ${ago(p.created_at)} ago` : p.status.replace(/_/g, " ")}</div>
              </span>
              <span className="hide-sm mono">{fmtZec(p.amount_per_claim)} ZEC</span>
              <span className="hide-sm sm" style={{ color: "var(--text-2)" }}>{MODE_LABEL[p.claim_mode] ?? p.claim_mode}</span>
              <span className="hide-sm"><span className="bar"><i style={{ width: `${Math.min(100, pct)}%` }} /></span></span>
              <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                <span className={p.claimed ? "gold" : ""}>{p.claimed}</span><span className="muted"> / {p.max_claims}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </main>
  );
}
