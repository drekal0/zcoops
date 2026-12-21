-- zcoops schema (libSQL / SQLite dialect)

CREATE TABLE IF NOT EXISTS pools (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  owner             TEXT NOT NULL,              -- organizer handle/email (MVP)
  kind              TEXT NOT NULL DEFAULT 'distribution', -- distribution (claim pool) | collection (crowdfund, M4)
  network           TEXT NOT NULL,              -- regtest | testnet | mainnet
  deposit_address   TEXT,                        -- per-pool deposit UA, NULL until the worker provisions it
  wallet_ref        TEXT,                        -- opaque backend handle (Zallet account id)
  provision_error   TEXT,                        -- set if worker provisioning fails
  amount_per_claim  TEXT NOT NULL,              -- ZEC, stored as string to avoid float drift
  max_claims        INTEGER NOT NULL,
  cooldown_seconds  INTEGER NOT NULL DEFAULT 0, -- per-claimant cooldown, public mode
  claim_mode        TEXT NOT NULL DEFAULT 'public', -- public | code
  status            TEXT NOT NULL DEFAULT 'provisioning', -- provisioning | provisioning_inflight | active | paused | closed | provision_failed
  manage_key        TEXT,                        -- secret per-pool key, whoever holds it can manage this pool
  expires_at        INTEGER,                    -- unix seconds, nullable
  claim_memo        TEXT,                        -- organizer note sent with every claim payout, max 512 bytes rendered
  tag               TEXT,                        -- short public name for /c/TAG links, uppercase A-Z 0-9, unique
  pin_hash          TEXT,                        -- scrypt hash of the organizer PIN for tag + PIN admin login
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS claims (
  id            TEXT PRIMARY KEY,
  pool_id       TEXT NOT NULL REFERENCES pools(id),
  dest_hash     TEXT NOT NULL,                  -- hash(dest_address + salt), never store raw long-term
  dest_address  TEXT,                           -- kept only until sent, then nulled by worker
  ip_hash       TEXT NOT NULL,                  -- hash(ip + salt)
  amount        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued', -- queued | sent | failed
  txid          TEXT,
  error         TEXT,
  created_at    INTEGER NOT NULL,
  sent_at       INTEGER
);

CREATE TABLE IF NOT EXISTS claim_codes (
  code         TEXT PRIMARY KEY,
  pool_id      TEXT NOT NULL REFERENCES pools(id),
  redeemed_by  TEXT,                            -- claim_id that consumed it
  redeemed_at  INTEGER,
  created_at   INTEGER NOT NULL
);

-- Organizer-initiated bulk disbursements (airdrops, bounties, winner payouts).
-- A batch groups many recipients, paid by the worker in multi-output txs.
CREATE TABLE IF NOT EXISTS payout_batches (
  id            TEXT PRIMARY KEY,
  pool_id       TEXT NOT NULL REFERENCES pools(id),
  label         TEXT,                           -- organizer's name for the batch
  item_count    INTEGER NOT NULL,
  total_amount  TEXT NOT NULL,                  -- ZEC, sum of items, string to avoid float drift
  status        TEXT NOT NULL DEFAULT 'queued', -- queued | sending | sent | partial | failed
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payouts (
  id            TEXT PRIMARY KEY,
  batch_id      TEXT NOT NULL REFERENCES payout_batches(id),
  pool_id       TEXT NOT NULL REFERENCES pools(id),
  dest_address  TEXT NOT NULL,                  -- organizer ledger, kept (not nulled) so they keep the record
  amount        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued', -- queued | sending | sent | failed
  txid          TEXT,
  error         TEXT,
  created_at    INTEGER NOT NULL,
  sent_at       INTEGER
);

-- Quizzes: Zcash-ecosystem knowledge checks. A quiz can be global (pool_id NULL,
-- a library quiz anyone plays) or attached to a pool/event. A pool-attached quiz
-- with gates_claims=1 is that pool's learn-to-earn gate: passing mints a
-- single-use ticket that unlocks a claim.
CREATE TABLE IF NOT EXISTS quizzes (
  id            TEXT PRIMARY KEY,
  pool_id       TEXT,                           -- NULL = global library quiz, else belongs to that pool
  title         TEXT NOT NULL,
  description   TEXT,
  pass_pct      INTEGER NOT NULL DEFAULT 70,    -- percent correct required to pass
  gates_claims  INTEGER NOT NULL DEFAULT 0,     -- 1 = passing unlocks a claim on pool_id
  status        TEXT NOT NULL DEFAULT 'active', -- active | draft | closed
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quiz_questions (
  id            TEXT PRIMARY KEY,
  quiz_id       TEXT NOT NULL REFERENCES quizzes(id),
  position      INTEGER NOT NULL,
  prompt        TEXT NOT NULL,
  options       TEXT NOT NULL,                  -- JSON array of option strings
  correct_index INTEGER NOT NULL,
  explanation   TEXT                            -- shown after answering
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id            TEXT PRIMARY KEY,
  quiz_id       TEXT NOT NULL REFERENCES quizzes(id),
  pool_id       TEXT,                           -- denormalized when the quiz gates a pool
  token         TEXT NOT NULL,                  -- single-use pass ticket (consumed by a quiz-gated claim)
  score         INTEGER NOT NULL,
  total         INTEGER NOT NULL,
  passed        INTEGER NOT NULL,
  ip_hash       TEXT,
  redeemed_by   TEXT,                           -- claim_id that consumed this pass
  redeemed_at   INTEGER,
  created_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_claims_pool        ON claims(pool_id);
CREATE INDEX IF NOT EXISTS idx_claims_status      ON claims(status);
CREATE INDEX IF NOT EXISTS idx_claims_pool_ip     ON claims(pool_id, ip_hash);
CREATE INDEX IF NOT EXISTS idx_codes_pool         ON claim_codes(pool_id);
CREATE INDEX IF NOT EXISTS idx_payouts_status     ON payouts(status);
CREATE INDEX IF NOT EXISTS idx_payouts_batch      ON payouts(batch_id);
CREATE INDEX IF NOT EXISTS idx_payouts_pool       ON payouts(pool_id);
CREATE INDEX IF NOT EXISTS idx_payout_batches_pool ON payout_batches(pool_id);
CREATE INDEX IF NOT EXISTS idx_quiz_questions_quiz ON quiz_questions(quiz_id);
CREATE INDEX IF NOT EXISTS idx_quizzes_pool        ON quizzes(pool_id);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz  ON quiz_attempts(quiz_id);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_token ON quiz_attempts(token);

-- Global dispatch lock. Exactly one send-drain runs at a time across every
-- worker process and every serverless cron invocation. A single Zcash wallet
-- cannot send concurrently, so this lease-lock is what preserves single-flight
-- once the always-on worker is replaced by stateless cron ticks. Lease-based,
-- so a holder that crashes or times out frees the lock automatically.
CREATE TABLE IF NOT EXISTS dispatch_lock (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  locked_until  INTEGER,                         -- unix seconds, lock is free when NULL or in the past
  holder        TEXT,                            -- opaque id of the current holder, for release
  updated_at    INTEGER
);

-- On-chain deposits credited to a pool. The worker scans the wallet for notes
-- received at each pool's own diversified address and credits them here once
-- they have enough confirmations. One row per received note (txid, pool, output)
-- so a rescan can never credit the same note twice. Change and self-sends are
-- never credited, only external-scope notes.
CREATE TABLE IF NOT EXISTS pool_deposits (
  id            TEXT PRIMARY KEY,                -- txid:valuepool:output_index
  pool_id       TEXT NOT NULL REFERENCES pools(id),
  txid          TEXT NOT NULL,
  output_index  INTEGER NOT NULL,
  value_pool    TEXT NOT NULL,                   -- sapling | orchard | ironwood | transparent
  amount        TEXT NOT NULL,                   -- ZEC decimal string
  height        INTEGER NOT NULL,
  credited_at   INTEGER NOT NULL
);

-- Deposit scan cursor (single row). The next scan starts a reorg window before it.
CREATE TABLE IF NOT EXISTS deposit_scan (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  next_height   INTEGER NOT NULL,
  tip_height    INTEGER,
  updated_at    INTEGER
);

-- Network fees charged to the pool whose batch paid them. With one shared
-- treasury wallet, fees must be debited per pool or the pool budgets would add
-- up to more than the wallet actually holds.
CREATE TABLE IF NOT EXISTS pool_fee_debits (
  txid          TEXT PRIMARY KEY,
  pool_id       TEXT NOT NULL REFERENCES pools(id),
  fee_zat       INTEGER NOT NULL,
  estimated     INTEGER NOT NULL DEFAULT 0,      -- 1 when the wallet did not report the real fee
  created_at    INTEGER NOT NULL
);

-- Send journal for exactly-once payouts. A row is written BEFORE the wallet is
-- asked to send, keyed by the idempotency key the wallet also records. After a
-- crash or a timed-out send the worker asks the wallet what happened to the key
-- instead of sending again, so real funds are never paid twice.
CREATE TABLE IF NOT EXISTS send_attempts (
  key           TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,                   -- claims | payouts
  pool_id       TEXT NOT NULL REFERENCES pools(id),
  row_ids       TEXT NOT NULL,                   -- JSON array of claim or payout ids
  total_zat     INTEGER NOT NULL,
  state         TEXT NOT NULL,                   -- sending | sent | not_sent | unknown
  txid          TEXT,
  error         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pool_deposits_pool ON pool_deposits(pool_id);
CREATE INDEX IF NOT EXISTS idx_pool_fee_debits_pool ON pool_fee_debits(pool_id);
CREATE INDEX IF NOT EXISTS idx_send_attempts_state ON send_attempts(state);

-- Wrong-PIN tracking for tag + PIN admin login. Five failures in a row lock
-- PIN login for the pool, with longer locks each time (15 min doubling, max 24 h).
CREATE TABLE IF NOT EXISTS pin_attempts (
  pool_id      TEXT PRIMARY KEY REFERENCES pools(id),
  failures     INTEGER NOT NULL DEFAULT 0,
  lockouts     INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  updated_at   INTEGER NOT NULL
);
