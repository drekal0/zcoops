import { NextResponse } from "next/server";

// Retired. Grading a whole quiz in one submit let anyone resubmit until every
// correct answer showed. Quizzes are now played one question at a time on the
// server's clock: POST /api/quizzes/:id/runs (self-paced) or a live game PIN.
export async function POST() {
  return NextResponse.json(
    { error: "This quiz is now played one question at a time. Reload the page to start." },
    { status: 410 },
  );
}
