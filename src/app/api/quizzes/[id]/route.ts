import { NextRequest, NextResponse } from "next/server";
import { getQuizInfo } from "@/domain/quizzes";

export const dynamic = "force-dynamic";

// GET /api/quizzes/:id -> the quiz's start-screen facts. No questions: players
// get those one at a time, on the clock, from a run or a live game.
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const quiz = await getQuizInfo(params.id);
  if (!quiz) return NextResponse.json({ error: "Quiz not found" }, { status: 404 });
  return NextResponse.json({ quiz });
}
