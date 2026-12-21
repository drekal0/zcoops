import { config } from "@/lib/config";
import { OPTION_MAX, OPTIONS_MAX, QUESTION_MAX, type QuizQuestionInput } from "@/domain/quizzes";

/**
 * LLM quiz generation (organizer-only, Zcash-focused).
 *
 * The model returns a DRAFT: a title, description, and questions. Nothing is
 * saved here — the draft is handed back to the admin UI, which drops it into the
 * normal manual editor so the organizer reviews and edits before createQuiz().
 * Correct answers only ever live server-side (same privacy posture as the rest
 * of the quiz flow).
 *
 * Source material is optional: a topic alone, pasted notes, or a PDF the model
 * reads natively (we forward the PDF to Claude as a document block — no PDF
 * parsing library, so the serverless function stays small).
 */

export interface GenerateQuizInput {
  topic?: string;
  count?: number;
  difficulty?: "easy" | "medium" | "hard";
  sourceText?: string;
  /** Base64 of a PDF (no data: prefix). Read natively by the model. */
  pdfBase64?: string;
}

export interface QuizDraft {
  title: string;
  description: string;
  questions: QuizQuestionInput[];
}

export type GenerateResult =
  | { ok: true; draft: QuizDraft }
  | { ok: false; reason: string };

function clampCount(n: unknown): number {
  const c = Math.round(Number(n) || 5);
  return Math.min(config.gen.maxQuestions, Math.max(1, c));
}

/**
 * Pure parser/normalizer for the model's reply. Exported so it can be unit
 * tested without any network call. Tolerates code fences and surrounding prose,
 * coerces types, drops blank options, clamps the correct index, and keeps only
 * questions that will pass createQuiz validation.
 */
export function parseQuizDraft(raw: string): QuizDraft {
  if (!raw || !raw.trim()) throw new Error("Empty response from the model.");
  let text = raw.trim();
  // Strip ``` or ```json fences if present.
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  // Narrow to the outermost JSON object.
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) throw new Error("No JSON object in the model response.");
  let obj: any;
  try {
    obj = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("Could not parse the model response as JSON.");
  }

  const rawQuestions: any[] = Array.isArray(obj.questions) ? obj.questions : [];
  const questions: QuizQuestionInput[] = [];
  for (const q of rawQuestions) {
    const prompt = String(q?.prompt ?? "").trim();
    const options = Array.isArray(q?.options)
      ? q.options.map((o: any) => String(o ?? "").trim()).filter((o: string) => o.length > 0)
      : [];
    if (!prompt || options.length < 2) continue; // skip anything the editor couldn't save
    // Long text doesn't fit a phone or a projector, and the editor would refuse it.
    if (prompt.length > QUESTION_MAX || options.length > OPTIONS_MAX || options.some((o: string) => o.length > OPTION_MAX)) continue;
    if (new Set(options.map((o: string) => o.toLowerCase())).size !== options.length) continue;
    let correctIndex = Number.isInteger(q?.correctIndex) ? Number(q.correctIndex) : 0;
    if (correctIndex < 0 || correctIndex >= options.length) correctIndex = 0;
    const explanation = String(q?.explanation ?? "").trim();
    questions.push({ prompt, options, correctIndex, explanation });
  }
  if (!questions.length) throw new Error("The model returned no usable questions.");

  return {
    title: String(obj.title ?? "").trim() || "Zcash quiz",
    description: String(obj.description ?? "").trim(),
    questions,
  };
}

const SYSTEM = `You are a quiz author for the Zcash ecosystem. You write accurate, factual multiple-choice questions for a learn-to-earn platform used at Zcash community events across Africa.

Rules:
- Every question must be factually correct about Zcash (protocol, shielded vs transparent addresses, ZIPs, network upgrades, wallets, privacy, usage) or about whatever source material the user provides.
- Exactly 4 options per question, with exactly ONE unambiguously correct answer. No "all of the above", no opinion or trick questions.
- Players read these on a phone against a timer: keep each question under 120 characters and each option under 75 characters. All options roughly the same length, so the longest one isn't a giveaway.
- Write a one-sentence explanation of why the correct answer is right.
- Respect the requested difficulty and number of questions.
- If source material (pasted notes or a PDF) is provided, base the questions ONLY on that material. Otherwise use general Zcash knowledge on the given topic.
- Output ONLY a JSON object, no prose, no code fences, in exactly this shape:
{"title": string, "description": string, "questions": [{"prompt": string, "options": [string, string, string, string], "correctIndex": number, "explanation": string}]}
correctIndex is the 0-based index into that question's options array.`;

/** Generate a quiz draft with Anthropic Claude. Never saves anything. */
export async function generateQuiz(input: GenerateQuizInput): Promise<GenerateResult> {
  if (!config.gen.anthropicApiKey) {
    return { ok: false, reason: "Quiz generation isn't configured — set ANTHROPIC_API_KEY on the server." };
  }
  const topic = (input.topic || "").trim();
  const sourceText = (input.sourceText || "").trim().slice(0, config.gen.maxSourceChars);
  const hasPdf = !!input.pdfBase64;
  if (!topic && !sourceText && !hasPdf) {
    return { ok: false, reason: "Give a topic, paste some notes, or attach a PDF." };
  }
  const count = clampCount(input.count);
  const difficulty = (["easy", "medium", "hard"] as const).includes(input.difficulty as any)
    ? input.difficulty : "medium";

  const instruction =
    `Create ${count} ${difficulty} multiple-choice question(s)` +
    (topic ? ` on: ${topic}.` : `.`) +
    (sourceText ? `\n\nBase them on this source material:\n"""\n${sourceText}\n"""` : "") +
    (hasPdf ? `\n\nBase them on the attached PDF.` : "");

  const content: any[] = [];
  if (hasPdf) {
    content.push({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: input.pdfBase64 },
    });
  }
  content.push({ type: "text", text: instruction });

  let res: Response;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": config.gen.anthropicApiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: config.gen.model,
        max_tokens: 4096,
        system: SYSTEM,
        messages: [{ role: "user", content }],
      }),
    });
  } catch (e: any) {
    return { ok: false, reason: `Could not reach the model: ${String(e?.message ?? e).slice(0, 200)}` };
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const detail = body.slice(0, 300);
    return { ok: false, reason: `Model request failed (${res.status}). ${detail}` };
  }

  const data: any = await res.json().catch(() => null);
  const text = Array.isArray(data?.content)
    ? data.content.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n").trim()
    : "";
  try {
    const draft = parseQuizDraft(text);
    return { ok: true, draft };
  } catch (e: any) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}
