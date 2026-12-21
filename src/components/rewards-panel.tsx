"use client";
// Host lobby: how this game's ZEC is shared out, what it can cost, and a QR to
// top the pool up. Saved to the game with the host's "settings" action.
import { useEffect, useState } from "react";
import { QrBlock } from "@/components/qr";
import { isValidUriAmount, paymentUri } from "@/domain/zip321";
import { KIND_LABEL, trim, type RewardKind } from "@/domain/rewards";

type Draft = { kind: RewardKind; passOnly: boolean; p1: string; p2: string; p3: string; others: string; n: string; each: string; pot: string };

function fromRule(r: any): Draft {
  return {
    kind: r?.kind ?? "flat",
    passOnly: r?.passOnly !== false,
    p1: r?.places ? trim(r.places[0]) : "0.05", p2: r?.places ? trim(r.places[1]) : "0.03", p3: r?.places ? trim(r.places[2]) : "0.02",
    others: r?.others ? trim(r.others) : "",
    n: r?.n ? String(r.n) : "10", each: r?.each ? trim(r.each) : "0.01",
    pot: r?.pot ? trim(r.pot) : "0.5",
  };
}

function toRule(d: Draft) {
  switch (d.kind) {
    case "flat": return { kind: "flat" };
    case "none": return { kind: "none" };
    case "podium": return { kind: "podium", passOnly: d.passOnly, places: [d.p1, d.p2 || "0", d.p3 || "0"], others: d.others.trim() || null };
    case "top": return { kind: "top", passOnly: d.passOnly, n: Number(d.n), each: d.each };
    case "split": return { kind: "split", passOnly: d.passOnly, pot: d.pot };
  }
}

export function RewardsPanel({ rewards, busy, save }: {
  rewards: any; busy: boolean;
  save: (rule: unknown) => Promise<string | null>; // returns an error message, or null
}) {
  const [draft, setDraft] = useState<Draft>(() => fromRule(rewards.rule));
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showFund, setShowFund] = useState(false);
  // Follow the saved rule until the host starts editing.
  useEffect(() => { if (!dirty) setDraft(fromRule(rewards.rule)); }, [rewards.rule, dirty]);

  const set = (patch: Partial<Draft>) => { setDraft((d) => ({ ...d, ...patch })); setDirty(true); setErr(null); };
  async function apply(next?: Draft) {
    const e = await save(toRule(next ?? draft));
    setErr(e);
    if (!e) setDirty(false);
  }

  const short = rewards.shortZec as string | null;
  const fundAmt = short && isValidUriAmount(trim(short)) ? trim(short) : null;
  const flat = trim(rewards.flatAmount);
  const money = (id: string, value: string, onChange: (v: string) => void, label: string) => (
    <div>
      <label htmlFor={id}>{label}</label>
      <div className="g-zec"><input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, ""))} /><span>ZEC</span></div>
    </div>
  );

  return (
    <div className="g-rewards">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3 style={{ margin: 0 }}>Rewards</h3>
        <span className="muted" style={{ fontSize: 13.5 }}>{rewards.summary}</span>
      </div>

      <div className="g-rw-grid">
        <div>
          <label htmlFor="rk">Sharing formula</label>
          <select id="rk" value={draft.kind} disabled={busy} onChange={(e) => {
            const next = { ...draft, kind: e.target.value as RewardKind };
            setDraft(next); setDirty(true);
            if (next.kind === "flat" || next.kind === "none") apply(next); // nothing else to fill in
          }}>
            {(Object.keys(KIND_LABEL) as RewardKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}{k === "flat" ? ` (${flat} ZEC each)` : ""}</option>)}
          </select>
        </div>
        {draft.kind === "podium" && <>
          {money("p1", draft.p1, (v) => set({ p1: v }), "1st place")}
          {money("p2", draft.p2, (v) => set({ p2: v }), "2nd place")}
          {money("p3", draft.p3, (v) => set({ p3: v }), "3rd place")}
          {money("po", draft.others, (v) => set({ others: v }), "Everyone else (optional)")}
        </>}
        {draft.kind === "top" && <>
          <div>
            <label htmlFor="tn">Winners</label>
            <input id="tn" inputMode="numeric" value={draft.n} onChange={(e) => set({ n: e.target.value.replace(/\D/g, "").slice(0, 3) })} />
          </div>
          {money("te", draft.each, (v) => set({ each: v }), "Each winner gets")}
        </>}
        {draft.kind === "split" && money("sp", draft.pot, (v) => set({ pot: v }), "Prize pot")}
      </div>

      {draft.kind !== "flat" && draft.kind !== "none" && (
        <label className="row" style={{ gap: 8, cursor: "pointer", marginTop: 12 }}>
          <input type="checkbox" checked={draft.passOnly} onChange={(e) => set({ passOnly: e.target.checked })} />
          <span>Only players who pass the quiz can win</span>
        </label>
      )}
      {draft.kind === "split" && <p className="muted" style={{ fontSize: 13, margin: "8px 0 0" }}>Each winner gets a share of the pot in proportion to their points.</p>}

      {dirty && draft.kind !== "flat" && draft.kind !== "none" && (
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={() => apply()} disabled={busy}>Save rewards</button>
          <button className="ghost" onClick={() => { setDraft(fromRule(rewards.rule)); setDirty(false); setErr(null); }}>Cancel</button>
        </div>
      )}
      {err && <div className="notice err" style={{ marginTop: 10 }}>{err}</div>}

      <div className="g-rw-cost">
        <span>Up to <b>{trim(rewards.needZec)} ZEC</b> for up to {rewards.winnersMax} winner{rewards.winnersMax === 1 ? "" : "s"} with {rewards.winnersMax === 0 ? "no players yet" : "the players here now"}.</span>
        {rewards.enforced
          ? <span>Pool has <b>{trim(rewards.availableZec ?? "0")} ZEC</b> free.</span>
          : <span className="muted">Test wallet: funding isn&rsquo;t checked here.</span>}
        {rewards.depositAddress && <button className={short ? "gold" : "ghost"} onClick={() => setShowFund((x) => !x)}>{showFund ? "Hide" : "Fund pool"}</button>}
      </div>
      {rewards.problem && <div className="notice err" style={{ marginTop: 10 }}>{rewards.problem}</div>}
      {showFund && rewards.depositAddress && (
        <div className="g-rw-fund">
          <QrBlock value={paymentUri(rewards.depositAddress, fundAmt)} size={170} filename="fund-pool"
            caption={fundAmt ? `Scan to send ${fundAmt} ZEC to this pool` : "Scan to send ZEC to this pool"} />
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="muted" style={{ fontSize: 13 }}>Pool address</div>
            <div className="mono" style={{ wordBreak: "break-all", marginTop: 4 }}>{rewards.depositAddress}</div>
            <p className="muted" style={{ fontSize: 13 }}>
              Send from any Zcash wallet. The balance here updates once the deposit is confirmed, usually a few minutes.
              Add a little extra for network fees. Joining closes when you press Start, so prizes are worked out for the players in the lobby.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
