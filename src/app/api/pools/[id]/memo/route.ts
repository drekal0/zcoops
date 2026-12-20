import { NextRequest, NextResponse } from "next/server";
import { getPool, setClaimMemo, verifyManageKey } from "@/domain/pools";
import { checkMemo, MEMO_MAX_BYTES } from "@/domain/memo";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

// PUT /api/pools/:id/memo  {memo: string | null}
// Sets (or, with null/blank, clears) the note attached to every claim payout.
// Takes effect for claims sent after the change, including ones already queued.
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const check = checkMemo(body?.memo, { pool: pool.name, amount: pool.amount_per_claim });
  if (!check.ok) return NextResponse.json({ error: check.error, bytes: check.bytes, max: MEMO_MAX_BYTES }, { status: 400 });

  await setClaimMemo(pool.id, check.memo);
  return NextResponse.json({ memo: check.memo, rendered: check.rendered, bytes: check.bytes, max: MEMO_MAX_BYTES });
}
