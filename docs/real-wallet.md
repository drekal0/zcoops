# Real wallet runbook (zingolib, one account per pool)

How zcoops moves from the `mock` backend to real ZEC. Do **Phase 1 (testnet, in
your Codespace)** end to end before touching production.

## How it fits together

```
Vercel (web + API)              worker host (always-on: Railway / VPS)
  WALLET_BACKEND=zingolib          worker  (Dockerfile.worker)
  DISPATCH_ENABLED=false             WALLET_BACKEND=zingolib, DISPATCH_ENABLED=true
  - takes claims, checks the           |  HTTP, private network, Bearer token
    pool ledger, never sends           v
                                   zingo-sidecar (sidecar/zingo-sidecar)
            \                        zingolib wallet: 1 seed, 1 account per pool
             \___ Turso DB ___/      volume /data: wallet file + send journal
```

- **One seed, one ZIP-32 account per pool** (account 0 = your treasury). The
  wallet keeps pools' funds apart; zcoops' ledger (deposits credited from the
  chain − sends − fees) is a second, independent guard. A batch is paid only if
  both agree.
- **Exactly-once:** zcoops journals every send before calling the wallet, and
  the sidecar journals between signing and broadcasting. A timed-out or crashed
  send is resolved by asking the wallet, never by sending again. Ambiguous sends
  are shown on the pool's admin page until settled.
- **Deposits** are credited after `DEPOSIT_MIN_CONF` confirmations (default 6),
  only from external notes to the pool's own account — never change.

> ⚠️ **Never run the mock dispatcher and a real-wallet worker against the same
> database.** The mock would "send" real claims with fake txids. The cutover
> below disables Vercel's dispatch *before* the real worker starts.

## Phase 1 — testnet rehearsal (Codespace, local database)

Nothing here touches production: it uses `file:local.db`.

1. **A dedicated testnet seed.** Create a new wallet in a Zcash wallet you trust
   (testnet mode) or with `zingo-cli`, and write the 24 words down. Never reuse
   a personal seed for a server wallet. Note the current testnet height (any
   testnet explorer) for the birthday.

2. **Build and start the sidecar** (terminal 1; the first build takes a while):
   ```bash
   cd sidecar/zingo-sidecar
   cargo build --release
   mkdir -p params
   curl -fsSL https://download.z.cash/downloads/sapling-spend.params  -o params/sapling-spend.params
   curl -fsSL https://download.z.cash/downloads/sapling-output.params -o params/sapling-output.params
   export ZINGO_SIDECAR_TOKEN=$(openssl rand -hex 32); echo "$ZINGO_SIDECAR_TOKEN" > /tmp/zingo-token
   ZINGO_CHAIN=test \
   ZINGO_SERVER=https://testnet.zec.rocks:443 \
   ZINGO_PARAMS_DIR=./params \
   ZINGO_DATA_DIR=./zingo-data \
   ZINGO_SEED="your testnet words ..." \
   ZINGO_BIRTHDAY=<testnet height minus ~100> \
     ./target/release/zingo-sidecar
   ```
   (Check zec.rocks for the current testnet endpoint if that one doesn't answer.)
   After the first start the wallet file exists — drop `ZINGO_SEED` next time.

3. **Worker + web against a local DB** (terminals 2 and 3):
   ```bash
   export TURSO_DATABASE_URL=file:local.db WALLET_BACKEND=zingolib WALLET_NETWORK=testnet
   export ZINGO_SIDECAR_URL=http://127.0.0.1:8787 ZINGO_SIDECAR_TOKEN=$(cat /tmp/zingo-token)
   npm run db:init && npm run worker      # terminal 2
   npm run dev                            # terminal 3 (same exports)
   ```

4. **Exercise it:**
   - Create a pool → the worker provisions it (sidecar log: `created pool account`).
     Its admin page shows a `utest…` deposit address.
   - Before funding, a claim is refused with *"waiting for funding"*. ✔
   - Send testnet ZEC (TAZ, from a testnet faucet) to the pool's address.
     ~6 blocks later the admin **Funding** panel shows it deposited. ✔
   - Claim → the worker logs a claim batch with a real txid; check it on a
     testnet explorer. The pool's *Paid out* and *Fees* update. ✔
   - Kill the worker mid-send and restart it: the claim settles once, never twice. ✔

## Phase 2 — mainnet cutover (production)

1. **Apply + push** this change, then run `npm run db:init` against Turso (adds
   `pool_deposits`, `deposit_scan`, `pool_fee_debits`, `send_attempts`; additive).
   Vercel keeps running `mock` until step 4, so the push alone changes nothing.

2. **A NEW mainnet seed**, dedicated to this faucet, backed up offline (paper,
   two places). Birthday = current mainnet height. It is a hot wallet: keep only
   what pools need in it.

3. **Railway (same project, private networking):**
   - Service `zingo-sidecar` — root `sidecar/zingo-sidecar`, its Dockerfile.
     **Attach a volume at `/data`.** No public domain. Env:
     `ZINGO_SIDECAR_TOKEN` (32+ chars), `ZINGO_CHAIN=main`,
     `ZINGO_SERVER=https://eu.zec.rocks:443`, `ZINGO_LISTEN=[::]:8787`,
     `ZINGO_ALLOW_NON_LOCAL=1`, and for the first start only `ZINGO_SEED`,
     `ZINGO_BIRTHDAY`. Deploy, wait until its log shows sync caught up, then
     **delete `ZINGO_SEED`** from the variables.
   - Service `worker` — `Dockerfile.worker`, **created but not started yet**. Env:
     your `TURSO_*`, `HASH_SALT` (same as Vercel), `WALLET_BACKEND=zingolib`,
     `WALLET_NETWORK=mainnet`, `ZINGO_SIDECAR_URL=http://zingo-sidecar.railway.internal:8787`,
     `ZINGO_SIDECAR_TOKEN` (same value).

4. **Vercel:** set `WALLET_BACKEND=zingolib`, `WALLET_NETWORK=mainnet`,
   `DISPATCH_ENABLED=false`, then redeploy. From now on Vercel takes claims and
   checks funding but never sends; the GitHub Action's pings return
   `skipped: "disabled"` (remove its secrets whenever you like).

5. **Start the worker.** It provisions pools and drains the queue.

6. **Old mock pools** have fake deposit addresses and can never be funded; they
   now answer *"waiting for funding"*. Create fresh pools for real events.

7. **Smoke test with a tiny amount** (one pool, 0.01 ZEC, one claim) before
   announcing anything.

## Operating it

- **Backups:** the seed recovers every pool's funds. The `/data` volume holds the
  wallet file (rebuildable from the seed by resyncing) and the send journal
  (needed only to settle in-flight sends). Snapshot it.
- **Watch:** the pool admin page (Available / Paid out / Fees, and any
  *unconfirmed outcome* sends), the worker log (`claim batch …`, `credited …`),
  and the sidecar log.
- **Pausing everything:** `DISPATCH_ENABLED=false` on the worker stops all sends;
  funds stay in the wallet. Never "roll back" to `mock` once real money moved.
- **Throughput:** after a batch, that pool's change needs confirmations before
  its next batch (~a few blocks); other pools are unaffected.

## Known limits

- "Sent" means the network accepted the transaction. A transaction that later
  expires unmined isn't re-detected yet (rare with ZIP-317 fees) — a follow-up.
- Broadcasts go straight to the light server (no Nym), which sees the
  sidecar host's IP.
- zingolib's API changes between versions; the sidecar is pinned to `fe4d49e`.
  Bump deliberately and re-run `cargo check`.
