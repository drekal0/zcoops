#!/usr/bin/env bash
# zcoops — batch payouts + batched sends + Zcash quizzes (learn-to-earn).
# Combined, full-file overwrite; safe whether or not the earlier batch-payouts script was applied.
# Run from repo root: bash apply-payouts-and-quizzes.sh
set -e; cd "$(dirname "$0")"
[ -f package.json ] || { echo "ERROR: run from the zcoops repo root"; exit 1; }
echo "Writing files..."
mkdir -p "."
cat > ".env.example" << 'ZC_cbfd64a289'
# --- Database (Turso/libSQL) ---
TURSO_DATABASE_URL=file:local.db
TURSO_AUTH_TOKEN=

# --- Wallet backend ---
# mock     -> no chain, fake txids (default; build UI/logic with zero infra)
# zallet   -> your Zebra node + Zallet over RPC (recommended real backend)
# zingolib -> lightwallet client against Zaino (alternative; see README)
WALLET_BACKEND=mock
WALLET_NETWORK=regtest

# --- Zallet RPC (only used when WALLET_BACKEND=zallet) ---
# When your node is synced, flip WALLET_BACKEND=zallet and point these at your
# wallet. Nothing else changes. See docs/wallet-z3.md.
ZALLET_RPC_URL=http://localhost:8232
ZALLET_RPC_USER=
ZALLET_RPC_PASSWORD=

# --- Security ---
HASH_SALT=change-me-to-a-long-random-string
ADMIN_TOKEN=dev-admin-token

# --- Captcha (Cloudflare Turnstile; public pools only) ---
# Leave blank in dev to disable the captcha gate. Set both to enable it.
TURNSTILE_SECRET=
NEXT_PUBLIC_TURNSTILE_SITEKEY=

# --- Dispatch / batching ---
# Max recipients per transaction (claims and payouts send in multi-output txs).
BATCH_MAX=25
ZC_cbfd64a289
echo '  wrote .env.example'
mkdir -p "."
cat > "README.md" << 'ZC_04c6e90faa'
# zcoops — Zcash community claim pools

A multi-tenant, event-oriented faucet. Communities create their own **pool** for a
workshop / booth / meetup, fund it, hand out claim codes (or open it publicly),
share a link, and watch redemptions land in real time.

This is not a clone of a single public tap. The product surface is the
**organizer's** experience: create → fund → distribute → prove it worked.

> Status: **M1 MVP**. Default wallet backend is `mock` (no chain) so you can run
> the whole thing locally in one minute. Real sends drop in behind the same
> interface via the **Z3 stack** (Zebra + Zallet) — see *Wallet backend* and *Roadmap*.

---

## Quick start

```bash
cp .env.example .env      # defaults are fine for local (mock backend)
npm install
npm run db:init           # apply schema to local.db
npm run seed              # optional: creates a demo pool + 10 codes, prints links

# two processes:
npm run dev               # web app on http://localhost:3000
npm run worker            # dispenser queue drainer (separate process, on purpose)
```

Open the admin link the seed prints, enter the `ADMIN_TOKEN` from your `.env`,
and you have a live dashboard. The claim link works with the seeded codes.

`npm run smoke` equivalent: `npx tsx src/scripts/smoke.ts` exercises the full
flow (create → code-gate → dedupe/abuse rejections → queue → send) headless.

---

## Architecture

```
Browser ─┐
         │  claim (HTTP, fast, never sends)      ┌───────────────┐
         ▼                                       │   dispenser   │  ← separate process
   Next.js app ── enqueue 'queued' claim ──▶ DB ─┤  (single-flight│    holds the wallet,
   (App Router)                                  │   queue drainer)│    isolated from web
         ▲                                       └──────┬────────┘
         │  live stats (poll)                           │ send() one at a time
         └──────────────── DB ◀─────────────────────────┘
                                                   WalletAdapter → mock | zallet | zingolib
```

Everything above the `WalletAdapter` interface is chain-agnostic and unit-testable.
Swapping testnet → mainnet or Zallet ↔ zingolib is an env change, not a rewrite.

### Pool accounting — the Zcash-native part

The hard question in a multi-pool faucet: keep each community's money separate
and provable without running a wallet per community.

The model uses **one ZIP-32 account per pool under a single wallet seed**. One
seed, custodied by the wallet — but each pool is its own account, so it has its
own deposit address, its own on-chain balance, and its own spend authority, all
recoverable from that one seed. Accounts (not diversified addresses) are what
actually keep one pool's funds from mixing with another's: diversified addresses
under an account share that account's balance, so they can't segregate money
between pools. Each pool's balance is independently verifiable on-chain; the DB
is an index over that truth, not the source of it.

The `mock` adapter models this today (fake accounts). The real backend is your
**Zebra node + Zallet** via the `zallet` adapter over JSON-RPC — zcoops stays pure
TypeScript and never holds keys; Zallet does. `zingolib` (lightwallet client
against Zaino) is the alternative. Transitioning from mock to your synced node is
**config only** — see [`docs/wallet-z3.md`](docs/wallet-z3.md). Dev loop: run the
Zcash Foundation's `ZcashFoundation/z3` (Zebra + Zallet, optional Zaino) in
regtest via Docker Compose — up in seconds, same compose runs testnet/mainnet.
This replaces the old ZecKit regtest path.

### Why the dispenser is its own process

A single Zcash wallet **cannot send concurrently** — parallel shielded sends
race on note selection and get stuck. So claims are *never* sent inside the HTTP
request. They land as `queued`; the worker drains them one at a time. Running it
as a separate process also keeps the wallet/keys out of the web tier.

The worker now drains in **batches**: it takes up to `BATCH_MAX` queued rows for
one pool and pays them in a single multi-output transaction (`wallet.sendMany`) —
one fee, one confirmation for N recipients, cheaper under ZIP-317. Still
single-flight (one batch at a time) so note selection never races.

### Batch payouts (organizer disbursement)

Beyond the code-gated claim flow, a pool manager can pay many addresses at once
(airdrops, bounties, winners) from the **Batch payouts** panel on the admin
dashboard: paste `address,amount` lines, and they queue as a payout batch that
the worker sends in the same batched path. Every recipient is validated
(network + checksum + minimum amount) before anything is written; bad rows come
back with per-line reasons and nothing is queued. Like pool creation, the web
tier never touches the wallet — the worker sends and reconciles each batch's
status (`sent` / `partial` / `failed`). API: `POST/GET /api/pools/[id]/payouts`
(manage-key gated). Recipient addresses are kept (not nulled) so the organizer
keeps a record of who they paid.

### Quizzes & learn-to-earn

zcoops has a Zcash-ecosystem quiz engine. Quizzes are either **global library**
quizzes (anyone plays at `/quizzes`, no reward) or **attached to a pool/event**,
authored by the pool manager from the admin dashboard. Grading is server-side —
correct answers never ship to the client, so the same path can drive live
multiplayer later without trusting the browser.

A pool-attached quiz can **gate claims** (`claim_mode = quiz`): passing it mints a
single-use token that unlocks a claim, reusing the exact atomic consume-and-queue
pattern claim codes use. That turns the faucet into learn-to-earn — prove you
learned something, then claim. Seed the starter Zcash quizzes with
`npm run seed:quizzes`. API: `GET /api/quizzes`, `GET /api/quizzes/[id]` (play
payload, no answers), `POST /api/quizzes/[id]/attempt` (grade), and
`POST/GET /api/pools/[id]/quizzes` (author, manage-key gated).

### Anti-abuse

- **Code mode** (recommended for events): one-time codes / QR at the booth.
  Sidesteps most sybil pressure and gives clean "187/200 redeemed" analytics.
- **Public mode**: per-IP cooldown + per-address dedupe + **Cloudflare Turnstile
  captcha** (set `TURNSTILE_SECRET` + `NEXT_PUBLIC_TURNSTILE_SITEKEY`; the gate is
  skipped when unset, so dev needs no setup).
- Every pool has a hard `max_claims` cap so a funding mistake can't drain the
  shared wallet.
- Claim addresses and IPs are **hashed before they touch the DB** (`src/lib/hash.ts`).
  Raw destination address is kept only until the tx is built, then nulled.
  Logging plaintext claim addresses against a privacy coin is a deanonymization
  vector; this avoids it.
- **Real address validation**: `src/wallet/address.ts` verifies the checksum
  (Base58Check for transparent, Bech32/Bech32m for sapling/unified) and the
  network prefix, so wrong-network or fat-fingered addresses are rejected at
  claim time, not silently at send.
- **QR redemption**: the admin dashboard renders a scannable QR per generated
  code (a prefilled claim link) with a print sheet for booths; the claim page
  reads `?code=` and fills it in.

---

## Layout

```
db/schema.sql            pools (kind: distribution|collection) · claims · claim_codes
src/lib/                 config, db client, hashing, ids, http helpers
src/wallet/              adapter interface + address validation + mock / zallet (RPC) / zingolib(stub)
src/domain/              pools · codes · claims (enqueue = all abuse gates + insert)
src/worker/dispenser.ts  single-flight queue drainer (npm run worker)
src/scripts/             db-init · seed · smoke
src/app/                 landing · /create · /pools/[id] (claim) · /pools/[id]/admin
src/app/api/             pools, pools/[id], stats, codes, claim
```

Auth in this MVP is a single shared `ADMIN_TOKEN` (Bearer). Real multi-organizer
auth is M3 — see below.

---

## Design system

Consistent with the Zcash ecosystem and ZecHub brand:

- **Type** (same as Zcash Builders): Instrument Serif (display headings +
  numerals), Inter (UI/body), JetBrains Mono (addresses, txids, codes), loaded
  via `next/font`.
- **Color**: Zcash gold `#f4b728` is the primary action/brand color; **ZecHub
  blue `#1d71b8`** (sampled from the official ZecHub logo) is the secondary
  accent — links and the claim-progress gradient (gold → blue), on the dark
  scheme. Tokens live in `src/app/globals.css` (`--gold`, `--blue`,
  `--blue-bright`).

## Roadmap (agile, each milestone independently shippable)

- **M0 — Spike ✅** Diversified-address accounting + single queued send proven
  against the mock adapter. De-risks the whole design first.
- **M1 — MVP (this repo)** Create pool → fund → generate codes → share link →
  claimants redeem → organizer sees live claimed / remaining / unique. Single
  network. Enough to run at a real workshop and anchor a forum post.
- **M2** Real sends on the **Z3 stack** (Zebra + Zallet, optional Zaino): build
  the `zallet` adapter (regtest → testnet → mainnet), per-account pool
  segregation, batched sends. Plus public mode + captcha + rate limits hardened,
  CSV export, claim timeline / redemption-rate charts.
- **M3** Multi-organizer auth, pool templates per event type, embeddable claim
  widget + QR kiosk mode for booths.
- **M4 — Collection pools (crowdfunding)** The inverse of a claim pool: money
  flows *in*, many donors → one project, toward a goal. Same object otherwise
  (deposit address, balance, ledger, public page, dashboard), so the `kind`
  column (`distribution` | `collection`) is already in the schema to host it
  without a migration.
  - **Keep-what-you-raise** (GoFundMe-style): no escrow, no refunds, no
    all-or-nothing deadline logic — the campaign keeps whatever lands. Far
    smaller trust surface and no custody-of-refunds liability.
  - **Only the received total is public**, and it's the on-chain total
    verifiable via the campaign's own account deposit address — donors can
    prove the project received their ZEC. **Donors stay shielded**; who gave is
    not exposed. (Optional: encrypted memos let a donor attach a private note.)
  - Diversified-address accounting (from M2) does the heavy lifting here — each
    campaign gets its own segregated, independently verifiable deposit UA under
    the one master key. Depends on M2, so it slots after it.

---

## Deploy

Web tier on **Vercel**, the dispenser **worker** on a persistent host
(Railway/Render/Fly), shared **Turso** DB. A push to `main` runs the CI gate
(typecheck + tests + build) and deploys. Full walkthrough — env matrix, secrets,
worker host, and the mock→zallet caveat — in [`docs/deploy.md`](docs/deploy.md).

## Configuration

| Env | Meaning |
|---|---|
| `TURSO_DATABASE_URL` | `file:local.db` for dev; a Turso URL in prod |
| `TURSO_AUTH_TOKEN` | Turso token (prod) |
| `WALLET_BACKEND` | `mock` (default) · `zallet` (Z3) · `zingolib` |
| `WALLET_NETWORK` | `regtest` · `testnet` · `mainnet` |
| `ZALLET_RPC_URL` | Zallet JSON-RPC endpoint (zallet backend) |
| `ZALLET_RPC_USER` / `ZALLET_RPC_PASSWORD` | Zallet RPC auth |
| `HASH_SALT` | salt for hashing addresses/IPs — **change this** |
| `ADMIN_TOKEN` | guards admin endpoints (MVP) — **change this** |
| `TURNSTILE_SECRET` | Cloudflare Turnstile secret (public-pool captcha; blank = off) |
| `NEXT_PUBLIC_TURNSTILE_SITEKEY` | Turnstile site key (client widget) |

## License

MIT (placeholder — set what you want before publishing).
ZC_04c6e90faa
echo '  wrote README.md'
mkdir -p "db"
cat > "db/schema.sql" << 'ZC_f66ab5a130'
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
ZC_f66ab5a130
echo '  wrote db/schema.sql'
mkdir -p "."
cat > "package.json" << 'ZC_b9cfc7f2cd'
{
  "name": "zcoops",
  "version": "0.1.0",
  "private": true,
  "description": "Community claim pools for Zcash events \u2014 a multi-tenant faucet-as-a-service.",
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "db:init": "tsx src/scripts/db-init.ts",
    "worker": "tsx src/worker/dispenser.ts",
    "seed": "tsx src/scripts/seed.ts",
    "seed:quizzes": "tsx src/scripts/seed-quizzes.ts",
    "smoke": "tsx src/scripts/smoke.ts"
  },
  "dependencies": {
    "@libsql/client": "^0.14.0",
    "nanoid": "^5.0.7",
    "next": "^14.2.35",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "qrcode.react": "^4.1.0"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "dotenv": "^16.4.5",
    "tsx": "^4.16.0",
    "typescript": "^5.5.3"
  }
}
ZC_b9cfc7f2cd
echo '  wrote package.json'
mkdir -p "src/app"
cat > "src/app/_chrome.tsx" << 'ZC_e143c8450c'
"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

// The landing ("/") is full-bleed with its own nav/footer. Every other route
// gets the app container + top bar + ecosystem footer.
export default function AppChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/") return <>{children}</>;
  return (
    <div className="container">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <Link href="/" className="brand"><span className="dot" />zcoops</Link>
        <span className="row" style={{ gap: 18 }}>
          <Link href="/quizzes" className="mono muted">quizzes</Link>
          <Link href="/create" className="mono muted">+ new pool</Link>
        </span>
      </div>
      {children}
      <footer className="eco">
        <span className="swatch g" /><span className="swatch b" />
        <span>Part of the Zcash ecosystem · aligned with ZecHub brand guidelines</span>
      </footer>
    </div>
  );
}
ZC_e143c8450c
echo '  wrote src/app/_chrome.tsx'
mkdir -p "src/app/api/pools/[id]/payouts"
cat > "src/app/api/pools/[id]/payouts/route.ts" << 'ZC_c0745cea5e'
import { NextRequest, NextResponse } from "next/server";
import { getPool, verifyManageKey } from "@/domain/pools";
import { createPayoutBatch, listPayoutBatches } from "@/domain/payouts";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

// List this pool's payout batches (manager only).
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const batches = await listPayoutBatches(pool.id, 25);
  return NextResponse.json({ batches });
}

// Create a payout batch from a list of { address, amount } recipients (manager only).
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const label = String(body.label ?? "");
  const recipients = Array.isArray(body.recipients) ? body.recipients : [];

  const result = await createPayoutBatch(pool.id, label, recipients);
  if (!result.ok) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result, { status: 202 });
}
ZC_c0745cea5e
echo '  wrote src/app/api/pools/[id]/payouts/route.ts'
mkdir -p "src/app/api/pools/[id]/quizzes"
cat > "src/app/api/pools/[id]/quizzes/route.ts" << 'ZC_85b4a76771'
import { NextRequest, NextResponse } from "next/server";
import { getPool, verifyManageKey } from "@/domain/pools";
import { createQuiz, listQuizzes } from "@/domain/quizzes";
import { isAdmin, manageKeyFromReq } from "@/lib/http";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const quizzes = await listQuizzes({ poolId: pool.id });
  return NextResponse.json({ quizzes });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (!manages) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const b = await req.json().catch(() => ({}));
  const result = await createQuiz({
    poolId: pool.id,
    title: String(b.title ?? ""),
    description: b.description ? String(b.description) : "",
    passPct: b.passPct != null ? Number(b.passPct) : 70,
    gatesClaims: !!b.gatesClaims,
    questions: Array.isArray(b.questions) ? b.questions : [],
  });
  if (!result.ok) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result, { status: 201 });
}
ZC_85b4a76771
echo '  wrote src/app/api/pools/[id]/quizzes/route.ts'
mkdir -p "src/app/api/pools/[id]/stats"
cat > "src/app/api/pools/[id]/stats/route.ts" << 'ZC_43dae460e5'
import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/domain/pools";
import { poolStats, recentClaims } from "@/domain/claims";
import { codeStats } from "@/domain/codes";
import { getGatingQuiz } from "@/domain/quizzes";
import { isAdmin, manageKeyFromReq } from "@/lib/http";
import { verifyManageKey } from "@/domain/pools";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const pool = await getPool(params.id);
  if (!pool) return NextResponse.json({ error: "Pool not found" }, { status: 404 });

  const stats = await poolStats(pool.id);
  const codes = pool.claim_mode === "code" ? await codeStats(pool.id) : null;
  const remaining = Math.max(0, pool.max_claims - stats.claimed);

  const body: any = {
    pool: {
      id: pool.id, name: pool.name, network: pool.network,
      amount_per_claim: pool.amount_per_claim, max_claims: pool.max_claims,
      claim_mode: pool.claim_mode, status: pool.status,
    },
    stats: { ...stats, remaining },
    codes,
  };

  // Quiz-gated pools: tell the claim page which quiz to send claimants through.
  if (pool.claim_mode === "quiz") {
    body.gating_quiz = await getGatingQuiz(pool.id);
  }

  // The pool's manager (holds the manage key) — or a global admin — gets the
  // recent-claims feed, deposit address, and provisioning error.
  const manages = isAdmin(req) || (await verifyManageKey(pool.id, manageKeyFromReq(req)));
  if (manages) {
    body.recent = await recentClaims(pool.id, 25);
    body.deposit_address = pool.deposit_address;
    body.provision_error = pool.provision_error;
  }
  return NextResponse.json(body);
}
ZC_43dae460e5
echo '  wrote src/app/api/pools/[id]/stats/route.ts'
mkdir -p "src/app/api/quizzes/[id]/attempt"
cat > "src/app/api/quizzes/[id]/attempt/route.ts" << 'ZC_a0f17891bd'
import { NextRequest, NextResponse } from "next/server";
import { gradeAttempt } from "@/domain/quizzes";
import { clientIp } from "@/lib/http";

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const b = await req.json().catch(() => ({}));
  const answers = (b && typeof b.answers === "object" && b.answers) || {};
  const result = await gradeAttempt(params.id, answers as Record<string, number>, clientIp(req));
  if (!result) return NextResponse.json({ error: "Quiz not found" }, { status: 404 });
  return NextResponse.json(result);
}
ZC_a0f17891bd
echo '  wrote src/app/api/quizzes/[id]/attempt/route.ts'
mkdir -p "src/app/api/quizzes/[id]"
cat > "src/app/api/quizzes/[id]/route.ts" << 'ZC_e2e688de60'
import { NextRequest, NextResponse } from "next/server";
import { getQuizForPlay } from "@/domain/quizzes";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const quiz = await getQuizForPlay(params.id);
  if (!quiz) return NextResponse.json({ error: "Quiz not found" }, { status: 404 });
  return NextResponse.json({ quiz });
}
ZC_e2e688de60
echo '  wrote src/app/api/quizzes/[id]/route.ts'
mkdir -p "src/app/api/quizzes"
cat > "src/app/api/quizzes/route.ts" << 'ZC_05bbdf8a9a'
import { NextResponse } from "next/server";
import { listQuizzes } from "@/domain/quizzes";

export async function GET() {
  const quizzes = await listQuizzes({ globalOnly: true });
  return NextResponse.json({ quizzes });
}
ZC_05bbdf8a9a
echo '  wrote src/app/api/quizzes/route.ts'
mkdir -p "src/app"
cat > "src/app/globals.css" << 'ZC_6aa1f7cb02'
:root {
  --bg: #0f1115;
  --panel: #171a21;
  --panel-2: #1e222b;
  --border: #2a2f3a;
  --text: #e7e9ee;
  --muted: #9aa3b2;
  --gold: #f4b728;      /* Zcash gold */
  --blue: #1d71b8;      /* ZecHub blue (sampled from official logo) */
  --blue-bright: #3f9ae0; /* accessible ZecHub blue for text/links on dark */
  --green: #4ec07a;
  --red: #e5675a;
  --radius: 12px;
}
* { box-sizing: border-box; }
html, body { padding: 0; margin: 0; }
body {
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans), ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  line-height: 1.55;
}
a { color: var(--blue-bright); text-decoration: none; }
a:hover { text-decoration: underline; }
.container { max-width: 880px; margin: 0 auto; padding: 40px 20px 80px; }
.brand { display:flex; align-items:center; gap:10px; font-family:var(--font-serif), Georgia, serif; font-weight:400; letter-spacing:0; font-size:26px; }
.brand .dot { width:12px; height:12px; border-radius:50%; background:var(--gold); box-shadow:0 0 0 3px rgba(29,113,184,.35), 0 0 16px var(--gold); }
.muted { color: var(--muted); }
.mono { font-family: var(--font-mono), ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
h1 { font-family:var(--font-serif), Georgia, serif; font-weight:400; font-size:46px; line-height:1.05; letter-spacing:-0.01em; margin: 26px 0 10px; }
h2 { font-family:var(--font-serif), Georgia, serif; font-weight:400; font-size:26px; letter-spacing:0; margin: 30px 0 12px; }
.panel { background: var(--panel); border:1px solid var(--border); border-radius: var(--radius); padding: 22px; }
.grid { display:grid; gap:14px; }
.stat-grid { grid-template-columns: repeat(auto-fit, minmax(140px,1fr)); }
.stat { background: var(--panel-2); border:1px solid var(--border); border-radius: var(--radius); padding:16px; }
.stat .n { font-family:var(--font-serif), Georgia, serif; font-size:38px; font-weight:400; letter-spacing:0; line-height:1; }
.stat .l { font-size: 12px; text-transform:uppercase; letter-spacing:0.08em; color:var(--muted); }
label { display:block; font-size:13px; color:var(--muted); margin: 14px 0 6px; }
input, select {
  width:100%; padding:11px 12px; background:var(--panel-2); border:1px solid var(--border);
  border-radius:9px; color:var(--text); font-size:15px; outline:none;
}
input:focus, select:focus { border-color: var(--gold); }
button {
  background: var(--gold); color:#1a1300; border:none; border-radius:9px; padding:12px 18px;
  font-weight:700; font-size:15px; cursor:pointer; transition: filter .15s;
}
button:hover { filter: brightness(1.06); }
button:disabled { opacity:.5; cursor:not-allowed; }
button.ghost { background: transparent; color: var(--text); border:1px solid var(--border); }
.row { display:flex; gap:12px; flex-wrap:wrap; align-items:center; }
.pill { font-size:12px; padding:3px 10px; border-radius:999px; border:1px solid var(--border); color:var(--muted); }
.pill.green { color:var(--green); border-color:rgba(78,192,122,.4); }
.pill.gold { color:var(--gold); border-color:rgba(244,183,40,.4); }
.pill.blue { color:var(--blue-bright); border-color:rgba(29,113,184,.5); }
.bar { height:10px; background:var(--panel-2); border-radius:999px; overflow:hidden; border:1px solid var(--border); }
.bar > i { display:block; height:100%; background:linear-gradient(90deg,var(--gold),var(--blue)); }
.notice { padding:11px 14px; border-radius:9px; font-size:14px; }
.notice.err { background:rgba(229,103,90,.12); border:1px solid rgba(229,103,90,.4); color:#f2b3ab; }
.notice.ok  { background:rgba(78,192,122,.12); border:1px solid rgba(78,192,122,.4); color:#a9e6c1; }
table { width:100%; border-collapse: collapse; font-size:13px; }
th, td { text-align:left; padding:8px 6px; border-bottom:1px solid var(--border); }
th { color:var(--muted); font-weight:600; font-size:11px; text-transform:uppercase; letter-spacing:.06em; }
.codes { display:grid; grid-template-columns: repeat(auto-fill, minmax(120px,1fr)); gap:8px; margin-top:12px; }
.code { background:var(--panel-2); border:1px dashed var(--border); border-radius:8px; padding:10px; text-align:center; font-family:var(--font-mono),ui-monospace,monospace; letter-spacing:.1em; }

/* Ecosystem footer — Zcash gold + ZecHub blue */
.eco { margin-top:56px; padding-top:18px; border-top:1px solid var(--border); display:flex; gap:10px; align-items:center; font-size:12px; color:var(--muted); }
.eco .swatch { width:10px; height:10px; border-radius:50%; display:inline-block; }
.eco .g { background:var(--gold); }
.eco .b { background:var(--blue); }

/* QR redemption sheet (booth handouts) */
.qrsheet { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px,1fr)); gap:14px; margin-top:14px; }
.qrcard { background:#fff; border:1px solid var(--border); border-radius:12px; padding:14px 10px; text-align:center; }
.qrcard .code { color:#0f1115; background:#fff; border:1px dashed #cfd4dd; }
@media print {
  body { background:#fff; }
  nav, .eco, footer, .bar, button, .notice { display:none !important; }
  .qrcard { break-inside:avoid; }
}

/* Quiz option buttons */
.opt { background:var(--panel-2); color:var(--text); border:1px solid var(--border); border-radius:9px;
       padding:11px 14px; font-size:15px; cursor:pointer; font-weight:400; transition:border-color .15s, background .15s; }
.opt:hover:not(:disabled) { border-color:var(--blue-bright); }
.opt-chosen { border-color:var(--gold); background:rgba(244,183,40,.08); }
.opt-correct { border-color:var(--green); background:rgba(78,192,122,.12); color:#cfeedd; }
.opt-wrong { border-color:var(--red); background:rgba(229,103,90,.12); color:#f2b3ab; }
.opt:disabled { cursor:default; }
ZC_6aa1f7cb02
echo '  wrote src/app/globals.css'
mkdir -p "src/app/pools/[id]/admin"
cat > "src/app/pools/[id]/admin/page.tsx" << 'ZC_85c750399b'
"use client";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

export default function AdminDashboard({ params }: { params: { id: string } }) {
  const [key, setKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [data, setData] = useState<any>(null);
  const [count, setCount] = useState("50");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Batch payouts
  const [payoutLabel, setPayoutLabel] = useState("");
  const [payoutText, setPayoutText] = useState("");
  const [payoutBatches, setPayoutBatches] = useState<any[]>([]);
  const [payoutMsg, setPayoutMsg] = useState<string | null>(null);
  const [payoutErrors, setPayoutErrors] = useState<any[] | null>(null);
  const [payoutBusy, setPayoutBusy] = useState(false);

  // Quizzes
  type QQ = { prompt: string; options: string[]; correctIndex: number; explanation: string };
  const blankQ = (): QQ => ({ prompt: "", options: ["", ""], correctIndex: 0, explanation: "" });
  const [quizTitle, setQuizTitle] = useState("");
  const [quizDesc, setQuizDesc] = useState("");
  const [quizPassPct, setQuizPassPct] = useState("70");
  const [quizGates, setQuizGates] = useState(false);
  const [quizQuestions, setQuizQuestions] = useState<QQ[]>([blankQ()]);
  const [quizList, setQuizList] = useState<any[]>([]);
  const [quizMsg, setQuizMsg] = useState<string | null>(null);
  const [quizErr, setQuizErr] = useState<string | null>(null);
  const [quizBusy, setQuizBusy] = useState(false);

  // Pick up the manage key from the URL (?key=...) — the create flow lands here
  // with it, and the manage link is what you share with co-organizers.
  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("key");
    if (k) setKey(k);
  }, []);

  async function load() {
    if (!key) return;
    const r = await fetch(`/api/pools/${params.id}/stats?key=${encodeURIComponent(key)}`);
    if (r.ok) setData(await r.json());
  }
  async function loadPayouts() {
    if (!key) return;
    const r = await fetch(`/api/pools/${params.id}/payouts?key=${encodeURIComponent(key)}`);
    if (r.ok) { const d = await r.json(); setPayoutBatches(d.batches || []); }
  }
  async function loadQuizzes() {
    if (!key) return;
    const r = await fetch(`/api/pools/${params.id}/quizzes?key=${encodeURIComponent(key)}`);
    if (r.ok) { const d = await r.json(); setQuizList(d.quizzes || []); }
  }
  useEffect(() => {
    load(); loadPayouts(); loadQuizzes();
    const t = setInterval(() => { load(); loadPayouts(); }, 4000); // live-ish dashboard
    return () => clearInterval(t);
  }, [key]);

  // Quiz builder helpers
  function updateQ(i: number, patch: Partial<QQ>) {
    setQuizQuestions((qs) => qs.map((q, idx) => (idx === i ? { ...q, ...patch } : q)));
  }
  function setOption(qi: number, oi: number, val: string) {
    setQuizQuestions((qs) => qs.map((q, idx) => idx === qi
      ? { ...q, options: q.options.map((o, j) => (j === oi ? val : o)) } : q));
  }
  function addOption(qi: number) {
    setQuizQuestions((qs) => qs.map((q, idx) => idx === qi && q.options.length < 6
      ? { ...q, options: [...q.options, ""] } : q));
  }
  function removeOption(qi: number, oi: number) {
    setQuizQuestions((qs) => qs.map((q, idx) => {
      if (idx !== qi || q.options.length <= 2) return q;
      const options = q.options.filter((_, j) => j !== oi);
      let correctIndex = q.correctIndex;
      if (oi === q.correctIndex) correctIndex = 0;
      else if (oi < q.correctIndex) correctIndex -= 1;
      return { ...q, options, correctIndex };
    }));
  }
  async function submitQuiz() {
    setQuizMsg(null); setQuizErr(null); setQuizBusy(true);
    try {
      const r = await fetch(`/api/pools/${params.id}/quizzes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-manage-key": key },
        body: JSON.stringify({
          title: quizTitle, description: quizDesc, passPct: Number(quizPassPct),
          gatesClaims: quizGates, questions: quizQuestions,
        }),
      });
      const d = await r.json();
      if (!r.ok) { setQuizErr(d.reason || d.error || "Could not create quiz."); return; }
      setQuizMsg(`Quiz created${quizGates ? " — this pool now unlocks claims by passing it." : "."}`);
      setQuizTitle(""); setQuizDesc(""); setQuizPassPct("70"); setQuizGates(false); setQuizQuestions([blankQ()]);
      loadQuizzes(); load();
    } catch (e: any) { setQuizErr(e.message); } finally { setQuizBusy(false); }
  }

  // Parse "address,amount" (comma or whitespace separated) lines into recipients.
  function parseRecipients(text: string) {
    const out: { address: string; amount: string }[] = [];
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.split(/[\s,]+/).filter(Boolean);
      out.push({ address: parts[0] ?? "", amount: parts[1] ?? "" });
    }
    return out;
  }

  async function submitPayout() {
    setPayoutMsg(null); setPayoutErrors(null); setPayoutBusy(true);
    try {
      const recipients = parseRecipients(payoutText);
      if (!recipients.length) { setPayoutMsg("Add at least one address,amount line."); return; }
      const r = await fetch(`/api/pools/${params.id}/payouts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-manage-key": key },
        body: JSON.stringify({ label: payoutLabel, recipients }),
      });
      const d = await r.json();
      if (!r.ok) {
        setPayoutMsg(d.reason || d.error || "Failed to create batch.");
        if (d.errors) setPayoutErrors(d.errors);
        return;
      }
      setPayoutMsg(`Queued ${d.itemCount} payout(s), ${d.totalAmount} ZEC total. The worker will send them shortly.`);
      setPayoutText(""); setPayoutLabel("");
      loadPayouts();
    } catch (e: any) {
      setPayoutMsg(e.message || "Failed.");
    } finally {
      setPayoutBusy(false);
    }
  }

  async function genCodes() {
    setErr(null); setCodes(null);
    const r = await fetch(`/api/pools/${params.id}/codes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-manage-key": key },
      body: JSON.stringify({ count: Number(count) }),
    });
    const d = await r.json();
    if (!r.ok) { setErr(d.error || "Failed"); return; }
    setCodes(d.codes);
  }

  // No key yet, or the key didn't unlock the manager view: ask for it.
  if (!key || (data && !data.recent && !data.deposit_address)) {
    return (
      <main>
        <h1>Manage pool</h1>
        <div className="panel">
          <label>Manage key</label>
          <input placeholder="Paste your manage key" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} />
          <p className="muted mono" style={{ marginTop: 8 }}>
            You got this when you created the pool. Or open your manage link directly.
          </p>
          <div style={{ marginTop: 12 }}>
            <button onClick={() => { setData(null); setKey(keyInput.trim()); }}>Unlock</button>
          </div>
          {key && data && !data.recent && (
            <div className="notice err" style={{ marginTop: 14 }}>That key doesn&apos;t manage this pool.</div>
          )}
        </div>
      </main>
    );
  }

  if (!data) return <main><p className="muted">Loading pool…</p></main>;

  const { pool, stats, codes: codeStats, recent } = data;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const claimUrl = `${origin}/pools/${pool.id}`;
  const manageUrl = `${origin}/pools/${pool.id}/admin?key=${encodeURIComponent(key)}`;

  return (
    <main>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ marginBottom: 0 }}>{pool.name}</h1>
        <span className={`pill ${pool.status === "active" ? "green" : ""}`}>{pool.status} · {pool.network}</span>
      </div>

      <h2>Links</h2>
      <div className="panel grid" style={{ gap: 12 }}>
        <div>
          <div className="l" style={{ fontSize: 12, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".08em" }}>Claim link — share with claimants</div>
          <a className="mono" href={`/pools/${pool.id}`} style={{ wordBreak: "break-all" }}>{claimUrl}</a>
        </div>
        <div>
          <div className="l" style={{ fontSize: 12, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".08em" }}>Manage link — keep secret; share only with co-organizers</div>
          <div className="mono" style={{ wordBreak: "break-all", color: "var(--gold)" }}>{manageUrl}</div>
        </div>
      </div>

      <div className="grid stat-grid" style={{ marginTop: 18 }}>
        <div className="stat"><div className="n">{stats.claimed}</div><div className="l">Claimed</div></div>
        <div className="stat"><div className="n">{stats.remaining}</div><div className="l">Remaining</div></div>
        <div className="stat"><div className="n">{stats.uniqueClaimers}</div><div className="l">Unique wallets</div></div>
        <div className="stat"><div className="n">{stats.pending}</div><div className="l">Pending</div></div>
        <div className="stat"><div className="n">{stats.sent}</div><div className="l">Sent</div></div>
        {stats.failed > 0 && <div className="stat"><div className="n" style={{ color: "var(--red)" }}>{stats.failed}</div><div className="l">Failed</div></div>}
      </div>

      <h2>Funding</h2>
      <div className="panel">
        {pool.status === "active" && data.deposit_address ? (
          <>
            <p className="muted mono" style={{ marginTop: 0 }}>Send ZEC to this address to fund the pool:</p>
            <div className="code" style={{ textAlign: "left", wordBreak: "break-all" }}>{data.deposit_address}</div>
          </>
        ) : pool.status === "provision_failed" ? (
          <div className="notice err" style={{ margin: 0 }}>
            Provisioning failed{data.provision_error ? `: ${data.provision_error}` : ""}. Check the worker and wallet backend.
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>Provisioning the deposit address… this updates automatically once the worker picks it up.</p>
        )}
      </div>

      <h2>Batch payouts</h2>
      <div className="panel">
        <p className="muted" style={{ marginTop: 0 }}>
          Pay many addresses at once (airdrops, bounties, winners). One line per recipient:
          <span className="mono"> address,amount</span>. Sends in batched transactions from this pool&apos;s balance.
        </p>
        {pool.status !== "active" && (
          <div className="notice err" style={{ marginBottom: 12 }}>Pool must be active (provisioned) before paying out.</div>
        )}
        <label>Batch label (optional)</label>
        <input placeholder="e.g. Hackathon winners" value={payoutLabel} onChange={(e) => setPayoutLabel(e.target.value)} />
        <label style={{ marginTop: 10 }}>Recipients</label>
        <textarea
          value={payoutText}
          onChange={(e) => setPayoutText(e.target.value)}
          placeholder={"u1address...,0.5\nt1address...,0.25"}
          rows={6}
          style={{ width: "100%", fontFamily: "var(--font-mono, monospace)", fontSize: 13, padding: 12,
                   background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 9 }}
        />
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={submitPayout} disabled={payoutBusy || pool.status !== "active"}>
            {payoutBusy ? "Queuing…" : "Queue batch payout"}
          </button>
          <span className="muted mono" style={{ fontSize: 12 }}>
            {parseRecipients(payoutText).filter((r) => r.address).length} recipient(s)
          </span>
        </div>
        {payoutMsg && <div className={`notice ${payoutErrors ? "err" : "ok"}`} style={{ marginTop: 12 }}>{payoutMsg}</div>}
        {payoutErrors && (
          <div className="panel" style={{ marginTop: 10, background: "var(--panel-2)" }}>
            <table>
              <thead><tr><th>Line</th><th>Address</th><th>Problem</th></tr></thead>
              <tbody>
                {payoutErrors.slice(0, 50).map((e: any, i: number) => (
                  <tr key={i}>
                    <td className="mono">{e.line}</td>
                    <td className="mono">{String(e.address).slice(0, 18)}{String(e.address).length > 18 ? "…" : ""}</td>
                    <td>{e.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {payoutBatches.length > 0 && (
          <>
            <h3 style={{ fontSize: 16, margin: "18px 0 8px" }}>Recent batches</h3>
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead><tr><th>Label</th><th>Recipients</th><th>Total</th><th>Status</th><th>Sent/Failed</th><th>Txid</th></tr></thead>
                <tbody>
                  {payoutBatches.map((b: any) => (
                    <tr key={b.id}>
                      <td>{b.label}</td>
                      <td className="mono">{b.item_count}</td>
                      <td className="mono">{b.total_amount}</td>
                      <td><span className={`pill ${b.status === "sent" ? "green" : b.status === "failed" ? "" : b.status === "partial" ? "gold" : "gold"}`}>{b.status}</span></td>
                      <td className="mono">{b.sent}/{b.failed}</td>
                      <td className="mono">{b.sample_txid ? String(b.sample_txid).slice(0, 14) + "…" : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <h2>Quizzes</h2>
      <div className="panel">
        <p className="muted" style={{ marginTop: 0 }}>
          Build a Zcash quiz for this event. Toggle <em>gate claims</em> to make passing it the way
          people unlock a claim (learn-to-earn). Attendees play at a shareable link.
        </p>

        {quizList.length > 0 && (
          <div style={{ overflowX: "auto", marginBottom: 16 }}>
            <table>
              <thead><tr><th>Title</th><th>Questions</th><th>Pass</th><th>Gates claims</th><th>Play</th></tr></thead>
              <tbody>
                {quizList.map((q: any) => (
                  <tr key={q.id}>
                    <td>{q.title}</td>
                    <td className="mono">{q.questions}</td>
                    <td className="mono">{q.pass_pct}%</td>
                    <td>{q.gates_claims ? <span className="pill green">yes</span> : <span className="pill">no</span>}</td>
                    <td><a className="mono" href={`/quiz/${q.id}`} target="_blank" rel="noopener">open ↗</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h3 style={{ fontSize: 16, margin: "6px 0 10px" }}>New quiz</h3>
        <label>Title</label>
        <input value={quizTitle} onChange={(e) => setQuizTitle(e.target.value)} placeholder="e.g. Zcash 101 for the workshop" />
        <label style={{ marginTop: 10 }}>Description (optional)</label>
        <input value={quizDesc} onChange={(e) => setQuizDesc(e.target.value)} placeholder="One line about the quiz" />
        <div className="row" style={{ marginTop: 10, alignItems: "center", gap: 16 }}>
          <div>
            <label style={{ marginTop: 0 }}>Pass %</label>
            <input style={{ maxWidth: 90 }} value={quizPassPct} onChange={(e) => setQuizPassPct(e.target.value)} />
          </div>
          <label className="row" style={{ gap: 8, cursor: "pointer", marginTop: 18 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={quizGates} onChange={(e) => setQuizGates(e.target.checked)} />
            <span>Gate claims — passing unlocks a claim from this pool</span>
          </label>
        </div>

        {quizQuestions.map((q, qi) => (
          <div className="panel" key={qi} style={{ background: "var(--panel-2)", marginTop: 14 }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <strong>Question {qi + 1}</strong>
              {quizQuestions.length > 1 && (
                <button className="ghost" onClick={() => setQuizQuestions((qs) => qs.filter((_, i) => i !== qi))}>Remove</button>
              )}
            </div>
            <label>Prompt</label>
            <input value={q.prompt} onChange={(e) => updateQ(qi, { prompt: e.target.value })} placeholder="What does ZIP-317 define?" />
            <label style={{ marginTop: 8 }}>Options (select the correct one)</label>
            <div className="grid" style={{ gap: 6 }}>
              {q.options.map((opt, oi) => (
                <div className="row" key={oi} style={{ gap: 8, alignItems: "center" }}>
                  <input type="radio" name={`correct-${qi}`} style={{ width: "auto" }}
                    checked={q.correctIndex === oi} onChange={() => updateQ(qi, { correctIndex: oi })} />
                  <input value={opt} onChange={(e) => setOption(qi, oi, e.target.value)}
                    placeholder={`Option ${String.fromCharCode(65 + oi)}`} />
                  {q.options.length > 2 && (
                    <button className="ghost" onClick={() => removeOption(qi, oi)} style={{ padding: "6px 10px" }}>×</button>
                  )}
                </div>
              ))}
            </div>
            {q.options.length < 6 && (
              <button className="ghost" onClick={() => addOption(qi)} style={{ marginTop: 8 }}>+ option</button>
            )}
            <label style={{ marginTop: 10 }}>Explanation (shown after answering, optional)</label>
            <input value={q.explanation} onChange={(e) => updateQ(qi, { explanation: e.target.value })} placeholder="Why that answer is right" />
          </div>
        ))}

        <div className="row" style={{ marginTop: 14 }}>
          <button className="ghost" onClick={() => setQuizQuestions((qs) => [...qs, blankQ()])}>+ question</button>
          <button onClick={submitQuiz} disabled={quizBusy}>{quizBusy ? "Creating…" : "Create quiz"}</button>
        </div>
        {quizErr && <div className="notice err" style={{ marginTop: 12 }}>{quizErr}</div>}
        {quizMsg && <div className="notice ok" style={{ marginTop: 12 }}>{quizMsg}</div>}
      </div>

      {codeStats && (
        <>
          <h2>Claim codes</h2>
          <div className="panel">
            <p className="mono">{codeStats.redeemed}/{codeStats.total} redeemed</p>
            <div className="row" style={{ marginTop: 8 }}>
              <input style={{ maxWidth: 120 }} value={count} onChange={(e) => setCount(e.target.value)} />
              <button className="ghost" onClick={genCodes}>Generate codes</button>
            </div>
            {err && <div className="notice err" style={{ marginTop: 12 }}>{err}</div>}
            {codes && (
              <>
                <div className="row" style={{ justifyContent: "space-between", marginTop: 14 }}>
                  <p className="muted mono" style={{ margin: 0 }}>Save these now — they won&apos;t be shown again. Print &amp; hand out at your booth:</p>
                  <button className="ghost" onClick={() => window.print()}>Print QR sheet</button>
                </div>
                <div className="qrsheet">
                  {codes.map((c) => (
                    <div className="qrcard" key={c}>
                      <QRCodeSVG value={`${claimUrl}?code=${c}`} size={116} bgColor="#ffffff" fgColor="#0f1115" level="M" includeMargin />
                      <div className="code" style={{ marginTop: 8 }}>{c}</div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}

      {recent && (
        <>
          <h2>Recent claims</h2>
          <div className="panel" style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>Claim</th><th>Status</th><th>Txid</th><th>When</th></tr></thead>
              <tbody>
                {recent.map((c: any) => (
                  <tr key={c.id}>
                    <td className="mono">{c.id.slice(0, 12)}…</td>
                    <td><span className={`pill ${c.status === "sent" ? "green" : c.status === "failed" ? "" : "gold"}`}>{c.status}</span></td>
                    <td className="mono">{c.txid ? c.txid.slice(0, 16) + "…" : "—"}</td>
                    <td className="muted">{new Date(c.created_at * 1000).toLocaleTimeString()}</td>
                  </tr>
                ))}
                {recent.length === 0 && <tr><td colSpan={4} className="muted">No claims yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
}
ZC_85c750399b
echo '  wrote src/app/pools/[id]/admin/page.tsx'
mkdir -p "src/app/pools/[id]"
cat > "src/app/pools/[id]/page.tsx" << 'ZC_d87e7dd402'
"use client";
import { useEffect, useRef, useState } from "react";

const TURNSTILE_SITEKEY = process.env.NEXT_PUBLIC_TURNSTILE_SITEKEY || "";

declare global {
  interface Window { turnstile?: any }
}

export default function ClaimPage({ params }: { params: { id: string } }) {
  const [pool, setPool] = useState<any>(null);
  const [stats, setStats] = useState<any>(null);
  const [addr, setAddr] = useState("");
  const [code, setCode] = useState("");
  const [attemptToken, setAttemptToken] = useState("");
  const [captcha, setCaptcha] = useState("");
  const [state, setState] = useState<"idle" | "pending" | "sent" | "error">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  const [txid, setTxid] = useState<string | null>(null);
  const tsRef = useRef<HTMLDivElement>(null);
  const tsRendered = useRef(false);

  async function refresh() {
    const r = await fetch(`/api/pools/${params.id}/stats`);
    if (r.ok) { const d = await r.json(); setPool({ ...d.pool, gating_quiz: d.gating_quiz ?? null }); setStats(d.stats); }
  }
  useEffect(() => {
    refresh();
    // Prefill claim code from a QR / shared link (?code=ABCD2345)
    const sp = new URLSearchParams(window.location.search);
    const c = sp.get("code");
    if (c) setCode(c.toUpperCase());
    // Quiz-gated pools land back here with ?token=... after passing the quiz.
    const tok = sp.get("token");
    if (tok) setAttemptToken(tok);
  }, []);

  // Mount Cloudflare Turnstile for public pools when a sitekey is configured.
  useEffect(() => {
    if (!pool || pool.claim_mode !== "public" || !TURNSTILE_SITEKEY) return;
    const render = () => {
      if (window.turnstile && tsRef.current && !tsRendered.current) {
        tsRendered.current = true;
        window.turnstile.render(tsRef.current, {
          sitekey: TURNSTILE_SITEKEY,
          callback: (t: string) => setCaptcha(t),
          "expired-callback": () => setCaptcha(""),
          "error-callback": () => setCaptcha(""),
        });
      }
    };
    const id = "cf-turnstile";
    if (!document.getElementById(id)) {
      const s = document.createElement("script");
      s.id = id;
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true; s.defer = true; s.onload = render;
      document.head.appendChild(s);
    } else render();
  }, [pool]);

  async function claim() {
    setMsg(null); setState("pending");
    try {
      const res = await fetch("/api/claim", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poolId: params.id, destAddress: addr, code: code || undefined, captchaToken: captcha || undefined, attemptToken: attemptToken || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Claim failed");
      const id = data.claimId;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const s = await (await fetch(`/api/claim?id=${id}`)).json();
        if (s.status === "sent") { setTxid(s.txid); setState("sent"); refresh(); return; }
        if (s.status === "failed") throw new Error(s.error || "Send failed");
      }
      setState("pending"); setMsg("Still processing — your claim is queued.");
    } catch (e: any) { setState("error"); setMsg(e.message); }
  }

  if (!pool) return <main><p className="muted">Loading pool…</p></main>;

  const needsCaptcha = pool.claim_mode === "public" && !!TURNSTILE_SITEKEY;

  return (
    <main>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ marginBottom: 0 }}>{pool.name}</h1>
        <span className={`pill ${pool.status === "active" ? "green" : ""}`}>{pool.network}</span>
      </div>
      <p className="muted">Claim {pool.amount_per_claim} ZEC {pool.claim_mode === "code" ? "with your event code" : pool.claim_mode === "quiz" ? "by passing the quiz" : "to your address"}.</p>

      {stats && (
        <div className="bar" style={{ margin: "10px 0 4px" }}>
          <i style={{ width: `${Math.min(100, (stats.claimed / pool.max_claims) * 100)}%` }} />
        </div>
      )}
      {stats && <p className="mono muted">{stats.claimed}/{pool.max_claims} claimed · {stats.remaining} left</p>}

      {state === "sent" ? (
        <div className="notice ok" style={{ marginTop: 18 }}>
          Sent! txid: <span className="mono">{txid}</span>
        </div>
      ) : pool.status !== "active" ? (
        <div className="notice" style={{ marginTop: 18 }}>
          {pool.status === "provision_failed"
            ? "This pool failed to set up. Please contact the organizer."
            : String(pool.status).startsWith("provision")
            ? "This pool is being set up — check back in a moment."
            : "This pool isn't active right now."}
        </div>
      ) : stats?.remaining === 0 ? (
        <div className="notice err" style={{ marginTop: 18 }}>This pool is fully claimed.</div>
      ) : pool.claim_mode === "quiz" && !attemptToken ? (
        <div className="panel" style={{ marginTop: 18 }}>
          <h2 style={{ marginTop: 0 }}>Learn to earn</h2>
          <p className="muted">Pass this event&apos;s Zcash quiz to unlock your claim.</p>
          {pool.gating_quiz ? (
            <a href={`/quiz/${pool.gating_quiz.id}?claimPool=${pool.id}`}>
              <button>Take the quiz ({pool.gating_quiz.pass_pct}% to pass)</button>
            </a>
          ) : (
            <div className="notice err" style={{ marginTop: 10 }}>No quiz is set up for this pool yet.</div>
          )}
        </div>
      ) : (
        <div className="panel" style={{ marginTop: 18 }}>
          {pool.claim_mode === "quiz" && (
            <div className="notice ok" style={{ marginBottom: 14 }}>Quiz passed — claim your reward below.</div>
          )}
          <label>Your Zcash address</label>
          <input placeholder="u1… / zs… / t1…" value={addr} onChange={(e) => setAddr(e.target.value)} />
          {pool.claim_mode === "code" && (
            <>
              <label>Claim code</label>
              <input placeholder="ABCD2345" value={code} onChange={(e) => setCode(e.target.value)} />
            </>
          )}
          {needsCaptcha && <div ref={tsRef} style={{ marginTop: 16 }} />}
          {msg && <div className="notice err" style={{ marginTop: 14 }}>{msg}</div>}
          <div style={{ marginTop: 16 }}>
            <button onClick={claim} disabled={state === "pending" || !addr || (needsCaptcha && !captcha)}>
              {state === "pending" ? "Sending…" : `Claim ${pool.amount_per_claim} ZEC`}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
ZC_d87e7dd402
echo '  wrote src/app/pools/[id]/page.tsx'
mkdir -p "src/app/quiz/[id]"
cat > "src/app/quiz/[id]/page.tsx" << 'ZC_3477a0c23d'
"use client";
import { useEffect, useState } from "react";

export default function QuizPage({ params }: { params: { id: string } }) {
  const [quiz, setQuiz] = useState<any>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [claimPool, setClaimPool] = useState<string | null>(null);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    setClaimPool(sp.get("claimPool"));
    (async () => {
      const r = await fetch(`/api/quizzes/${params.id}`);
      if (r.ok) setQuiz((await r.json()).quiz);
      else setErr("Quiz not found.");
    })();
  }, []);

  function pick(qid: string, idx: number) {
    if (result) return; // locked after grading
    setAnswers((a) => ({ ...a, [qid]: idx }));
  }

  async function submit() {
    setErr(null); setBusy(true);
    try {
      const r = await fetch(`/api/quizzes/${params.id}/attempt`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not grade.");
      setResult(d);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  if (err && !quiz) return <main><p className="notice err">{err}</p></main>;
  if (!quiz) return <main><p className="muted">Loading quiz…</p></main>;

  const answered = Object.keys(answers).length;
  const resultById: Record<string, any> = {};
  if (result) for (const r of result.results) resultById[r.questionId] = r;

  return (
    <main>
      <h1 style={{ marginBottom: 4 }}>{quiz.title}</h1>
      {quiz.description && <p className="muted" style={{ marginTop: 0 }}>{quiz.description}</p>}
      <p className="mono muted">{quiz.questions.length} questions · {quiz.pass_pct}% to pass</p>

      {result && (
        <div className={`notice ${result.passed ? "ok" : "err"}`} style={{ marginTop: 10 }}>
          <strong>{result.passed ? "Passed!" : "Not quite."}</strong> You scored {result.score}/{result.total}
          {" "}({Math.round((result.score / result.total) * 100)}%). Needed {result.pass_pct}%.
          {result.passed && result.token && claimPool && (
            <div style={{ marginTop: 12 }}>
              <a href={`/pools/${claimPool}?token=${encodeURIComponent(result.token)}`}>
                <button>Claim your reward →</button>
              </a>
            </div>
          )}
          {!result.passed && (
            <div style={{ marginTop: 12 }}>
              <button className="ghost" onClick={() => { setResult(null); setAnswers({}); }}>Try again</button>
            </div>
          )}
        </div>
      )}

      <div className="grid" style={{ gap: 16, marginTop: 18 }}>
        {quiz.questions.map((q: any, qi: number) => {
          const res = resultById[q.id];
          return (
            <div className="panel" key={q.id}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>{qi + 1}. {q.prompt}</div>
              <div className="grid" style={{ gap: 8 }}>
                {q.options.map((opt: string, oi: number) => {
                  const chosen = answers[q.id] === oi;
                  let cls = "opt";
                  if (res) {
                    if (oi === res.correctIndex) cls += " opt-correct";
                    else if (chosen && !res.correct) cls += " opt-wrong";
                  } else if (chosen) cls += " opt-chosen";
                  return (
                    <button key={oi} className={cls} onClick={() => pick(q.id, oi)} disabled={!!result}
                      style={{ textAlign: "left", width: "100%" }}>
                      {String.fromCharCode(65 + oi)}. {opt}
                    </button>
                  );
                })}
              </div>
              {res && res.explanation && (
                <p className="muted" style={{ marginTop: 10, fontSize: 14 }}>{res.explanation}</p>
              )}
            </div>
          );
        })}
      </div>

      {err && <div className="notice err" style={{ marginTop: 14 }}>{err}</div>}

      {!result && (
        <div className="row" style={{ marginTop: 18, alignItems: "center", gap: 12 }}>
          <button onClick={submit} disabled={busy || answered < quiz.questions.length}>
            {busy ? "Grading…" : "Submit answers"}
          </button>
          <span className="muted mono" style={{ fontSize: 12 }}>{answered}/{quiz.questions.length} answered</span>
        </div>
      )}
    </main>
  );
}
ZC_3477a0c23d
echo '  wrote src/app/quiz/[id]/page.tsx'
mkdir -p "src/app/quizzes"
cat > "src/app/quizzes/page.tsx" << 'ZC_5fcbf416b3'
"use client";
import { useEffect, useState } from "react";

export default function QuizLibrary() {
  const [quizzes, setQuizzes] = useState<any[] | null>(null);

  useEffect(() => {
    (async () => {
      const r = await fetch("/api/quizzes");
      if (r.ok) setQuizzes((await r.json()).quizzes || []);
      else setQuizzes([]);
    })();
  }, []);

  return (
    <main>
      <h1>Zcash quiz library</h1>
      <p className="muted">Test your knowledge of the Zcash ecosystem. Free to play, no wallet needed.</p>

      {!quizzes ? (
        <p className="muted">Loading…</p>
      ) : quizzes.length === 0 ? (
        <div className="notice" style={{ marginTop: 16 }}>No library quizzes yet. Check back soon.</div>
      ) : (
        <div className="grid" style={{ gap: 14, marginTop: 18 }}>
          {quizzes.map((q) => (
            <a key={q.id} href={`/quiz/${q.id}`} className="panel" style={{ display: "block", textDecoration: "none" }}>
              <div style={{ fontFamily: "var(--font-serif, Georgia), serif", fontSize: 22 }}>{q.title}</div>
              {q.description && <p className="muted" style={{ margin: "6px 0 0" }}>{q.description}</p>}
              <p className="mono muted" style={{ marginTop: 8, fontSize: 12 }}>{q.questions} questions · {q.pass_pct}% to pass</p>
            </a>
          ))}
        </div>
      )}
    </main>
  );
}
ZC_5fcbf416b3
echo '  wrote src/app/quizzes/page.tsx'
mkdir -p "src/domain"
cat > "src/domain/claims.ts" << 'ZC_504275dec0'
import { db, now } from "@/lib/db";
import { newId } from "@/lib/ids";
import { pseudonymize } from "@/lib/hash";
import { getPool } from "./pools";
import { consumeAttemptToken } from "./quizzes";
import { validateZcashAddress } from "@/wallet/address";
import { verifyCaptcha } from "@/lib/captcha";
import type { Network } from "@/wallet/adapter";

export interface ClaimInput {
  poolId: string;
  destAddress: string;
  ip: string;
  code?: string;
  captchaToken?: string;
  attemptToken?: string; // quiz-gated pools: the single-use pass from a passing attempt
}

export type ClaimOk = { ok: true; claimId: string };
export type ClaimErr = { ok: false; reason: string };

/**
 * enqueueClaim — validates against every abuse gate, then inserts a QUEUED claim
 * (optionally consuming a code atomically). It does NOT send; the dispenser
 * worker drains the queue single-flight. Keeping validation + insert in one
 * write transaction is what prevents oversubscribing a pool under load.
 */
export async function enqueueClaim(input: ClaimInput): Promise<ClaimOk | ClaimErr> {
  const pool = await getPool(input.poolId);
  if (!pool) return { ok: false, reason: "Pool not found." };
  if (pool.status !== "active") {
    const reason =
      pool.status === "provisioning" || pool.status === "provisioning_inflight"
        ? "This pool is still being set up — check back in a moment."
        : pool.status === "provision_failed"
        ? "This pool failed to set up."
        : "This pool is not active.";
    return { ok: false, reason };
  }
  if (pool.expires_at && now() > pool.expires_at)
    return { ok: false, reason: "This pool has expired." };

  const destAddress = input.destAddress.trim();
  const addrCheck = validateZcashAddress(destAddress, pool.network as Network);
  if (!addrCheck.ok) return { ok: false, reason: addrCheck.reason };

  // Public pools: require a passing captcha (skipped if Turnstile isn't configured).
  if (pool.claim_mode === "public") {
    const human = await verifyCaptcha(input.captchaToken, input.ip);
    if (!human) return { ok: false, reason: "Captcha check failed — please try again." };
  }

  const destHash = pseudonymize(destAddress);
  const ipHash = pseudonymize(input.ip);
  const client = db();

  // Capacity: claimed (queued + sent) must stay under max_claims.
  const usedR = await client.execute({
    sql: `SELECT COUNT(*) AS n FROM claims WHERE pool_id = ? AND status IN ('queued','sent')`,
    args: [pool.id],
  });
  if (Number((usedR.rows[0] as any).n) >= pool.max_claims)
    return { ok: false, reason: "This pool is fully claimed." };

  // One claim per destination address per pool.
  const dupR = await client.execute({
    sql: `SELECT 1 FROM claims WHERE pool_id = ? AND dest_hash = ? AND status IN ('queued','sent') LIMIT 1`,
    args: [pool.id, destHash],
  });
  if (dupR.rows.length) return { ok: false, reason: "This address already claimed from this pool." };

  // Public mode: per-IP cooldown. (Code mode leans on the code instead.)
  if (pool.claim_mode === "public" && pool.cooldown_seconds > 0) {
    const cutoff = now() - pool.cooldown_seconds;
    const cdR = await client.execute({
      sql: `SELECT MAX(created_at) AS last FROM claims WHERE pool_id = ? AND ip_hash = ?`,
      args: [pool.id, ipHash],
    });
    const last = Number((cdR.rows[0] as any).last ?? 0);
    if (last > cutoff)
      return { ok: false, reason: `Please wait before claiming again from this network.` };
  }

  const claimId = newId("clm");
  const ts = now();

  // Atomic: (optionally) consume a code + insert the claim together.
  const tx = await client.transaction("write");
  try {
    if (pool.claim_mode === "code") {
      if (!input.code) { await tx.rollback(); return { ok: false, reason: "A claim code is required." }; }
      const codeR = await tx.execute({
        sql: `SELECT code, redeemed_at FROM claim_codes WHERE pool_id = ? AND code = ?`,
        args: [pool.id, input.code.trim().toUpperCase()],
      });
      const codeRow = codeR.rows[0] as any;
      if (!codeRow) { await tx.rollback(); return { ok: false, reason: "Invalid claim code." }; }
      if (codeRow.redeemed_at) { await tx.rollback(); return { ok: false, reason: "This code was already used." }; }
      await tx.execute({
        sql: `UPDATE claim_codes SET redeemed_by = ?, redeemed_at = ? WHERE code = ? AND redeemed_at IS NULL`,
        args: [claimId, ts, codeRow.code],
      });
    } else if (pool.claim_mode === "quiz") {
      // Learn-to-earn: consume the single-use pass minted by a passing attempt.
      const consumed = await consumeAttemptToken(tx, pool.id, input.attemptToken || "", claimId);
      if (!consumed.ok) { await tx.rollback(); return { ok: false, reason: consumed.reason || "Pass the quiz to claim." }; }
    }

    await tx.execute({
      sql: `INSERT INTO claims
        (id, pool_id, dest_hash, dest_address, ip_hash, amount, status, created_at)
        VALUES (?,?,?,?,?,?, 'queued', ?)`,
      args: [claimId, pool.id, destHash, destAddress, ipHash, pool.amount_per_claim, ts],
    });
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }

  return { ok: true, claimId };
}

export async function getClaim(id: string) {
  const r = await db().execute({ sql: `SELECT * FROM claims WHERE id = ?`, args: [id] });
  return r.rows[0] ?? null;
}

export async function poolStats(poolId: string) {
  const r = await db().execute({
    sql: `SELECT
            SUM(CASE WHEN status IN ('queued','sent') THEN 1 ELSE 0 END) AS claimed,
            SUM(CASE WHEN status = 'sent'  THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            COUNT(DISTINCT dest_hash) AS unique_claimers
          FROM claims WHERE pool_id = ?`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  return {
    claimed: Number(row?.claimed ?? 0),
    sent: Number(row?.sent ?? 0),
    pending: Number(row?.pending ?? 0),
    failed: Number(row?.failed ?? 0),
    uniqueClaimers: Number(row?.unique_claimers ?? 0),
  };
}

export async function recentClaims(poolId: string, limit = 20) {
  const r = await db().execute({
    sql: `SELECT id, status, txid, amount, created_at, sent_at
          FROM claims WHERE pool_id = ? ORDER BY created_at DESC LIMIT ?`,
    args: [poolId, limit],
  });
  return r.rows;
}

ZC_504275dec0
echo '  wrote src/domain/claims.ts'
mkdir -p "src/domain"
cat > "src/domain/dispatch.ts" << 'ZC_0221629577'
import { db, now } from "@/lib/db";
import { wallet } from "@/wallet";
import { config } from "@/lib/config";
import type { BatchRecipient } from "@/wallet/adapter";

/**
 * Batch dispatch — the worker's send path for both claims and payouts.
 *
 * A single Zcash wallet can't send concurrently, so this stays single-flight:
 * one batch at a time. But each batch pays MANY recipients in ONE transaction
 * (wallet.sendMany), which is the ZIP-317-efficient path — one fee, one change
 * note, one confirmation for up to `batchMax` recipients.
 *
 * Both claims and payouts spend from a single pool's account, so a batch is
 * always scoped to one pool: we take the oldest queued row, then up to
 * `batchMax` more rows from that same pool.
 */

type DrainResult = { poolId: string; count: number; txid: string } | null;

/** Oldest pool that has queued rows of this kind, or null. */
async function nextPoolWithQueued(table: "claims" | "payouts"): Promise<string | null> {
  const r = await db().execute(
    `SELECT pool_id FROM ${table} WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`
  );
  return (r.rows[0] as any)?.pool_id ?? null;
}

/**
 * Lock up to `batchMax` queued rows for one pool to 'sending' and return them.
 * Locking before sending stops a second worker from double-paying the same rows.
 */
async function lockBatch(table: "claims" | "payouts", poolId: string, limit: number) {
  const client = db();
  const sel = await client.execute({
    sql: `SELECT id, dest_address, amount FROM ${table}
          WHERE pool_id = ? AND status = 'queued'
          ORDER BY created_at ASC LIMIT ?`,
    args: [poolId, limit],
  });
  const rows = sel.rows as any[];
  const locked: { id: string; dest_address: string; amount: string }[] = [];
  for (const row of rows) {
    const lock = await client.execute({
      sql: `UPDATE ${table} SET status = 'sending' WHERE id = ? AND status = 'queued'`,
      args: [row.id],
    });
    if (lock.rowsAffected > 0) {
      locked.push({ id: String(row.id), dest_address: String(row.dest_address), amount: String(row.amount) });
    }
  }
  return locked;
}

async function poolAccount(poolId: string): Promise<{ fromAddress: string; fromRef: string } | null> {
  const r = await db().execute({
    sql: `SELECT deposit_address, wallet_ref FROM pools WHERE id = ?`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  if (!row?.deposit_address) return null;
  return { fromAddress: String(row.deposit_address), fromRef: String(row.wallet_ref ?? "") };
}

/**
 * Drain one batch of queued CLAIMS for a single pool.
 * On success: rows -> 'sent' with the shared txid, dest_address nulled (claimant
 * privacy — we kept it only long enough to build the tx).
 */
export async function drainClaimBatch(limit = config.dispatch.batchMax): Promise<DrainResult> {
  const poolId = await nextPoolWithQueued("claims");
  if (!poolId) return null;

  const acct = await poolAccount(poolId);
  const locked = await lockBatch("claims", poolId, limit);
  if (!locked.length) return { poolId, count: 0, txid: "" };

  const client = db();
  if (!acct) {
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE claims SET status='failed', error='pool not provisioned' WHERE id=?`,
        args: [row.id],
      });
    }
    return { poolId, count: 0, txid: "" };
  }

  const recipients: BatchRecipient[] = locked.map((r) => ({ toAddress: r.dest_address, amount: r.amount }));
  try {
    const { txid } = await wallet().sendMany({
      poolId, fromRef: acct.fromRef, fromAddress: acct.fromAddress, recipients,
    });
    const ts = now();
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE claims SET status='sent', txid=?, sent_at=?, dest_address=NULL WHERE id=?`,
        args: [txid, ts, row.id],
      });
    }
    return { poolId, count: locked.length, txid };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 500);
    for (const row of locked) {
      await client.execute({ sql: `UPDATE claims SET status='failed', error=? WHERE id=?`, args: [msg, row.id] });
    }
    throw e;
  }
}

/**
 * Drain one batch of queued PAYOUTS for a single pool.
 * On success: rows -> 'sent' with the shared txid; dest_address is KEPT (it's the
 * organizer's record of who they paid). Batch status is reconciled after.
 */
export async function drainPayoutBatch(limit = config.dispatch.batchMax): Promise<DrainResult> {
  const poolId = await nextPoolWithQueued("payouts");
  if (!poolId) return null;

  const acct = await poolAccount(poolId);
  const locked = await lockBatch("payouts", poolId, limit);
  if (!locked.length) return { poolId, count: 0, txid: "" };

  const client = db();
  if (!acct) {
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE payouts SET status='failed', error='pool not provisioned' WHERE id=?`,
        args: [row.id],
      });
    }
    await reconcileBatches(locked.map((r) => r.id));
    return { poolId, count: 0, txid: "" };
  }

  const recipients: BatchRecipient[] = locked.map((r) => ({ toAddress: r.dest_address, amount: r.amount }));
  try {
    const { txid } = await wallet().sendMany({
      poolId, fromRef: acct.fromRef, fromAddress: acct.fromAddress, recipients,
    });
    const ts = now();
    for (const row of locked) {
      await client.execute({
        sql: `UPDATE payouts SET status='sent', txid=?, sent_at=? WHERE id=?`,
        args: [txid, ts, row.id],
      });
    }
    await reconcileBatches(locked.map((r) => r.id));
    return { poolId, count: locked.length, txid };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 500);
    for (const row of locked) {
      await client.execute({ sql: `UPDATE payouts SET status='failed', error=? WHERE id=?`, args: [msg, row.id] });
    }
    await reconcileBatches(locked.map((r) => r.id));
    throw e;
  }
}

/** Recompute each affected batch's status from its items. */
async function reconcileBatches(payoutIds: string[]) {
  if (!payoutIds.length) return;
  const client = db();
  const ph = payoutIds.map(() => "?").join(",");
  const bidsR = await client.execute({
    sql: `SELECT DISTINCT batch_id FROM payouts WHERE id IN (${ph})`,
    args: payoutIds,
  });
  for (const row of bidsR.rows as any[]) {
    const batchId = String(row.batch_id);
    const c = await client.execute({
      sql: `SELECT
              SUM(CASE WHEN status='sent'   THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN status IN ('queued','sending') THEN 1 ELSE 0 END) AS pending
            FROM payouts WHERE batch_id = ?`,
      args: [batchId],
    });
    const s = c.rows[0] as any;
    const sent = Number(s.sent ?? 0), failed = Number(s.failed ?? 0), pending = Number(s.pending ?? 0);
    let status = "sending";
    if (pending === 0) {
      if (failed === 0) status = "sent";
      else if (sent === 0) status = "failed";
      else status = "partial";
    }
    await client.execute({ sql: `UPDATE payout_batches SET status=? WHERE id=?`, args: [status, batchId] });
  }
}

/** Startup recovery: return any 'sending' rows (orphaned by a crash) to 'queued'. */
export async function recoverInflight() {
  await db().execute(`UPDATE claims  SET status='queued' WHERE status='sending'`);
  await db().execute(`UPDATE payouts SET status='queued' WHERE status='sending'`);
}
ZC_0221629577
echo '  wrote src/domain/dispatch.ts'
mkdir -p "src/domain"
cat > "src/domain/payouts.ts" << 'ZC_e9f3e96432'
import { db, now } from "@/lib/db";
import { newId } from "@/lib/ids";
import { getPool } from "./pools";
import { validateZcashAddress } from "@/wallet/address";
import { config } from "@/lib/config";
import type { Network } from "@/wallet/adapter";

/**
 * Payouts — organizer-initiated bulk disbursement (airdrops, bounties, winner
 * payouts), distinct from the code-gated claim flow. An organizer submits a list
 * of (address, amount) recipients; they land as a batch of `queued` payout rows
 * and the dispenser worker pays them in multi-output transactions.
 *
 * Like createPool, this NEVER touches the wallet — the web tier stays node-free.
 * Balance sufficiency is enforced by the worker at send time, not here (the web
 * tier can't see on-chain balance). Recipients are the organizer's own ledger,
 * so unlike claims we keep the address (it's their record of who they paid).
 */

export interface PayoutRecipientInput {
  address: string;
  amount: string | number;
}

export interface CreateBatchOk {
  ok: true;
  batchId: string;
  itemCount: number;
  totalAmount: string;
}
export interface CreateBatchErr {
  ok: false;
  reason: string;
  // Per-line problems, so the UI can point at the exact bad rows.
  errors?: { line: number; address: string; reason: string }[];
}

function parseAmount(a: string | number): number | null {
  const n = typeof a === "number" ? a : Number(String(a).trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * Validate every recipient, then insert the batch + queued payout rows in one
 * transaction. All-or-nothing: if any row is invalid, nothing is written and the
 * per-line errors come back so the organizer can fix them.
 */
export async function createPayoutBatch(
  poolId: string,
  label: string,
  recipients: PayoutRecipientInput[]
): Promise<CreateBatchOk | CreateBatchErr> {
  const pool = await getPool(poolId);
  if (!pool) return { ok: false, reason: "Pool not found." };
  if (pool.status !== "active")
    return { ok: false, reason: "Pool must be active (provisioned) before paying out." };

  if (!Array.isArray(recipients) || recipients.length === 0)
    return { ok: false, reason: "No recipients provided." };
  if (recipients.length > config.dispatch.maxPayoutRecipients)
    return { ok: false, reason: `Too many recipients (max ${config.dispatch.maxPayoutRecipients} per batch).` };

  const errors: { line: number; address: string; reason: string }[] = [];
  const clean: { address: string; amount: string }[] = [];
  let total = 0;

  recipients.forEach((r, i) => {
    const line = i + 1;
    const address = String(r.address ?? "").trim();
    if (!address) { errors.push({ line, address, reason: "Missing address." }); return; }

    const addrCheck = validateZcashAddress(address, pool.network as Network);
    if (!addrCheck.ok) { errors.push({ line, address, reason: addrCheck.reason }); return; }

    const amt = parseAmount(r.amount);
    if (amt === null) { errors.push({ line, address, reason: "Invalid amount." }); return; }
    if (amt < config.dispatch.minAmount) {
      errors.push({ line, address, reason: `Below minimum (${config.dispatch.minAmount} ZEC).` });
      return;
    }
    clean.push({ address, amount: String(r.amount).trim() });
    total += amt;
  });

  if (errors.length) return { ok: false, reason: `${errors.length} recipient(s) invalid.`, errors };

  const batchId = newId("pb");
  const ts = now();
  const totalStr = total.toFixed(8);

  const tx = await db().transaction("write");
  try {
    await tx.execute({
      sql: `INSERT INTO payout_batches (id, pool_id, label, item_count, total_amount, status, created_at)
            VALUES (?,?,?,?,?, 'queued', ?)`,
      args: [batchId, pool.id, label.trim() || "Untitled batch", clean.length, totalStr, ts],
    });
    for (const rec of clean) {
      await tx.execute({
        sql: `INSERT INTO payouts (id, batch_id, pool_id, dest_address, amount, status, created_at)
              VALUES (?,?,?,?,?, 'queued', ?)`,
        args: [newId("po"), batchId, pool.id, rec.address, rec.amount, ts],
      });
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }

  return { ok: true, batchId, itemCount: clean.length, totalAmount: totalStr };
}

/** Batches for a pool, newest first, with live sent/failed/pending counts. */
export async function listPayoutBatches(poolId: string, limit = 20) {
  const r = await db().execute({
    sql: `SELECT b.id, b.label, b.item_count, b.total_amount, b.status, b.created_at,
                 SUM(CASE WHEN p.status='sent'   THEN 1 ELSE 0 END) AS sent,
                 SUM(CASE WHEN p.status='failed' THEN 1 ELSE 0 END) AS failed,
                 SUM(CASE WHEN p.status IN ('queued','sending') THEN 1 ELSE 0 END) AS pending,
                 MAX(p.txid) AS a_txid
          FROM payout_batches b LEFT JOIN payouts p ON p.batch_id = b.id
          WHERE b.pool_id = ?
          GROUP BY b.id
          ORDER BY b.created_at DESC
          LIMIT ?`,
    args: [poolId, limit],
  });
  return r.rows.map((row: any) => ({
    id: row.id,
    label: row.label,
    item_count: Number(row.item_count),
    total_amount: row.total_amount,
    status: row.status,
    created_at: Number(row.created_at),
    sent: Number(row.sent ?? 0),
    failed: Number(row.failed ?? 0),
    pending: Number(row.pending ?? 0),
    sample_txid: row.a_txid ?? null,
  }));
}

/** Aggregate payout stats for a pool (for the dashboard). */
export async function payoutStats(poolId: string) {
  const r = await db().execute({
    sql: `SELECT
            COUNT(*) AS items,
            SUM(CASE WHEN status='sent'   THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN status IN ('queued','sending') THEN 1 ELSE 0 END) AS pending
          FROM payouts WHERE pool_id = ?`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  return {
    items: Number(row?.items ?? 0),
    sent: Number(row?.sent ?? 0),
    failed: Number(row?.failed ?? 0),
    pending: Number(row?.pending ?? 0),
  };
}
ZC_e9f3e96432
echo '  wrote src/domain/payouts.ts'
mkdir -p "src/domain"
cat > "src/domain/pools.ts" << 'ZC_9bd62e3299'
import { db, now } from "@/lib/db";
import { timingSafeEqual } from "crypto";
import { newId, newManageKey } from "@/lib/ids";
import { wallet } from "@/wallet";
import { config } from "@/lib/config";

export type PoolStatus =
  | "provisioning"
  | "provisioning_inflight"
  | "active"
  | "paused"
  | "closed"
  | "provision_failed";

export interface Pool {
  id: string;
  name: string;
  owner: string;
  kind: "distribution" | "collection";
  network: string;
  deposit_address: string | null;
  wallet_ref: string | null;
  provision_error: string | null;
  amount_per_claim: string;
  max_claims: number;
  cooldown_seconds: number;
  claim_mode: "public" | "code" | "quiz";
  status: PoolStatus;
  manage_key: string;
  expires_at: number | null;
  created_at: number;
}

export interface CreatePoolInput {
  name: string;
  owner: string;
  amountPerClaim: string;
  maxClaims: number;
  cooldownSeconds?: number;
  claimMode?: "public" | "code";
  expiresAt?: number | null;
}

/**
 * Create a pool WITHOUT touching the wallet. The web tier (Vercel) never reaches
 * the node: the pool starts as `provisioning` with no deposit address, and the
 * worker — which is the only process with wallet access — provisions the account
 * and flips it to `active` (see provisionPool + the dispenser).
 */
export async function createPool(input: CreatePoolInput): Promise<Pool> {
  const id = newId("pool");
  const pool: Pool = {
    id,
    name: input.name.trim(),
    owner: input.owner.trim(),
    kind: "distribution",
    network: config.wallet.network, // from env, no wallet() call
    deposit_address: null,
    wallet_ref: null,
    provision_error: null,
    amount_per_claim: input.amountPerClaim,
    max_claims: input.maxClaims,
    cooldown_seconds: input.cooldownSeconds ?? 0,
    claim_mode: input.claimMode ?? "public",
    status: "provisioning",
    manage_key: newManageKey(),
    expires_at: input.expiresAt ?? null,
    created_at: now(),
  };
  await db().execute({
    sql: `INSERT INTO pools
      (id,name,owner,kind,network,deposit_address,wallet_ref,amount_per_claim,max_claims,cooldown_seconds,claim_mode,status,manage_key,expires_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      pool.id, pool.name, pool.owner, pool.kind, pool.network, pool.deposit_address, pool.wallet_ref,
      pool.amount_per_claim, pool.max_claims, pool.cooldown_seconds,
      pool.claim_mode, pool.status, pool.manage_key, pool.expires_at, pool.created_at,
    ],
  });
  return pool;
}

export async function getPool(id: string): Promise<Pool | null> {
  const r = await db().execute({ sql: `SELECT * FROM pools WHERE id = ?`, args: [id] });
  return (r.rows[0] as unknown as Pool) ?? null;
}

export async function listPools(): Promise<Pool[]> {
  const r = await db().execute(`SELECT * FROM pools ORDER BY created_at DESC`);
  return r.rows as unknown as Pool[];
}

/** Oldest pool awaiting provisioning, or null. Used by the worker. */
export async function nextProvisioningPoolId(): Promise<string | null> {
  const r = await db().execute(
    `SELECT id FROM pools WHERE status = 'provisioning' ORDER BY created_at ASC LIMIT 1`
  );
  return (r.rows[0] as any)?.id ?? null;
}

/**
 * Provision one pool: derive its deposit account/address from the wallet and
 * activate it. Runs ONLY on the worker (it's the wallet-holder). Locks the row
 * first so a second worker can't double-provision; a crash mid-provision is
 * recovered at worker startup (provisioning_inflight -> provisioning).
 */
export async function provisionPool(poolId: string): Promise<{ ok: boolean; error?: string }> {
  const client = db();
  const lock = await client.execute({
    sql: `UPDATE pools SET status = 'provisioning_inflight' WHERE id = ? AND status = 'provisioning'`,
    args: [poolId],
  });
  if (lock.rowsAffected === 0) return { ok: false, error: "not in provisioning state" };

  try {
    const deposit = await wallet().deriveDepositAddress(poolId);
    await client.execute({
      sql: `UPDATE pools SET deposit_address = ?, wallet_ref = ?, provision_error = NULL, status = 'active' WHERE id = ?`,
      args: [deposit.address, deposit.ref, poolId],
    });
    return { ok: true };
  } catch (e: any) {
    await client.execute({
      sql: `UPDATE pools SET status = 'provision_failed', provision_error = ? WHERE id = ?`,
      args: [String(e?.message ?? e).slice(0, 500), poolId],
    });
    return { ok: false, error: String(e?.message ?? e) };
  }
}


/** Constant-time check that `key` manages `poolId`. */
export async function verifyManageKey(poolId: string, key: string): Promise<boolean> {
  if (!key) return false;
  const r = await db().execute({ sql: `SELECT manage_key FROM pools WHERE id = ?`, args: [poolId] });
  const mk = (r.rows[0] as any)?.manage_key as string | undefined;
  if (!mk) return false;
  const a = Buffer.from(mk);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whitelist of fields safe to expose publicly (drops manage_key, deposit_address, owner, etc.). */
export function toPublicPool(p: Pool) {
  return {
    id: p.id,
    name: p.name,
    network: p.network,
    kind: p.kind,
    amount_per_claim: p.amount_per_claim,
    max_claims: p.max_claims,
    claim_mode: p.claim_mode,
    status: p.status,
    expires_at: p.expires_at,
    created_at: p.created_at,
  };
}
ZC_9bd62e3299
echo '  wrote src/domain/pools.ts'
mkdir -p "src/domain"
cat > "src/domain/quizzes.ts" << 'ZC_1c247aa5ca'
import { db, now } from "@/lib/db";
import { newId, newAttemptToken } from "@/lib/ids";
import { pseudonymize } from "@/lib/hash";

/**
 * Quizzes — Zcash-ecosystem knowledge checks.
 *
 * A quiz is either a GLOBAL library quiz (pool_id null, anyone plays, no reward)
 * or attached to a POOL/event. A pool-attached quiz with gates_claims=1 is that
 * pool's learn-to-earn gate: a passing attempt mints a single-use token that the
 * claim flow consumes (see claims.ts, claim_mode 'quiz').
 *
 * Grading is server-side only — correct answers never leave the server in the
 * play payload. That keeps the door open to live multiplayer later (same grading
 * path, just driven in real time) without trusting the client.
 */

export interface QuizQuestionInput {
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
}

export interface CreateQuizInput {
  poolId?: string | null;
  title: string;
  description?: string;
  passPct?: number;
  gatesClaims?: boolean;
  questions: QuizQuestionInput[];
}

export type CreateQuizResult =
  | { ok: true; quizId: string }
  | { ok: false; reason: string };

export async function createQuiz(input: CreateQuizInput): Promise<CreateQuizResult> {
  const title = (input.title || "").trim();
  if (!title) return { ok: false, reason: "Title is required." };
  const questions = input.questions || [];
  if (!questions.length) return { ok: false, reason: "Add at least one question." };

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    if (!q.prompt || !q.prompt.trim()) return { ok: false, reason: `Question ${i + 1}: prompt is empty.` };
    if (!Array.isArray(q.options) || q.options.length < 2)
      return { ok: false, reason: `Question ${i + 1}: needs at least 2 options.` };
    if (q.options.some((o) => !String(o).trim()))
      return { ok: false, reason: `Question ${i + 1}: an option is blank.` };
    if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= q.options.length)
      return { ok: false, reason: `Question ${i + 1}: correct answer index out of range.` };
  }

  const passPct = Math.min(100, Math.max(1, Math.round(input.passPct ?? 70)));
  const gates = !!input.gatesClaims && !!input.poolId;
  const quizId = newId("qz");
  const ts = now();

  const tx = await db().transaction("write");
  try {
    // One gating quiz per pool: clear any previous gate, and flip the pool into
    // quiz claim-mode. (claim_mode is a free TEXT value — no schema change.)
    if (gates && input.poolId) {
      await tx.execute({
        sql: `UPDATE quizzes SET gates_claims = 0 WHERE pool_id = ? AND gates_claims = 1`,
        args: [input.poolId],
      });
    }

    await tx.execute({
      sql: `INSERT INTO quizzes (id, pool_id, title, description, pass_pct, gates_claims, status, created_at)
            VALUES (?,?,?,?,?,?, 'active', ?)`,
      args: [quizId, input.poolId ?? null, title, (input.description || "").trim() || null, passPct, gates ? 1 : 0, ts],
    });

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      await tx.execute({
        sql: `INSERT INTO quiz_questions (id, quiz_id, position, prompt, options, correct_index, explanation)
              VALUES (?,?,?,?,?,?,?)`,
        args: [newId("qq"), quizId, i, q.prompt.trim(), JSON.stringify(q.options.map((o) => String(o))),
               q.correctIndex, (q.explanation || "").trim() || null],
      });
    }

    if (gates && input.poolId) {
      await tx.execute({ sql: `UPDATE pools SET claim_mode = 'quiz' WHERE id = ?`, args: [input.poolId] });
    }

    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
  return { ok: true, quizId };
}

/** Play payload — questions WITHOUT correct answers or explanations. */
export async function getQuizForPlay(quizId: string) {
  const qz = await db().execute({ sql: `SELECT * FROM quizzes WHERE id = ?`, args: [quizId] });
  const quiz = qz.rows[0] as any;
  if (!quiz) return null;
  const qs = await db().execute({
    sql: `SELECT id, position, prompt, options FROM quiz_questions WHERE quiz_id = ? ORDER BY position ASC`,
    args: [quizId],
  });
  return {
    id: quiz.id,
    pool_id: quiz.pool_id,
    title: quiz.title,
    description: quiz.description,
    pass_pct: Number(quiz.pass_pct),
    gates_claims: Number(quiz.gates_claims) === 1,
    status: quiz.status,
    questions: (qs.rows as any[]).map((q) => ({
      id: q.id,
      prompt: q.prompt,
      options: JSON.parse(q.options) as string[],
    })),
  };
}

export interface GradeResult {
  score: number;
  total: number;
  passed: boolean;
  pass_pct: number;
  results: { questionId: string; correctIndex: number; yourIndex: number | null; correct: boolean; explanation: string | null }[];
  // Present only when the attempt passed AND the quiz gates a pool's claims.
  token?: string;
  poolId?: string;
}

/**
 * Grade an attempt. `answers` maps question id -> chosen option index.
 * Stores the attempt; if it passed and the quiz gates a pool, the returned token
 * is a single-use ticket the claim flow consumes.
 */
export async function gradeAttempt(
  quizId: string,
  answers: Record<string, number>,
  ip: string
): Promise<GradeResult | null> {
  const qz = await db().execute({ sql: `SELECT * FROM quizzes WHERE id = ?`, args: [quizId] });
  const quiz = qz.rows[0] as any;
  if (!quiz) return null;

  const qs = await db().execute({
    sql: `SELECT id, correct_index, explanation FROM quiz_questions WHERE quiz_id = ? ORDER BY position ASC`,
    args: [quizId],
  });
  const questions = qs.rows as any[];
  const total = questions.length;
  let score = 0;
  const results = questions.map((q) => {
    const your = answers[q.id];
    const yourIndex = Number.isInteger(your) ? Number(your) : null;
    const correct = yourIndex === Number(q.correct_index);
    if (correct) score++;
    return {
      questionId: String(q.id),
      correctIndex: Number(q.correct_index),
      yourIndex,
      correct,
      explanation: q.explanation ?? null,
    };
  });

  const passPct = Number(quiz.pass_pct);
  const passed = total > 0 && (score / total) * 100 >= passPct;
  const gates = Number(quiz.gates_claims) === 1 && !!quiz.pool_id;
  const token = newAttemptToken();
  const ts = now();

  await db().execute({
    sql: `INSERT INTO quiz_attempts (id, quiz_id, pool_id, token, score, total, passed, ip_hash, created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`,
    args: [newId("qa"), quizId, quiz.pool_id ?? null, token, score, total, passed ? 1 : 0,
           pseudonymize(ip), ts],
  });

  const out: GradeResult = { score, total, passed, pass_pct: passPct, results };
  if (passed && gates) { out.token = token; out.poolId = String(quiz.pool_id); }
  return out;
}

/** The gating quiz for a pool (gates_claims=1), or null. */
export async function getGatingQuiz(poolId: string) {
  const r = await db().execute({
    sql: `SELECT id, title, pass_pct FROM quizzes WHERE pool_id = ? AND gates_claims = 1 AND status = 'active' LIMIT 1`,
    args: [poolId],
  });
  const row = r.rows[0] as any;
  return row ? { id: String(row.id), title: String(row.title), pass_pct: Number(row.pass_pct) } : null;
}

/**
 * Consume a passing quiz token inside the claim transaction (quiz-gated claims).
 * Single-use: marks the attempt redeemed by the claim. `tx` is the open claim
 * write-transaction so consume + claim insert commit atomically.
 */
export async function consumeAttemptToken(
  tx: any, poolId: string, token: string, claimId: string
): Promise<{ ok: boolean; reason?: string }> {
  if (!token) return { ok: false, reason: "A passing quiz attempt is required." };
  const r = await tx.execute({
    sql: `SELECT a.id, a.passed, a.redeemed_at
          FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id
          WHERE a.token = ? AND q.pool_id = ? AND q.gates_claims = 1`,
    args: [token, poolId],
  });
  const row = r.rows[0] as any;
  if (!row) return { ok: false, reason: "Invalid quiz pass." };
  if (Number(row.passed) !== 1) return { ok: false, reason: "That attempt did not pass." };
  if (row.redeemed_at) return { ok: false, reason: "This quiz pass was already used." };
  await tx.execute({
    sql: `UPDATE quiz_attempts SET redeemed_by = ?, redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL`,
    args: [claimId, now(), row.id],
  });
  return { ok: true };
}

/** Library listing (global quizzes by default; or a pool's quizzes). */
export async function listQuizzes(opts: { poolId?: string | null; globalOnly?: boolean } = {}) {
  let sql = `SELECT q.id, q.pool_id, q.title, q.description, q.pass_pct, q.gates_claims, q.status, q.created_at,
                    (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS questions
             FROM quizzes q`;
  const args: any[] = [];
  if (opts.globalOnly) {
    sql += ` WHERE q.pool_id IS NULL AND q.status = 'active'`;
  } else if (opts.poolId) {
    sql += ` WHERE q.pool_id = ?`;
    args.push(opts.poolId);
  }
  sql += ` ORDER BY q.created_at DESC`;
  const r = await db().execute({ sql, args });
  return (r.rows as any[]).map((q) => ({
    id: q.id, pool_id: q.pool_id, title: q.title, description: q.description,
    pass_pct: Number(q.pass_pct), gates_claims: Number(q.gates_claims) === 1,
    status: q.status, questions: Number(q.questions), created_at: Number(q.created_at),
  }));
}
ZC_1c247aa5ca
echo '  wrote src/domain/quizzes.ts'
mkdir -p "src/lib"
cat > "src/lib/config.ts" << 'ZC_3df87e205f'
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
  },
};
ZC_3df87e205f
echo '  wrote src/lib/config.ts'
mkdir -p "src/lib"
cat > "src/lib/ids.ts" << 'ZC_8b9d7b7b17'
import { customAlphabet, nanoid } from "nanoid";

export const newId = (prefix: string) => `${prefix}_${nanoid(16)}`;

// Human-friendly, unambiguous claim codes (no 0/O/1/I/L).
const codeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const rawCode = customAlphabet(codeAlphabet, 8);
export const newClaimCode = () => rawCode();

// Secret key that authorizes managing a single pool (shared via a manage link).
export const newManageKey = () => nanoid(28);

// Single-use ticket minted when a claimant passes a pool's gating quiz.
export const newAttemptToken = () => nanoid(32);
ZC_8b9d7b7b17
echo '  wrote src/lib/ids.ts'
mkdir -p "src/scripts"
cat > "src/scripts/seed-quizzes.ts" << 'ZC_75eee6ddd5'
import "dotenv/config";
import { createQuiz } from "@/domain/quizzes";

/**
 * Seed global (library) Zcash-ecosystem quizzes — pool_id null, no reward,
 * playable by anyone at /quizzes. Run once against your DB: `npm run seed:quizzes`.
 * Safe to re-run (it just adds another copy), so run deliberately.
 */

const basics = {
  title: "Zcash Basics",
  description: "The essentials of Zcash: privacy, addresses, and supply.",
  passPct: 70,
  questions: [
    {
      prompt: "What cryptography gives Zcash its optional privacy?",
      options: ["Zero-knowledge proofs (zk-SNARKs)", "Proof of Stake", "CoinJoin mixing", "Ring signatures"],
      correctIndex: 0,
      explanation: "Zcash uses zero-knowledge proofs (zk-SNARKs) so a shielded transaction can be verified without revealing sender, receiver, or amount.",
    },
    {
      prompt: "A Sapling shielded address starts with which prefix?",
      options: ["t1", "zs", "bc1", "0x"],
      correctIndex: 1,
      explanation: "Sapling shielded addresses begin with 'zs'. Transparent addresses begin with 't'.",
    },
    {
      prompt: "What is a Unified Address (UA)?",
      options: [
        "A single address bundling multiple receiver types (e.g. Orchard + Sapling + transparent)",
        "An address shared across all Zcash users",
        "A transparent-only address",
        "A one-time address that expires after use",
      ],
      correctIndex: 0,
      explanation: "A UA (starts with 'u') bundles several receiver types so senders automatically use the best one their wallet supports.",
    },
    {
      prompt: "What is the maximum supply of ZEC?",
      options: ["21 million", "84 million", "100 million", "Unlimited"],
      correctIndex: 0,
      explanation: "Like Bitcoin, Zcash has a capped supply of 21 million ZEC.",
    },
    {
      prompt: "Which shielded pool did network upgrade NU5 introduce?",
      options: ["Sprout", "Sapling", "Orchard", "Halo"],
      correctIndex: 2,
      explanation: "NU5 (2022) introduced the Orchard shielded pool, which uses the Halo 2 proving system (no trusted setup).",
    },
  ],
};

const forDevs = {
  title: "Zcash for Developers",
  description: "The modern Zcash dev stack: node, wallet, indexer, and fees.",
  passPct: 70,
  questions: [
    {
      prompt: "Which is the Zcash Foundation's full-node implementation?",
      options: ["Zebra", "Bitcoin Core", "Geth", "zcashd"],
      correctIndex: 0,
      explanation: "Zebra is the Zcash Foundation's node. zcashd has been deprecated in favour of Zebra + Zallet.",
    },
    {
      prompt: "Which component serves lightwallets over gRPC?",
      options: ["Zaino", "Infura", "The Graph", "Alchemy"],
      correctIndex: 0,
      explanation: "Zaino is the indexer that serves lightwallet clients (the lightwalletd-compatible gRPC endpoint).",
    },
    {
      prompt: "What does ZIP stand for?",
      options: ["Zcash Improvement Proposal", "Zero-knowledge Interchange Protocol", "Zcash Integration Package", "Zonal IP"],
      correctIndex: 0,
      explanation: "A ZIP is a Zcash Improvement Proposal — the design document process for protocol changes.",
    },
    {
      prompt: "Which ZIP defines Zcash's current fee mechanism?",
      options: ["ZIP-317", "EIP-1559", "ZIP-32", "BIP-39"],
      correctIndex: 0,
      explanation: "ZIP-317 defines the conventional fee rule (per logical input/output), giving predictable fees.",
    },
    {
      prompt: "What does a ZIP-32 account give you under one seed?",
      options: [
        "A hierarchy of separate accounts/addresses derived from one seed",
        "A single transparent address",
        "A smart contract account",
        "A multisig wallet only",
      ],
      correctIndex: 0,
      explanation: "ZIP-32 is hierarchical deterministic derivation: many accounts and addresses from a single seed — the model zcoops uses for per-pool accounts.",
    },
  ],
};

(async () => {
  for (const q of [basics, forDevs]) {
    const r = await createQuiz({ poolId: null, gatesClaims: false, ...q });
    console.log(r.ok ? `✓ seeded quiz: ${q.title} (${r.quizId})` : `✗ ${q.title}: ${r.reason}`);
  }
  process.exit(0);
})();
ZC_75eee6ddd5
echo '  wrote src/scripts/seed-quizzes.ts'
mkdir -p "src/scripts"
cat > "src/scripts/test-batch.ts" << 'ZC_263ed2e18b'
import "dotenv/config";
import { readFileSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import { createPool, provisionPool } from "@/domain/pools";
import { enqueueClaim } from "@/domain/claims";
import { createPayoutBatch, listPayoutBatches, payoutStats } from "@/domain/payouts";
import { drainClaimBatch, drainPayoutBatch } from "@/domain/dispatch";
import { generateCodes } from "@/domain/codes";
import { mintClaim } from "./mint-address";

async function initDb() {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
}

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => cond ? pass++ : (fail++, console.log("  ✗", name));

(async () => {
  await initDb();

  // --- Batched CLAIMS: many claims, one tx ---
  const pool = await createPool({ name: "Batch Pool", owner: "dre", amountPerClaim: "0.01", maxClaims: 10, claimMode: "code" });
  await provisionPool(pool.id);
  const codes = await generateCodes(pool.id, 5);
  for (let i = 0; i < 5; i++) {
    const r = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(100 + i), ip: `10.0.0.${i}`, code: codes[i] });
    t(`claim ${i} queued`, r.ok);
  }
  const claimDrain = await drainClaimBatch();
  t("claim batch drained", !!claimDrain && claimDrain.count === 5);
  t("claim batch shares ONE txid", !!claimDrain?.txid);
  const sentClaims = await db().execute(`SELECT txid, status, dest_address FROM claims WHERE pool_id='${pool.id}'`);
  const txids = new Set(sentClaims.rows.map((r: any) => r.txid));
  t("all 5 claims share the same txid", txids.size === 1);
  t("all claims marked sent", (sentClaims.rows as any[]).every((r) => r.status === "sent"));
  t("claim dest_address nulled after send (privacy)", (sentClaims.rows as any[]).every((r) => r.dest_address === null));

  // --- PAYOUTS: validation ---
  const good = [
    { address: mintClaim(1), amount: "0.5" },
    { address: mintClaim(2), amount: "0.25" },
    { address: mintClaim(3), amount: "1" },
  ];
  const badAddr = await createPayoutBatch(pool.id, "bad addr", [{ address: "not-an-address", amount: "1" }]);
  t("payout rejects invalid address", !badAddr.ok);
  const badAmt = await createPayoutBatch(pool.id, "bad amt", [{ address: mintClaim(9), amount: "0" }]);
  t("payout rejects zero amount", !badAmt.ok);
  const dust = await createPayoutBatch(pool.id, "dust", [{ address: mintClaim(9), amount: "0.00001" }]);
  t("payout rejects dust (below min)", !dust.ok);

  // --- PAYOUTS: happy path, batched send ---
  const created = await createPayoutBatch(pool.id, "Winners", good);
  t("valid payout batch created", created.ok);
  t("batch item count = 3", created.ok && created.itemCount === 3);
  t("batch total = 1.75", created.ok && created.totalAmount === "1.75000000");

  const payoutDrain = await drainPayoutBatch();
  t("payout batch drained", !!payoutDrain && payoutDrain.count === 3);
  const poStats = await payoutStats(pool.id);
  t("3 payouts sent", poStats.sent === 3);
  t("0 payouts pending", poStats.pending === 0);

  const batches = await listPayoutBatches(pool.id);
  t("batch status reconciled to 'sent'", batches[0]?.status === "sent");
  t("payout keeps dest_address (organizer ledger)", await (async () => {
    const r = await db().execute(`SELECT dest_address FROM payouts WHERE pool_id='${pool.id}' LIMIT 1`);
    return (r.rows[0] as any)?.dest_address != null;
  })());

  // --- network mismatch rejected ---
  const mainnetAddr = await createPayoutBatch(pool.id, "wrong net", [{ address: "u1mainnetlike", amount: "1" }]);
  t("payout rejects malformed/wrong-network address", !mainnetAddr.ok);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
ZC_263ed2e18b
echo '  wrote src/scripts/test-batch.ts'
mkdir -p "src/scripts"
cat > "src/scripts/test-quiz.ts" << 'ZC_1c532aa839'
import "dotenv/config";
import { readFileSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import { createPool, provisionPool, getPool } from "@/domain/pools";
import { createQuiz, getQuizForPlay, gradeAttempt, getGatingQuiz } from "@/domain/quizzes";
import { enqueueClaim } from "@/domain/claims";
import { drainClaimBatch } from "@/domain/dispatch";
import { mintClaim } from "./mint-address";

async function initDb() {
  const schema = readFileSync(join(process.cwd(), "db", "schema.sql"), "utf8");
  for (const s of schema.split(";").map((x) => x.trim()).filter(Boolean)) await db().execute(s);
}

let pass = 0, fail = 0;
const t = (name: string, cond: boolean) => cond ? pass++ : (fail++, console.log("  ✗", name));

const QS = [
  { prompt: "ZEC max supply?", options: ["21M", "84M", "∞"], correctIndex: 0, explanation: "Capped at 21M." },
  { prompt: "Shielded (Sapling) prefix?", options: ["t1", "zs", "bc1"], correctIndex: 1 },
  { prompt: "ZF node?", options: ["Zebra", "Geth"], correctIndex: 0 },
];

function answers(quiz: any, picks: number[]): Record<string, number> {
  const a: Record<string, number> = {};
  quiz.questions.forEach((q: any, i: number) => { a[q.id] = picks[i]; });
  return a;
}

(async () => {
  await initDb();

  // --- global library quiz: play payload hides answers ---
  const lib = await createQuiz({ poolId: null, title: "Lib", passPct: 70, questions: QS });
  t("library quiz created", lib.ok);
  const libPlay = await getQuizForPlay((lib as any).quizId);
  t("play payload has questions", !!libPlay && libPlay.questions.length === 3);
  t("play payload hides correct answers", !!libPlay && !("correctIndex" in (libPlay.questions[0] as any)) && !("correct_index" in (libPlay.questions[0] as any)));

  // grade: all correct -> pass
  const gAll = await gradeAttempt((lib as any).quizId, answers(libPlay, [0, 1, 0]), "1.1.1.1");
  t("all-correct scores 3/3", gAll!.score === 3 && gAll!.total === 3);
  t("all-correct passes", gAll!.passed === true);
  t("library pass mints NO token (no gating)", gAll!.token === undefined);
  t("results include explanation", gAll!.results[0].explanation === "Capped at 21M.");

  // grade: 1/3 -> fail (33% < 70%)
  const gBad = await gradeAttempt((lib as any).quizId, answers(libPlay, [0, 0, 1]), "2.2.2.2");
  t("1/3 fails", gBad!.passed === false && gBad!.score === 1);

  // --- quiz-gated pool (learn-to-earn) ---
  const pool = await createPool({ name: "Quiz Pool", owner: "dre", amountPerClaim: "0.01", maxClaims: 5, claimMode: "public" });
  await provisionPool(pool.id);
  const gate = await createQuiz({ poolId: pool.id, title: "Gate", passPct: 70, gatesClaims: true, questions: QS });
  t("gating quiz created", gate.ok);

  const poolAfter = await getPool(pool.id);
  t("pool flipped to claim_mode=quiz", poolAfter!.claim_mode === "quiz");
  const gq = await getGatingQuiz(pool.id);
  t("getGatingQuiz finds it", gq?.id === (gate as any).quizId);

  const gatePlay = await getQuizForPlay((gate as any).quizId);

  // fail -> no token
  const failAttempt = await gradeAttempt((gate as any).quizId, answers(gatePlay, [1, 0, 1]), "3.3.3.3");
  t("failing gated attempt has no token", failAttempt!.token === undefined);

  // pass -> token
  const passAttempt = await gradeAttempt((gate as any).quizId, answers(gatePlay, [0, 1, 0]), "4.4.4.4");
  t("passing gated attempt mints a token", typeof passAttempt!.token === "string");
  t("token carries poolId", passAttempt!.poolId === pool.id);

  // claim without token -> rejected
  const noTok = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(1), ip: "5.5.5.5" });
  t("quiz pool rejects claim without a pass", !noTok.ok);

  // claim with a FAILING attempt's token -> rejected
  // (grab the failing attempt token from db)
  const failTokRow = await db().execute(`SELECT token FROM quiz_attempts WHERE passed=0 LIMIT 1`);
  const failTok = (failTokRow.rows[0] as any).token;
  const badTok = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(2), ip: "6.6.6.6", attemptToken: failTok });
  t("quiz pool rejects a non-passing token", !badTok.ok);

  // claim with the passing token -> accepted
  const ok = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(3), ip: "7.7.7.7", attemptToken: passAttempt!.token });
  t("quiz pool accepts a passing token", ok.ok);

  // reuse the same token -> rejected (single-use)
  const reuse = await enqueueClaim({ poolId: pool.id, destAddress: mintClaim(4), ip: "8.8.8.8", attemptToken: passAttempt!.token });
  t("passing token is single-use", !reuse.ok);

  // the accepted claim drains via the batch sender
  const drained = await drainClaimBatch();
  t("quiz-gated claim sends", !!drained && drained.count === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
ZC_1c532aa839
echo '  wrote src/scripts/test-quiz.ts'
mkdir -p "src/wallet"
cat > "src/wallet/adapter.ts" << 'ZC_4d599c7143'
/**
 * WalletAdapter — the seam between the app and Zcash.
 *
 * Everything above this interface (pools, claims, the queue, analytics) is
 * chain-agnostic and unit-testable against the MockAdapter. Everything
 * chain-specific lives in an implementation. Transitioning from the mock to
 * your own synced node + Zallet is a config change (env only), not a rewrite.
 *
 * Accounting model (segregated per pool):
 *   ONE wallet seed, custodied by the operator. Each pool is its own ZIP-32
 *   ACCOUNT under that seed — its own unified address (deposit address), its own
 *   on-chain balance, and its own spend authority, all recoverable from the one
 *   seed. Accounts (not diversified addresses) are what actually keep one pool's
 *   funds from mixing with another's. `ref` below is that opaque backend handle
 *   (the account id for Zallet; the pool id for the mock).
 */

export type Network = "regtest" | "testnet" | "mainnet";

/** What the app persists per pool to address the backend later. */
export interface DepositInfo {
  address: string; // the pool's deposit UA (shown/funded)
  ref: string;     // opaque backend handle (Zallet account id, etc.)
}

export interface DispenseRequest {
  poolId: string;
  fromRef: string;     // the pool's backend ref (which account to spend from)
  fromAddress: string; // the pool's deposit address
  toAddress: string;
  amount: string;      // ZEC, decimal string
}

export interface DispenseResult {
  txid: string;
}

/** One output in a batch send. */
export interface BatchRecipient {
  toAddress: string;
  amount: string; // ZEC, decimal string
}

/**
 * A batch send: many outputs in ONE transaction, all spent from a single pool's
 * account. This is the ZIP-317-efficient path — one fee, one change note, one
 * confirmation for N recipients. The dispenser chunks large sets so each call
 * stays within a safe per-tx output count.
 */
export interface BatchDispenseRequest {
  poolId: string;
  fromRef: string;     // the pool's backend ref (which account to spend from)
  fromAddress: string; // the pool's deposit address
  recipients: BatchRecipient[];
}

export interface WalletAdapter {
  readonly network: Network;

  /** Provision a pool's account and return its deposit address + backend ref. */
  deriveDepositAddress(poolId: string): Promise<DepositInfo>;

  /** Confirmed balance for a pool, in ZEC, addressed by its backend ref. */
  getPoolBalance(ref: string): Promise<string>;

  /**
   * Send one claim. The dispenser worker guarantees single-flight (one send at
   * a time per wallet) so adapters need NOT handle concurrency/note races.
   */
  send(req: DispenseRequest): Promise<DispenseResult>;

  /**
   * Send to many recipients in a single transaction from one pool's account.
   * Same single-flight guarantee as send(). Returns the one txid shared by
   * every recipient in the batch.
   */
  sendMany(req: BatchDispenseRequest): Promise<DispenseResult>;
}
ZC_4d599c7143
echo '  wrote src/wallet/adapter.ts'
mkdir -p "src/wallet"
cat > "src/wallet/mock.ts" << 'ZC_af2bcb5325'
import { createHash, randomBytes } from "crypto";
import type { WalletAdapter, Network, DepositInfo, DispenseRequest, DispenseResult, BatchDispenseRequest } from "./adapter";

/**
 * MockAdapter — no chain. Deterministic fake accounts/addresses, fake txids.
 * Lets you build and test the entire product (pools, codes, queue, dashboard)
 * with zero infrastructure. Default backend.
 */
export class MockAdapter implements WalletAdapter {
  readonly network: Network;
  private balances = new Map<string, number>();

  constructor(network: Network = "regtest") {
    this.network = network;
  }

  async deriveDepositAddress(poolId: string): Promise<DepositInfo> {
    const h = createHash("sha256").update("mock:" + poolId).digest("hex").slice(0, 40);
    const address = `u1mock${h}`;
    const ref = poolId; // mock uses the pool id as its account handle
    if (!this.balances.has(ref)) this.balances.set(ref, 100); // pretend pre-funded
    return { address, ref };
  }

  async getPoolBalance(ref: string): Promise<string> {
    return (this.balances.get(ref) ?? 0).toFixed(8);
  }

  async send(_req: DispenseRequest): Promise<DispenseResult> {
    await new Promise((r) => setTimeout(r, 400)); // simulate broadcast latency
    return { txid: "mock" + randomBytes(24).toString("hex") };
  }

  async sendMany(req: BatchDispenseRequest): Promise<DispenseResult> {
    if (!req.recipients.length) throw new Error("sendMany: empty recipient list");
    await new Promise((r) => setTimeout(r, 400)); // simulate broadcast latency
    return { txid: "mock" + randomBytes(24).toString("hex") };
  }
}
ZC_af2bcb5325
echo '  wrote src/wallet/mock.ts'
mkdir -p "src/wallet"
cat > "src/wallet/zallet.ts" << 'ZC_ea45d16275'
import type { WalletAdapter, Network, DepositInfo, DispenseRequest, DispenseResult, BatchDispenseRequest } from "./adapter";
import { config } from "@/lib/config";

/**
 * ZalletAdapter — the real backend. Talks to a Zallet wallet over JSON-RPC.
 *
 * Designed for a config-only transition: today WALLET_BACKEND=mock; when your
 * Zebra node + Zallet are synced, set WALLET_BACKEND=zallet and point
 * ZALLET_RPC_URL/USER/PASSWORD at your wallet. No code changes — zcoops stays
 * pure TypeScript and never holds keys; Zallet does.
 *
 * Model: one account per pool (ZIP-32) under Zallet's single seed. Provisioning
 * a pool creates an account and its unified address; balance/sends are addressed
 * by that account. See adapter.ts "Accounting model".
 *
 * BETA NOTE: Zallet's RPC surface is still stabilizing. The exact method names
 * live in RPC below — if your Zallet build names them differently, this is the
 * only place to change. Verify against your Zallet's `help` before first use.
 */

// Centralized RPC method names — the single place to adjust for your build.
const RPC = {
  newAccount: "z_getnewaccount",
  addressForAccount: "z_getaddressforaccount",
  balanceForAccount: "z_getbalanceforaccount",
  sendMany: "z_sendmany",
  operationResult: "z_getoperationresult",
} as const;

type JsonRpcResp<T> = { result: T; error: { code: number; message: string } | null; id: string };

export class ZalletAdapter implements WalletAdapter {
  readonly network: Network;
  private url: string;
  private authHeader?: string;

  constructor(network: Network = "testnet") {
    this.network = network;
    this.url = config.wallet.zalletRpcUrl;
    const { rpcUser, rpcPassword } = config.wallet;
    if (rpcUser) {
      this.authHeader = "Basic " + Buffer.from(`${rpcUser}:${rpcPassword}`).toString("base64");
    }
  }

  private async call<T>(method: string, params: unknown[] = []): Promise<T> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.authHeader ? { Authorization: this.authHeader } : {}),
      },
      body: JSON.stringify({ jsonrpc: "1.0", id: "zcoops", method, params }),
    });
    if (!res.ok) throw new Error(`Zallet RPC ${method} HTTP ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as JsonRpcResp<T>;
    if (body.error) throw new Error(`Zallet RPC ${method}: ${body.error.message}`);
    return body.result;
  }

  async deriveDepositAddress(_poolId: string): Promise<DepositInfo> {
    // New ZIP-32 account under the wallet's single seed → segregated funds.
    const acct = await this.call<{ account: number } | number>(RPC.newAccount, []);
    const account = typeof acct === "number" ? acct : acct.account;
    // Unified address for that account (Orchard+Sapling receivers).
    const ua = await this.call<{ address: string } | string>(RPC.addressForAccount, [
      account,
      ["orchard", "sapling"],
    ]);
    const address = typeof ua === "string" ? ua : ua.address;
    return { address, ref: String(account) };
  }

  async getPoolBalance(ref: string): Promise<string> {
    // minconf=1 confirmed balance for the pool's account.
    const bal = await this.call<{ pools?: unknown; balance?: number } | number>(
      RPC.balanceForAccount,
      [Number(ref), 1]
    );
    if (typeof bal === "number") return bal.toFixed(8);
    // account balance may come back structured; sum spendable if so.
    if (typeof bal?.balance === "number") return bal.balance.toFixed(8);
    return "0.00000000";
  }

  async send(req: DispenseRequest): Promise<DispenseResult> {
    // Spend from the pool's own account (via its deposit UA) to the claimant.
    const opid = await this.call<string>(RPC.sendMany, [
      req.fromAddress,
      [{ address: req.toAddress, amount: Number(req.amount) }],
      1,        // minconf
      null,     // fee: let the wallet pick a ZIP-317 conformant fee
    ]);
    return { txid: await this.awaitOperation(opid) };
  }

  async sendMany(req: BatchDispenseRequest): Promise<DispenseResult> {
    if (!req.recipients.length) throw new Error("sendMany: empty recipient list");
    // One z_sendmany with many outputs → one tx, one fee, one txid for the batch.
    const outputs = req.recipients.map((r) => ({ address: r.toAddress, amount: Number(r.amount) }));
    const opid = await this.call<string>(RPC.sendMany, [
      req.fromAddress,
      outputs,
      1,        // minconf
      null,     // fee: let the wallet pick a ZIP-317 conformant fee
    ]);
    return { txid: await this.awaitOperation(opid) };
  }

  // z_sendmany is async: it returns an operation id; poll until it resolves.
  private async awaitOperation(opid: string, timeoutMs = 120_000): Promise<string> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const results = await this.call<Array<any>>(RPC.operationResult, [[opid]]);
      const op = results?.[0];
      if (op) {
        if (op.status === "success") {
          const txid = op.result?.txid;
          if (!txid) throw new Error("Zallet op succeeded but returned no txid");
          return txid;
        }
        if (op.status === "failed") {
          throw new Error(`Zallet send failed: ${op.error?.message ?? "unknown"}`);
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error("Zallet send timed out waiting for operation to resolve");
  }
}
ZC_ea45d16275
echo '  wrote src/wallet/zallet.ts'
mkdir -p "src/wallet"
cat > "src/wallet/zingolib.ts" << 'ZC_3cc3885daa'
import type { WalletAdapter, Network, DepositInfo, DispenseRequest, DispenseResult, BatchDispenseRequest } from "./adapter";

/**
 * ZingolibAdapter — alternative backend (STUB). Lightwallet client (zingolib via
 * neon) syncing against a Zaino gRPC endpoint. More battle-tested diversified/
 * account derivation than beta Zallet, at the cost of a Rust/neon build and a
 * sync burden inside the app. Same interface, same accounts-per-pool model.
 * Prefer the Zallet adapter unless you specifically need this.
 */
export class ZingolibAdapter implements WalletAdapter {
  readonly network: Network;
  constructor(network: Network = "mainnet") {
    this.network = network;
  }
  async deriveDepositAddress(_poolId: string): Promise<DepositInfo> {
    throw new Error("ZingolibAdapter not implemented — prefer the zallet backend.");
  }
  async getPoolBalance(_ref: string): Promise<string> {
    throw new Error("ZingolibAdapter not implemented — prefer the zallet backend.");
  }
  async send(_req: DispenseRequest): Promise<DispenseResult> {
    throw new Error("ZingolibAdapter not implemented — prefer the zallet backend.");
  }
  async sendMany(_req: BatchDispenseRequest): Promise<DispenseResult> {
    throw new Error("ZingolibAdapter not implemented — prefer the zallet backend.");
  }
}
ZC_3cc3885daa
echo '  wrote src/wallet/zingolib.ts'
mkdir -p "src/worker"
cat > "src/worker/dispenser.ts" << 'ZC_91bf126d3a'
import "dotenv/config";
import { db } from "@/lib/db";
import { provisionPool, nextProvisioningPoolId } from "@/domain/pools";
import { drainClaimBatch, drainPayoutBatch, recoverInflight } from "@/domain/dispatch";

/**
 * Dispenser worker — the single most important piece of the backend.
 *
 * A single Zcash wallet CANNOT send concurrently: parallel sends race on note
 * selection and get stuck. So nothing is sent inside the HTTP request — rows
 * land as 'queued' and THIS worker drains them, one batch at a time.
 *
 * Each batch pays MANY recipients in ONE transaction (wallet.sendMany): one fee,
 * one confirmation for up to BATCH_MAX recipients (ZIP-317-efficient). Both the
 * claim queue and organizer payout batches flow through the same path.
 *
 * Run it as its own process (`npm run worker`), separate from the web tier, so
 * the wallet/keys live outside anything exposed to public traffic.
 */

const POLL_MS = 1500;
let running = true;

async function provisionNext(): Promise<boolean> {
  const poolId = await nextProvisioningPoolId();
  if (!poolId) return false;
  const res = await provisionPool(poolId);
  if (res.ok) console.log(`[dispenser] provisioned pool ${poolId}`);
  else console.error(`[dispenser] provision FAILED ${poolId}: ${res.error}`);
  return true;
}

async function loop() {
  console.log(
    `[dispenser] up. backend=${process.env.WALLET_BACKEND || "mock"} network=${process.env.WALLET_NETWORK || "regtest"} batchMax=${process.env.BATCH_MAX || 25}`
  );
  while (running) {
    let worked = false;
    try {
      // Provision new pools first (quickly claimable), then pay out, then claims.
      const provisioned = await provisionNext();

      const payout = await drainPayoutBatch();
      if (payout && payout.count > 0)
        console.log(`[dispenser] payout batch: ${payout.count} recipient(s) on pool ${payout.poolId} -> ${payout.txid}`);

      const claims = await drainClaimBatch();
      if (claims && claims.count > 0)
        console.log(`[dispenser] claim batch: ${claims.count} claim(s) on pool ${claims.poolId} -> ${claims.txid}`);

      worked = provisioned || !!payout || !!claims;
    } catch (e) {
      console.error("[dispenser] loop error:", e);
    }
    if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

process.on("SIGINT", () => { running = false; console.log("\n[dispenser] shutting down"); });
process.on("SIGTERM", () => { running = false; });

// Recover rows/pools orphaned mid-flight by a crash, then run.
(async () => {
  await recoverInflight();
  await db().execute(`UPDATE pools SET status='provisioning' WHERE status='provisioning_inflight'`);
  await loop();
  process.exit(0);
})();
ZC_91bf126d3a
echo '  wrote src/worker/dispenser.ts'
echo ""; echo "Done. Next:"
echo "  1) local DB:   rm -f local.db && npm run db:init"
echo "  2) Turso:      npm run db:init   (additive — adds payout + quiz tables, nothing dropped)"
echo "  3) seed quizzes (optional, once): npm run seed:quizzes"
echo "  4) verify:     npx tsc --noEmit && npx tsx src/scripts/test-quiz.ts && npx tsx src/scripts/test-batch.ts"
echo "  5) commit & push; Railway auto-deploys web + worker"
