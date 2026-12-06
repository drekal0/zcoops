import { NextResponse } from "next/server";
import { listQuizzes } from "@/domain/quizzes";

export async function GET() {
  const quizzes = await listQuizzes({ globalOnly: true });
  return NextResponse.json({ quizzes });
}
