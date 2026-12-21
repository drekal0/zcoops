// Imported FIRST by test-prizes.ts so config reads these before anything else loads.
process.env.TURSO_DATABASE_URL = "file:prizes-test.db";
process.env.TURSO_AUTH_TOKEN = "";
process.env.WALLET_BACKEND = "mock";
