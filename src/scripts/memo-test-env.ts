// Imported FIRST by test-memo.ts so config reads these before anything else loads.
process.env.TURSO_DATABASE_URL = "file:memo-test.db";
process.env.TURSO_AUTH_TOKEN = "";
process.env.WALLET_BACKEND = "mock";
