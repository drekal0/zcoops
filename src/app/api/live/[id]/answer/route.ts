import { NextRequest, NextResponse } from "next/server";
import { answerLive } from "@/domain/live";

export const dynamic = "force-dynamic";

// POST /api/live/:id/answer  (header x-player-token) {qIndex, choice}
// Locks in an answer. Right or wrong is shown to everyone at the reveal.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const r = await answerLive(params.id, req.headers.get("x-player-token") || "", Number(body?.qIndex), body?.choice === null ? null : Number(body?.choice));
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(r);
}
