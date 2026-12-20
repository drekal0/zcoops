//! The wallet seam. `api.rs` speaks HTTP and enforces exactly-once; a `Backend`
//! does the wallet work. `zingo::ZingoBackend` is the real one (zingolib);
//! `fake::FakeBackend` is in-memory for tests and local UI work.
//!
//! Model: ONE wallet seed, ONE ZIP-32 account per pool. Account 0 is the
//! operator's own (treasury / top-ups); pools get accounts 1, 2, 3, ...

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

/// One output of a payment. Amounts are always integer zatoshis.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Recipient {
    pub address: String,
    pub amount_zat: u64,
    /// Optional text memo (UTF-8, at most 512 bytes). Attached only when the
    /// address can receive memos (shielded); transparent-only recipients are
    /// paid without it. Older journal entries have no memo field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memo: Option<String>,
}

/// The ZIP-302 memo field is 512 bytes.
pub const MEMO_MAX_BYTES: usize = 512;

#[derive(Debug, Serialize)]
pub struct Status {
    /// The current sync session has scanned every range.
    pub synced: bool,
    /// Every block at or below this height has been fully scanned.
    pub scanned_height: u32,
    /// Accounts in the wallet (account 0 + one per pool).
    pub accounts: u32,
    /// How transactions are broadcast ("nakednet" = straight to the light server).
    pub transmit: String,
}

#[derive(Debug, Serialize)]
pub struct NewAccount {
    pub account: u32,
    pub address: String,
}

#[derive(Debug, Serialize, Default, Clone, Copy)]
pub struct Balance {
    pub spendable_zat: u64,
    pub total_zat: u64,
    pub unconfirmed_zat: u64,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReceivedNote {
    pub txid: String,
    pub output_index: u32,
    pub value_pool: String,
    pub value_zat: u64,
    pub height: u32,
    pub account: u32,
    /// "external" = paid to one of our addresses; "internal" = change / self-send.
    pub scope: String,
}

#[derive(Debug, Serialize)]
pub struct Received {
    /// The wallet's fully scanned height — NOT the chain tip. Callers compute
    /// confirmations and advance cursors against this, so a deposit in a block
    /// the wallet hasn't scanned yet can never be skipped.
    pub tip_height: u32,
    pub notes: Vec<ReceivedNote>,
}

/// A payment built and signed, but not broadcast.
#[derive(Debug, Clone)]
pub struct Prepared {
    pub txids: Vec<String>,
    pub fee_zat: Option<u64>,
}

/// The wallet's view of a transaction it created.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TxState {
    /// Signed, never broadcast — safe to broadcast (again).
    Calculated,
    /// Broadcast, not yet seen in the mempool.
    Transmitted,
    Mempool,
    Confirmed,
    /// Rejected or expired — can never be mined.
    Failed,
    /// The wallet doesn't know this txid.
    Unknown,
}

#[derive(Debug)]
pub enum PrepareError {
    /// Will never succeed as asked (bad address, bad amount).
    Permanent(String),
    /// Nothing was signed or sent; may succeed later (funds, sync, change).
    Retryable(String),
}

#[async_trait]
pub trait Backend: Send + Sync + 'static {
    async fn status(&self) -> anyhow::Result<Status>;

    /// Create the next ZIP-32 account and return it with a shielded address.
    /// Must persist the wallet and ensure the account is scanned from the next
    /// block on before returning, so no deposit to it can be missed.
    async fn create_pool_account(&self, label: &str) -> anyhow::Result<NewAccount>;

    /// One account, or the whole wallet when `account` is None.
    async fn balance(&self, account: Option<u32>) -> anyhow::Result<Balance>;

    async fn received(&self, from_height: u32) -> anyhow::Result<Received>;

    /// Build and sign a payment from `account` — NO broadcast. The signed
    /// transaction(s) must be persisted before this returns.
    async fn prepare(&self, account: u32, recipients: &[Recipient]) -> Result<Prepared, PrepareError>;

    /// Broadcast previously prepared transactions. Re-broadcasting the same
    /// signed bytes is safe: same txid, same nullifiers, it cannot pay twice.
    async fn broadcast(&self, txids: &[String]) -> anyhow::Result<()>;

    async fn tx_state(&self, txid: &str) -> anyhow::Result<TxState>;

    /// A transaction `account` created at/after `since_unix` that pays exactly
    /// `recipients`. Used only to recover a send whose txid never reached the
    /// journal (crash between signing and journaling).
    async fn find_payment(
        &self,
        account: u32,
        recipients: &[Recipient],
        since_unix: u64,
    ) -> anyhow::Result<Option<(String, TxState)>>;
}
