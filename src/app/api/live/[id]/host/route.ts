import { NextRequest, NextResponse } from "next/server";
import { hostAct, hostView, type HostAction } from "@/domain/live";

export const dynamic = "force-dynamic";
const key = (req: NextRequest) => req.headers.get("x-host-key") || "";

// GET  /api/live/:id/host   (header x-host-key) -> what the host screen draws
// POST /api/live/:id/host   (header x-host-key) {action, playerId?}
//   start | reveal | scores | next | end | lock | unlock | kick
//   settings {timeLimit?: seconds | null (lobby only), nextDelay?: seconds, 0 = press Next,
//             rewardRule?: sharing formula (lobby only, prize games; see domain/rewards.ts)}
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const v = await hostView(params.id, key(req));
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: v.status });
  return NextResponse.json(v, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const r = await hostAct(params.id, key(req), body?.action as HostAction, {
    playerId: body?.playerId,
    qIndex: body?.qIndex == null ? undefined : Number(body.qIndex),
    timeLimit: body?.timeLimit === undefined ? undefined : body.timeLimit === null ? null : Number(body.timeLimit),
    nextDelay: body?.nextDelay === undefined ? undefined : Number(body.nextDelay),
    rewardRule: body?.rewardRule,
  });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(r);
}
