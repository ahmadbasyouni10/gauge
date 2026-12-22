//! Verified, resumable downloads and offline validation of pinned llama.cpp releases.
//!
//! Planning never opens a network connection. Only call the ensure functions
//! after showing transfer costs and obtaining consent. Use an app-owned root.

mod download;
mod extract;
mod http;
mod pins;
mod runtime;

pub use download::{
    check_file_in, ensure_file, ensure_file_in, file_storage_bytes, hash_file, planned_file_bytes,
};
pub use http::{Listing, PublisherLimited, publisher_data, repository_data};
pub use runtime::{
    RuntimeConflict, ensure_engine, resolve_engine, runtime_id, runtime_plan,
    runtime_storage_bytes, validate_runtime, validate_runtime_cancellable,
};

use anyhow::{Result, ensure};
use std::sync::atomic::{AtomicBool, Ordering};

/// Read-only lookup across supported hosts. Runtime selection still has to
/// match the machine it is running on.
pub fn pinned_build(id: &str) -> bool {
    pins::BUNDLES.iter().any(|b| b.id == id)
}

/// A fresh, explicitly requested attempt can reuse this transfer. Keep the
/// cause typed so a desktop action never depends on matching translated text.
#[derive(Debug)]
pub enum TransferError {
    Interrupted,
    TimedOut,
    Corrupt,
}

impl std::fmt::Display for TransferError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Interrupted => "Download interrupted. Retry to resume.",
            Self::TimedOut => "The download timed out. Retry to resume.",
            Self::Corrupt => {
                "The download was damaged (SHA-256 mismatch). Try again to get a fresh copy."
            }
        })
    }
}

impl std::error::Error for TransferError {}

/// A conflicting destination must stay intact. Another transfer to the
/// same location cannot repair it.
#[derive(Debug)]
pub struct ExistingFileMismatch;

/// A locked file. Closing it isn't enough on Unix, where a program that is just
/// starting can hold a copy of the handle for a moment and keep the lock with it.
#[derive(Debug)]
pub struct Held(std::fs::File);

impl Held {
    /// The caller has already locked the file.
    pub fn new(locked: std::fs::File) -> Self {
        Self(locked)
    }
}

impl std::ops::Deref for Held {
    type Target = std::fs::File;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl std::ops::DerefMut for Held {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

impl std::fmt::Display for ExistingFileMismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("The existing file doesn't match the catalog. Choose a different destination.")
    }
}

impl std::error::Error for ExistingFileMismatch {}

#[derive(Clone, Debug)]
pub struct Artifact {
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Debug)]
pub struct RuntimePlan {
    pub id: String,
    /// Compressed size of the complete release, including CUDA libraries.
    pub bytes: u64,
    /// Additional disk space for archives and extraction, before the reserve.
    pub storage_bytes: u64,
    /// A fast layout check. Verify the digests before launching a binary.
    pub installed: bool,
}

struct Pin {
    name: &'static str,
    bytes: u64,
    sha256: &'static str,
}

struct Bundle {
    id: &'static str,
    archives: &'static [Pin],
    expanded: u64,
    layout: &'static str,
    files: &'static str,
}

fn check_cancel(cancel: &AtomicBool) -> Result<()> {
    ensure!(!cancel.load(Ordering::Relaxed), "Cancelled.");
    Ok(())
}
