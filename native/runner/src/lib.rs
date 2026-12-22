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
pub use launch::{GraphicsUnavailable, probe_device, select_device};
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
use stream::Stopped;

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

/// Sums of the loader's rounded rows, in hundredths of a MiB. A missing
/// side wasn't reported, even when the other side matches the group total.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CacheBuffers {
    pub host: Option<u32>,
    pub device: Option<u32>,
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
    /// A second context withdraws the report by clearing both fields.
    CacheBuffers {
        kv: Option<CacheBuffers>,
        recurrent: Option<CacheBuffers>,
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
    /// When the HTTP worker parsed the `[DONE]` event.
    pub finished: Instant,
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
    launch_server(spec, cancel, progress, false, None, None)
}

/// Request the loader's offload report for an instrumented writing test.
/// Ordinary chats keep the server's quieter log level.
pub fn start_with_placement(
    spec: &Launch,
    cancel: &AtomicBool,
    progress: &dyn Fn(Event),
) -> Result<Server> {
    launch_server(spec, cancel, progress, true, None, None)
}

/// Optional per-process Windows working set limit, in bytes. Applied before
/// the first instruction. This does not limit commit size or device memory.
/// Check study conditions on the caller thread throughout startup. An error
/// stops the owned server before returning to the caller.
pub fn start_study(
    spec: &Launch,
    cancel: &AtomicBool,
    resident: Option<usize>,
    progress: &dyn Fn(Event),
    watch: &dyn Fn() -> Result<()>,
) -> Result<Server> {
    launch_server(spec, cancel, progress, true, resident, Some(watch))
}

fn launch_server(
    spec: &Launch,
    cancel: &AtomicBool,
    progress: &dyn Fn(Event),
    placement: bool,
    resident: Option<usize>,
    watch: Option<&dyn Fn() -> Result<()>>,
) -> Result<Server> {
    check_cancel(cancel)?;
    let key = nonce()?;
    let alias = format!("gauge-{}", nonce()?);
    let (mut cmd, device) = launch::command(spec, cancel, &key, &alias, placement)?;
    check_cancel(cancel)?;
    let child = Owned::server(&mut cmd, resident)?;
    await_ready(child, device, key, alias, cancel, progress, watch)
}

fn await_ready(
    mut child: Owned,
    device: String,
    key: String,
    alias: String,
    cancel: &AtomicBool,
    progress: &dyn Fn(Event),
    watch: Option<&dyn Fn() -> Result<()>>,
) -> Result<Server> {
    let diagnostics = Diagnostics::attach(&mut child, &device)?;
    // A runtime may load silently before announcing a port or while the
    // readiness stream is blocked. Keep a single cadence across both waits.
    let mut next = Instant::now();
    let mut check = || {
        check_cancel(cancel)?;
        if let Some(watch) = watch
            && Instant::now() >= next
        {
            watch()?;
            next = Instant::now() + Duration::from_millis(500);
            check_cancel(cancel)?;
        }
        Ok(())
    };
    let port = diagnostics.wait_for_port(&mut child, &mut check, progress)?;
    let mut server = Server {
        child,
        device,
        endpoint: Endpoint { port, key, alias },
        diagnostics,
    };
    let seconds = if cfg!(test) { 5 } else { 600 };
    let ready = server.exchange(check, progress, seconds, |endpoint, send| {
        endpoint.ready(send)
    });
    match ready {
        Err(e) if e.is::<Stopped>() => Err(anyhow!(launch::STARTUP)),
        other => other.map(|()| server),
    }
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
        self.exchange(
            || check_cancel(cancel),
            progress,
            900,
            move |endpoint, send| endpoint.chat(payload, send),
        )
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
        mut check: impl FnMut() -> Result<()>,
        progress: &dyn Fn(Event),
        seconds: u64,
        work: impl FnOnce(&Endpoint, &dyn Fn(Event)) -> Result<T> + Send,
    ) -> Result<T> {
        check()?;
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
                check()?;
                deadline.check()?;
                diagnostics.poll(progress)?;
                if !active.process.alive() {
                    return Err(diagnostics.failure().unwrap_or_else(|| {
                        anyhow!(Stopped("The local runtime stopped unexpectedly."))
                    }));
                }
                match rx.recv_timeout(Duration::from_millis(40)) {
                    Ok(event) => progress(event),
                    Err(mpsc::RecvTimeoutError::Timeout) => (),
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
            let response = worker
                .join()
                .map_err(|_| anyhow!("Local request interrupted."))?
                .map_err(|error| {
                    // A lost connection can be seen before the exit or its cause.
                    active.process.stop();
                    diagnostics.failure().unwrap_or(error)
                })?;
            check()?;
            deadline.check()?;
            active.completed = true;
            Ok(response)
        })
    }
}

#[cfg(test)]
mod tests;
