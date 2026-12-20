import { createClient, type Client } from "@libsql/client";
import { config } from "./config";

let _client: Client | null = null;

// Local SQLite files (file:local.db) are opened by the worker and the web app
// at the same time, and SQLite allows one writer at a time. This driver has no
// busy timeout, so a colliding write fails at once with SQLITE_BUSY, and worse:
// the refused statement is left open on that connection. Every later write on
// that connection then *looks* successful but is never committed, and the
// connection keeps the database locked (see src/scripts/test-db-busy.ts).
//
// So for file: URLs, a busy error throws the connection away, opens a fresh
// one, and retries the statement there. A statement refused as busy never ran,
// so the retry cannot apply it twice. Remote Turso (libsql://) handles
// concurrency on the server and is used unwrapped.
const BUSY_BUDGET_MS = 5000;

function isBusy(e: any) {
  const code = e?.code ?? e?.cause?.code;
  return code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" || /database is locked/i.test(String(e?.message ?? ""));
}

const RETRIED = new Set(["execute", "batch", "transaction", "executeMultiple", "migrate"]);

/** Exported for tests: wraps a client factory with discard-and-retry on SQLITE_BUSY. */
export function withBusyRetry(make: () => Client): Client {
  let current = make();
  const fresh = () => {
    try { current.close(); } catch {}
    current = make();
  };
  return new Proxy({} as Client, {
    get(_t, prop) {
      if (typeof prop === "string" && RETRIED.has(prop)) {
        return async (...args: any[]) => {
          const start = Date.now();
          let wait = 15;
          for (;;) {
            try {
              return await (current as any)[prop](...args);
            } catch (e) {
              if (!isBusy(e) || Date.now() - start > BUSY_BUDGET_MS) {
                if (isBusy(e)) fresh(); // never leave a poisoned connection behind
                throw e;
              }
              fresh();
              await new Promise((r) => setTimeout(r, wait + Math.random() * wait));
              wait = Math.min(wait * 2, 250);
            }
          }
        };
      }
      const v = (current as any)[prop];
      return typeof v === "function" ? v.bind(current) : v;
    },
  });
}

export function db(): Client {
  if (!_client) {
    const make = () => createClient({ url: config.db.url, authToken: config.db.authToken });
    if (config.db.url.startsWith("file:")) {
      _client = withBusyRetry(make);
      // WAL lets readers (the web app) run alongside the writer (the worker).
      // The mode is stored in the file, so this only needs to succeed once.
      _client.execute("PRAGMA journal_mode = WAL").catch(() => {});
    } else {
      _client = make();
    }
  }
  return _client;
}

// Convenience: unix seconds
export const now = () => Math.floor(Date.now() / 1000);
