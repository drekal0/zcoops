import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { attemptPrize } from "@/domain/quizzes";

export const dynamic = "force-dynamic";

// GET /api/pools/:id/prize?token=… -> { ok, amount } for the claim page, so a
// live-game winner sees their own prize. amount null = the pool's amount per claim.
// Display only: the claim itself re-reads the pass inside its transaction.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const token = req.nextUrl.searchParams.get("token") || "";
  const r = await attemptPrize(db(), params.id, token);
  return NextResponse.json(r, { status: r.ok ? 200 : 409, headers: { "Cache-Control": "no-store" } });
}
