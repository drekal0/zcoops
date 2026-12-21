// How a live game's ZEC is shared out. Pure functions (no database), so the
// host lobby, the start-game check and the end-of-game payout all agree.
//
//   flat    everyone eligible gets the pool's amount per claim (the default)
//   podium  set amounts for 1st, 2nd, 3rd; optionally an amount for everyone else eligible
//   top     the top N eligible players each get the same amount
//   split   a fixed pot shared in proportion to points
//   none    no ZEC: play just for fun (lets an unfunded pool host a game)
//
// "Eligible" = not removed, and (when passOnly) passed the quiz. Anyone with 0
// points is never paid. Ranking is decided by the caller (points, then speed).
import { fromZat, toZat } from "@/lib/zat";

export type RewardKind = "flat" | "podium" | "top" | "split" | "none";
export type RewardRule =
  | { kind: "flat"; passOnly: true }
  | { kind: "podium"; passOnly: boolean; places: [string, string, string]; others: string | null }
  | { kind: "top"; passOnly: boolean; n: number; each: string }
  | { kind: "split"; passOnly: boolean; pot: string }
  | { kind: "none"; passOnly: true };

export const DEFAULT_RULE: RewardRule = { kind: "flat", passOnly: true };
export const MAX_TOP_N = 100;
const MAX_ZEC = 1000; // per prize or pot: catches typos like 50 instead of 0.05

export const KIND_LABEL: Record<RewardKind, string> = {
  flat: "Everyone who passes",
  podium: "Podium (1st, 2nd, 3rd)",
  top: "Top N players",
  split: "Split a pot by points",
  none: "No prizes (just for fun)",
};

function amount(v: unknown, what: string, allowZero = false): { ok: true; zec: string } | { ok: false; error: string } {
  const s = String(v ?? "").trim();
  if (!/^\d+(\.\d{1,8})?$/.test(s)) return { ok: false, error: `${what}: enter an amount like 0.05 (up to 8 decimals).` };
  const z = toZat(s);
  if (z < 0n || (!allowZero && z === 0n)) return { ok: false, error: `${what} must be more than 0.` };
  if (z > toZat(MAX_ZEC)) return { ok: false, error: `${what} looks too large (over ${MAX_ZEC} ZEC).` };
  return { ok: true, zec: fromZat(z) };
}

/** Validate a rule from the host's form. */
export function checkRule(raw: any): { ok: true; rule: RewardRule } | { ok: false; error: string } {
  const kind = String(raw?.kind ?? "flat") as RewardKind;
  const passOnly = raw?.passOnly !== false;
  switch (kind) {
    case "flat":
      return { ok: true, rule: { kind: "flat", passOnly: true } };
    case "none":
      return { ok: true, rule: { kind: "none", passOnly: true } };
    case "podium": {
      const p = Array.isArray(raw?.places) ? raw.places : [];
      const names = ["1st place", "2nd place", "3rd place"];
      const out: string[] = [];
      for (let i = 0; i < 3; i++) {
        const a = amount(p[i] ?? "0", names[i], i > 0); // 2nd/3rd may be 0
        if (!a.ok) return a;
        out.push(a.zec);
      }
      if (toZat(out[1]) > toZat(out[0]) || toZat(out[2]) > toZat(out[1]))
        return { ok: false, error: "Podium prizes should go down: 1st ≥ 2nd ≥ 3rd." };
      let others: string | null = null;
      if (raw?.others != null && String(raw.others).trim() !== "" && String(raw.others).trim() !== "0") {
        const a = amount(raw.others, "Everyone else");
        if (!a.ok) return a;
        if (toZat(a.zec) > toZat(out[2]) && toZat(out[2]) > 0n) return { ok: false, error: "Everyone else shouldn't get more than 3rd place." };
        others = a.zec;
      }
      return { ok: true, rule: { kind: "podium", passOnly, places: out as [string, string, string], others } };
    }
    case "top": {
      const n = Number(raw?.n);
      if (!Number.isInteger(n) || n < 1 || n > MAX_TOP_N) return { ok: false, error: `Number of winners must be 1 to ${MAX_TOP_N}.` };
      const a = amount(raw?.each, "Prize per winner");
      if (!a.ok) return a;
      return { ok: true, rule: { kind: "top", passOnly, n, each: a.zec } };
    }
    case "split": {
      const a = amount(raw?.pot, "Prize pot");
      if (!a.ok) return a;
      return { ok: true, rule: { kind: "split", passOnly, pot: a.zec } };
    }
    default:
      return { ok: false, error: "Pick a sharing formula." };
  }
}

export function parseRule(json: unknown): RewardRule {
  if (json == null || json === "") return DEFAULT_RULE;
  try {
    const r = checkRule(typeof json === "string" ? JSON.parse(json) : json);
    return r.ok ? r.rule : DEFAULT_RULE;
  } catch {
    return DEFAULT_RULE;
  }
}

/**
 * The most this game could pay out with `players` in it, and to how many people.
 * Used to block Start until the pool can cover it.
 */
export function maxPayout(rule: RewardRule, players: number, flatZec: string): { zat: bigint; winners: number } {
  const n = Math.max(0, players);
  switch (rule.kind) {
    case "flat":
      return { zat: toZat(flatZec) * BigInt(n), winners: n };
    case "podium": {
      const placed = Math.min(3, n);
      let zat = 0n, winners = 0;
      for (let i = 0; i < placed; i++) if (toZat(rule.places[i]) > 0n) { zat += toZat(rule.places[i]); winners++; }
      const rest = Math.max(0, n - 3);
      if (rule.others) { zat += toZat(rule.others) * BigInt(rest); winners += rest; }
      return { zat, winners };
    }
    case "top": {
      const w = Math.min(rule.n, n);
      return { zat: toZat(rule.each) * BigInt(w), winners: w };
    }
    case "split":
      return { zat: n > 0 ? toZat(rule.pot) : 0n, winners: n };
    case "none":
      return { zat: 0n, winners: 0 };
  }
}

export type Ranked = { id: string; points: number; passed: boolean };

/**
 * Prize per player, in zatoshis, for players already in rank order (best first).
 * Players not in the result (or with 0n) win nothing.
 */
export function allocate(rule: RewardRule, ranked: Ranked[], flatZec: string): Map<string, bigint> {
  const out = new Map<string, bigint>();
  const eligible = ranked.filter((p) => p.points > 0 && (!rule.passOnly || p.passed));
  for (const p of ranked) out.set(p.id, 0n);
  switch (rule.kind) {
    case "flat":
      for (const p of eligible) out.set(p.id, toZat(flatZec));
      break;
    case "podium":
      eligible.forEach((p, i) => {
        if (i < 3) out.set(p.id, toZat(rule.places[i]));
        else if (rule.others) out.set(p.id, toZat(rule.others));
      });
      break;
    case "top":
      eligible.slice(0, rule.n).forEach((p) => out.set(p.id, toZat(rule.each)));
      break;
    case "none":
      break;
    case "split": {
      const pot = toZat(rule.pot);
      const total = eligible.reduce((a, p) => a + BigInt(Math.round(p.points)), 0n);
      if (total === 0n) break;
      let given = 0n;
      for (const p of eligible) {
        const share = (pot * BigInt(Math.round(p.points))) / total; // floor: never over the pot
        out.set(p.id, share);
        given += share;
      }
      // Rounding dust (a few zatoshis) goes to 1st place.
      if (eligible.length && pot > given) out.set(eligible[0].id, out.get(eligible[0].id)! + (pot - given));
      break;
    }
  }
  return out;
}

/** One line for screens: "0.05 / 0.03 / 0.02 ZEC to the podium, 0.005 to everyone else who passed". */
export function describeRule(rule: RewardRule, flatZec: string): string {
  const pass = rule.passOnly ? " who passed" : "";
  switch (rule.kind) {
    case "flat": return `${trim(flatZec)} ZEC to everyone who passes`;
    case "podium": return `${rule.places.map(trim).join(" / ")} ZEC to 1st / 2nd / 3rd${rule.passOnly ? " (if they passed)" : ""}${rule.others ? `, ${trim(rule.others)} ZEC to everyone else${pass}` : ""}`;
    case "top": return `${trim(rule.each)} ZEC each to the top ${rule.n}${rule.passOnly ? " (if they passed)" : ""}`;
    case "split": return `${trim(rule.pot)} ZEC shared by points among everyone${pass}`;
    case "none": return "No ZEC prizes: just for fun";
  }
}

export function trim(zec: string) {
  return zec.includes(".") ? zec.replace(/0+$/, "").replace(/\.$/, "") : zec;
}
