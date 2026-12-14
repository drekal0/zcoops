# zingo-sidecar

The zcoops hot wallet: a [zingolib](https://github.com/zingolabs/zingolib) light
wallet behind a small authenticated HTTP API. zingolib has no Node binding, so the
wallet lives here, next to the zcoops worker; the worker's `ZingolibAdapter`
(`src/wallet/zingolib.ts`) speaks to it over HTTP.

**Verified against zingolib rev `fe4d49e` (v8.0.0) with Rust 1.97:** compiles,
links, 15 API tests pass. Live-chain behaviour (sync, account creation, sends)
must be exercised on testnet on your host — see `docs/real-wallet.md`.

## Model

- **One seed, one ZIP-32 account per pool.** Account 0 is your treasury; each
  pool gets the next account (`create_account`) and an Orchard+Sapling address.
  The wallet itself keeps pools' funds apart; zcoops' ledger is a second guard.
- **Deposits are attributed by account** — every received note carries the
  account that decrypted it and its scope (external = deposit, internal = change).
- **Broadcast route: nakednet.** Built without zingolib's `nym` feature, so every
  transaction goes straight to `ZINGO_SERVER`, which sees this host's IP. Fine
  for a faucet operator; if you need sender-IP privacy, that's a Nym build.

## Exactly-once sends

zingolib separates **signing** from **broadcasting**, and the sidecar journals
between them (`send-journal.jsonl`, fsync'd on every change):

| journal state | meaning | recovery |
|---|---|---|
| `building` | about to sign | find a signed tx paying exactly these recipients; else (after a grace period) nothing went out |
| `calculated` | signed, txid recorded | ask the wallet: mempool/confirmed → sent · still calculated → **rebroadcast the same signed tx** · failed/expired → safe to retry |
| `sent` | broadcast accepted | — |
| `not_sent` | definitely nothing went out | a retry may build a fresh tx |

A payment is never built twice while an earlier signed transaction could still
land. Rebroadcasting the same bytes can't double-pay: same txid, same nullifiers.

## API

All routes require `Authorization: Bearer $ZINGO_SIDECAR_TOKEN`.

| route | |
|---|---|
| `GET /status` | `{synced, scanned_height, accounts, transmit}` |
| `GET /balance?account=N` | `{spendable_zat, total_zat, unconfirmed_zat}` (omit `account` for the wallet) |
| `POST /address {label}` | `{account, address}` — new pool account; idempotent per label |
| `GET /received?from_height=N` | `{tip_height, notes:[{txid, output_index, value_pool, value_zat, height, account, scope}]}` — `tip_height` is the **fully scanned** height |
| `POST /send {idempotency_key, account, recipients:[{address, amount_zat}]}` | `200 {txid, txids, fee_zat}` · `422` not sent, permanent · `503` not sent, retry · `409` outcome unknown — do **not** resend |
| `GET /send/{key}` | `200 {state:"sent",txid}` · `200 {state:"unknown"}` · `404` nothing went out |

## Configuration

| env | default | |
|---|---|---|
| `ZINGO_SIDECAR_TOKEN` | — | **required**, 32+ chars (`openssl rand -hex 32`) |
| `ZINGO_SERVER` | — | **required** light server, e.g. `https://testnet.zec.rocks:443` / `https://eu.zec.rocks:443` |
| `ZINGO_CHAIN` | `test` | `main` \| `test` \| `regtest` |
| `ZINGO_SEED` | — | BIP39 phrase, **first run only** (creates the wallet file). Back it up offline. Remove it from the env after the first start. |
| `ZINGO_BIRTHDAY` | `0` | first run only: a block height just before the wallet's first funding |
| `ZINGO_DATA_DIR` | `./zingo-data` | wallet file, send journal, pool map — **must be persistent** |
| `ZINGO_PARAMS_DIR` | `./zcash-params` | `sapling-spend.params`, `sapling-output.params` |
| `ZINGO_LISTEN` | `127.0.0.1:8787` | non-loopback needs `ZINGO_ALLOW_NON_LOCAL=1` (private networks only) |
| `ZINGO_TRANSMIT` | `nakednet` | the only route this build supports; stated explicitly on purpose |
| `ZINGO_MIN_CONF` | `3` | confirmations before notes are spendable (first run) |
| `ZINGO_SYNC_EVERY_SECS` | `20` | sync-session poll interval |
| `ZINGO_BUILDING_GRACE_SECS` | `300` | before an interrupted `building` send may resolve to "nothing went out" |
| `ZINGO_BACKEND` | `zingo` | `fake` = in-memory, for local UI work only |

## Develop

```bash
cargo test --no-default-features        # API + exactly-once suite (fake backend, fast)
cargo check                             # type-check the zingolib backend
ZINGO_BACKEND=fake ZINGO_SIDECAR_TOKEN=$(openssl rand -hex 32) cargo run --no-default-features
```

Bumping zingolib: change the `rev` in `Cargo.toml`, `cargo update -p zingolib`,
then `cargo check` — its API moves between versions (the module docs in
`src/zingo.rs` list exactly which calls are used).
