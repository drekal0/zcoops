//! The real backend: a zingolib `LightClient` holding ONE wallet seed with one
//! ZIP-32 account per pool (account 0 = operator treasury).
//!
//! Written and compile-checked against zingolib rev fe4d49e (v8.0.0).
//! zingolib's surface churns; re-run `cargo check` when bumping the pin.

use std::num::NonZeroU32;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, anyhow, bail};
use async_trait::async_trait;
use nonempty::NonEmpty;
use pepper_sync::sync::ScanPriority;
use tokio::sync::Mutex;
use zcash_address::ZcashAddress;
use zcash_client_backend::zip321::{Payment, TransactionRequest};
use zcash_primitives::transaction::TxId;
use std::str::FromStr;
use zcash_protocol::memo::{Memo, MemoBytes};
use zcash_protocol::value::Zatoshis;
use zip32::{AccountId, Scope};
use zingolib::config::{ChainType, ClientConfig, DEFAULT_WALLET_NAME, WalletConfig};
use zingolib::data::PollReport;
use zingolib::lightclient::LightClient;
use zingolib::sync::ConfirmationStatus;
use zingolib::wallet::WalletSettings;
use zingolib::wallet::keys::unified::ReceiverSelection;
use zingolib::wallet::sapling_params::{self, SaplingParamFile};
use zingolib::{PerformanceLevel, SyncConfig, SyncMode, TransparentAddressDiscovery};

use crate::backend::{
    Backend, Balance, NewAccount, PrepareError, Prepared, Received, ReceivedNote, Recipient, Status, TxState,
};

pub struct ZingoConfig {
    /// "main" | "test" | "regtest"
    pub chain: String,
    /// Light server (lightwalletd / Zaino gRPC), e.g. https://eu.zec.rocks:443
    pub server: String,
    pub data_dir: PathBuf,
    /// Directory holding sapling-spend.params and sapling-output.params.
    pub params_dir: PathBuf,
    /// BIP39 phrase — used ONLY to create the wallet file on first run.
    pub seed: Option<String>,
    pub birthday: u32,
    pub min_confirmations: u32,
    /// "nakednet" — broadcast straight to the light server.
    pub transmit: String,
    pub sync_every: Duration,
}

pub struct ZingoBackend {
    client: Arc<Mutex<LightClient>>,
    transmit: String,
}

fn check_params(dir: &std::path::Path) {
    for f in SaplingParamFile::ALL {
        let p = dir.join(f.file_name());
        match std::fs::metadata(&p) {
            Ok(m) if m.len() as usize == f.expected_len() => {}
            Ok(m) => tracing::warn!(
                "{} is {} bytes, expected {} — sends touching the Sapling pool will fail",
                p.display(),
                m.len(),
                f.expected_len()
            ),
            Err(_) => tracing::warn!(
                "{} missing — Orchard/Ironwood sends work, sends touching the Sapling pool will fail until it is present",
                p.display()
            ),
        }
    }
}

fn map_status(s: &ConfirmationStatus) -> TxState {
    match s {
        ConfirmationStatus::Confirmed(_) => TxState::Confirmed,
        ConfirmationStatus::Mempool(_) => TxState::Mempool,
        ConfirmationStatus::Transmitted(_) => TxState::Transmitted,
        ConfirmationStatus::Calculated(_) => TxState::Calculated,
        ConfirmationStatus::Failed(_) => TxState::Failed,
    }
}

fn parse_txid(s: &str) -> anyhow::Result<TxId> {
    let mut b: [u8; 32] = hex::decode(s.trim())
        .context("txid is not hex")?
        .try_into()
        .map_err(|_| anyhow!("txid must be 32 bytes"))?;
    b.reverse(); // displayed txids are byte-reversed
    let id = TxId::from_bytes(b);
    if id.to_string() != s.trim() {
        bail!("txid {s} did not round-trip");
    }
    Ok(id)
}

fn account_id(a: u32) -> anyhow::Result<AccountId> {
    AccountId::try_from(a).map_err(|_| anyhow!("account index {a} out of range"))
}

/// Every block at or below the returned height is fully scanned: the end of
/// the contiguous run of `Scanned` ranges from the lowest range up.
async fn fully_scanned(c: &LightClient) -> (u32, bool) {
    let Ok(st) = c.sync_status().await else {
        return (0, false);
    };
    let complete = st.is_complete();
    let mut ranges: Vec<_> = st.scan_ranges.iter().collect();
    ranges.sort_by_key(|r| r.block_range().start);
    let mut height = 0u32;
    for r in ranges {
        if r.priority() == ScanPriority::Scanned {
            height = u32::from(r.block_range().end).saturating_sub(1);
        } else {
            break;
        }
    }
    (height, complete)
}

/// Keep a sync session running. With `shutdown_on_completion`, each session
/// ends once caught up and the next one starts here — re-reading the wallet's
/// accounts, so newly created pool accounts are always scanned.
async fn sync_loop(client: Arc<Mutex<LightClient>>, every: Duration) {
    loop {
        {
            let mut c = client.lock().await;
            match c.poll_sync() {
                PollReport::Ready(Err(e)) => tracing::warn!("sync session ended with an error: {e} | cause: {e:?}"),
                PollReport::Panicked(p) => tracing::error!("sync task panicked: {p}"),
                _ => {}
            }
            if c.sync_mode() == SyncMode::NotRunning {
                if let Err(e) = c.sync().await {
                    tracing::warn!("could not start sync (will retry): {e} | cause: {e:?}");
                }
            }
        }
        tokio::time::sleep(every).await;
    }
}

/// End the running session and start a fresh one, so a just-created account
/// is scanned from the next block on.
async fn restart_sync(c: &mut LightClient) {
    if c.sync_mode() != SyncMode::NotRunning {
        let _ = c.stop_sync();
        for _ in 0..240 {
            match c.poll_sync() {
                PollReport::NotReady => tokio::time::sleep(Duration::from_millis(250)).await,
                _ => break,
            }
        }
    }
    if c.sync_mode() == SyncMode::NotRunning {
        if let Err(e) = c.sync().await {
            tracing::warn!("sync restart failed (the sync loop will retry): {e} | cause: {e:?}");
        }
    } else {
        tracing::warn!("sync did not stop within 60s; the new account is picked up by the next session");
    }
}

impl ZingoBackend {
    pub async fn open(cfg: ZingoConfig) -> anyhow::Result<Self> {
        check_params(&cfg.params_dir);
        sapling_params::set_directory(cfg.params_dir.clone())
            .map_err(|e| anyhow!("sapling params directory: {e:?}"))?;

        let chain = ChainType::try_from(cfg.chain.as_str()).map_err(|e| anyhow!("ZINGO_CHAIN: {e:?}"))?;
        std::fs::create_dir_all(&cfg.data_dir).context("creating ZINGO_DATA_DIR")?;

        let wallet_config = if cfg.data_dir.join(DEFAULT_WALLET_NAME).exists() {
            WalletConfig::Read
        } else {
            let seed = cfg.seed.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(|| {
                anyhow!(
                    "no wallet in ZINGO_DATA_DIR. On first run set ZINGO_SEED (a BIP39 phrase you have \
                     backed up offline) and ZINGO_BIRTHDAY (a block height just before you first fund it)"
                )
            })?;
            WalletConfig::MnemonicPhrase {
                mnemonic_phrase: seed,
                no_of_accounts: NonZeroU32::new(1).expect("1 is non-zero"),
                birthday: cfg.birthday,
                wallet_settings: WalletSettings {
                    sync_config: SyncConfig {
                        transparent_address_discovery: TransparentAddressDiscovery::default(),
                        performance_level: PerformanceLevel::Medium,
                        shutdown_on_completion: true,
                    },
                    min_confirmations: NonZeroU32::new(cfg.min_confirmations.max(1)).expect("max(1) is non-zero"),
                },
            }
        };

        let uri: http::Uri = cfg.server.parse().with_context(|| format!("ZINGO_SERVER {}", cfg.server))?;
        let config = ClientConfig::builder()
            .set_chain_type(chain)
            .set_wallet_dir(cfg.data_dir.clone())
            .set_wallet_config(wallet_config)
            .set_indexer_uri(uri)
            .build()
            .map_err(|e| anyhow!("client config: {e}"))?;
        // Transmission route. This sidecar is built WITHOUT zingolib's `nym`
        // feature, and in that build zingolib hard-wires every broadcast to
        // nakednet (straight to the light server, which sees this host's IP).
        // The mixnet policy and its fail-closed refusal only exist in Nym builds.
        // The operator states the choice explicitly so it is never a surprise.
        if cfg.transmit != "nakednet" {
            bail!("ZINGO_TRANSMIT={} is not supported by this build (compiled without Nym); set it to \"nakednet\"", cfg.transmit);
        }
        let mut client = LightClient::new(config, false).await.map_err(|e| anyhow!("opening wallet: {e}"))?;

        client.save_task().await;
        let client = Arc::new(Mutex::new(client));
        tokio::spawn(sync_loop(client.clone(), cfg.sync_every));
        Ok(Self { client, transmit: cfg.transmit })
    }
}

#[async_trait]
impl Backend for ZingoBackend {
    async fn status(&self) -> anyhow::Result<Status> {
        let c = self.client.lock().await;
        let (scanned_height, synced) = fully_scanned(&c).await;
        let accounts = c.recovery_info().await.map(|r| r.no_of_accounts).unwrap_or(0);
        Ok(Status { synced, scanned_height, accounts, transmit: self.transmit.clone() })
    }

    async fn create_pool_account(&self, label: &str) -> anyhow::Result<NewAccount> {
        let mut c = self.client.lock().await;
        c.create_account().await.map_err(|e| anyhow!("create_account: {e}"))?;
        let n = c
            .recovery_info()
            .await
            .ok_or_else(|| anyhow!("wallet holds no seed (view-only?) — cannot create accounts"))?
            .no_of_accounts;
        let account = n.checked_sub(1).ok_or_else(|| anyhow!("wallet reports no accounts"))?;
        let (_id, ua) = c
            .generate_unified_address(ReceiverSelection { orchard: true, sapling: true }, account_id(account)?)
            .await
            .map_err(|e| anyhow!("generate address: {e}"))?;
        let address = ua.encode(&c.chain_type());
        // Persist before anyone can be handed (and pay) this address.
        c.flush().await.context("saving the wallet after creating the pool account")?;
        restart_sync(&mut c).await;
        tracing::info!(account, label, "created pool account");
        Ok(NewAccount { account, address })
    }

    async fn balance(&self, account: Option<u32>) -> anyhow::Result<Balance> {
        let c = self.client.lock().await;
        let accounts: Vec<u32> = match account {
            Some(a) => vec![a],
            None => (0..c.recovery_info().await.map(|r| r.no_of_accounts).unwrap_or(1)).collect(),
        };
        let z = |v: Option<Zatoshis>| v.map(u64::from).unwrap_or(0);
        let mut out = Balance::default();
        for a in accounts {
            let b = c.account_balance(account_id(a)?).await.map_err(|e| anyhow!("balance of account {a}: {e}"))?;
            out.spendable_zat += z(b.confirmed_ironwood_balance) + z(b.confirmed_orchard_balance) + z(b.confirmed_sapling_balance);
            out.total_zat += z(b.total_ironwood_balance) + z(b.total_orchard_balance) + z(b.total_sapling_balance);
            out.unconfirmed_zat +=
                z(b.unconfirmed_ironwood_balance) + z(b.unconfirmed_orchard_balance) + z(b.unconfirmed_sapling_balance);
        }
        Ok(out)
    }

    async fn received(&self, from_height: u32) -> anyhow::Result<Received> {
        let c = self.client.lock().await;
        let (tip, _) = fully_scanned(&c).await;
        let sums = c.transaction_summaries(false).await.map_err(|e| anyhow!("transaction summaries: {e}"))?;
        let mut notes = Vec::new();
        for s in sums.iter() {
            let ConfirmationStatus::Confirmed(h) = s.status else { continue };
            let height = u32::from(h);
            // Only report inside the fully scanned prefix (see Received::tip_height).
            if height < from_height || height > tip {
                continue;
            }
            for (pool, list) in [("ironwood", &s.ironwood_notes), ("orchard", &s.orchard_notes), ("sapling", &s.sapling_notes)] {
                for n in list.iter() {
                    notes.push(ReceivedNote {
                        txid: s.txid.to_string(),
                        output_index: n.output_index,
                        value_pool: pool.to_string(),
                        value_zat: n.value,
                        height,
                        account: u32::from(n.key_id.account_id),
                        scope: match n.key_id.scope {
                            Scope::External => "external",
                            Scope::Internal => "internal",
                        }
                        .to_string(),
                    });
                }
            }
        }
        Ok(Received { tip_height: tip, notes })
    }

    async fn prepare(&self, account: u32, recipients: &[Recipient]) -> Result<Prepared, PrepareError> {
        let mut payments = Vec::with_capacity(recipients.len());
        for r in recipients {
            payments.push(payment_for(r)?);
        }
        let request =
            TransactionRequest::new(payments).map_err(|e| PrepareError::Permanent(format!("payment request: {e:?}")))?;
        let aid = account_id(account).map_err(|e| PrepareError::Permanent(e.to_string()))?;

        let mut c = self.client.lock().await;
        // Phase 1 — propose: local only, nothing can leave the wallet.
        let proposal = c
            .propose_send(request, aid)
            .await
            .map_err(|e| PrepareError::Retryable(format!("propose: {e}")))?;
        let fee: u64 = proposal.steps().iter().map(|s| u64::from(s.balance().fee_required())).sum();
        // Phase 2 — sign: builds + proves, stores the tx as Calculated. Still no broadcast.
        let txids = c
            .calculate_stored_proposal()
            .await
            .map_err(|e| PrepareError::Retryable(format!("sign: {e}")))?;
        if let Err(e) = c.flush().await {
            tracing::error!("signed tx not yet persisted (it is still held in memory): {e}");
        }
        Ok(Prepared { txids: txids.iter().map(|t| t.to_string()).collect(), fee_zat: Some(fee) })
    }

    async fn broadcast(&self, txids: &[String]) -> anyhow::Result<()> {
        let ids = txids.iter().map(|t| parse_txid(t)).collect::<anyhow::Result<Vec<_>>>()?;
        let ids = NonEmpty::from_vec(ids).ok_or_else(|| anyhow!("no txids to broadcast"))?;
        let mut c = self.client.lock().await;
        c.transmit_calculated(ids).await.map_err(|e| anyhow!("transmit: {e}"))?;
        if let Err(e) = c.flush().await {
            tracing::warn!("broadcast ok, wallet save deferred: {e}");
        }
        Ok(())
    }

    async fn tx_state(&self, txid: &str) -> anyhow::Result<TxState> {
        let c = self.client.lock().await;
        let sums = c.transaction_summaries(false).await.map_err(|e| anyhow!("transaction summaries: {e}"))?;
        Ok(sums.iter().find(|s| s.txid.to_string() == txid).map(|s| map_status(&s.status)).unwrap_or(TxState::Unknown))
    }

    async fn find_payment(
        &self,
        account: u32,
        recipients: &[Recipient],
        since_unix: u64,
    ) -> anyhow::Result<Option<(String, TxState)>> {
        let c = self.client.lock().await;
        let sums = c.transaction_summaries(false).await.map_err(|e| anyhow!("transaction summaries: {e}"))?;
        for s in sums.iter() {
            if matches!(s.status, ConfirmationStatus::Failed(_)) || u64::from(s.datetime) + 120 < since_unix {
                continue;
            }
            // (full UA if known, encoded receiver, value, sending account)
            let mut outs: Vec<(Option<String>, String, u64, Option<u32>)> = Vec::new();
            for list in [&s.outgoing_ironwood_notes, &s.outgoing_orchard_notes, &s.outgoing_sapling_notes] {
                for n in list.iter() {
                    outs.push((n.recipient_unified_address.clone(), n.recipient.clone(), n.value, Some(u32::from(n.account_id))));
                }
            }
            for t in s.outgoing_transparent_outputs.iter() {
                outs.push((None, t.recipient.clone(), t.value, None));
            }
            if outs.iter().any(|o| o.3.is_some_and(|a| a != account)) {
                continue;
            }
            // Every recipient must match a distinct output (change may be extra).
            let mut used = vec![false; outs.len()];
            let mut all = true;
            for r in recipients {
                let mut hit = None;
                for (i, o) in outs.iter().enumerate() {
                    if !used[i] && o.2 == r.amount_zat && (o.1 == r.address || o.0.as_deref() == Some(r.address.as_str())) {
                        hit = Some(i);
                        break;
                    }
                }
                match hit {
                    Some(i) => used[i] = true,
                    None => {
                        all = false;
                        break;
                    }
                }
            }
            if all && !recipients.is_empty() {
                return Ok(Some((s.txid.to_string(), map_status(&s.status))));
            }
        }
        Ok(None)
    }
}

/// One ZIP-321 payment for a recipient. A memo is attached only when the
/// address can receive one (it has a shielded receiver); transparent-only
/// recipients are paid without it rather than failing the whole batch.
pub(crate) fn payment_for(r: &Recipient) -> Result<Payment, PrepareError> {
    let addr = ZcashAddress::try_from_encoded(&r.address)
        .map_err(|e| PrepareError::Permanent(format!("invalid address {}: {e}", r.address)))?;
    let amount =
        Zatoshis::from_u64(r.amount_zat).map_err(|_| PrepareError::Permanent(format!("invalid amount {}", r.amount_zat)))?;
    let memo = match r.memo.as_deref() {
        Some(text) if !text.is_empty() && addr.can_receive_memo() => Some(MemoBytes::from(
            &Memo::from_str(text).map_err(|e| PrepareError::Permanent(format!("memo: {e}")))?,
        )),
        _ => None,
    };
    Payment::new(addr, Some(amount), memo, None, None, vec![])
        .map_err(|e| PrepareError::Permanent(format!("payment to {}: {e:?}", r.address)))
}

#[cfg(test)]
mod memo_tests {
    use super::*;
    use zcash_address::ToAddress;
    use zcash_protocol::consensus::NetworkType;

    // The rehearsal pool's real testnet unified address (Orchard + Sapling).
    const POOL_UA: &str = "utest1vuej9wp7vggyhpl5nq439rvrlmhp4qcuz68gzm89pl6xvwy7pc429m36jh36mx32a72828pp8ghs3chvwjk5nllrl4sezg3uk4gu3sm237mzvm02s3ft060vts6wrrda3hsnj7448rftss0qz8cn4lsga0l6tqpg8503rag605a9053e";

    fn rec(address: String, memo: Option<&str>) -> Recipient {
        Recipient { address, amount_zat: 100_000, memo: memo.map(str::to_string) }
    }

    #[test]
    fn shielded_recipient_carries_the_memo_bytes() {
        let p = payment_for(&rec(POOL_UA.into(), Some("Thanks for claiming!"))).unwrap();
        let bytes = p.memo().expect("memo attached");
        match Memo::try_from(bytes).unwrap() {
            Memo::Text(t) => assert_eq!(&*t, "Thanks for claiming!"),
            other => panic!("expected a text memo, got {other:?}"),
        }
    }

    #[test]
    fn transparent_recipient_is_paid_without_the_memo() {
        let taddr = ZcashAddress::from_transparent_p2pkh(NetworkType::Test, [7u8; 20]).encode();
        let p = payment_for(&rec(taddr, Some("not deliverable"))).unwrap();
        assert!(p.memo().is_none());
    }

    #[test]
    fn no_memo_and_empty_memo_mean_none() {
        assert!(payment_for(&rec(POOL_UA.into(), None)).unwrap().memo().is_none());
        assert!(payment_for(&rec(POOL_UA.into(), Some(""))).unwrap().memo().is_none());
    }

    #[test]
    fn a_memo_over_512_bytes_is_permanent() {
        let err = payment_for(&rec(POOL_UA.into(), Some(&"z".repeat(513)))).unwrap_err();
        assert!(matches!(err, PrepareError::Permanent(_)));
    }
}
