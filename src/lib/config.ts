export const config = {
  db: {
    url: process.env.TURSO_DATABASE_URL || "file:local.db",
    authToken: process.env.TURSO_AUTH_TOKEN || undefined,
  },
  wallet: {
    backend: (process.env.WALLET_BACKEND || "mock") as "mock" | "zallet" | "zingolib",
    network: (process.env.WALLET_NETWORK || "regtest") as "regtest" | "testnet" | "mainnet",
    zalletRpcUrl: process.env.ZALLET_RPC_URL || "http://localhost:8232",
    rpcUser: process.env.ZALLET_RPC_USER || "",
    rpcPassword: process.env.ZALLET_RPC_PASSWORD || "",
  },
  security: {
    hashSalt: process.env.HASH_SALT || "insecure-dev-salt",
    adminToken: process.env.ADMIN_TOKEN || "dev-admin-token",
    turnstileSecret: process.env.TURNSTILE_SECRET || "",
  },
  dispatch: {
    // Max outputs per transaction. Claims and payouts are sent in multi-output
    // txs up to this size (one fee, one confirmation for N recipients).
    batchMax: Math.max(1, Number(process.env.BATCH_MAX || 25)),
    // Floor per recipient (ZEC). Must exceed the ZIP-317 per-output marginal fee
    // or the note is dust. 0.00005 is a safe conservative minimum.
    minAmount: 0.00005,
    // Hard cap on recipients accepted in one payout batch (worker chunks them).
    maxPayoutRecipients: 2000,
    // Kill-switch. Set DISPATCH_ENABLED=false wherever sends must NOT run — e.g.
    // on Vercel once real-wallet dispatch moves to the worker next to the sidecar.
    enabled: process.env.DISPATCH_ENABLED !== "false",
  },
  deposits: {
    // Confirmations before an on-chain deposit is credited to a pool.
    minConfirmations: Math.max(1, Number(process.env.DEPOSIT_MIN_CONF || 6)),
    // Each scan re-reads this many blocks behind the cursor (reorg safety). Credits are idempotent.
    reorgWindow: Math.max(0, Number(process.env.DEPOSIT_REORG_WINDOW || 100)),
    // First height to scan on a brand-new database (the treasury wallet's birthday is fine).
    startHeight: Math.max(0, Number(process.env.DEPOSIT_START_HEIGHT || 0)),
  },
  zingo: {
    // The zingolib sidecar (Rust) runs on the worker host. Keep it bound to localhost/private network.
    sidecarUrl: (process.env.ZINGO_SIDECAR_URL || "http://127.0.0.1:8787").replace(/\/+$/, ""),
    token: process.env.ZINGO_SIDECAR_TOKEN || "",
    timeoutMs: Number(process.env.ZINGO_TIMEOUT_MS || 15000),
    // Sending includes proving, so it gets a much longer budget.
    sendTimeoutMs: Number(process.env.ZINGO_SEND_TIMEOUT_MS || 180000),
  },
  gen: {
    // LLM quiz generation (organizer-only). Falls back to disabled when no key.
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
    model: process.env.GEN_MODEL || "claude-haiku-4-5-20251001",
    // Cap how much pasted/extracted source text we forward (keeps cost + latency sane).
    maxSourceChars: Math.max(1000, Number(process.env.GEN_MAX_SOURCE_CHARS || 24000)),
    // Bound on questions per generation request.
    maxQuestions: 15,
  },
};
