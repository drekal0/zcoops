import { NextRequest, NextResponse } from "next/server";
import { startRun } from "@/domain/quizrun";
import { clientIp } from "@/lib/http";

export const dynamic = "force-dynamic";

// POST /api/quizzes/:id/runs -> start a self-paced run.
// Returns { runId, token, total, scoring, passPoints, maxPoints, triesLeft }.
// Keep `token`: it answers questions and resumes the run after a refresh.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const r = await startRun(params.id, clientIp(req));
  if (!r.ok) {
    return NextResponse.json({ error: r.error }, {
      status: r.status,
      headers: r.retryAfter ? { "Retry-After": String(r.retryAfter) } : undefined,
    });
  }
  return NextResponse.json(r);
}
