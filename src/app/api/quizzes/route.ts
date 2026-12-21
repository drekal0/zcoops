import { NextResponse } from "next/server";
import { listQuizzes } from "@/domain/quizzes";

// Read the database on every request. Without this, Next.js builds this list once
// at deploy time and serves that snapshot, so new or changed quizzes never show.
export const dynamic = "force-dynamic";

export async function GET() {
  const quizzes = await listQuizzes({ globalOnly: true });
  return NextResponse.json({ quizzes });
}
