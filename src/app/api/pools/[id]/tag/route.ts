import { NextRequest, NextResponse } from "next/server";
import { getPool, verifyManageKey } from "@/domain/pools";
import { setTag } from "@/domain/access";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

// PUT /api/pools/:id/tag  {tag: string | null}
// Sets the pool's short public tag (letters and numbers, 3 to 24, unique),
// used for /c/TAG links. Null or blank removes it.
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  if (!(isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req))))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const r = await setTag(pool.id, body?.tag);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.taken ? 409 : 400 });
  return NextResponse.json({ tag: r.tag });
}
