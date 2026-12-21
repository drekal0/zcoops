import { NextRequest, NextResponse } from "next/server";
import { createSession } from "@/domain/live";
import { verifyManageKey } from "@/domain/pools";
import { db } from "@/lib/db";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

export const dynamic = "force-dynamic";

// POST /api/quizzes/:id/live  {roomCode?: boolean}
// Start a live game. A pool's quiz needs that pool's manage key (it can pay
// out ZEC); a library quiz (no pool, no rewards) can be hosted by anyone.
// Returns { sessionId, hostKey, pin }. Keep hostKey: it runs the game.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const r = await db().execute({ sql: `SELECT pool_id FROM quizzes WHERE id = ?`, args: [params.id] });
  const row = r.rows[0] as any;
  if (!row) return NextResponse.json({ error: "Quiz not found" }, { status: 404 });
  if (row.pool_id && !isAdmin(req) && !(await verifyManageKey(String(row.pool_id), manageKeyFromReq(req)))) {
    return NextResponse.json({ error: "Only this pool's organizer can host its quiz." }, { status: 401 });
  }
  let body: any = {};
  try { body = await req.json(); } catch {}
  const s = await createSession(params.id, { roomCode: body?.roomCode !== false });
  if (!s.ok) return NextResponse.json({ error: s.error }, { status: s.status });
  return NextResponse.json(s);
}
