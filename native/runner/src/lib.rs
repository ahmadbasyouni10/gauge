//! A private, single-slot llama.cpp session for the desktop and CLI.
//!
//! The caller verifies both paths and holds the inference lock for the server's
//! entire lifetime. All callbacks run on the thread calling start or stream.
use anyhow::{Result, bail};
use serde_json::Value;
use std::{path::PathBuf, process::Child, sync::atomic::AtomicBool};

#[derive(Clone)]
pub struct Launch {
    pub dir: PathBuf,
    pub model: PathBuf,
    pub layers: u32,
    pub cpu_experts: u32,
    pub threads: u32,
    pub context: u32,
    pub cache: String,
    pub backend: String,
    /// The selected adapter's name from the hardware snapshot.
    pub gpu: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum Event {
    /// A measured load fraction in [0, 1].
    Load(f64),
    /// A short diagnostic with no raw child output.
    Log(String),
    Token(String),
    Thinking(String),
}

#[derive(Debug)]
pub struct Response {
    pub text: String,
    pub reasoning: String,
    /// OpenAI assistant tool_calls array. Empty when no tools were called.
    pub tools: Value,
    /// Tokens actually processed by llama.cpp during prefill.
    pub prompt: u32,
    pub output: u32,
    /// Native llama.cpp rates in tokens per second.
    pub prefill: f64,
    pub decode: f64,
    /// Time from the request to the first nonempty generated delta.
    pub first_ms: u64,
    pub finish: String,
}

/// Dropping the session stops and reaps its child.
pub struct Server {
    child: Child,
}

pub fn start(
    _spec: &Launch,
    _cancel: &AtomicBool,
    _progress: &dyn Fn(Event),
) -> Result<Server> {
    bail!("Local runtime unavailable.")
}

impl Server {
    pub fn stream(
        &mut self,
        _request: Value,
        _cancel: &AtomicBool,
        _progress: &dyn Fn(Event),
    ) -> Result<Response> {
        bail!("Local runtime unavailable.")
    }

    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
