"use client";
// /c/ETHSAFARI26/admin: tag + PIN login for organizers on a device that
// doesn't remember the pool yet.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Stop } from "@/components/ui";
import { rememberPool } from "@/lib/remembered";

export default function TagLogin({ params }: { params: { tag: string } }) {
  const router = useRouter();
  const tag = decodeURIComponent(params.tag).toUpperCase();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try {
      const r = await fetch(`/api/c/${encodeURIComponent(tag)}/login`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }),
      });
      const d = await r.json();
      if (r.ok) {
        rememberPool({ id: d.poolId, key: d.manageKey, name: tag, tag });
        router.replace(`/pools/${d.poolId}/admin`);
        return;
      }
      if (r.status === 429 && d.retryAt) {
        const when = new Date(d.retryAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        setErr(`${d.error} Try again after ${when}, or open the pool with its full manage link.`);
      } else {
        setErr(d.remaining !== undefined ? `${d.error} ${d.remaining} ${d.remaining === 1 ? "try" : "tries"} left before a pause.` : d.error);
      }
      setPin("");
    } catch (e: any) {
      setErr(e.message || "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <div className="crumbs"><Link href="/my-pools">My pools</Link><span className="chev">›</span><span>Organizer sign-in</span></div>
      <h1>Manage {tag}<Stop /></h1>
      <p className="lede" style={{ marginTop: 0 }}>Enter the PIN you set for this pool. This browser will then remember the pool.</p>
      <form className="panel narrow" style={{ marginTop: 22, maxWidth: 460 }} onSubmit={submit}>
        <label style={{ marginTop: 0 }}>Organizer PIN</label>
        <input type="password" autoComplete="current-password" autoFocus value={pin} onChange={(e) => setPin(e.target.value)} />
        {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}
        <div className="row" style={{ marginTop: 18 }}>
          <button className="gold" type="submit" disabled={busy || !pin}>{busy ? "Checking…" : "Open dashboard"}</button>
          <Link className="muted" style={{ fontSize: 14 }} href={`/c/${encodeURIComponent(tag)}`}>Go to the claim page</Link>
        </div>
        <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          No PIN yet? Open the pool with its full manage link once and set one under Share &amp; access.
        </p>
      </form>
    </main>
  );
}
