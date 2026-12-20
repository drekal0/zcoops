import { NextRequest, NextResponse } from "next/server";
import { overview } from "@/domain/overview";
import { config } from "@/lib/config";

export const dynamic = "force-dynamic";

// Public, aggregate-only platform stats for the Overview page.
// ?lite=1 returns just the network (used by the header on every page).
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("lite")) {
    return NextResponse.json({ network: config.wallet.network });
  }
  const limit = Math.min(40, Math.max(1, Number(req.nextUrl.searchParams.get("limit")) || 12));
  try {
    return NextResponse.json(await overview(limit));
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message ?? e) }, { status: 500 });
  }
}
