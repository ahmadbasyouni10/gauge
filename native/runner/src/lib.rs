//! A private, single-slot llama.cpp session for the desktop and CLI.
//!
//! The caller verifies both paths and holds the inference lock for the server's
//! entire lifetime. All callbacks run on the thread calling start or stream.
mod http;
mod launch;
mod port;
pub mod process;
mod stream;

use anyhow::{Result, anyhow, ensure};
use http::Endpoint;
use launch::Diagnostics;
pub use launch::select_device;
use process::{Deadline, Owned};
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
pub use stream::MAX_ARRIVALS;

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
    /// The runtime's reported placement, including the output layer.
    Placement {
        gpu_layers: u32,
        total_layers: u32,
    },
    /// Rounded loader buffer sizes. These exclude the KV cache and scratch buffers.
    ModelBuffers {
        host_mib: f64,
        device_mib: f64,
    },
    Token(String),
    Thinking(String),
}

/// Client-side arrivals on the same monotonic clock as the sampler.
/// The server may group or suppress output. Token times require a contiguous
/// sequence of server counters ending at the reported generation count.
#[derive(Debug)]
pub struct Arrivals {
    pub request: Instant,
    pub deltas: Vec<Instant>,
    pub tokens: Option<Vec<Instant>>,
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
    pub arrivals: Option<Arrivals>,
}

/// Dropping the session stops and reaps its child.
pub struct Server {
    child: Owned,
    endpoint: Endpoint,
    diagnostics: Diagnostics,
    device: String,
}

// A monitor failure or callback panic must wake the worker before the
// scoped thread is joined. Never return a busy or half-read session.
struct InFlight<'a> {
    process: &'a mut Owned,
    completed: bool,
}

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        if !self.completed {
            self.process.stop();
        }
    }
}

fn check_cancel(cancel: &AtomicBool) -> Result<()> {
    ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
    Ok(())
}

fn nonce() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| anyhow!("Cannot create a private session."))?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}

pub fn start(spec: &Launch, cancel: &AtomicBool, progress: &dyn Fn(Event)) -> Result<Server> {
    launch_server(spec, cancel, progress, false, None)
}

/// Request the loader's offload report for an instrumented writing test.
/// Ordinary chats keep the server's quieter log level.
pub fn start_with_placement(
    spec: &Launch,
    cancel: &AtomicBool,
    progress: &dyn Fn(Event),
) -> Result<Server> {
    launch_server(spec, cancel, progress, true, None)
}

/// Optional per-process Windows working set limit, in bytes. Applied before
/// the first instruction. This does not limit commit size or device memory.
pub fn start_study(
    spec: &Launch,
    cancel: &AtomicBool,
    resident: Option<usize>,
    progress: &dyn Fn(Event),
) -> Result<Server> {
    launch_server(spec, cancel, progress, true, resident)
}

fn launch_server(
    spec: &Launch,
    cancel: &AtomicBool,
    progress: &dyn Fn(Event),
    placement: bool,
    resident: Option<usize>,
) -> Result<Server> {
    check_cancel(cancel)?;
    let key = nonce()?;
    let alias = format!("gauge-{}", nonce()?);
    let (mut cmd, device) = launch::command(spec, cancel, &key, &alias, placement)?;
    check_cancel(cancel)?;
    let mut child = Owned::server(&mut cmd, resident)?;
    let diagnostics = Diagnostics::attach(&mut child)?;
    let port = diagnostics.wait_for_port(&mut child, cancel, progress)?;
    let mut server = Server {
        child,
        device,
        endpoint: Endpoint { port, key, alias },
        diagnostics,
    };
    server.exchange(cancel, progress, 600, |endpoint, send| endpoint.ready(send))?;
    Ok(server)
}

impl Server {
    /// A cancelled or interrupted request ends the process. Recheck alive()
    /// before reusing a session after an error.
    pub fn stream(
        &mut self,
        request: Value,
        cancel: &AtomicBool,
        progress: &dyn Fn(Event),
    ) -> Result<Response> {
        check_cancel(cancel)?;
        let payload = self.endpoint.payload(request)?;
        self.exchange(cancel, progress, 900, move |endpoint, send| {
            endpoint.chat(payload, send)
        })
    }

    pub fn device(&self) -> &str {
        &self.device
    }

    /// Only the local CLI can start this operator-supplied adapter. The
    /// desktop never accepts a command or hands connection data to the UI.
    pub fn study_adapter(
        &self,
        cmd: &mut std::process::Command,
        mut request: Value,
    ) -> Result<Owned> {
        request["connection"] = serde_json::json!({
            "port": self.endpoint.port,
            "alias": self.endpoint.alias,
            "key": self.endpoint.key,
        });
        Owned::with_input(cmd, &serde_json::to_vec(&request)?)
    }

    pub fn alive(&mut self) -> bool {
        self.child.alive()
    }

    // HTTP reads can be silent for a long prefill. Keep polling cancellation
    // on the caller's thread and close the owned process to wake a blocked
    // read. The bounded channel keeps slow callbacks from buffering a reply.
    fn exchange<T: Send>(
        &mut self,
        cancel: &AtomicBool,
        progress: &dyn Fn(Event),
        seconds: u64,
        work: impl FnOnce(&Endpoint, &dyn Fn(Event)) -> Result<T> + Send,
    ) -> Result<T> {
        check_cancel(cancel)?;
        ensure!(self.alive(), "The local runtime has stopped.");
        let endpoint = &self.endpoint;
        let child = &mut self.child;
        let diagnostics = &self.diagnostics;
        thread::scope(|scope| {
            let mut active = InFlight {
                process: child,
                completed: false,
            };
            let deadline = Deadline::seconds(seconds);
            let (tx, rx) = mpsc::sync_channel(32);
            let worker = thread::Builder::new().spawn_scoped(scope, move || {
                work(endpoint, &|event| {
                    let _ = tx.send(event);
                })
            })?;
            loop {
                check_cancel(cancel)?;
                deadline.check()?;
                diagnostics.poll(progress)?;
                ensure!(
                    active.process.alive(),
                    "The local runtime stopped unexpectedly."
                );
                match rx.recv_timeout(Duration::from_millis(40)) {
                    Ok(event) => progress(event),
                    Err(mpsc::RecvTimeoutError::Timeout) => (),
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
            let response = worker
                .join()
                .map_err(|_| anyhow!("Local request interrupted."))??;
            check_cancel(cancel)?;
            deadline.check()?;
            active.completed = true;
            Ok(response)
        })
    }
}

#[cfg(test)]
mod tests;
