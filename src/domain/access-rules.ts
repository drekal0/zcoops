// Tag and PIN rules with no server dependencies, so the admin page can show
// the same validation the API applies. Storage and hashing: access.ts.

// --- Tags --------------------------------------------------------------------

export const TAG_MIN = 3;
export const TAG_MAX = 24;
const TAG_RE = new RegExp(`^[A-Za-z0-9]{${TAG_MIN},${TAG_MAX}}$`);

export type TagCheck = { ok: true; tag: string | null } | { ok: false; error: string };

/** Validate and normalize a tag. Null/blank clears it. */
export function checkTag(raw: unknown): TagCheck {
  if (raw === null || raw === undefined) return { ok: true, tag: null };
  if (typeof raw !== "string") return { ok: false, error: "Tag must be text." };
  const t = raw.trim();
  if (!t) return { ok: true, tag: null };
  if (!TAG_RE.test(t)) {
    return { ok: false, error: `Tags use letters and numbers only (no spaces or symbols), ${TAG_MIN} to ${TAG_MAX} long.` };
  }
  return { ok: true, tag: t.toUpperCase() };
}

// --- PINs ---------------------------------------------------------------------

export const PIN_MIN = 6;
export const PIN_MAX = 64;
export function checkPin(raw: unknown): { ok: true; pin: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") return { ok: true, pin: null };
  if (typeof raw !== "string") return { ok: false, error: "PIN must be text." };
  if (raw.length < PIN_MIN || raw.length > PIN_MAX) {
    return { ok: false, error: `PINs are ${PIN_MIN} to ${PIN_MAX} characters. Longer is safer.` };
  }
  if (/^(.)\1+$/.test(raw)) return { ok: false, error: "Pick a PIN that isn't one character repeated." };
  if (/^(0123456789|123456789|12345678|1234567|123456|654321|987654321)$/.test(raw)) {
    return { ok: false, error: "That PIN is too easy to guess." };
  }
  return { ok: true, pin: raw };
}
