// Quiz scoring: accuracy plus speed ("fastest fingers"), Kahoot-style but
// softened so slow phones and networks aren't punished for being slow.
//
//   wrong or no answer  -> 0
//   correct             -> between FLOOR x MAX and MAX points, falling linearly
//                          with the time taken after a short grace period
//
// Time is always measured on the SERVER, from the moment the question was
// served, never from the player's clock. The grace period absorbs the time a
// low-end phone needs to receive and draw the question.

export const MAX_POINTS = 1000;
/** A correct answer at the very last second still earns 75%. */
export const SPEED_FLOOR = 0.75;
/** Milliseconds after a question opens during which an answer counts as instant. */
export const GRACE_MS = 1500;
/** Extra time accepted after the timer, for the answer's trip back to the server. */
export const NETWORK_SLACK_MS = 2000;

/** Allowed per-question timers, in seconds. Kahoot's importer set, so imports map 1:1. */
export const TIME_LIMITS = [5, 10, 20, 30, 60, 90, 120, 240] as const;
export const DEFAULT_TIME_LIMIT = 20;
export const DEFAULT_TF_TIME_LIMIT = 10;

export function isTimeLimit(n: unknown): n is (typeof TIME_LIMITS)[number] {
  return TIME_LIMITS.includes(Number(n) as any);
}

/**
 * Points for one answer.
 * @param correct   whether the chosen option is right
 * @param elapsedMs server-measured time from the question opening to the answer arriving
 * @param limitSec  the question's timer
 */
export function pointsFor(correct: boolean, elapsedMs: number, limitSec: number): number {
  if (!correct) return 0;
  const limitMs = limitSec * 1000;
  if (!(elapsedMs >= 0) || elapsedMs > limitMs + NETWORK_SLACK_MS) return 0; // late = no answer
  const span = Math.max(1, limitMs - GRACE_MS);
  // Never below the floor: time past the buzzer (network slack) counts as the buzzer.
  const counted = Math.min(span, Math.max(0, elapsedMs - GRACE_MS));
  const fraction = 1 - (1 - SPEED_FLOOR) * (counted / span);
  return Math.round(MAX_POINTS * fraction);
}

/** True when an answer arrived too late to count at all. */
export function isLate(elapsedMs: number, limitSec: number): boolean {
  return elapsedMs > limitSec * 1000 + NETWORK_SLACK_MS;
}

/**
 * Points needed to pass: a share of the maximum possible score.
 * With 10 questions and 60%, that's 6,000 of 10,000.
 */
export function passTarget(questionCount: number, passPct: number): number {
  const pct = Math.min(100, Math.max(0, passPct));
  return Math.ceil((questionCount * MAX_POINTS * pct) / 100);
}

export function passes(points: number, questionCount: number, passPct: number): boolean {
  return questionCount > 0 && points >= passTarget(questionCount, passPct);
}

/**
 * The fewest correct answers that pass for sure, at any speed, and with
 * every one at full speed. Shown to organizers so a pass mark is easy to judge.
 */
export function passGuide(questionCount: number, passPct: number) {
  const target = passTarget(questionCount, passPct);
  const atAnySpeed = Math.ceil(target / (MAX_POINTS * SPEED_FLOOR));
  const atFullSpeed = Math.ceil(target / MAX_POINTS);
  return {
    target,
    max: questionCount * MAX_POINTS,
    atAnySpeed: Math.min(atAnySpeed, questionCount + 1), // > count means "can't be guaranteed"
    atFullSpeed,
  };
}

/**
 * Live games and self-paced runs move on by themselves: the answer shows as soon
 * as the timer ends (plus CLOSE_GRACE_MS for answers still in flight), then the
 * next question comes NEXT_DELAY_MS later.
 */
export const CLOSE_GRACE_MS = 1000;
/** Countdown between questions, in seconds. 0 = no countdown: the host (or player) presses Next. */
export const NEXT_DELAYS = [0, 3, 5, 10, 15, 30] as const;
export const DEFAULT_NEXT_DELAY = 5;
export const NEXT_DELAY_MS = DEFAULT_NEXT_DELAY * 1000;
export function isNextDelay(n: unknown): n is number {
  return typeof n === "number" && (NEXT_DELAYS as readonly number[]).includes(n);
}
