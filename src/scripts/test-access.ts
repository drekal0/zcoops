// Short tags, organizer PINs, tag + PIN login lockout, and ZIP-321 funding URIs.
import "./access-test-env";
import "dotenv/config";
import { readFileSync, rmSync } from "fs";
import { join } from "path";
import { db, now } from "@/lib/db";
import { createPool } from "@/domain/pools";
import {
  checkTag, checkPin, hashPin, verifyPin, setTag, setPin, poolIdForTag, loginWithTag, lockSeconds,
  MAX_FAILURES, BASE_LOCK_SECONDS, MAX_LOCK_SECONDS,
} from "@/domain/access";
import { paymentUri, isValidUriAmount } from "@/domain/zip321";

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => (cond ? pass++ : (fail++, console.log("  ✗", name)));

(async () => {
  // --- Tag rules ---------------------------------------------------------------
  const ok = (x: unknown) => { const c = checkTag(x); return c.ok ? c.tag : "ERR"; };
  t("tag uppercased", ok("ethSafari26") === "ETHSAFARI26");
  t("tag trimmed", ok("  ZEC1  ") === "ZEC1");
  t("3 chars allowed", ok("abc") === "ABC");
  t("24 chars allowed", ok("a".repeat(24)) === "A".repeat(24));
  t("2 chars refused", ok("ab") === "ERR");
  t("25 chars refused", ok("a".repeat(25)) === "ERR");
  t("space refused", ok("eth safari") === "ERR");
  t("hyphen refused", ok("eth-safari") === "ERR");
  t("underscore refused", ok("eth_safari") === "ERR");
  t("accented letter refused", ok("café26") === "ERR");
  t("emoji refused", ok("zec🛡") === "ERR");
  t("path tricks refused", ok("../admin") === "ERR" && ok("a/b/c") === "ERR");
  t("blank clears", ok("") === null && ok("   ") === null && ok(null) === null);
  t("non-text refused", ok(42) === "ERR");

  // --- PIN rules + hashing -------------------------------------------------------
  const pinOk = (x: unknown) => checkPin(x).ok;
  t("6-char PIN ok", pinOk("k3v9q2"));
  t("5-char PIN refused", !pinOk("k3v9q"));
  t("65-char PIN refused", !pinOk("x".repeat(65)));
  t("repeated char refused", !pinOk("000000") && !pinOk("aaaaaaaa"));
  t("obvious sequences refused", !pinOk("123456") && !pinOk("12345678") && !pinOk("654321"));
  t("blank/null clears", (() => { const a = checkPin(""), b = checkPin(null); return a.ok && a.pin === null && b.ok && b.pin === null; })());

  const h1 = await hashPin("booth-2026"), h2 = await hashPin("booth-2026");
  t("hash is salted (same PIN, different hash)", h1 !== h2 && h1.startsWith("s1$"));
  t("hash never contains the PIN", !h1.includes("booth-2026"));
  t("right PIN verifies", await verifyPin(h1, "booth-2026"));
  t("wrong PIN fails", !(await verifyPin(h1, "booth-2027")));
  t("PIN is case-sensitive", !(await verifyPin(h1, "BOOTH-2026")));
  t("tampered hash fails", !(await verifyPin(h1.slice(0, -4) + "AAAA", "booth-2026")));
  t("garbage stored value fails", !(await verifyPin("plain", "x")) && !(await verifyPin(null, "x")));

  // --- Storage ---------------------------------------------------------------------
  rmSync("access-test.db", { force: true });
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
  await db().execute(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pools_tag ON pools(tag)`);

  const A = await createPool({ name: "ETHSafari", owner: "dre", amountPerClaim: "0.001", maxClaims: 10 });
  const B = await createPool({ name: "Other", owner: "x", amountPerClaim: "0.001", maxClaims: 10 });

  t("set tag", (await setTag(A.id, "ethSafari26")).ok);
  t("tag lookup is case-insensitive", (await poolIdForTag("ETHSAFARI26")) === A.id && (await poolIdForTag("ethsafari26")) === A.id);
  const dup = await setTag(B.id, "EthSafari26");
  t("another pool can't take the tag, in any case", !dup.ok && (dup as any).taken === true);
  t("re-saving your own tag is fine", (await setTag(A.id, "ETHSAFARI26")).ok);
  t("invalid tag refused, not stored", !(await setTag(B.id, "bad tag")).ok && (await poolIdForTag("badtag")) === null);
  t("unknown tag -> no pool", (await poolIdForTag("NOPE123")) === null);
  t("invalid lookup input -> no pool", (await poolIdForTag("../../x")) === null);

  // --- Login + lockout ---------------------------------------------------------------
  const T0 = now();
  t("no PIN set: login refused generically", (await loginWithTag("ETHSAFARI26", "anything1", T0)).ok === false);
  t("set PIN", (await setPin(A.id, "booth-2026")).ok);
  const stored = (await db().execute({ sql: `SELECT pin_hash FROM pools WHERE id=?`, args: [A.id] })).rows[0] as any;
  t("PIN stored only as a hash", String(stored.pin_hash).startsWith("s1$") && !String(stored.pin_hash).includes("booth"));

  const good = await loginWithTag("ethsafari26", "booth-2026", T0);
  t("right tag (any case) + PIN -> manage key", good.ok && (good as any).poolId === A.id && (good as any).manageKey === A.manage_key);
  t("unknown tag -> same generic answer", (await loginWithTag("NOPE123", "booth-2026", T0)).ok === false);
  t("empty PIN -> refused", (await loginWithTag("ETHSAFARI26", "", T0)).ok === false);

  let last: any;
  for (let i = 1; i <= MAX_FAILURES - 1; i++) {
    last = await loginWithTag("ETHSAFARI26", `wrong-${i}`, T0 + i);
    t(`wrong PIN #${i}: invalid with ${MAX_FAILURES - i} left`, !last.ok && last.reason === "invalid" && last.remaining === MAX_FAILURES - i);
  }
  last = await loginWithTag("ETHSAFARI26", "wrong-5", T0 + 5);
  t("5th wrong PIN locks for 15 min", !last.ok && last.reason === "locked" && last.retryAt === T0 + 5 + BASE_LOCK_SECONDS);
  const during = await loginWithTag("ETHSAFARI26", "booth-2026", T0 + 60);
  t("while locked, even the RIGHT PIN is refused", !during.ok && (during as any).reason === "locked");
  const after = await loginWithTag("ETHSAFARI26", "booth-2026", T0 + 5 + BASE_LOCK_SECONDS + 1);
  t("after the lock expires, the right PIN works", after.ok);

  // Escalation: the lockout count survives a success? No: success clears all.
  for (let i = 0; i < MAX_FAILURES; i++) last = await loginWithTag("ETHSAFARI26", `w${i}`, T0 + 2000 + i);
  t("after a success, the next lockout starts at 15 min again", last.reason === "locked" && last.retryAt - (T0 + 2004) === BASE_LOCK_SECONDS);
  // ...but repeated lockouts without a success double.
  const T1 = last.retryAt + 1;
  for (let i = 0; i < MAX_FAILURES; i++) last = await loginWithTag("ETHSAFARI26", `x${i}`, T1 + i);
  t("second lockout in a row: 30 min", last.reason === "locked" && last.retryAt - (T1 + 4) === 2 * BASE_LOCK_SECONDS);
  t("lockouts double and cap at 24 h", lockSeconds(1) === 900 && lockSeconds(3) === 3600 && lockSeconds(20) === MAX_LOCK_SECONDS);

  t("other pools are unaffected by one pool's lock", await (async () => {
    await setTag(B.id, "OTHER1"); await setPin(B.id, "other-pin");
    return (await loginWithTag("OTHER1", "other-pin", T1 + 10)).ok;
  })());
  await setPin(A.id, "new-pin-77");
  t("setting a new PIN clears the lock", (await loginWithTag("ETHSAFARI26", "new-pin-77", T1 + 20)).ok);
  t("the old PIN stops working", !(await loginWithTag("ETHSAFARI26", "booth-2026", T1 + 30)).ok);
  await setPin(A.id, null);
  t("PIN removed: tag + PIN login off", !(await loginWithTag("ETHSAFARI26", "new-pin-77", T1 + 40)).ok);
  await setTag(A.id, null);
  t("tag removed: short link gone", (await poolIdForTag("ETHSAFARI26")) === null);

  // --- ZIP-321 funding URI --------------------------------------------------------
  const ua = "utest1vuej9wp7vggyhpl5nq";
  t("URI without amount", paymentUri(ua) === `zcash:${ua}` && paymentUri(ua, "") === `zcash:${ua}`);
  t("URI with amount", paymentUri(ua, "1.5") === `zcash:${ua}?amount=1.5`);
  t("URI trims trailing zeros", paymentUri(ua, "1.50000000") === `zcash:${ua}?amount=1.5` && paymentUri(ua, "2.0") === `zcash:${ua}?amount=2`);
  t("amount rules", isValidUriAmount("0.00000001") && !isValidUriAmount("0") && !isValidUriAmount("1.123456789")
    && !isValidUriAmount("-1") && !isValidUriAmount("1e3") && !isValidUriAmount("01.5") && !isValidUriAmount(""));
  t("bad amount throws", (() => { try { paymentUri(ua, "abc"); return false; } catch { return true; } })());

  rmSync("access-test.db", { force: true });
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
