import { parseQuizDraft } from "@/domain/quizgen";

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => cond ? pass++ : (fail++, console.log("  ✗", name));

// A clean, well-formed model reply.
const clean = JSON.stringify({
  title: "Zcash Basics",
  description: "Shielded vs transparent",
  questions: [
    { prompt: "What does a z-address provide?", options: ["Shielded privacy", "Nothing", "Faster blocks", "Mining"], correctIndex: 0, explanation: "z-addresses are shielded." },
    { prompt: "ZEC total supply cap?", options: ["21 million", "Unlimited", "100 million", "1 billion"], correctIndex: 0, explanation: "Same 21M cap as Bitcoin." },
  ],
});

(() => {
  // 1. Clean parse
  const d1 = parseQuizDraft(clean);
  t("parses title", d1.title === "Zcash Basics");
  t("parses description", d1.description === "Shielded vs transparent");
  t("parses both questions", d1.questions.length === 2);
  t("keeps 4 options", d1.questions[0].options.length === 4);
  t("keeps correctIndex", d1.questions[0].correctIndex === 0);

  // 2. Code-fenced + surrounding prose
  const fenced = "Here is your quiz:\n```json\n" + clean + "\n```\nHope it helps!";
  const d2 = parseQuizDraft(fenced);
  t("strips fences and prose", d2.questions.length === 2);

  // 3. Blank options dropped; correctIndex clamped back into range
  const messy = JSON.stringify({
    title: "",
    questions: [
      { prompt: "Q", options: ["A", "", "B", "  "], correctIndex: 7, explanation: "" },
    ],
  });
  const d3 = parseQuizDraft(messy);
  t("drops blank options", d3.questions[0].options.length === 2);
  t("clamps out-of-range correctIndex to 0", d3.questions[0].correctIndex === 0);
  t("falls back to default title", d3.title === "Zcash quiz");

  // 4. A question with <2 usable options is skipped
  const mixed = JSON.stringify({
    title: "T",
    questions: [
      { prompt: "only one", options: ["just me", ""], correctIndex: 0 },
      { prompt: "good", options: ["x", "y"], correctIndex: 1 },
    ],
  });
  const d4 = parseQuizDraft(mixed);
  t("skips question with too few options", d4.questions.length === 1);
  t("keeps the valid question", d4.questions[0].prompt === "good" && d4.questions[0].correctIndex === 1);

  // 5. Non-JSON throws
  let threw = false;
  try { parseQuizDraft("I cannot help with that."); } catch { threw = true; }
  t("throws on non-JSON", threw);

  // 6. Empty questions array throws
  let threw2 = false;
  try { parseQuizDraft(JSON.stringify({ title: "x", questions: [] })); } catch { threw2 = true; }
  t("throws when no usable questions", threw2);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
