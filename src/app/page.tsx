"use client";
// Overview: the zcoops landing, styled like a block explorer. Live platform
// totals up top, the most recent pools as a chain of cubes, then how it works.
import Link from "next/link";
import { useEffect, useState } from "react";
import { ago, ChainLink, Cube, fmtZec, MODE_LABEL, Stop, Strip, TONES, Waves } from "@/components/ui";

type Ov = {
  network: string;
  totals: { pools: number; activePools: number; claimsSent: number; claimsPending: number; wallets: number;
    payoutsSent: number; zecDistributed: number; quizzes: number; lastSentAt: number | null };
  recentPools: { id: string; name: string; claim_mode: string; status: string; amount_per_claim: string;
    max_claims: number; created_at: number; claimed: number; sent: number; pending: number }[];
};

const STEPS = [
  { t: "Create a pool", d: "Set the amount per claim, how many claims, and whether it's code-gated, public, or learn-to-earn." },
  { t: "Fund it", d: "Send ZEC to the pool's own shielded address. Deposits are detected on-chain and credited automatically." },
  { t: "Distribute", d: "Print one-time codes or QR cards for your booth, attach a quiz, or just share the claim link." },
  { t: "Watch it live", d: "Claimed, remaining, unique wallets and funding update in real time as people claim." },
];

const FEATS = [
  { c: TONES.sent, t: "Per-pool accounts", d: "One seed, its own ZIP-32 account per pool. Funds never mix, and every balance is verifiable on its own." },
  { c: TONES.queued, t: "Code-gated for events", d: "One-time codes and QR cards stop farming and turn claims into real attendance numbers." },
  { c: TONES.sending, t: "Learn to earn", d: "Gate a pool behind a Zcash quiz. Write it yourself or generate one from your notes or a PDF." },
  { c: TONES.unknown, t: "Batch payouts", d: "Paste address,amount rows for bounties or winners and send them in batched shielded transactions." },
  { c: "var(--slate)", t: "Exactly-once sends", d: "Every send is journaled before it leaves, so a crash or timeout never pays anyone twice." },
  { c: TONES.remaining, t: "Privacy-first", d: "Addresses and IPs are hashed before storage, and the raw address is dropped once the transaction is built." },
];

export default function Overview() {
  const [ov, setOv] = useState<Ov | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/overview?limit=12").then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => live && setOv(d)).catch(() => live && setErr(true));
    load();
    const t = setInterval(load, 15000);
    return () => { live = false; clearInterval(t); };
  }, []);

  const T = ov?.totals;
  const sk = (w: number) => <span className="skel" style={{ width: w }}>0</span>;
  const pools = ov?.recentPools ?? [];

  return (
    <main>
      <section className="hero">
        <Waves />
        <p className="eyebrow">Claims paid out on zcoops</p>
        <div className="mega">{T ? T.claimsSent.toLocaleString("en-US") : <span className="skel" style={{ width: "2.2em" }}>0</span>}<span className="tagz">claims sent</span></div>
        <div className="meta">
          {T ? (
            <>
              <span>{fmtZec(T.zecDistributed)} ZEC distributed</span>
              <span className="sep" />
              <span>{T.activePools} active {T.activePools === 1 ? "pool" : "pools"}</span>
              <span className="sep" />
              <span>{T.lastSentAt ? `last claim ${ago(T.lastSentAt)} ago` : "no claims yet"}</span>
            </>
          ) : err ? <span className="muted">Live stats are unavailable right now.</span> : sk(320)}
        </div>
      </section>

      <Strip items={[
        { label: "Pools", value: T ? T.pools : sk(40), sub: T ? `${T.activePools} active` : undefined },
        { label: "ZEC distributed", value: T ? fmtZec(T.zecDistributed) : sk(80), gold: true, sub: T ? `incl. ${T.payoutsSent} batch ${T.payoutsSent === 1 ? "payout" : "payouts"}` : undefined },
        { label: "Unique wallets", value: T ? T.wallets : sk(40), sub: "hashed, never stored raw" },
        { label: "In the queue", value: T ? T.claimsPending : sk(30), sub: T ? `${T.quizzes} ${T.quizzes === 1 ? "quiz" : "quizzes"} live` : undefined },
      ]} />

      <div className="sec-head" style={{ marginTop: 34 }}>
        <h2>Latest pools</h2>
        <span className="note">Gold shows how much of each pool has been claimed.</span>
      </div>

      <div className="chain-scroll">
        <div className="chain">
          {(pools.length ? pools : [null, null, null, null, null]).map((p, i) => (
            <div key={p?.id ?? i} style={{ display: "flex" }}>
              {i > 0 && <ChainLink />}
              {p ? (
                <Link className="node" href={`/pools/${p.id}`}>
                  <Cube pct={p.max_claims ? (p.claimed / p.max_claims) * 100 : 0} size={96} />
                  <div className={`num${p.claimed > 0 ? " gold" : ""}`} title={p.name}>{p.name}</div>
                  <div className="who">{MODE_LABEL[p.claim_mode] ?? p.claim_mode}</div>
                  <div className="facts">{fmtZec(p.amount_per_claim)} ZEC<b>|</b>{p.max_claims} max<b>|</b>{ago(p.created_at)}</div>
                  <div className={`kind${p.claimed > 0 ? " gold" : ""}`}>
                    {p.status !== "active" ? p.status.replace(/_/g, " ") : p.claimed > 0 ? `${p.claimed} of ${p.max_claims} claimed` : "Not claimed yet"}
                  </div>
                </Link>
              ) : (
                <Link className="node" href="/create" style={{ opacity: ov ? 0.55 : 0.3 }}>
                  <Cube pct={0} size={96} badge={false} />
                  <div className="num">{ov ? "Your pool" : "…"}</div>
                  <div className="who">{ov ? "Create one" : ""}</div>
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="pager">
        <span>{pools.length ? `${pools.length} most recent pools` : "No pools yet"}</span>
        <span className="track"><i style={{ width: "28%" }} /></span>
        <Link href="/pools">All pools ›</Link>
      </div>

      <div className="sec-head"><h2>How it works</h2><span className="note">Set it up once, share one link.</span></div>
      <div className="steps4">
        {STEPS.map((s, i) => (
          <div key={s.t}>
            <div className="n">{i + 1}<Stop /></div>
            <h3>{s.t}</h3>
            <p>{s.d}</p>
          </div>
        ))}
      </div>

      <div className="sec-head"><h2>Built for events, not farmers</h2><span className="note">At an event, you control the room.</span></div>
      <div className="feats">
        {FEATS.map((f) => (
          <div key={f.t}><i style={{ background: f.c }} /><h3>{f.t}</h3><p>{f.d}</p></div>
        ))}
      </div>

      <div className="cta-card">
        <div>
          <div className="t">Don&apos;t have a Zcash wallet yet?</div>
          <div className="s">Get Zodl, a free, self-custodial, shielded-by-default wallet. Install it, copy your address, and you&apos;re ready to claim.</div>
        </div>
        <a className="btn ghost" href="https://zodl.com/download/" target="_blank" rel="noopener">Download Zodl ↗</a>
      </div>
      <div className="cta-card" style={{ marginTop: 14 }}>
        <div>
          <div className="t">Running an event<Stop /></div>
          <div className="s">Give attendees their first ZEC in under a minute, and prove it happened.</div>
        </div>
        <Link className="btn" href="/create">Create a pool</Link>
      </div>
    </main>
  );
}
