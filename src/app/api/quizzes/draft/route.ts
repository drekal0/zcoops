import { NextRequest, NextResponse } from "next/server";
import { db, now } from "@/lib/db";
import { newId } from "@/lib/ids";
import { pseudonymize } from "@/lib/hash";
import { clientIp } from "@/lib/http";
import { generateQuiz } from "@/domain/quizgen";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_PDF_B64 = 5_600_000;
/** AI drafts per device per day before a quiz has a pool (each one costs a model call). */
const DRAFTS_PER_DAY = 5;

// POST /api/quizzes/draft  {topic?, count?, difficulty?, sourceText?, pdfBase64?}
// AI quiz drafts for the stand-alone Create quiz page. Nothing is saved; the
// organizer reviews the draft in the editor. Limited per device per day.
export async function POST(req: NextRequest) {
  const ip = pseudonymize(clientIp(req));
  const since = now() - 86400;
  const used = Number(((await db().execute({
    sql: `SELECT COUNT(*) AS n FROM ai_drafts WHERE ip_hash = ? AND created_at > ?`, args: [ip, since],
  })).rows[0] as any).n);
  if (used >= DRAFTS_PER_DAY) {
    return NextResponse.json({ ok: false, reason: `You've used today's ${DRAFTS_PER_DAY} AI drafts. Write questions by hand, or try again tomorrow.` }, { status: 429 });
  }
  const b = await req.json().catch(() => ({} as any));
  const pdfBase64 = typeof b.pdfBase64 === "string" ? b.pdfBase64 : undefined;
  if (pdfBase64 && pdfBase64.length > MAX_PDF_B64) {
    return NextResponse.json({ ok: false, reason: "PDF is too large (max ~4MB). Paste the key notes instead." }, { status: 413 });
  }
  // Count the try before the model call, so failures can't be retried for free.
  await db().execute({ sql: `INSERT INTO ai_drafts (id, ip_hash, created_at) VALUES (?,?,?)`, args: [newId("aid"), ip, now()] });
  const result = await generateQuiz({
    topic: b.topic ? String(b.topic) : undefined,
    count: b.count != null ? Number(b.count) : undefined,
    difficulty: b.difficulty,
    sourceText: b.sourceText ? String(b.sourceText) : undefined,
    pdfBase64,
  });
  if (!result.ok) return NextResponse.json(result, { status: 400 });
  return NextResponse.json({ ...result, left: Math.max(0, DRAFTS_PER_DAY - used - 1) }, { status: 200 });
}
