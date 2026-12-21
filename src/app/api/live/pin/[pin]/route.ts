import { NextRequest, NextResponse } from "next/server";
import { findByPin } from "@/domain/live";

export const dynamic = "force-dynamic";

// GET /api/live/pin/:pin -> { sessionId, title, needsRoomCode, locked } for the join screen.
export async function GET(_req: NextRequest, { params }: { params: { pin: string } }) {
  const g = await findByPin(params.pin);
  if (!g) return NextResponse.json({ error: "No open game with that PIN." }, { status: 404 });
  return NextResponse.json(g);
}
