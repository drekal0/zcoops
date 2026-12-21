import { NextRequest, NextResponse } from "next/server";
import { joinSession } from "@/domain/live";
import { clientIp } from "@/lib/http";

export const dynamic = "force-dynamic";

// POST /api/live/join {pin, nickname?, roomCode?} -> { sessionId, playerId, token, nickname }
// Keep `token`: it answers and lets the phone rejoin its seat after a reload.
export async function POST(req: NextRequest) {
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const r = await joinSession(String(body?.pin ?? ""), body?.nickname, body?.roomCode, clientIp(req));
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(r);
}
