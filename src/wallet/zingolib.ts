import { config } from "@/lib/config";
import { fromZat, toZat } from "@/lib/zat";
import {
  WalletSendError,
  type WalletAdapter, type Network, type DepositInfo, type DispenseRequest,
  type DispenseResult, type BatchDispenseRequest, type ReceivedNote, type SendLookup,
} from "./adapter";

/**
 * ZingolibAdapter — the real backend. Talks to the zingolib sidecar
 * (sidecar/zingo-sidecar, Rust) over a small authenticated HTTP API. zingolib
 * has no Node binding, so the wallet lives in that sidecar on the always-on
 * worker host; this class only speaks HTTP.
 *
 * Model: one seed, one ZIP-32 account per pool. `ref` = "a:<account index>".
 * Account 0 is the operator's treasury; pools are accounts 1, 2, 3, ...
 *
 * Sidecar contract (amounts in zatoshis, Bearer auth) — see the sidecar README:
 *   GET  /status
 *   GET  /balance?account=N            -> { spendable_zat, total_zat, unconfirmed_zat }
 *   POST /address {label}              -> { account, address }  (idempotent per label)
 *   GET  /received?from_height=N       -> { tip_height, notes:[{txid, output_index,
 *                                           value_pool, value_zat, height, account, scope}] }
 *   POST /send {idempotency_key, account, recipients:[{address, amount_zat, memo?}]}
 *        200 {txid, fee_zat} | 422 not_sent (permanent) | 503 not_sent | 409 unknown
 *   GET  /send/:key                    -> 200 {state:"sent",txid,fee_zat} | 200 {state:"unknown"} | 404
 */

const refFor = (account: number | string) => `a:${account}`;

function accountOf(ref: string): number {
  const m = /^a:(\d+)$/.exec(ref || "");
  if (!m) throw new WalletSendError(`not a zingolib pool account ref: "${ref}"`, "not_sent", true);
  return Number(m[1]);
}

function connectFailure(e: any): boolean {
  // The request never reached the sidecar — nothing could have been sent.
  const code = e?.cause?.code || e?.code;
  return code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EHOSTUNREACH";
}

export class ZingolibAdapter implements WalletAdapter {
  readonly network: Network;
  constructor(network: Network = "testnet") {
    this.network = network;
  }

  private async req(path: string, init: RequestInit = {}, timeoutMs = config.zingo.timeoutMs): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(`${config.zingo.sidecarUrl}${path}`, {
        ...init,
        signal: ctrl.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.zingo.token}`,
          ...(init.headers || {}),
        },
      });
    } finally {
      clearTimeout(t);
    }
  }

  private async json<T>(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
    const res = await this.req(path, init, timeoutMs);
    if (!res.ok) throw new Error(`zingo sidecar ${path} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as T;
  }

  async deriveDepositAddress(poolId: string): Promise<DepositInfo> {
    // Creating an account restarts the sidecar's sync so the new account is
    // scanned from the next block — give it the long budget. Idempotent per
    // label, so a retried provisioning reuses the same account.
    const r = await this.json<{ account: number; address: string }>(
      "/address",
      { method: "POST", body: JSON.stringify({ label: poolId }) },
      config.zingo.sendTimeoutMs
    );
    if (!r.address || r.account === undefined || r.account < 1) throw new Error("sidecar /address returned no pool account");
    return { address: r.address, ref: refFor(r.account) };
  }

  async getPoolBalance(ref: string): Promise<string> {
    const r = await this.json<{ total_zat: number | string }>(`/balance?account=${accountOf(ref)}`);
    return fromZat(BigInt(r.total_zat));
  }

  async getWalletSpendable(ref?: string): Promise<string> {
    const q = ref ? `?account=${accountOf(ref)}` : "";
    const r = await this.json<{ spendable_zat: number | string }>(`/balance${q}`);
    return fromZat(BigInt(r.spendable_zat));
  }

  async listReceived(fromHeight: number): Promise<{ tipHeight: number; notes: ReceivedNote[] }> {
    const r = await this.json<{ tip_height: number; notes: any[] }>(
      `/received?from_height=${Math.max(0, Math.floor(fromHeight))}`
    );
    const notes: ReceivedNote[] = (r.notes || []).map((n) => ({
      txid: String(n.txid),
      outputIndex: Number(n.output_index),
      valuePool: n.value_pool,
      amount: fromZat(BigInt(n.value_zat)),
      height: Number(n.height ?? 0),
      ref: refFor(n.account),
      scope: n.scope === "external" ? "external" : "internal",
    }));
    return { tipHeight: Number(r.tip_height), notes };
  }

  async send(req: DispenseRequest): Promise<DispenseResult> {
    return this.sendMany({
      poolId: req.poolId, fromRef: req.fromRef, fromAddress: req.fromAddress,
      recipients: [{ toAddress: req.toAddress, amount: req.amount }],
      idempotencyKey: req.idempotencyKey,
    });
  }

  async sendMany(req: BatchDispenseRequest): Promise<DispenseResult> {
    if (!req.recipients.length) throw new WalletSendError("empty recipient list", "not_sent", true);
    if (!req.idempotencyKey) throw new WalletSendError("idempotencyKey is required for real sends", "not_sent", true);
    const account = accountOf(req.fromRef);

    let res: Response;
    try {
      res = await this.req("/send", {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: req.idempotencyKey,
          account,
          recipients: req.recipients.map((r) => ({
            address: r.toAddress,
            amount_zat: toZat(r.amount).toString(),
            ...(r.memo ? { memo: r.memo } : {}),
          })),
        }),
      }, config.zingo.sendTimeoutMs);
    } catch (e: any) {
      if (connectFailure(e)) throw new WalletSendError(`sidecar unreachable: ${e?.cause?.code || e?.message}`, "not_sent");
      // Timeout / dropped connection: the request may have been processed.
      throw new WalletSendError(`send outcome unknown: ${e?.name === "AbortError" ? "timed out" : e?.message}`, "unknown");
    }

    const body: any = await res.json().catch(() => ({}));
    if (res.ok && body.txid) return { txid: String(body.txid), feeZat: body.fee_zat != null ? Number(body.fee_zat) : undefined };

    const msg = String(body.error || body.state || `HTTP ${res.status}`).slice(0, 300);
    if (res.status === 422 || res.status === 400) throw new WalletSendError(msg, "not_sent", body.permanent !== false);
    if (res.status === 503 || res.status === 429 || res.status === 423 || res.status === 401 || res.status === 403)
      throw new WalletSendError(msg, "not_sent");
    // 409 (outcome unknown) and anything else: it may have gone out.
    throw new WalletSendError(msg, "unknown");
  }

  async lookupSend(idempotencyKey: string): Promise<SendLookup> {
    const res = await this.req(`/send/${encodeURIComponent(idempotencyKey)}`);
    if (res.status === 404) return { state: "not_found" };
    if (!res.ok) return { state: "unknown" };
    const b: any = await res.json().catch(() => ({}));
    if (b.state === "sent" && b.txid)
      return { state: "sent", txid: String(b.txid), feeZat: b.fee_zat != null ? Number(b.fee_zat) : undefined };
    return { state: "unknown" };
  }
}
