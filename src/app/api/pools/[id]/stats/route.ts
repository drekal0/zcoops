import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/domain/pools";
import { poolStats, recentClaims } from "@/domain/claims";
import { codeStats } from "@/domain/codes";
import { getGatingQuiz } from "@/domain/quizzes";
import { isAdmin, manageKeyFromReq } from "@/lib/http";
import { verifyManageKey } from "@/domain/pools";
import { fundingView } from "@/domain/ledger";
import { memoBytes, renderMemo, MEMO_MAX_BYTES } from "@/domain/memo";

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
      claim_mode: pool.claim_mode, status: pool.status, created_at: pool.created_at,
      tag: pool.tag ?? null, // public: it's the short claim link
    },
    stats: { ...stats, remaining },
    codes,
  };

  // Public: only THAT a note is included, never its text. Organizers may put
  // things meant for claimants alone in a memo (a prize code, a link).
  const note = renderMemo(pool.claim_memo, { pool: pool.name, amount: pool.amount_per_claim });
  body.pool.has_claim_note = !!note;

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
    body.funding = await fundingView(pool.id);
    body.access = { tag: pool.tag ?? null, pin_set: !!pool.pin_hash };
    body.memo = {
      template: pool.claim_memo ?? "",
      rendered: note,
      bytes: note ? memoBytes(note) : 0,
      max: MEMO_MAX_BYTES,
    };
  }
  return NextResponse.json(body);
}
