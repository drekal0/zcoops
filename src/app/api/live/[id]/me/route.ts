import { NextRequest, NextResponse } from "next/server";
import { playerView } from "@/domain/live";

export const dynamic = "force-dynamic";

// GET /api/live/:id/me  (header x-player-token) -> what this phone draws.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const v = await playerView(params.id, req.headers.get("x-player-token") || "");
  if (!v.ok) return NextResponse.json({ error: (v as any).error }, { status: (v as any).status });
  return NextResponse.json(v, { headers: { "Cache-Control": "no-store" } });
}
