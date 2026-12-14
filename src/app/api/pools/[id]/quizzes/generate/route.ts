import { NextRequest, NextResponse } from "next/server";
import { getPool, verifyManageKey } from "@/domain/pools";
import { generateQuiz } from "@/domain/quizgen";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60; // model call + PDF reading can take a bit

// Guard the request body: base64 of a PDF. ~5.5M chars ≈ 4MB decoded, which is
// around Vercel's serverless body limit.
const MAX_PDF_B64 = 5_600_000;

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const b = await req.json().catch(() => ({} as any));
  const pdfBase64 = typeof b.pdfBase64 === "string" ? b.pdfBase64 : undefined;
  if (pdfBase64 && pdfBase64.length > MAX_PDF_B64) {
    return NextResponse.json({ ok: false, reason: "PDF is too large (max ~4MB). Paste the key notes instead." }, { status: 413 });
  }

  const result = await generateQuiz({
    topic: b.topic ? String(b.topic) : undefined,
    count: b.count != null ? Number(b.count) : undefined,
    difficulty: b.difficulty,
    sourceText: b.sourceText ? String(b.sourceText) : undefined,
    pdfBase64,
  });

  if (!result.ok) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result, { status: 200 });
}
