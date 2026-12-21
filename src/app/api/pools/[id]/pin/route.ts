import { NextRequest, NextResponse } from "next/server";
import { getPool, verifyManageKey } from "@/domain/pools";
import { setPin } from "@/domain/access";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

// PUT /api/pools/:id/pin  {pin: string | null}
// Sets the organizer PIN for tag + PIN admin login (needs a tag to be useful).
// Null or blank removes it. The PIN is stored only as a salted scrypt hash.
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  if (!(isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req))))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const r = await setPin(pool.id, body?.pin);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({ pinSet: r.pinSet });
}
