// Imported FIRST by test-live.ts so config reads these before anything else loads.
process.env.TURSO_DATABASE_URL = "file:live-test.db";
process.env.TURSO_AUTH_TOKEN = "";
process.env.WALLET_BACKEND = "mock";
