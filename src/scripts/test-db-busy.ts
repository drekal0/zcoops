// Two connections to one SQLite file, like the worker and the web app on
// file:local.db. One holds the write lock; the other must wait and then
// commit for real, never fail or leave an uncommitted write behind.
import { createClient } from "@libsql/client";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { withBusyRetry } from "@/lib/db";

let passed = 0, failed = 0;
const ok = (c: boolean, m: string) => { if (c) passed++; else { failed++; console.error("FAIL:", m); } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dir = mkdtempSync(join(tmpdir(), "zc-busy-"));
  const url = `file:${join(dir, "t.db")}`;
  const seen = async (v: string) => {
    const c = createClient({ url });
    const r = await c.execute({ sql: "SELECT COUNT(*) AS n FROM t WHERE v = ?", args: [v] });
    c.close();
    return Number((r.rows[0] as any).n);
  };
  const lockFree = async () => {
    const c = createClient({ url });
    try { await c.execute("INSERT INTO t (v) VALUES ('probe')"); return true; } catch { return false; } finally { c.close(); }
  };

  const a = createClient({ url });
  await a.execute("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");

  // 1. The driver bug, reproduced on its own file (the poisoned connection
  //    holds its lock until the process exits, so keep it away from the rest).
  {
    const url1 = `file:${join(dir, "poison.db")}`;
    const p = createClient({ url: url1 });
    await p.execute("CREATE TABLE t (v TEXT)");
    const tx = await p.transaction("write");
    const raw = createClient({ url: url1 });
    let err: any = null;
    try { await raw.execute("INSERT INTO t (v) VALUES ('raw1')"); } catch (e) { err = e; }
    ok(err && /SQLITE_BUSY|locked/i.test(String(err.code ?? err.message)), "raw client hits SQLITE_BUSY");
    await tx.commit();
    await raw.execute("INSERT INTO t (v) VALUES ('raw2')");
    const c = createClient({ url: url1 });
    const r = await c.execute("SELECT COUNT(*) AS n FROM t WHERE v = 'raw2'");
    ok(Number((r.rows[0] as any).n) === 0, "raw client's later write is silently uncommitted (the bug)");
    let locked = false;
    try { await c.execute("INSERT INTO t (v) VALUES ('x')"); } catch { locked = true; }
    ok(locked, "raw client keeps that database locked (the bug)");
  }

  // 2. Wrapped: the colliding write waits, then commits for real.
  const b = withBusyRetry(() => createClient({ url }));
  {
    const tx = await a.transaction("write");
    const t0 = Date.now();
    const pending = b.execute("INSERT INTO t (v) VALUES ('b')");
    await sleep(400);
    await tx.commit();
    await pending;
    ok(Date.now() - t0 >= 350, "wrapped write waited for the lock");
    ok((await seen("b")) === 1, "wrapped write is committed and visible to others, exactly once");
    await b.execute("INSERT INTO t (v) VALUES ('b-next')");
    ok((await seen("b-next")) === 1, "the next wrapped write is committed too");
    ok(await lockFree(), "no lock left behind after a busy retry");
  }

  // 3. Wrapped transaction() waits instead of failing, and commits.
  {
    const hold = await a.transaction("write");
    const ptx = b.transaction("write");
    await sleep(200);
    await hold.commit();
    const btx = await ptx;
    await btx.execute("INSERT INTO t (v) VALUES ('btx')");
    await btx.commit();
    ok((await seen("btx")) === 1, "wrapped transaction waited and committed");
    ok(await lockFree(), "no lock left behind after a busy transaction start");
  }

  // 4. Non-busy errors surface immediately and are not retried.
  {
    let e2: any = null;
    const t1 = Date.now();
    try { await b.execute("SELECT * FROM no_such_table"); } catch (e) { e2 = e; }
    ok(!!e2 && Date.now() - t1 < 200, "other errors surface immediately");
  }

  // 5. Many concurrent writers through two wrapped clients: all land.
  {
    const c2 = withBusyRetry(() => createClient({ url }));
    const jobs = [] as Promise<any>[];
    for (let i = 0; i < 40; i++) jobs.push((i % 2 ? b : c2).execute({ sql: "INSERT INTO t (v) VALUES (?)", args: ["race"] }));
    await Promise.all(jobs);
    ok((await seen("race")) === 40, "40 interleaved writes from two clients all committed");
    c2.close();
  }

  b.close();
  a.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
