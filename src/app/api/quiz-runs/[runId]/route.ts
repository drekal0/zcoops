import { NextRequest, NextResponse } from "next/server";
import { currentQuestion } from "@/domain/quizrun";

export const dynamic = "force-dynamic";

// GET /api/quiz-runs/:runId   (header x-run-token)
// The current question (its clock starts on the first fetch), or the summary
// when the run is finished. Never includes the answer key.
export async function GET(req: NextRequest, { params }: { params: { runId: string } }) {
  const r = await currentQuestion(params.runId, req.headers.get("x-run-token") || "");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
}
