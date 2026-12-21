// Sharing formulas for live-game prizes: validation, worst-case cost, allocation.
import { allocate, checkRule, describeRule, maxPayout, parseRule, type Ranked } from "@/domain/rewards";
import { fromZat, toZat } from "@/lib/zat";

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => (cond ? pass++ : (fail++, console.log("  ✗", name)));
const rule = (raw: any) => { const r = checkRule(raw); if (!r.ok) throw new Error(r.error); return r.rule; };
const zec = (m: Map<string, bigint>, id: string) => fromZat(m.get(id) ?? 0n);

// Ranked best first: a > b > c > d > e (e scored nothing, d failed).
const R: Ranked[] = [
  { id: "a", points: 4800, passed: true },
  { id: "b", points: 3900, passed: true },
  { id: "c", points: 3000, passed: true },
  { id: "d", points: 1500, passed: false },
  { id: "e", points: 0, passed: false },
];

// --- Validation ----------------------------------------------------------------
t("unknown formula refused", !checkRule({ kind: "lottery" }).ok);
t("flat is always pass-only", (rule({ kind: "flat", passOnly: false }) as any).passOnly === true);
t("podium needs a 1st prize", !checkRule({ kind: "podium", places: ["0", "0", "0"] }).ok);
t("podium must go down", !checkRule({ kind: "podium", places: ["0.01", "0.05", "0"] }).ok);
t("podium 2nd/3rd may be 0", checkRule({ kind: "podium", places: ["0.05", "0", "0"] }).ok);
t("bad amount refused", !checkRule({ kind: "top", n: 3, each: "abc" }).ok && !checkRule({ kind: "top", n: 3, each: "0.123456789" }).ok);
t("too-large amount refused (typo guard)", !checkRule({ kind: "split", pot: "5000" }).ok);
t("top N bounds", !checkRule({ kind: "top", n: 0, each: "0.01" }).ok && !checkRule({ kind: "top", n: 101, each: "0.01" }).ok);
t("negative refused", !checkRule({ kind: "split", pot: "-1" }).ok);
t("'everyone else' can't beat 3rd", !checkRule({ kind: "podium", places: ["0.05", "0.03", "0.02"], others: "0.03" }).ok);
t("amounts normalized to 8 places", (rule({ kind: "top", n: 2, each: ".5".replace(".", "0.") }) as any).each === "0.50000000");
t("parseRule falls back to flat on junk", parseRule("{bad json").kind === "flat" && parseRule(null).kind === "flat");

// --- Flat ----------------------------------------------------------------------
const flat = rule({ kind: "flat" });
const fA = allocate(flat, R, "0.01");
t("flat: passers get the pool amount", zec(fA, "a") === "0.01000000" && zec(fA, "c") === "0.01000000");
t("flat: failers and zero scorers get nothing", fA.get("d") === 0n && fA.get("e") === 0n);
t("flat: worst case = amount x players", maxPayout(flat, 5, "0.01").zat === toZat("0.05") && maxPayout(flat, 5, "0.01").winners === 5);

// --- Podium ----------------------------------------------------------------------
const pod = rule({ kind: "podium", places: ["0.05", "0.03", "0.02"], others: "0.005" });
const pA = allocate(pod, R, "0.01");
t("podium: 1st/2nd/3rd get their prizes", zec(pA, "a") === "0.05000000" && zec(pA, "b") === "0.03000000" && zec(pA, "c") === "0.02000000");
t("podium (pass only): the failer gets no 'everyone else' prize", pA.get("d") === 0n);
const podAll = rule({ kind: "podium", places: ["0.05", "0.03", "0.02"], others: "0.005", passOnly: false });
const pB = allocate(podAll, R, "0.01");
t("podium (anyone): 4th with points gets the 'everyone else' prize", zec(pB, "d") === "0.00500000" && pB.get("e") === 0n);
const pFail: Ranked[] = [{ id: "x", points: 900, passed: false }, { id: "y", points: 800, passed: true }];
const pC = allocate(rule({ kind: "podium", places: ["0.05", "0.03", "0"] }), pFail, "0");
t("podium (pass only): places go to the best passers, skipping failers", pC.get("x") === 0n && zec(pC, "y") === "0.05000000");
t("podium worst case: 3 places + others for the rest", maxPayout(pod, 10, "0").zat === toZat("0.135") && maxPayout(pod, 10, "0").winners === 10);
t("podium worst case with 2 players: only 1st and 2nd", maxPayout(pod, 2, "0").zat === toZat("0.08"));
t("podium without others: 3 winners max", maxPayout(rule({ kind: "podium", places: ["0.05", "0.03", "0.02"] }), 50, "0").winners === 3);

// --- Top N ------------------------------------------------------------------------
const top2 = rule({ kind: "top", n: 2, each: "0.04" });
const tA = allocate(top2, R, "0");
t("top 2: only a and b paid", zec(tA, "a") === "0.04000000" && zec(tA, "b") === "0.04000000" && tA.get("c") === 0n);
t("top 10 with 5 players: worst case covers 5", maxPayout(rule({ kind: "top", n: 10, each: "0.01" }), 5, "0").zat === toZat("0.05"));

// --- Split ------------------------------------------------------------------------
const split = rule({ kind: "split", pot: "1" });
const sA = allocate(split, R, "0");
const sum = [...sA.values()].reduce((x, y) => x + y, 0n);
t("split: the whole pot, exactly, no more", sum === toZat("1"));
t("split (pass only): failers get nothing", sA.get("d") === 0n && sA.get("e") === 0n);
t("split: shares follow points (a > b > c)", sA.get("a")! > sA.get("b")! && sA.get("b")! > sA.get("c")!);
const odd = allocate(rule({ kind: "split", pot: "0.00000010", passOnly: false }), [
  { id: "p", points: 1, passed: true }, { id: "q", points: 1, passed: true }, { id: "r", points: 1, passed: true },
], "0");
t("split: rounding dust goes to 1st, total exact", odd.get("p") === 4n && odd.get("q") === 3n && odd.get("r") === 3n);
t("split: nobody eligible pays nothing", [...allocate(split, [{ id: "z", points: 100, passed: false }], "0").values()].every((v) => v === 0n));
t("split worst case = the pot (0 with no players)", maxPayout(split, 7, "0").zat === toZat("1") && maxPayout(split, 0, "0").zat === 0n);

// --- No prizes ------------------------------------------------------------------------
const none = rule({ kind: "none" });
t("none: costs nothing, nobody wins", maxPayout(none, 50, "0.01").zat === 0n && maxPayout(none, 50, "0.01").winners === 0
  && [...allocate(none, R, "0.01").values()].every((v) => v === 0n));

// --- Text --------------------------------------------------------------------------
t("describe podium", describeRule(pod, "0") === "0.05 / 0.03 / 0.02 ZEC to 1st / 2nd / 3rd (if they passed), 0.005 ZEC to everyone else who passed");
t("describe flat", describeRule(flat, "0.01000000") === "0.01 ZEC to everyone who passes");

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
