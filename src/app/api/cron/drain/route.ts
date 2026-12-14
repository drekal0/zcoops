import { NextRequest, NextResponse } from "next/server";
import { dispatchTick } from "@/domain/dispatch";

/**
 * Cron drain endpoint — the serverless replacement for the always-on worker.
 *
 * A scheduler (Vercel Cron on Pro, or any external pinger / GitHub Action on
 * the free tier) hits this on an interval. Each hit runs ONE bounded dispatch
 * tick: provision a pool, drain one payout batch, drain one claim batch. The
 * global dispatch lock inside dispatchTick keeps it single-flight even if ticks
 * overlap or a Railway worker is still running during cutover.
 *
 * Auth: set CRON_SECRET. Vercel Cron sends `Authorization: Bearer <secret>`
 * automatically. External pingers send `x-cron-key: <secret>` (preferred) or
 * `?key=<secret>` (handy for a quick manual curl, but it can land in logs).
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // libSQL client needs Node, not the edge runtime
export const maxDuration = 60; // seconds; must stay below dispatch LEASE_SECONDS (90)

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET || "";
  if (!secret) return false; // fail closed: no secret configured, no drains
  const bearer = req.headers.get("authorization");
  if (bearer && bearer === `Bearer ${secret}`) return true;
  const header = req.headers.get("x-cron-key");
  if (header && header === secret) return true;
  const qp = req.nextUrl.searchParams.get("key");
  return qp === secret;
}

async function handle(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const holder = `cron-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const r = await dispatchTick(holder);
    if (r.skipped) {
      return NextResponse.json({ ok: true, skipped: r.skipped });
    }
    return NextResponse.json({
      ok: true,
      provisioned: r.provisioned,
      payout: r.payout ? { poolId: r.payout.poolId, count: r.payout.count, txid: r.payout.txid } : null,
      claims: r.claims ? { poolId: r.claims.poolId, count: r.claims.count, txid: r.claims.txid } : null,
      deposits: r.deposits ? { credited: r.deposits.credited, tip: r.deposits.tipHeight } : null,
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: String(e?.message ?? e).slice(0, 300) },
      { status: 500 }
    );
  }
}

export const GET = handle;
export const POST = handle;
