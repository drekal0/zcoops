//! HTTP API + exactly-once send logic. Every route requires
//! `Authorization: Bearer <ZINGO_SIDECAR_TOKEN>` (constant-time compare).
//!
//!   GET  /status
//!   GET  /balance?account=N            (omit account for the whole wallet)
//!   POST /address {label}              -> new pool account + shielded address
//!                                         (idempotent per label)
//!   GET  /received?from_height=N
//!   POST /send {idempotency_key, account, recipients:[{address, amount_zat, memo?}]}
//!        200 {txid, txids, fee_zat}           broadcast accepted
//!        422 {state:"not_sent", permanent:true} will never succeed as asked
//!        503 {state:"not_sent"}                nothing went out, retry later
//!        409 {state:"unknown"}                 may have gone out, do NOT resend
//!   GET  /send/{key}  200 {state:"sent",txid} | 200 {state:"unknown"} | 404 not_found

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Path, Query, Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::json;
use subtle::ConstantTimeEq;
use tokio::sync::Mutex;

use crate::backend::{Backend, MEMO_MAX_BYTES, PrepareError, Recipient, TxState};
use crate::journal::{Entry, EntryState, Journal};

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct PoolAccount {
    account: u32,
    address: String,
}

pub struct AppState {
    pub backend: Arc<dyn Backend>,
    pub journal: Journal,
    token: String,
    /// One wallet operation that moves money at a time (sends, recovery).
    send_lock: Mutex<()>,
    /// Pool label -> account, so a retried provisioning call reuses the account.
    labels: Mutex<HashMap<String, PoolAccount>>,
    labels_path: PathBuf,
    /// How long an interrupted `building` entry waits before recovery may
    /// conclude nothing was signed.
    building_grace_secs: u64,
}

impl AppState {
    pub fn new(
        backend: Arc<dyn Backend>,
        journal: Journal,
        labels_path: PathBuf,
        token: String,
        building_grace_secs: u64,
    ) -> anyhow::Result<Self> {
        let labels = if labels_path.exists() {
            serde_json::from_slice(&std::fs::read(&labels_path)?)?
        } else {
            HashMap::new()
        };
        Ok(Self {
            backend,
            journal,
            token,
            send_lock: Mutex::new(()),
            labels: Mutex::new(labels),
            labels_path,
            building_grace_secs,
        })
    }
}

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/status", get(status))
        .route("/balance", get(balance))
        .route("/address", post(address))
        .route("/received", get(received))
        .route("/send", post(send))
        .route("/send/{key}", get(lookup))
        .route_layer(middleware::from_fn_with_state(state.clone(), auth))
        .with_state(state)
}

async fn auth(State(s): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    let presented = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    let ok = match presented {
        Some(t) => !s.token.is_empty() && bool::from(t.as_bytes().ct_eq(s.token.as_bytes())),
        None => false,
    };
    if !ok {
        return reply(StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    }
    next.run(req).await
}

fn reply(code: StatusCode, v: serde_json::Value) -> Response {
    (code, Json(v)).into_response()
}
fn not_sent_permanent(msg: impl Into<String>) -> Response {
    reply(StatusCode::UNPROCESSABLE_ENTITY, json!({ "state": "not_sent", "permanent": true, "error": msg.into() }))
}
fn not_sent_retry(msg: impl Into<String>) -> Response {
    reply(StatusCode::SERVICE_UNAVAILABLE, json!({ "state": "not_sent", "permanent": false, "error": msg.into() }))
}
fn unknown(msg: Option<String>) -> Response {
    reply(StatusCode::CONFLICT, json!({ "state": "unknown", "error": msg }))
}
fn sent(e: &Entry) -> Response {
    reply(StatusCode::OK, json!({ "state": "sent", "txid": e.txids.first(), "txids": e.txids, "fee_zat": e.fee_zat }))
}
fn internal(err: anyhow::Error) -> Response {
    tracing::error!("{err:#}");
    reply(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": format!("{err:#}") }))
}

// --- read-only routes ---------------------------------------------------------

async fn status(State(s): State<Arc<AppState>>) -> Response {
    match s.backend.status().await {
        Ok(st) => reply(StatusCode::OK, serde_json::to_value(st).unwrap_or_default()),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
struct BalanceQ {
    account: Option<u32>,
}
async fn balance(State(s): State<Arc<AppState>>, Query(q): Query<BalanceQ>) -> Response {
    match s.backend.balance(q.account).await {
        Ok(b) => reply(StatusCode::OK, serde_json::to_value(b).unwrap_or_default()),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
struct ReceivedQ {
    #[serde(default)]
    from_height: u32,
}
async fn received(State(s): State<Arc<AppState>>, Query(q): Query<ReceivedQ>) -> Response {
    match s.backend.received(q.from_height).await {
        Ok(r) => reply(StatusCode::OK, serde_json::to_value(r).unwrap_or_default()),
        Err(e) => internal(e),
    }
}

// --- provisioning ---------------------------------------------------------------

#[derive(Deserialize, Default)]
struct AddressReq {
    #[serde(default)]
    label: String,
}
async fn address(State(s): State<Arc<AppState>>, body: Bytes) -> Response {
    let req: AddressReq = if body.is_empty() {
        AddressReq::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(r) => r,
            Err(e) => return reply(StatusCode::BAD_REQUEST, json!({ "error": e.to_string() })),
        }
    };
    let mut labels = s.labels.lock().await;
    if !req.label.is_empty() {
        if let Some(existing) = labels.get(&req.label) {
            return reply(StatusCode::OK, json!({ "account": existing.account, "address": existing.address }));
        }
    }
    match s.backend.create_pool_account(&req.label).await {
        Ok(acct) => {
            if !req.label.is_empty() {
                labels.insert(req.label.clone(), PoolAccount { account: acct.account, address: acct.address.clone() });
                if let Err(e) = persist_labels(&s.labels_path, &labels) {
                    tracing::error!("could not persist pool label map: {e:#}");
                }
            }
            reply(StatusCode::OK, json!({ "account": acct.account, "address": acct.address }))
        }
        Err(e) => internal(e),
    }
}

fn persist_labels(path: &std::path::Path, labels: &HashMap<String, PoolAccount>) -> anyhow::Result<()> {
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(labels)?;
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(&bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

// --- sending (exactly-once) -----------------------------------------------------

fn de_zat<'de, D: Deserializer<'de>>(d: D) -> Result<u64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum N {
        U(u64),
        S(String),
    }
    match N::deserialize(d)? {
        N::U(u) => Ok(u),
        N::S(s) => s.trim().parse::<u64>().map_err(serde::de::Error::custom),
    }
}

#[derive(Deserialize)]
struct ReqRecipient {
    address: String,
    #[serde(deserialize_with = "de_zat")]
    amount_zat: u64,
    #[serde(default)]
    memo: Option<String>,
}
#[derive(Deserialize)]
struct SendReq {
    idempotency_key: String,
    account: u32,
    recipients: Vec<ReqRecipient>,
}

enum Settled {
    Sent(Entry),
    NotSent,
    Unknown(Option<String>),
}

/// Drive an existing journal entry toward a definite outcome WITHOUT ever
/// building a second transaction for it.
async fn settle(s: &AppState, mut e: Entry) -> anyhow::Result<Settled> {
    loop {
        match e.state {
            EntryState::Sent => return Ok(Settled::Sent(e)),
            EntryState::NotSent => return Ok(Settled::NotSent),
            EntryState::Building => {
                // Interrupted before the txids were journaled. If the wallet
                // holds a transaction from this account paying exactly these
                // recipients (and no other send already owns it), adopt it.
                let found = s
                    .backend
                    .find_payment(e.account, &e.recipients, e.created_at.saturating_sub(120))
                    .await?;
                match found {
                    Some((txid, _)) if !s.journal.txid_claimed(&txid, &e.key) => {
                        e.state = EntryState::Calculated;
                        e.txids = vec![txid];
                        e.updated_at = now();
                        s.journal.put(e.clone())?;
                        continue;
                    }
                    _ => {
                        if now().saturating_sub(e.created_at) >= s.building_grace_secs {
                            e.state = EntryState::NotSent;
                            e.error = Some("interrupted before signing; no matching transaction in the wallet".into());
                            e.updated_at = now();
                            s.journal.put(e)?;
                            return Ok(Settled::NotSent);
                        }
                        return Ok(Settled::Unknown(Some("send was interrupted; still resolving".into())));
                    }
                }
            }
            EntryState::Calculated => {
                let first = e
                    .txids
                    .first()
                    .cloned()
                    .ok_or_else(|| anyhow::anyhow!("calculated entry {} has no txids", e.key))?;
                match s.backend.tx_state(&first).await? {
                    TxState::Mempool | TxState::Confirmed => {
                        e.state = EntryState::Sent;
                        e.updated_at = now();
                        s.journal.put(e.clone())?;
                        return Ok(Settled::Sent(e));
                    }
                    // Signed but never broadcast: broadcast the SAME bytes.
                    TxState::Calculated => match s.backend.broadcast(&e.txids).await {
                        Ok(()) => {
                            e.state = EntryState::Sent;
                            e.updated_at = now();
                            s.journal.put(e.clone())?;
                            return Ok(Settled::Sent(e));
                        }
                        Err(err) => return Ok(Settled::Unknown(Some(format!("rebroadcast: {err:#}")))),
                    },
                    TxState::Failed => {
                        // Rejected or expired: it can never be mined, so a
                        // fresh transaction is safe.
                        e.state = EntryState::NotSent;
                        e.error = Some("transaction was rejected or expired".into());
                        e.updated_at = now();
                        s.journal.put(e)?;
                        return Ok(Settled::NotSent);
                    }
                    TxState::Transmitted | TxState::Unknown => {
                        return Ok(Settled::Unknown(Some("broadcast, awaiting the mempool".into())));
                    }
                }
            }
        }
    }
}

async fn send(State(s): State<Arc<AppState>>, body: Bytes) -> Response {
    let req: SendReq = match serde_json::from_slice(&body) {
        Ok(r) => r,
        Err(e) => return not_sent_permanent(format!("bad request: {e}")),
    };
    if req.idempotency_key.trim().is_empty() {
        return not_sent_permanent("idempotency_key is required");
    }
    if req.recipients.is_empty() {
        return not_sent_permanent("no recipients");
    }
    if let Some(bad) = req.recipients.iter().find(|r| r.address.trim().is_empty() || r.amount_zat == 0) {
        return not_sent_permanent(format!("invalid recipient {:?} / {}", bad.address, bad.amount_zat));
    }
    if let Some(bad) = req.recipients.iter().find(|r| r.memo.as_ref().is_some_and(|m| m.len() > MEMO_MAX_BYTES)) {
        return not_sent_permanent(format!(
            "memo for {:?} is {} bytes; the limit is {MEMO_MAX_BYTES}",
            bad.address,
            bad.memo.as_ref().map_or(0, |m| m.len())
        ));
    }
    let recipients: Vec<Recipient> = req
        .recipients
        .into_iter()
        .map(|r| Recipient {
            address: r.address.trim().to_string(),
            amount_zat: r.amount_zat,
            memo: r.memo.filter(|m| !m.is_empty()),
        })
        .collect();

    // Run the send as its own task. If the caller hangs up (the worker crashed
    // or timed out), axum drops this handler, but a payment must never be cut
    // off between steps: the task finishes, the journal records the outcome,
    // and the caller's retry or /send/:key lookup reads it.
    let key = req.idempotency_key;
    let account = req.account;
    match tokio::spawn(send_detached(s, key, account, recipients)).await {
        Ok(resp) => resp,
        Err(err) => unknown(Some(format!("send task failed: {err}"))),
    }
}

async fn send_detached(s: Arc<AppState>, key: String, account: u32, recipients: Vec<Recipient>) -> Response {
    let _one_at_a_time = s.send_lock.lock().await;

    if let Some(existing) = s.journal.get(&key) {
        if existing.account != account || existing.recipients != recipients {
            return not_sent_permanent("idempotency_key was already used for a different payment");
        }
        tracing::info!("send {key}: seen before ({:?}); resuming from the journal, not building a new tx", existing.state);
        match settle(&s, existing).await {
            Ok(Settled::Sent(e)) => return sent(&e),
            Ok(Settled::Unknown(msg)) => return unknown(msg),
            Ok(Settled::NotSent) => {} // definitely nothing went out: fresh attempt
            Err(err) => return unknown(Some(format!("{err:#}"))),
        }
    }

    let t = now();
    let mut e = Entry {
        key,
        account,
        recipients,
        state: EntryState::Building,
        txids: vec![],
        fee_zat: None,
        error: None,
        created_at: t,
        updated_at: t,
    };
    if let Err(err) = s.journal.put(e.clone()) {
        return not_sent_retry(format!("journal write failed: {err:#}"));
    }
    tracing::info!(
        "send {}: building and proving a tx for {} recipient(s) from account {}",
        e.key,
        e.recipients.len(),
        e.account
    );

    match s.backend.prepare(e.account, &e.recipients).await {
        Err(PrepareError::Permanent(msg)) => {
            e.state = EntryState::NotSent;
            e.error = Some(msg.clone());
            let _ = s.journal.put(e);
            not_sent_permanent(msg)
        }
        Err(PrepareError::Retryable(msg)) => {
            e.state = EntryState::NotSent;
            e.error = Some(msg.clone());
            let _ = s.journal.put(e);
            not_sent_retry(msg)
        }
        Ok(p) => {
            e.state = EntryState::Calculated;
            e.txids = p.txids;
            e.fee_zat = p.fee_zat;
            e.updated_at = now();
            tracing::info!("send {}: signed {} (fee {:?} zat); broadcasting", e.key, e.txids.join(","), e.fee_zat);
            if let Err(err) = s.journal.put(e.clone()) {
                // Signed but not recorded: refuse to broadcast. Recovery
                // (find_payment) will adopt the signed tx and broadcast it.
                return unknown(Some(format!("journal write failed after signing: {err:#}")));
            }
            match s.backend.broadcast(&e.txids).await {
                Ok(()) => {
                    e.state = EntryState::Sent;
                    e.updated_at = now();
                    if let Err(err) = s.journal.put(e.clone()) {
                        tracing::error!("broadcast ok but journal update failed (lookup will heal it): {err:#}");
                    }
                    tracing::info!("send {}: broadcast ok", e.key);
                    sent(&e)
                }
                Err(err) => unknown(Some(format!("broadcast: {err:#}"))),
            }
        }
    }
}

async fn lookup(State(s): State<Arc<AppState>>, Path(key): Path<String>) -> Response {
    let _one_at_a_time = s.send_lock.lock().await;
    let Some(e) = s.journal.get(&key) else {
        tracing::info!("lookup {key}: never seen; nothing was sent");
        return reply(StatusCode::NOT_FOUND, json!({ "state": "not_found" }));
    };
    tracing::info!("lookup {key}: journal says {:?}", e.state);
    match settle(&s, e).await {
        Ok(Settled::Sent(e)) => sent(&e),
        Ok(Settled::NotSent) => reply(StatusCode::NOT_FOUND, json!({ "state": "not_found" })),
        Ok(Settled::Unknown(msg)) => reply(StatusCode::OK, json!({ "state": "unknown", "error": msg })),
        Err(err) => reply(StatusCode::OK, json!({ "state": "unknown", "error": format!("{err:#}") })),
    }
}
