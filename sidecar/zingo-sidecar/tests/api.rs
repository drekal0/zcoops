//! End-to-end tests of the HTTP API and exactly-once rules against the fake
//! backend. Run: cargo test --no-default-features

use std::io::Write;
use std::path::Path;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;
use zingo_sidecar::api::{AppState, now, router};
use zingo_sidecar::backend::{ReceivedNote, Recipient, TxState};
use zingo_sidecar::fake::{BroadcastMode, FakeBackend, PrepareMode};
use zingo_sidecar::journal::{Entry, EntryState, Journal};

const TOKEN: &str = "0123456789abcdef0123456789abcdef";

fn app_in(dir: &Path, grace: u64, fake: FakeBackend) -> axum::Router {
    let journal = Journal::open(dir.join("send-journal.jsonl")).unwrap();
    let state = AppState::new(Arc::new(fake), journal, dir.join("pool-accounts.json"), TOKEN.into(), grace).unwrap();
    router(Arc::new(state))
}

async fn call(app: &axum::Router, method: &str, path: &str, body: Option<Value>, token: Option<&str>) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(path);
    if let Some(t) = token {
        b = b.header("authorization", format!("Bearer {t}"));
    }
    let req = match body {
        Some(v) => b.header("content-type", "application/json").body(Body::from(v.to_string())).unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let v = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
    (status, v)
}

fn pay(key: &str) -> Value {
    json!({
        "idempotency_key": key,
        "account": 1,
        // amounts arrive as strings from zcoops; numbers are accepted too
        "recipients": [
            {"address": "utest1alice", "amount_zat": "1000000"},
            {"address": "utest1bob", "amount_zat": 2500000}
        ]
    })
}

fn recipients() -> Vec<Recipient> {
    vec![
        Recipient { address: "utest1alice".into(), amount_zat: 1_000_000, memo: None },
        Recipient { address: "utest1bob".into(), amount_zat: 2_500_000, memo: None },
    ]
}

fn entry(key: &str, state: EntryState, txids: Vec<String>, created_at: u64) -> Entry {
    Entry {
        key: key.into(),
        account: 1,
        recipients: recipients(),
        state,
        txids,
        fee_zat: None,
        error: None,
        created_at,
        updated_at: created_at,
    }
}

#[tokio::test]
async fn auth_is_required_on_every_route() {
    let dir = tempfile::tempdir().unwrap();
    let app = app_in(dir.path(), 300, FakeBackend::default());
    for (m, p) in [("GET", "/status"), ("GET", "/balance"), ("POST", "/address"), ("GET", "/received"), ("POST", "/send"), ("GET", "/send/x")] {
        assert_eq!(call(&app, m, p, None, None).await.0, StatusCode::UNAUTHORIZED, "{m} {p} without token");
        assert_eq!(call(&app, m, p, None, Some("wrong-token-wrong-token-wrong-tok")).await.0, StatusCode::UNAUTHORIZED, "{m} {p} wrong token");
    }
    assert_eq!(call(&app, "GET", "/status", None, Some(TOKEN)).await.0, StatusCode::OK);
}

#[tokio::test]
async fn pool_accounts_are_per_label_idempotent_and_survive_restart() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    let (_, a) = call(&app, "POST", "/address", Some(json!({"label": "pool_a"})), Some(TOKEN)).await;
    let (_, a2) = call(&app, "POST", "/address", Some(json!({"label": "pool_a"})), Some(TOKEN)).await;
    let (_, b) = call(&app, "POST", "/address", Some(json!({"label": "pool_b"})), Some(TOKEN)).await;
    assert_eq!(a["account"], 1, "account 0 is the treasury; pools start at 1");
    assert_eq!(a, a2, "retrying provisioning returns the same account, no new one");
    assert_eq!(b["account"], 2);
    assert_eq!(fake.state.lock().unwrap().accounts, 3);

    let app = app_in(dir.path(), 300, fake.clone()); // restart
    let (_, again) = call(&app, "POST", "/address", Some(json!({"label": "pool_a"})), Some(TOKEN)).await;
    assert_eq!(again, a);
    assert_eq!(fake.state.lock().unwrap().accounts, 3, "no account created on restart");
}

#[tokio::test]
async fn send_then_replay_is_idempotent() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    let (s1, r1) = call(&app, "POST", "/send", Some(pay("k1")), Some(TOKEN)).await;
    assert_eq!(s1, StatusCode::OK);
    assert!(r1["txid"].is_string());
    assert_eq!(r1["fee_zat"], 10_000);
    let (s2, r2) = call(&app, "POST", "/send", Some(pay("k1")), Some(TOKEN)).await;
    assert_eq!(s2, StatusCode::OK);
    assert_eq!(r1["txid"], r2["txid"], "replay returns the recorded txid");
    let st = fake.state.lock().unwrap();
    assert_eq!((st.prepares, st.broadcasts), (1, 1), "replay built and sent nothing new");
}

#[tokio::test]
async fn key_reuse_for_a_different_payment_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let app = app_in(dir.path(), 300, FakeBackend::default());
    call(&app, "POST", "/send", Some(pay("k1")), Some(TOKEN)).await;
    let mut other = pay("k1");
    other["recipients"][0]["amount_zat"] = json!("999");
    let (s, r) = call(&app, "POST", "/send", Some(other), Some(TOKEN)).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(r["permanent"], true);
}

#[tokio::test]
async fn bad_requests_are_permanent_not_sent() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    let empty = json!({"idempotency_key": "e", "account": 1, "recipients": []});
    let zero = json!({"idempotency_key": "z", "account": 1, "recipients": [{"address": "utest1a", "amount_zat": 0}]});
    for body in [empty, zero, json!({"nonsense": true})] {
        let (s, r) = call(&app, "POST", "/send", Some(body), Some(TOKEN)).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(r["state"], "not_sent");
    }
    fake.state.lock().unwrap().prepare_mode = PrepareMode::Permanent;
    let (s, r) = call(&app, "POST", "/send", Some(pay("p")), Some(TOKEN)).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(r["permanent"], true);
    assert_eq!(call(&app, "GET", "/send/p", None, Some(TOKEN)).await.0, StatusCode::NOT_FOUND);
    assert_eq!(fake.state.lock().unwrap().broadcasts, 0);
}

#[tokio::test]
async fn retryable_failure_sends_nothing_and_can_be_retried() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    fake.state.lock().unwrap().prepare_mode = PrepareMode::Retryable;
    let (s, r) = call(&app, "POST", "/send", Some(pay("k")), Some(TOKEN)).await;
    assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!((r["state"].as_str(), r["permanent"].as_bool()), (Some("not_sent"), Some(false)));
    assert_eq!(call(&app, "GET", "/send/k", None, Some(TOKEN)).await.0, StatusCode::NOT_FOUND);
    fake.state.lock().unwrap().prepare_mode = PrepareMode::Ok;
    let (s, _) = call(&app, "POST", "/send", Some(pay("k")), Some(TOKEN)).await;
    assert_eq!(s, StatusCode::OK, "a not_sent key may be retried");
}

#[tokio::test]
async fn failed_broadcast_is_unknown_then_the_same_signed_tx_is_rebroadcast() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    fake.state.lock().unwrap().broadcast_mode = BroadcastMode::Fail;
    let (s, r) = call(&app, "POST", "/send", Some(pay("k")), Some(TOKEN)).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(r["state"], "unknown");
    let signed_txid = fake.state.lock().unwrap().txs.keys().next().cloned().unwrap();

    fake.state.lock().unwrap().broadcast_mode = BroadcastMode::Ok;
    let (s, r) = call(&app, "GET", "/send/k", None, Some(TOKEN)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["state"], "sent");
    assert_eq!(r["txid"], signed_txid, "recovery broadcast the original signed tx");
    assert_eq!(fake.state.lock().unwrap().prepares, 1, "never built a second transaction");
}

#[tokio::test]
async fn timed_out_broadcast_that_landed_is_recognised_without_resending() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    fake.state.lock().unwrap().broadcast_mode = BroadcastMode::FailButSent;
    assert_eq!(call(&app, "POST", "/send", Some(pay("k")), Some(TOKEN)).await.0, StatusCode::CONFLICT);
    let (_, r) = call(&app, "GET", "/send/k", None, Some(TOKEN)).await;
    assert_eq!(r["state"], "sent");
    let st = fake.state.lock().unwrap();
    assert_eq!((st.prepares, st.broadcasts), (1, 1), "it was already in the mempool: no rebroadcast");
}

#[tokio::test]
async fn expired_tx_becomes_not_sent_and_a_fresh_one_is_allowed() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    fake.state.lock().unwrap().broadcast_mode = BroadcastMode::Fail;
    call(&app, "POST", "/send", Some(pay("k")), Some(TOKEN)).await;
    {
        let mut st = fake.state.lock().unwrap();
        for tx in st.txs.values_mut() {
            tx.state = TxState::Failed; // rejected / expired: can never be mined
        }
        st.broadcast_mode = BroadcastMode::Ok;
    }
    assert_eq!(call(&app, "GET", "/send/k", None, Some(TOKEN)).await.0, StatusCode::NOT_FOUND);
    let (s, _) = call(&app, "POST", "/send", Some(pay("k")), Some(TOKEN)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(fake.state.lock().unwrap().prepares, 2, "a new tx only after the old one provably can't land");
}

#[tokio::test]
async fn crash_after_signing_before_journaling_adopts_the_signed_tx() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    // The previous process journaled `building`, signed, then died.
    Journal::open(dir.path().join("send-journal.jsonl")).unwrap().put(entry("k", EntryState::Building, vec![], now())).unwrap();
    let signed = fake.inject_tx(1, recipients(), TxState::Calculated);

    let app = app_in(dir.path(), 300, fake.clone());
    let (s, r) = call(&app, "GET", "/send/k", None, Some(TOKEN)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["txid"], signed);
    assert_eq!(fake.state.lock().unwrap().prepares, 0, "adopted, not rebuilt");
}

#[tokio::test]
async fn crash_before_signing_resolves_to_not_found_only_after_grace() {
    let dir = tempfile::tempdir().unwrap();
    let j = Journal::open(dir.path().join("send-journal.jsonl")).unwrap();
    j.put(entry("fresh", EntryState::Building, vec![], now())).unwrap();
    j.put(entry("old", EntryState::Building, vec![], now() - 1000)).unwrap();
    drop(j);
    let app = app_in(dir.path(), 300, FakeBackend::default());
    let (s, r) = call(&app, "GET", "/send/fresh", None, Some(TOKEN)).await;
    assert_eq!((s, r["state"].as_str()), (StatusCode::OK, Some("unknown")));
    assert_eq!(call(&app, "GET", "/send/old", None, Some(TOKEN)).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_tx_owned_by_another_send_is_never_adopted() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let txid = fake.inject_tx(1, recipients(), TxState::Mempool);
    let j = Journal::open(dir.path().join("send-journal.jsonl")).unwrap();
    j.put(entry("owner", EntryState::Sent, vec![txid.clone()], now())).unwrap();
    j.put(entry("orphan", EntryState::Building, vec![], now() - 1000)).unwrap();
    drop(j);
    let app = app_in(dir.path(), 300, fake);
    let (s, _) = call(&app, "GET", "/send/orphan", None, Some(TOKEN)).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "the matching tx belongs to `owner`, so `orphan` sent nothing");
}

#[tokio::test]
async fn journal_survives_restart_and_drops_a_torn_tail() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("send-journal.jsonl");
    let j = Journal::open(&path).unwrap();
    j.put(entry("a", EntryState::Sent, vec!["aa".into()], now())).unwrap();
    j.put(entry("b", EntryState::Calculated, vec!["bb".into()], now())).unwrap();
    drop(j);
    std::fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(br#"{"key":"c","acc"#).unwrap();

    let j = Journal::open(&path).unwrap();
    assert_eq!(j.get("a").unwrap().state, EntryState::Sent);
    assert_eq!(j.get("b").unwrap().txids, vec!["bb".to_string()]);
    assert!(j.get("c").is_none(), "torn line dropped");
    j.put(entry("d", EntryState::NotSent, vec![], now())).unwrap();
    drop(j);
    assert_eq!(Journal::open(&path).unwrap().get("d").unwrap().state, EntryState::NotSent, "appends after repair parse cleanly");
}

#[tokio::test]
async fn a_corrupt_middle_line_refuses_to_start() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("send-journal.jsonl");
    std::fs::write(&path, "{not json}\n{\"also\":\"bad\"}\n").unwrap();
    assert!(Journal::open(&path).is_err(), "silently dropping records could cause a double payment");
}

#[tokio::test]
async fn received_and_balance() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    {
        let mut st = fake.state.lock().unwrap();
        for (h, scope) in [(900u32, "external"), (990, "external"), (995, "internal")] {
            st.notes.push(ReceivedNote {
                txid: format!("{h:064x}"),
                output_index: 0,
                value_pool: "orchard".into(),
                value_zat: 50_000_000,
                height: h,
                account: 1,
                scope: scope.into(),
            });
        }
    }
    let app = app_in(dir.path(), 300, fake);
    let (_, r) = call(&app, "GET", "/received?from_height=950", None, Some(TOKEN)).await;
    assert_eq!(r["tip_height"], 1000);
    assert_eq!(r["notes"].as_array().unwrap().len(), 2, "from_height filters out the older note");
    assert_eq!(r["notes"][0]["account"], 1);
    let (s, b) = call(&app, "GET", "/balance?account=1", None, Some(TOKEN)).await;
    assert_eq!(s, StatusCode::OK);
    assert!(b["spendable_zat"].as_u64().unwrap() > 0);
}

#[tokio::test]
async fn memos_reach_the_backend_and_are_part_of_the_payment() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    let body = json!({
        "idempotency_key": "m1",
        "account": 1,
        "recipients": [
            {"address": "utest1alice", "amount_zat": "1000000", "memo": "Thanks for visiting the Zcash booth!"},
            {"address": "utest1bob", "amount_zat": "1000000", "memo": ""},
            {"address": "utest1carol", "amount_zat": "1000000"}
        ]
    });
    let (st, r) = call(&app, "POST", "/send", Some(body.clone()), Some(TOKEN)).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let txid = r["txid"].as_str().unwrap().to_string();
    let sent = fake.state.lock().unwrap().txs.get(&txid).unwrap().recipients.clone();
    assert_eq!(sent[0].memo.as_deref(), Some("Thanks for visiting the Zcash booth!"));
    assert_eq!(sent[1].memo, None, "an empty memo means no memo");
    assert_eq!(sent[2].memo, None);

    // Replaying the same key with the same memos is the same payment.
    let (st2, r2) = call(&app, "POST", "/send", Some(body), Some(TOKEN)).await;
    assert_eq!(st2, StatusCode::OK);
    assert_eq!(r2["txid"], r["txid"]);
    assert_eq!(fake.state.lock().unwrap().prepares, 1, "replay never builds a second tx");

    // The same key with a different memo is a different payment: refused.
    let changed = json!({
        "idempotency_key": "m1",
        "account": 1,
        "recipients": [
            {"address": "utest1alice", "amount_zat": "1000000", "memo": "a different note"},
            {"address": "utest1bob", "amount_zat": "1000000", "memo": ""},
            {"address": "utest1carol", "amount_zat": "1000000"}
        ]
    });
    let (st3, _) = call(&app, "POST", "/send", Some(changed), Some(TOKEN)).await;
    assert_eq!(st3, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn an_oversized_memo_is_refused_before_anything_is_built() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let app = app_in(dir.path(), 300, fake.clone());
    let ok_512 = "z".repeat(512);
    let too_long = "z".repeat(513);
    // Multi-byte characters count in bytes, not characters: 171 x 3 bytes = 513.
    let too_long_utf8 = "\u{20AC}".repeat(171);
    for (key, memo, want) in [
        ("o1", too_long.as_str(), StatusCode::UNPROCESSABLE_ENTITY),
        ("o2", too_long_utf8.as_str(), StatusCode::UNPROCESSABLE_ENTITY),
        ("o3", ok_512.as_str(), StatusCode::OK),
    ] {
        let body = json!({"idempotency_key": key, "account": 1,
            "recipients": [{"address": "utest1alice", "amount_zat": "1000000", "memo": memo}]});
        let (st, r) = call(&app, "POST", "/send", Some(body), Some(TOKEN)).await;
        assert_eq!(st, want, "{key}: {r}");
    }
    assert_eq!(fake.state.lock().unwrap().prepares, 1, "only the 512-byte memo was built");
}

#[test]
fn journal_entries_written_before_memos_existed_still_load() {
    let old = r#"{"address":"utest1alice","amount_zat":1000000}"#;
    let r: Recipient = serde_json::from_str(old).unwrap();
    assert_eq!(r.memo, None);
    let out = serde_json::to_string(&r).unwrap();
    assert!(!out.contains("memo"), "no memo field is written when there is no memo: {out}");
}

#[tokio::test]
async fn a_caller_that_hangs_up_mid_send_cannot_cut_the_payment_short() {
    // The worker crashes (or times out) while the sidecar is still proving.
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.state.lock().unwrap().prepare_delay_ms = 400;
    let app = app_in(dir.path(), 300, fake.clone());

    // Hang up after 50 ms, long before proving (400 ms) finishes.
    let hung_up = tokio::time::timeout(
        std::time::Duration::from_millis(50),
        call(&app, "POST", "/send", Some(pay("crash1")), Some(TOKEN)),
    )
    .await;
    assert!(hung_up.is_err(), "the caller gave up before the reply");

    // The send carries on by itself and goes out exactly once.
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    {
        let st = fake.state.lock().unwrap();
        assert_eq!(st.prepares, 1, "the interrupted send was still built");
        assert_eq!(st.broadcasts, 1, "and broadcast");
    }

    // The restarted worker asks what happened: it was sent.
    let (st, r) = call(&app, "GET", "/send/crash1", None, Some(TOKEN)).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["state"], "sent");
    let txid = r["txid"].clone();

    // Or it simply retries the same send: same txid, nothing new built.
    let (st2, r2) = call(&app, "POST", "/send", Some(pay("crash1")), Some(TOKEN)).await;
    assert_eq!(st2, StatusCode::OK);
    assert_eq!(r2["txid"], txid);
    let st = fake.state.lock().unwrap();
    assert_eq!((st.prepares, st.broadcasts), (1, 1), "never paid twice");
}

#[tokio::test]
async fn a_retry_that_arrives_while_the_first_send_is_still_proving_waits_and_shares_its_result() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.state.lock().unwrap().prepare_delay_ms = 300;
    let app = app_in(dir.path(), 300, fake.clone());

    // First attempt hangs up immediately; the retry comes in at once.
    let _ = tokio::time::timeout(
        std::time::Duration::from_millis(20),
        call(&app, "POST", "/send", Some(pay("crash2")), Some(TOKEN)),
    )
    .await;
    let (st, r) = call(&app, "POST", "/send", Some(pay("crash2")), Some(TOKEN)).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let fs = fake.state.lock().unwrap();
    assert_eq!(fs.prepares, 1, "the retry waited for the first send instead of building a second");
    assert_eq!(fs.txs.len(), 1);
}
