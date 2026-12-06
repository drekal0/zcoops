# Deploy to Vercel (serverless, Cron-driven dispatch)

zcoops is two things: a **Next.js web app** (perfect for Vercel) and a
**dispatch loop** that actually sends the Zcash. Vercel has no always-on
process, so the loop runs as a **scheduled drain** instead: a cron pings
`/api/cron/drain`, which runs one bounded `dispatchTick()`.

A single Zcash wallet cannot send concurrently, so `dispatchTick()` takes a
**global lease-lock** (`dispatch_lock` table) before sending. Overlapping cron
ticks — or a Railway worker still running mid-cutover — are serialized by that
lock, so nothing double-pays and no two sends race on the same wallet.

> **Wallet backend note.** This serverless model is designed for
> `WALLET_BACKEND=mock` and is safe for any backend thanks to the lock, but a
> real wallet daemon (`zallet`) still needs an always-on host for the daemon
> itself — Vercel can't hold a synced node. If/when you go to a real backend,
> keep the always-on `npm run worker` for sends and use Vercel only for the web.

## 1. Import the project

1. Vercel dashboard → **Add New → Project** → import `drekal0/zcoops`.
2. Framework preset: **Next.js** (auto-detected from `vercel.json`).
3. Build command `next build`, output auto. No root changes needed.

## 2. Environment variables

Set these in **Project → Settings → Environment Variables** (Production +
Preview). Values that are secrets you paste yourself.

| Variable | Value |
|---|---|
| `TURSO_DATABASE_URL` | your `libsql://…` URL |
| `TURSO_AUTH_TOKEN` | your Turso token |
| `WALLET_BACKEND` | `mock` |
| `WALLET_NETWORK` | `testnet` (or `mainnet` when live) |
| `HASH_SALT` | a long random string |
| `ADMIN_TOKEN` | a long random string |
| `BATCH_MAX` | `25` |
| `CRON_SECRET` | a long random string — authorizes the drain endpoint |
| `TURNSTILE_SECRET` / `NEXT_PUBLIC_TURNSTILE_SITEKEY` | only if you use the captcha |

The Turso DB already has every table (run `npm run db:init` once against it if
you haven't — it's additive, `CREATE TABLE IF NOT EXISTS`, and adds
`dispatch_lock`).

## 3. Pick a scheduler

The endpoint is `POST /api/cron/drain`, authorized by `CRON_SECRET`
(`Authorization: Bearer <secret>` or `x-cron-key: <secret>`). Choose one:

**A. GitHub Actions — free, repo-native (default).** `.github/workflows/drain.yml`
pings the endpoint every ~5 min. Add two repo secrets (Settings → Secrets and
variables → Actions):
- `DRAIN_URL` = `https://<your-domain>/api/cron/drain`
- `CRON_SECRET` = same value as in Vercel

GitHub's scheduled minimum is ~5 min and can be delayed under load — fine for a
community faucet, but claims aren't instant.

**B. cron-job.org — free, ~1 min cadence.** Create a job: POST to
`https://<your-domain>/api/cron/drain`, add header `x-cron-key: <CRON_SECRET>`,
interval 1 minute. Tighter than GitHub, still free.

**C. Vercel Cron — needs Pro ($20/mo).** Add to `vercel.json`:
```json
"crons": [{ "path": "/api/cron/drain", "schedule": "* * * * *" }]
```
Vercel sends the Bearer token automatically. **Do not add this block on the
Hobby plan** — Hobby only allows one cron per day and the deploy will be
rejected. Use A or B on Hobby.

## 4. Custom domain

Project → **Settings → Domains** → add your domain, set the DNS records Vercel
shows (apex `A`/`ALIAS` or a `CNAME` for a subdomain). TLS is automatic. Update
`DRAIN_URL` (and any captcha site config) to the new domain afterward.

## 5. Cutover from Railway

1. Deploy to Vercel and confirm the site loads.
2. Point your domain at Vercel.
3. Enable the scheduler (A/B/C) and watch a drain succeed
   (`curl -fsS -X POST https://<domain>/api/cron/drain -H "x-cron-key: <secret>"`
   returns `{"ok":true,...}`).
4. **Stop the Railway worker** (and the Railway web service). The lock makes it
   safe to leave the worker running during the overlap, but once Vercel is
   draining you don't need it.

## Cost summary

- **Hobby (free):** web + GitHub Actions or cron-job.org scheduler. $0.
- **Pro ($20/mo):** native per-minute Vercel Cron, higher function limits,
  commercial use. Worth it only if you need sub-5-minute claim latency on
  Vercel-native cron.
