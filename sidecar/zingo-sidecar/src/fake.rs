//! In-memory backend: no chain. Used by the test suite and for local UI work
//! (`ZINGO_BACKEND=fake`). Never use it with real funds.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;

use crate::api::now;
use crate::backend::{
    Backend, Balance, NewAccount, PrepareError, Prepared, Received, ReceivedNote, Recipient, Status, TxState,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrepareMode {
    Ok,
    Permanent,
    Retryable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BroadcastMode {
    Ok,
    /// Fails without the tx leaving.
    Fail,
    /// The tx reaches the mempool but the caller sees an error (timeout).
    FailButSent,
}

pub struct FakeTx {
    pub account: u32,
    pub recipients: Vec<Recipient>,
    pub state: TxState,
    pub created: u64,
}

pub struct FakeState {
    pub accounts: u32,
    pub tip: u32,
    pub notes: Vec<ReceivedNote>,
    pub spendable_zat: u64,
    pub prepare_mode: PrepareMode,
    pub broadcast_mode: BroadcastMode,
    pub prepares: u32,
    pub broadcasts: u32,
    /// Simulated proving time before prepare does anything (crash tests).
    pub prepare_delay_ms: u64,
    pub txs: HashMap<String, FakeTx>,
    next_tx: u64,
}

impl Default for FakeState {
    fn default() -> Self {
        Self {
            accounts: 1, // account 0 = operator treasury
            tip: 1000,
            notes: vec![],
            spendable_zat: 10_000_000_000,
            prepare_mode: PrepareMode::Ok,
            broadcast_mode: BroadcastMode::Ok,
            prepares: 0,
            broadcasts: 0,
            prepare_delay_ms: 0,
            txs: HashMap::new(),
            next_tx: 1,
        }
    }
}

#[derive(Clone, Default)]
pub struct FakeBackend {
    pub state: Arc<Mutex<FakeState>>,
}

impl FakeBackend {
    /// Test helper: insert a signed tx the wallet "remembers" (crash-recovery cases).
    pub fn inject_tx(&self, account: u32, recipients: Vec<Recipient>, state: TxState) -> String {
        let mut st = self.state.lock().unwrap();
        let txid = format!("{:064x}", st.next_tx);
        st.next_tx += 1;
        st.txs.insert(txid.clone(), FakeTx { account, recipients, state, created: now() });
        txid
    }
}

#[async_trait]
impl Backend for FakeBackend {
    async fn status(&self) -> anyhow::Result<Status> {
        let st = self.state.lock().unwrap();
        Ok(Status { synced: true, scanned_height: st.tip, accounts: st.accounts, transmit: "fake".into() })
    }

    async fn create_pool_account(&self, _label: &str) -> anyhow::Result<NewAccount> {
        let mut st = self.state.lock().unwrap();
        let account = st.accounts;
        st.accounts += 1;
        Ok(NewAccount { account, address: format!("uregtest1fakepool{account}") })
    }

    async fn balance(&self, _account: Option<u32>) -> anyhow::Result<Balance> {
        let st = self.state.lock().unwrap();
        Ok(Balance { spendable_zat: st.spendable_zat, total_zat: st.spendable_zat, unconfirmed_zat: 0 })
    }

    async fn received(&self, from_height: u32) -> anyhow::Result<Received> {
        let st = self.state.lock().unwrap();
        Ok(Received {
            tip_height: st.tip,
            notes: st.notes.iter().filter(|n| n.height >= from_height).cloned().collect(),
        })
    }

    async fn prepare(&self, account: u32, recipients: &[Recipient]) -> Result<Prepared, PrepareError> {
        let delay = self.state.lock().unwrap().prepare_delay_ms;
        if delay > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        }
        // Counted only once the (simulated) proving finished, so a cancelled
        // prepare is visible as prepares == 0.
        let mut st = self.state.lock().unwrap();
        st.prepares += 1;
        match st.prepare_mode {
            PrepareMode::Permanent => return Err(PrepareError::Permanent("invalid recipient".into())),
            PrepareMode::Retryable => return Err(PrepareError::Retryable("insufficient spendable funds".into())),
            PrepareMode::Ok => {}
        }
        let txid = format!("{:064x}", st.next_tx);
        st.next_tx += 1;
        st.txs.insert(
            txid.clone(),
            FakeTx { account, recipients: recipients.to_vec(), state: TxState::Calculated, created: now() },
        );
        Ok(Prepared { txids: vec![txid], fee_zat: Some(10_000) })
    }

    async fn broadcast(&self, txids: &[String]) -> anyhow::Result<()> {
        let mut st = self.state.lock().unwrap();
        st.broadcasts += 1;
        match st.broadcast_mode {
            BroadcastMode::Fail => anyhow::bail!("indexer unreachable"),
            BroadcastMode::Ok | BroadcastMode::FailButSent => {
                for t in txids {
                    if let Some(tx) = st.txs.get_mut(t) {
                        tx.state = TxState::Mempool;
                    }
                }
                if st.broadcast_mode == BroadcastMode::FailButSent {
                    anyhow::bail!("timed out waiting for the indexer");
                }
                Ok(())
            }
        }
    }

    async fn tx_state(&self, txid: &str) -> anyhow::Result<TxState> {
        let st = self.state.lock().unwrap();
        Ok(st.txs.get(txid).map(|t| t.state).unwrap_or(TxState::Unknown))
    }

    async fn find_payment(
        &self,
        account: u32,
        recipients: &[Recipient],
        since_unix: u64,
    ) -> anyhow::Result<Option<(String, TxState)>> {
        let st = self.state.lock().unwrap();
        Ok(st
            .txs
            .iter()
            .find(|(_, t)| {
                t.account == account && t.recipients == recipients && t.created >= since_unix && t.state != TxState::Failed
            })
            .map(|(id, t)| (id.clone(), t.state)))
    }
}
