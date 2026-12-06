import { NextRequest, NextResponse } from "next/server";
import { gradeAttempt } from "@/domain/quizzes";
import { clientIp } from "@/lib/http";

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const b = await req.json().catch(() => ({}));
  const answers = (b && typeof b.answers === "object" && b.answers) || {};
  const result = await gradeAttempt(params.id, answers as Record<string, number>, clientIp(req));
  if (!result) return NextResponse.json({ error: "Quiz not found" }, { status: 404 });
  return NextResponse.json(result);
}
