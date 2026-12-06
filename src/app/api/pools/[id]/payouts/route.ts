import { NextRequest, NextResponse } from "next/server";
import { getPool, verifyManageKey } from "@/domain/pools";
import { createPayoutBatch, listPayoutBatches } from "@/domain/payouts";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

// List this pool's payout batches (manager only).
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const batches = await listPayoutBatches(pool.id, 25);
  return NextResponse.json({ batches });
}

// Create a payout batch from a list of { address, amount } recipients (manager only).
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const label = String(body.label ?? "");
  const recipients = Array.isArray(body.recipients) ? body.recipients : [];

  const result = await createPayoutBatch(pool.id, label, recipients);
  if (!result.ok) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result, { status: 202 });
}
