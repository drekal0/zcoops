import { NextRequest, NextResponse } from "next/server";
import { getPool, verifyManageKey } from "@/domain/pools";
import { createQuiz, listQuizzes } from "@/domain/quizzes";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const quizzes = await listQuizzes({ poolId: pool.id });
  return NextResponse.json({ quizzes });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const b = await req.json().catch(() => ({}));
  const result = await createQuiz({
    poolId: pool.id,
    title: String(b.title ?? ""),
    description: b.description ? String(b.description) : "",
    passPct: b.passPct != null ? Number(b.passPct) : 70,
    gatesClaims: !!b.gatesClaims,
    questions: Array.isArray(b.questions) ? b.questions : [],
    mode: b.mode,
    scoring: b.scoring,
    serveCount: b.serveCount ?? null,
    maxRuns: b.maxRuns != null ? Number(b.maxRuns) : undefined,
    nextDelay: b.nextDelay != null ? Number(b.nextDelay) : undefined,
  });
  if (!result.ok) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result, { status: 201 });
}
