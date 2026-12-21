// Imported FIRST by test-quizplay.ts so config reads these before anything else loads.
process.env.TURSO_DATABASE_URL = "file:quizplay-test.db";
process.env.TURSO_AUTH_TOKEN = "";
process.env.WALLET_BACKEND = "mock";
