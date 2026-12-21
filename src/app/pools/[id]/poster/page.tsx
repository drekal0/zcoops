"use client";
// A printable poster for a pool's claim link: name, amount, a big QR code,
// the short link, and how to claim. Public: it only shows public pool info.
import Link from "next/link";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { fmtZec } from "@/components/ui";

const HOW: Record<string, string[]> = {
  code: ["Get a claim code from the organizer", "Scan the QR or open the link", "Paste your shielded address and claim"],
  quiz: ["Scan the QR or open the link", "Pass the short Zcash quiz", "Claim to your shielded address"],
  public: ["Scan the QR or open the link", "Paste your shielded address", "Claim"],
};

export default function Poster({ params }: { params: { id: string } }) {
  const [pool, setPool] = useState<any>(null);
  const [origin, setOrigin] = useState("");
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
    fetch(`/api/pools/${params.id}/stats`).then(async (r) => {
      if (!r.ok) { setMissing(true); return; }
      setPool((await r.json()).pool);
    }).catch(() => setMissing(true));
  }, [params.id]);

  if (missing) return <main><p className="muted">This pool doesn&apos;t exist.</p></main>;
  if (!pool || !origin) return <main><span className="skel" style={{ width: 360, height: 56 }}>.</span></main>;

  const url = pool.tag ? `${origin}/c/${pool.tag}` : `${origin}/pools/${pool.id}`;
  const steps = HOW[pool.claim_mode] ?? HOW.public;

  return (
    <main>
      <div className="row no-print" style={{ justifyContent: "space-between", marginBottom: 10 }}>
        <Link href={`/pools/${pool.id}`} className="muted">‹ Back to the claim page</Link>
        <button className="gold" onClick={() => window.print()}>Print poster</button>
      </div>
      <div className="poster">
        <p className="eyebrow" style={{ justifyContent: "center" }}>Free shielded ZEC</p>
        <h1 className="p-name" style={{ marginTop: 14 }}>{pool.name}</h1>
        <div className="p-amt">Claim <b>{fmtZec(pool.amount_per_claim)} ZEC</b></div>
        <div className="p-qr"><QRCodeSVG value={url} size={300} bgColor="#ffffff" fgColor="#0f1115" level="M" /></div>
        <div className="p-link">{url.replace(/^https?:\/\//, "")}</div>
        <div className="p-steps">
          {steps.map((s, i) => <span key={s}><b>{i + 1}</b>{s}</span>)}
        </div>
        <div className="p-wallet">
          <QRCodeSVG value="https://zodl.com/download/" size={72} bgColor="#ffffff" fgColor="#0f1115" level="M" includeMargin />
          <span style={{ textAlign: "left" }}>No Zcash wallet yet?<br />Scan to get <b>Zodl</b>, free and shielded by default.</span>
        </div>
        <div className="p-foot">Powered by zcoops · {pool.network}</div>
      </div>
    </main>
  );
}
