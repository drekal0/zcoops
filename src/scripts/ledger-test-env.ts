// Imported FIRST by test-ledger.ts so config reads these before anything else loads.
process.env.TURSO_DATABASE_URL = "file:ledger-test.db";
process.env.TURSO_AUTH_TOKEN = "";
process.env.DEPOSIT_MIN_CONF = "6";
process.env.DEPOSIT_REORG_WINDOW = "100";
process.env.DEPOSIT_START_HEIGHT = "0";
process.env.WALLET_BACKEND = "mock";
