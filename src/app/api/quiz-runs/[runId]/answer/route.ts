import { NextRequest, NextResponse } from "next/server";
import { answerQuestion } from "@/domain/quizrun";

export const dynamic = "force-dynamic";

// POST /api/quiz-runs/:runId/answer   (header x-run-token)  {index, choice}
// `choice` is the option index as shown; null when the timer ran out.
// Returns that question's reveal, plus the summary after the last question.
export async function POST(req: NextRequest, { params }: { params: { runId: string } }) {
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const index = Number(body?.index);
  const choice = body?.choice === null || body?.choice === undefined ? null : Number(body.choice);
  if (!Number.isInteger(index)) return NextResponse.json({ error: "index is required" }, { status: 400 });
  const r = await answerQuestion(params.runId, req.headers.get("x-run-token") || "", index, choice);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
}
