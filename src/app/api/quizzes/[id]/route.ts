import { NextRequest, NextResponse } from "next/server";
import { getQuizForPlay } from "@/domain/quizzes";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const quiz = await getQuizForPlay(params.id);
  if (!quiz) return NextResponse.json({ error: "Quiz not found" }, { status: 404 });
  return NextResponse.json({ quiz });
}
