//! Durable send journal — the sidecar's half of exactly-once.
//!
//! Every state change of a send is appended as one JSON line and fsync'd
//! BEFORE the sidecar acts on it. The life of a key:
//!
//!   building   -> about to build+sign (nothing can have gone out yet)
//!   calculated -> signed; txids recorded; about to broadcast
//!   sent       -> broadcast accepted
//!   not_sent   -> definitely nothing went out (safe to retry)
//!
//! Because txids are recorded before broadcasting, an interrupted broadcast is
//! resolved by re-broadcasting the SAME signed transaction, never by building a
//! new one — so a payment can't go out twice.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::backend::Recipient;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EntryState {
    Building,
    Calculated,
    Sent,
    NotSent,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    pub key: String,
    pub account: u32,
    pub recipients: Vec<Recipient>,
    pub state: EntryState,
    #[serde(default)]
    pub txids: Vec<String>,
    #[serde(default)]
    pub fee_zat: Option<u64>,
    #[serde(default)]
    pub error: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

pub struct Journal {
    path: PathBuf,
    file: Mutex<File>,
    map: Mutex<HashMap<String, Entry>>,
}

impl Journal {
    /// Open (or create) the journal. A torn final line — a crash mid-append —
    /// is truncated away; any other corruption refuses to start, because
    /// silently dropping a record could cause a double payment.
    pub fn open(path: impl AsRef<Path>) -> anyhow::Result<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(dir) = path.parent() {
            if !dir.as_os_str().is_empty() {
                std::fs::create_dir_all(dir)?;
            }
        }
        let mut map = HashMap::new();
        if path.exists() {
            let bytes = std::fs::read(&path)?;
            let complete = match bytes.iter().rposition(|&b| b == b'\n') {
                Some(i) => i + 1,
                None => 0,
            };
            if complete < bytes.len() {
                tracing::warn!(
                    "journal: dropping torn final line ({} bytes) from an interrupted write",
                    bytes.len() - complete
                );
                let f = OpenOptions::new().write(true).open(&path)?;
                f.set_len(complete as u64)?;
                f.sync_all()?;
            }
            let text = std::str::from_utf8(&bytes[..complete])?;
            for (i, line) in text.lines().enumerate() {
                if line.trim().is_empty() {
                    continue;
                }
                let e: Entry = serde_json::from_str(line)
                    .map_err(|err| anyhow::anyhow!("journal line {} is corrupt: {err}", i + 1))?;
                map.insert(e.key.clone(), e);
            }
        }
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        Ok(Self { path, file: Mutex::new(file), map: Mutex::new(map) })
    }

    pub fn get(&self, key: &str) -> Option<Entry> {
        self.map.lock().expect("journal map").get(key).cloned()
    }

    /// Durably record `entry` (append + fsync), then make it visible.
    pub fn put(&self, entry: Entry) -> anyhow::Result<()> {
        let mut line = serde_json::to_vec(&entry)?;
        line.push(b'\n');
        {
            let mut f = self.file.lock().expect("journal file");
            f.write_all(&line)?;
            f.sync_data()?;
        }
        self.map.lock().expect("journal map").insert(entry.key.clone(), entry);
        Ok(())
    }

    /// Is `txid` already the outcome of a different journaled send? Recovery
    /// must never attribute one transaction to two sends.
    pub fn txid_claimed(&self, txid: &str, except_key: &str) -> bool {
        self.map
            .lock()
            .expect("journal map")
            .values()
            .any(|e| e.key != except_key && e.txids.iter().any(|t| t == txid))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}
