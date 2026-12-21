import { NextRequest, NextResponse } from "next/server";
import { createPool } from "@/domain/pools";
import { checkQuizInput, createQuiz } from "@/domain/quizzes";
import { checkMemo, memoForNewPool } from "@/domain/memo";

export const dynamic = "force-dynamic";

const AMOUNT = /^\d+(\.\d{1,8})?$/;

// POST /api/quizzes/new  { quiz: {...editor payload}, pool: { name?, amountPerClaim, maxClaims } }
// Create a quiz with its own prize pool in one go, for organizers who start
// from the quiz. The quiz is checked first, so a bad question never leaves an
// empty pool behind. Returns { quizId, poolId, manageKey }: keep the manage key,
// it's the only way to manage (and fund) the pool until a tag + PIN is set.
export async function POST(req: NextRequest) {
  let b: any;
  try { b = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const q = b?.quiz ?? {};
  const quizInput = {
    poolId: "pending", gatesClaims: true,
    title: String(q.title ?? ""), description: q.description ? String(q.description) : "",
    passPct: q.passPct != null ? Number(q.passPct) : 70,
    questions: Array.isArray(q.questions) ? q.questions : [],
    mode: q.mode, scoring: q.scoring, serveCount: q.serveCount ?? null,
    maxRuns: q.maxRuns != null ? Number(q.maxRuns) : undefined,
    nextDelay: q.nextDelay != null ? Number(q.nextDelay) : undefined,
  };
  const check = checkQuizInput(quizInput);
  if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 400 });

  const amount = String(b?.pool?.amountPerClaim ?? "").trim();
  if (!AMOUNT.test(amount) || Number(amount) <= 0) return NextResponse.json({ error: "Reward per winner: enter an amount like 0.01." }, { status: 400 });
  if (Number(amount) > 1000) return NextResponse.json({ error: "Reward per winner looks too large." }, { status: 400 });
  const maxClaims = Number(b?.pool?.maxClaims);
  if (!Number.isInteger(maxClaims) || maxClaims < 1 || maxClaims > 10000) {
    return NextResponse.json({ error: "Most winners must be a whole number from 1 to 10,000." }, { status: 400 });
  }
  const name = (String(b?.pool?.name ?? "").trim() || quizInput.title.trim()).slice(0, 80);
  const memo = checkMemo(memoForNewPool(undefined), { pool: name, amount });
  if (!memo.ok) return NextResponse.json({ error: memo.error }, { status: 400 });

  const pool = await createPool({
    name, owner: String(b?.pool?.owner ?? "").trim() || "Quiz organizer",
    amountPerClaim: amount, maxClaims, claimMode: "public", claimMemo: memo.memo,
  });
  // Gating flips the pool to quiz mode: the only way to claim is through this quiz.
  const quiz = await createQuiz({ ...quizInput, poolId: pool.id });
  if (!quiz.ok) return NextResponse.json({ error: quiz.reason }, { status: 400 });
  return NextResponse.json({ quizId: quiz.quizId, poolId: pool.id, manageKey: pool.manage_key, poolName: pool.name }, { status: 201 });
}
