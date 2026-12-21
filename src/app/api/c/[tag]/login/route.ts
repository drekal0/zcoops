import { NextRequest, NextResponse } from "next/server";
import { loginWithTag } from "@/domain/access";

export const dynamic = "force-dynamic";

// POST /api/c/:tag/login  {pin}
// Tag + PIN -> the pool's manage key, so the organizer's browser can remember
// the pool. Wrong tag, no PIN set, and wrong PIN all get the same answer.
export async function POST(req: NextRequest, { params }: { params: { tag: string } }) {
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const r = await loginWithTag(params.tag, body?.pin);
  if (r.ok) return NextResponse.json({ poolId: r.poolId, manageKey: r.manageKey });
  if (r.reason === "locked") {
    const retryAfter = Math.max(1, r.retryAt - Math.floor(Date.now() / 1000));
    return NextResponse.json(
      { error: "Too many wrong PINs. PIN login for this pool is paused.", retryAt: r.retryAt },
      { status: 429, headers: { "Retry-After": String(retryAfter) } }
    );
  }
  return NextResponse.json(
    { error: "That tag and PIN don't match.", ...(r.remaining !== undefined ? { remaining: r.remaining } : {}) },
    { status: 401 }
  );
}
