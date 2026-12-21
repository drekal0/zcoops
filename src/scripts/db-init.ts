import "dotenv/config";
import { readFileSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";

// table -> [column, SQL type] added after the table first shipped.
const LATE_COLUMNS: Record<string, [string, string][]> = {
  pools: [["claim_memo", "TEXT"], ["tag", "TEXT"], ["pin_hash", "TEXT"]],
  // Existing quizzes keep their meaning: scoring defaults to accuracy.
  quizzes: [
    ["mode", "TEXT NOT NULL DEFAULT 'self'"],
    ["scoring", "TEXT NOT NULL DEFAULT 'accuracy'"],
    ["serve_count", "INTEGER"],
    ["max_runs", "INTEGER NOT NULL DEFAULT 3"],
    ["next_delay", "INTEGER NOT NULL DEFAULT 5"],
  ],
  live_sessions: [
    ["time_limit", "INTEGER"],
    ["next_delay", "INTEGER NOT NULL DEFAULT 5"],
    ["reward_rule", "TEXT"],
  ],
  quiz_attempts: [["reward", "TEXT"]],
  quiz_questions: [
    ["qtype", "TEXT NOT NULL DEFAULT 'mcq'"],
    ["time_limit", "INTEGER NOT NULL DEFAULT 20"],
  ],
};

// Indexes on late columns: created after the columns exist (on an old
// database, the column is only added by addMissingColumns above).
const LATE_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_pools_tag ON pools(tag)`,
];

async function addMissingColumns(): Promise<string[]> {
  const added: string[] = [];
  for (const [table, cols] of Object.entries(LATE_COLUMNS)) {
    const info = await db().execute(`PRAGMA table_info(${table})`);
    const have = new Set((info.rows as any[]).map((r) => String(r.name)));
    for (const [name, type] of cols) {
      if (have.has(name)) continue;
      await db().execute(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      added.push(`${table}.${name}`);
    }
  }
  return added;
}

(async () => {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  const statements = schema.split(";").map((s) => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    await db().execute(stmt);
  }
  // CREATE TABLE IF NOT EXISTS never changes a table that already exists, so
  // columns added later are added here, idempotently.
  const added = await addMissingColumns();
  for (const ix of LATE_INDEXES) await db().execute(ix);
  console.log(`[db:init] applied ${statements.length} statements to ${process.env.TURSO_DATABASE_URL}` +
    (added.length ? `; added columns: ${added.join(", ")}` : ""));
  process.exit(0);
})();
