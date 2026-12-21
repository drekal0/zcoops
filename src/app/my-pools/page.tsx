"use client";
// Pools this browser manages (remembered after opening their admin page), plus
// tag + PIN sign-in for a pool this browser doesn't know yet.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Cube, fmtZec, MODE_LABEL, Stop } from "@/components/ui";
import { checkTag } from "@/domain/access-rules";
import { forgetPool, rememberedPools, type RememberedPool } from "@/lib/remembered";

type Row = RememberedPool & { live?: any; broken?: boolean };

export default function MyPools() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [tag, setTag] = useState("");

  async function refresh() {
    const list = rememberedPools();
    setRows(list);
    const live = await Promise.all(list.map(async (p) => {
      try {
        const r = await fetch(`/api/pools/${p.id}/stats?key=${encodeURIComponent(p.key)}`);
        if (!r.ok) return { ...p, broken: true };
        const d = await r.json();
        return d.recent ? { ...p, live: d } : { ...p, broken: true };
      } catch { return { ...p }; }
    }));
    setRows(live);
  }
  useEffect(() => { refresh(); }, []);

  const tc = checkTag(tag);

  return (
    <main>
      <div className="crumbs"><Link href="/">Overview</Link><span className="chev">›</span><span>My pools</span></div>
      <div className="title-row">
        <h1>My pools<Stop /></h1>
        <div className="actions"><Link href="/create">+ Create pool</Link></div>
      </div>
      <p className="lede" style={{ marginTop: 0 }}>
        Pools you manage on this browser. A pool appears here once you open its dashboard, with its manage link or your tag and PIN.
      </p>

      <div style={{ marginTop: 22, borderTop: "1px solid var(--line)" }}>
        {rows && rows.length === 0 && (
          <p className="muted" style={{ padding: "18px 4px" }}>
            No pools on this browser yet. Open a pool&apos;s manage link, or sign in with its tag and PIN below.
          </p>
        )}
        {rows?.map((p) => {
          const d = p.live;
          const pct = d && d.pool.max_claims ? (d.stats.claimed / d.pool.max_claims) * 100 : 0;
          return (
            <div key={p.id} style={{ display: "grid", gridTemplateColumns: "72px 1fr auto", gap: 18, alignItems: "center", padding: "14px 4px", borderBottom: "1px solid var(--line)" }}>
              <Cube pct={pct} size={52} badge={false} />
              <div>
                <div className="nm" style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: 17 }}>{d?.pool.name ?? p.name}</div>
                <div className="sm muted" style={{ fontSize: 13 }}>
                  {p.broken ? "This browser's key no longer opens the pool."
                    : d ? <>{MODE_LABEL[d.pool.claim_mode] ?? d.pool.claim_mode} · {d.stats.claimed}/{d.pool.max_claims} claimed
                        {d.funding?.enforced ? <> · {fmtZec(d.funding.available)} ZEC available</> : null}
                        {d.access?.tag ? <> · <span className="mono">/c/{d.access.tag}</span></> : null}</>
                    : "Loading…"}
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                {!p.broken && <Link className="btn" style={{ padding: "8px 14px", fontSize: 14 }} href={`/pools/${p.id}/admin`}>Dashboard</Link>}
                <Link className="btn ghost" style={{ padding: "8px 14px", fontSize: 14 }} href={`/pools/${p.id}`}>Claim page</Link>
                <button className="ghost" style={{ padding: "8px 12px", fontSize: 13 }} onClick={() => { forgetPool(p.id); refresh(); }}>Forget</button>
              </div>
            </div>
          );
        })}
      </div>

      <h2>Sign in with a tag</h2>
      <form
        className="panel narrow"
        style={{ maxWidth: 520 }}
        onSubmit={(e) => { e.preventDefault(); if (tc.ok && tc.tag) router.push(`/c/${tc.tag}/admin`); }}
      >
        <p className="muted" style={{ marginTop: 0 }}>Managing a pool from a new device? Enter its tag, then its PIN.</p>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input className="mono" placeholder="ETHSAFARI26" value={tag} onChange={(e) => setTag(e.target.value.replace(/\s/g, ""))} style={{ textTransform: "uppercase" }} />
          <button className="gold" type="submit" disabled={!tc.ok || !tc.tag}>Continue</button>
        </div>
        {tag && !tc.ok && <div className="notice err" style={{ marginTop: 8 }}>{tc.error}</div>}
      </form>
    </main>
  );
}
