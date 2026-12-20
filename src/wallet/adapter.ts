/**
 * WalletAdapter — the seam between the app and Zcash.
 *
 * Everything above this interface (pools, claims, the queue, analytics) is
 * chain-agnostic and unit-testable against the MockAdapter. Everything
 * chain-specific lives in an implementation. Switching backends is env only.
 *
 * Accounting model (one seed, one ZIP-32 account per pool):
 *   ONE wallet seed. Each pool is its own ZIP-32 account — its own deposit
 *   address, its own notes, its own spend authority — so the WALLET keeps one
 *   pool's funds from ever paying another pool's claims. `ref` is the backend
 *   handle for that account (zingolib: "a:<account index>"; account 0 is the
 *   operator's treasury). On top of that, zcoops keeps its own per-pool ledger
 *   (src/domain/ledger.ts): deposits credited from the chain, minus sends and
 *   fees. Dispatch requires BOTH to agree before paying — two independent guards.
 *
 * Backends that implement `listReceived` turn the ledger on. Backends that
 * don't (the mock) keep the legacy behaviour: no funding enforcement.
 */

export type Network = "regtest" | "testnet" | "mainnet";

/** What the app persists per pool to address the backend later. */
export interface DepositInfo {
  address: string; // the pool's deposit address (shown/funded)
  ref: string;     // opaque backend handle for that address
}

export interface DispenseRequest {
  poolId: string;
  fromRef: string;
  fromAddress: string;
  toAddress: string;
  amount: string;      // ZEC, decimal string
  idempotencyKey?: string;
}

export interface DispenseResult {
  txid: string;
  /** Actual fee paid, when the backend reports it. Debited to the pool. */
  feeZat?: number;
}

/** One output in a batch send. */
export interface BatchRecipient {
  toAddress: string;
  amount: string; // ZEC, decimal string
  /** Text memo (<= 512 UTF-8 bytes). Backends attach it only to shielded receivers. */
  memo?: string;
}

/**
 * A batch send: many outputs in ONE transaction (one fee, one confirmation).
 * `idempotencyKey` is journaled by zcoops before the call and must be recorded
 * by the backend, so a retried or recovered send can be looked up instead of
 * paying again.
 */
export interface BatchDispenseRequest {
  poolId: string;
  fromRef: string;
  fromAddress: string;
  recipients: BatchRecipient[];
  idempotencyKey?: string;
}

/** A note the treasury wallet received. Only `external` notes are deposits. */
export interface ReceivedNote {
  txid: string;
  outputIndex: number;
  valuePool: "sapling" | "orchard" | "ironwood" | "transparent";
  amount: string;   // ZEC decimal string
  height: number;   // mined height (0 or negative = unmined)
  ref: string;      // which of our addresses received it (matches pools.wallet_ref)
  scope: "external" | "internal"; // internal = change / self-send, never a deposit
}

/** What the backend knows about a journaled send. */
export interface SendLookup {
  state: "sent" | "not_found" | "unknown";
  txid?: string;
  feeZat?: number;
}

/**
 * Thrown by sendMany when the outcome is known well enough to act on:
 *   not_sent — the transaction definitely did not go out (safe to retry later).
 *              `permanent` marks errors that will never succeed (rows fail).
 *   unknown  — it may have gone out (timeout, dropped connection, server error).
 *              NEVER retried blindly; resolved via lookupSend or by a human.
 * Any other thrown error is treated as `unknown`.
 */
export class WalletSendError extends Error {
  constructor(
    message: string,
    public readonly kind: "not_sent" | "unknown",
    public readonly permanent = false
  ) {
    super(message);
    this.name = "WalletSendError";
  }
}

export interface WalletAdapter {
  readonly network: Network;

  /** Provision a pool's deposit address and return it + its backend ref. */
  deriveDepositAddress(poolId: string): Promise<DepositInfo>;

  /**
   * @deprecated Per-pool balance lives in the ledger (domain/ledger.ts) for
   * shared-treasury backends. Kept for the legacy per-account backends.
   */
  getPoolBalance(ref: string): Promise<string>;

  /** Send one payment. Dispatch guarantees single-flight (one send at a time). */
  send(req: DispenseRequest): Promise<DispenseResult>;

  /** Pay many recipients in one transaction. Same single-flight guarantee. */
  sendMany(req: BatchDispenseRequest): Promise<DispenseResult>;

  // --- Optional capabilities (presence switches features on) -----------------

  /** Chain tip + notes received at or after `fromHeight`. Enables the deposit ledger. */
  listReceived?(fromHeight: number): Promise<{ tipHeight: number; notes: ReceivedNote[] }>;

  /**
   * Funds spendable right now, in ZEC (excludes unconfirmed change) — for one
   * pool's account when `ref` is given, else the whole wallet.
   */
  getWalletSpendable?(ref?: string): Promise<string>;

  /** Resolve a journaled send by its idempotency key (exactly-once recovery). */
  lookupSend?(idempotencyKey: string): Promise<SendLookup>;
}
