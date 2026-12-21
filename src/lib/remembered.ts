// Pools this browser manages. After an organizer opens their admin page once
// (with the manage link, or tag + PIN), the browser keeps the manage key here
// so the claim page can show them a "Manage pool" button and /my-pools can
// list their pools. Claimants never have entries, so they never see it.
//
// This lives in localStorage: per browser, never sent anywhere except back to
// zcoops' own API as the manage key. "Forget" removes it.
export type RememberedPool = { id: string; key: string; name: string; tag?: string | null; savedAt: number };

const STORE = "zc-managed-pools";

function read(): Record<string, RememberedPool> {
  try {
    const raw = window.localStorage.getItem(STORE);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function write(all: Record<string, RememberedPool>) {
  try { window.localStorage.setItem(STORE, JSON.stringify(all)); } catch {}
}

export function rememberedPools(): RememberedPool[] {
  return Object.values(read()).sort((a, b) => b.savedAt - a.savedAt);
}

export function rememberedPool(id: string): RememberedPool | null {
  return read()[id] ?? null;
}

export function rememberPool(p: Omit<RememberedPool, "savedAt">) {
  const all = read();
  const prev = all[p.id];
  // Only rewrite when something changed, so savedAt reflects the first visit.
  if (prev && prev.key === p.key && prev.name === p.name && (prev.tag ?? null) === (p.tag ?? null)) return;
  all[p.id] = { ...p, savedAt: prev?.savedAt ?? Date.now() };
  write(all);
}

export function forgetPool(id: string) {
  const all = read();
  delete all[id];
  write(all);
}
