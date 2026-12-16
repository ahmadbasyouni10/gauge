//! Untimed, offline graph diagnostics in a disposable worker.
//!
//! Call [worker_if_requested] first in each host executable. The parent must
//! admit work, hold the inference lock and verify the model before [trace].

mod abi;
mod record;
mod runtime;

pub use record::{Graph, Node, Stage, Trace};

use anyhow::{Context, Result, ensure};
use gauge_runner::{
    Launch,
    process::{Deadline, Owned},
};
use serde::{Deserialize, Serialize};
use std::{
    env,
    fs::File,
    io::{self, Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};

const WORKER: &str = "--gauge-xray-worker";
const REQUEST: &str = "GAUGE_XRAY_REQUEST";
pub const MAX_BYTES: usize = 8 * 1024 * 1024;

// Return only stable categories across the process boundary. Loader errors
// can contain local paths, driver details or model metadata.
#[derive(Debug, Clone, Copy)]
#[repr(i32)]
enum Failure {
    Runtime = 21,
    Backend = 22,
    MissingGraph = 23,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

fn failure_message(code: Option<i32>) -> &'static str {
    match code {
        Some(c) if c == Failure::Runtime as i32 => {
            "X-ray needs the verified llama.cpp b13171 libraries. Check the runtime installation."
        }
        Some(c) if c == Failure::Backend as i32 => {
            "X-ray couldn't open this device. Check the engine and device in Setup details."
        }
        Some(c) if c == Failure::MissingGraph as i32 => {
            "The runtime didn't report both forward passes. No trace was saved."
        }
        _ => "X-ray couldn't capture both passes for this setup.",
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    dir: PathBuf,
    model: PathBuf,
    layers: u32,
    cpu_experts: u32,
    threads: u32,
    context: u32,
    cache: String,
    backend: String,
    gpu: Option<String>,
}

impl Request {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.dir.is_absolute()
                && self.model.is_absolute()
                && self.layers <= 999
                && self.cpu_experts <= 999
                && (1..=4096).contains(&self.threads)
                && (128..=1_048_576).contains(&self.context)
                && matches!(self.cache.as_str(), "f16" | "bf16" | "q8_0" | "q4_0")
                && matches!(self.backend.as_str(), "cpu" | "cuda" | "vulkan" | "metal")
                && (self.layers == 0 || self.backend != "cpu")
                && self
                    .gpu
                    .as_ref()
                    .is_none_or(|g| !g.trim().is_empty() && g.len() <= 512),
            "X-ray does not support this setup."
        );
        Ok(())
    }
}

/// Run before command parsing, webview creation or worker-thread startup.
/// The child exits without opening a window or printing native diagnostics.
pub fn worker_if_requested() {
    if env::args_os().nth(1).is_some_and(|arg| arg == WORKER) {
        let status = match worker() {
            Ok(()) => 0,
            Err(error) => error
                .downcast_ref::<Failure>()
                .map_or(1, |reason| *reason as i32),
        };
        std::process::exit(status);
    }
}

fn worker() -> Result<()> {
    let request = env::var(REQUEST)?;
    ensure!(request.len() <= 128 * 1024, "Oversized request.");
    let req: Request = serde_json::from_str(&request)?;
    req.validate()?;
    ensure!(req.model.is_file(), "Missing model.");
    let mut header = [0; 4];
    File::open(&req.model)?.read_exact(&mut header)?;
    ensure!(&header == b"GGUF", "Missing model header.");
    let trace = runtime::capture(&req)?;
    trace.valid().then_some(()).context(Failure::MissingGraph)?;
    let bytes = serde_json::to_vec(&trace)?;
    ensure!(bytes.len() <= MAX_BYTES, "Oversized trace.");
    let mut out = io::stdout().lock();
    out.write_all(&bytes)?;
    out.flush()?;
    Ok(())
}

fn command(spec: &Launch) -> Result<Command> {
    let req = Request {
        dir: std::path::absolute(&spec.dir)?,
        model: std::path::absolute(&spec.model)?,
        layers: spec.layers,
        cpu_experts: spec.cpu_experts,
        threads: spec.threads,
        context: spec.context,
        cache: spec.cache.clone(),
        backend: spec.backend.clone(),
        gpu: spec.gpu.clone(),
    };
    req.validate()?;
    let mut cmd = Command::new(env::current_exe()?);
    cmd.arg(WORKER)
        .env_clear()
        .env(REQUEST, serde_json::to_string(&req)?)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for key in [
        "SYSTEMROOT",
        "WINDIR",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LOCALAPPDATA",
        "XDG_RUNTIME_DIR",
        "CUDA_VISIBLE_DEVICES",
        "CUDA_DEVICE_ORDER",
        "ROCR_VISIBLE_DEVICES",
        "HIP_VISIBLE_DEVICES",
        "GGML_VK_VISIBLE_DEVICES",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    Ok(cmd)
}

/// Run an untimed prompt and one greedy continuation. No downloads or database
/// writes. The caller holds the normal inference lease until this returns.
pub fn trace(spec: &Launch, cancel: &AtomicBool) -> Result<Trace> {
    let check = || {
        ensure!(!cancel.load(Ordering::Relaxed), "Cancelled.");
        Ok::<_, anyhow::Error>(())
    };
    check()?;
    let mut child = Owned::launch(&mut command(spec)?)?;
    let pipe = child.child.stdout.take().context("Missing X-ray output.")?;
    let reader = thread::Builder::new().spawn(move || {
        let mut bytes = Vec::new();
        pipe.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
        Ok::<_, io::Error>(bytes)
    })?;
    let deadline = Deadline::seconds(600);
    loop {
        check()?;
        deadline.check()?;
        if let Some(status) = child.child.try_wait()? {
            ensure!(status.success(), failure_message(status.code()));
            if reader.is_finished() {
                break;
            }
        }
        thread::sleep(Duration::from_millis(40));
    }
    let bytes = reader
        .join()
        .map_err(|_| anyhow::anyhow!("Interrupted X-ray output."))??;
    check()?;
    parse(&bytes)
}

fn parse(bytes: &[u8]) -> Result<Trace> {
    ensure!(bytes.len() <= MAX_BYTES, "X-ray output too large.");
    let trace: Trace =
        serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!("Incomplete X-ray output."))?;
    ensure!(trace.valid(), "Invalid X-ray output.");
    Ok(trace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn both_passes_are_required_and_no_free_text_can_escape() {
        let node = json!({
            "stage": "feedForward", "op": "MUL_MAT", "shape": [4, 1, 1, 1],
            "device": "CPU", "layer": null
        });
        let mut data = json!({
            "promptTokens": 2, "prefill": {"nodes": [node], "omitted": 0},
            "decode": {"nodes": [], "omitted": 0}
        });
        let check = |value: &serde_json::Value| parse(&serde_json::to_vec(value).unwrap());
        assert!(check(&data).is_err());
        data["decode"]["nodes"] = json!([node]);
        assert!(check(&data).is_ok());
        for (field, value) in [
            ("op", json!("untrusted")),
            ("device", json!("/private/path")),
            ("shape", json!([0, -1, 1, 1])),
            ("values", json!([42])),
            ("private path", json!("untrusted")),
        ] {
            let mut broken = data.clone();
            broken["prefill"]["nodes"][0][field] = value;
            let error = check(&broken).unwrap_err();
            assert!(!format!("{error:#}").contains("private"));
        }
        assert!(parse(&vec![b' '; MAX_BYTES + 1]).is_err());
    }
}
