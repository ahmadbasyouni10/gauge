//! Verified, resumable downloads and offline validation of pinned llama.cpp releases.
//!
//! Planning never opens a network connection. Only call the two ensure functions
//! after showing transfer costs and obtaining consent. Use an app-owned root.

mod download;
mod extract;
mod http;
mod pins;
mod runtime;

pub use download::{ensure_file, hash_file};
pub use runtime::{
    ensure_runtime, runtime_candidate, runtime_id, runtime_plan, runtime_storage_bytes,
    validate_runtime,
};

use anyhow::{Result, ensure};
use std::sync::atomic::{AtomicBool, Ordering};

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
    /// A fast layout check. Always use ensure_runtime before running a binary.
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
