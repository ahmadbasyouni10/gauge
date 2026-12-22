mod cache;

use crate::{
    CacheBuffers, Event, Launch, check_cancel, port,
    process::{Deadline, Owned},
};
use anyhow::{Context, Error, Result, anyhow, bail, ensure};
use std::{
    env,
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, Stdio},
    sync::{atomic::AtomicBool, mpsc},
    thread,
    time::{Duration, Instant},
};

pub(super) const STARTUP: &str =
    "The local runtime stopped during startup. Check memory and runtime compatibility.";
const TICK: Duration = Duration::from_millis(35);

fn executable(dir: &Path) -> Result<Command> {
    let dir = std::path::absolute(dir)?;
    let path = dir.join(format!("llama-server{}", env::consts::EXE_SUFFIX));
    ensure!(path.is_file(), "The verified runtime is missing.");
    let mut cmd = Command::new(path);
    // llama.cpp reads API keys, log destinations, tool permissions, host
    // overrides, private proxies and many other options from the environment.
    // Start clean. Preserve device visibility masks and required OS folders.
    cmd.current_dir(&dir)
        .env_clear()
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    for name in [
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
        if let Some(value) = env::var_os(name) {
            cmd.env(name, value);
        }
    }
    // Resolve packaged libraries via the release's $ORIGIN runpath.
    // LD_LIBRARY_PATH would interpret separators inside a folder name.
    Ok(cmd)
}

fn is_device(id: &str, family: &str) -> bool {
    id.strip_prefix(family).is_some_and(|index| {
        (1..=4).contains(&index.len()) && index.bytes().all(|b| b.is_ascii_digit())
    })
}

/// Only a graphics-specific failure can justify reviewing a CPU alternative.
#[derive(Debug)]
pub struct GraphicsUnavailable(pub &'static str);

impl std::fmt::Display for GraphicsUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for GraphicsUnavailable {}

fn device_id<'a>(
    devices: &'a str,
    backend: &str,
    gpu: Option<&str>,
    required_bytes: u64,
) -> Result<&'a str> {
    let family = match backend {
        "cuda" => "CUDA",
        "vulkan" => "Vulkan",
        "metal" => "MTL",
        _ => bail!("Unsupported GPU backend."),
    };
    let mut candidates = devices.lines().filter_map(|line| {
        let (id, detail) = line.trim().split_once(": ")?;
        if !is_device(id, family) {
            return None;
        }
        let (name, memory) = detail.rsplit_once(" (")?;
        let (total, free) = memory.strip_suffix(" MiB free)")?.split_once(" MiB, ")?;
        let total = total.parse::<u64>().ok()?;
        let free = free.parse::<u64>().ok()?;
        if let Some(wanted) = gpu {
            // Mesa Vulkan descriptions sometimes append the driver.
            let base = name
                .split_once(" (RADV ")
                .filter(|_| backend == "vulkan" && name.ends_with(')'))
                .map_or(name, |(base, _)| base);
            if !name.eq_ignore_ascii_case(wanted.trim())
                && !base.eq_ignore_ascii_case(wanted.trim())
            {
                return None;
            }
        }
        Some((id, total, free))
    });
    let (id, total, free) = candidates.next().context(GraphicsUnavailable(
        "The engine couldn’t find the selected GPU.",
    ))?;
    ensure!(
        candidates.next().is_none(),
        GraphicsUnavailable("The engine found more than one matching GPU.")
    );
    // The engine truncates to MiB. Reject only a definite deficit, leaving
    // the last fractional MiB, unknown counters (0/0) and shared memory
    // to the fresh, byte-accurate host check.
    if backend != "metal" && total > 0 && free <= total {
        ensure!(
            free >= required_bytes / (1024 * 1024),
            "The engine reported too little free graphics memory. Check the recommendation again."
        );
    }
    Ok(id)
}

/// Resolve again at launch. During a long transfer, the runtime can renumber
/// devices independently of the operating system's adapter indices.
pub fn select_device(spec: &Launch, cancel: &AtomicBool) -> Result<String> {
    if spec.layers == 0 {
        return Ok("none".into());
    }
    ensure!(spec.backend != "cpu", "CPU mode needs zero GPU layers.");
    probe_device(&spec.dir, &spec.backend, spec.gpu.as_deref(), 0, cancel)
}

/// Run the verified executable offline, without a model, listener or key.
/// CPU mode requires a working process but no visible graphics device.
/// For a transfer, include the display reserve in `required_gpu_bytes`.
pub fn probe_device(
    dir: &Path,
    backend: &str,
    gpu: Option<&str>,
    required_gpu_bytes: u64,
    cancel: &AtomicBool,
) -> Result<String> {
    check_cancel(cancel)?;
    let mut cmd = executable(dir)?;
    cmd.args(["--offline", "--list-devices"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut probe = Owned::launch(&mut cmd)?;
    let out = probe
        .child
        .stdout
        .take()
        .context("Missing engine check output.")?;
    let read = thread::Builder::new().spawn(move || {
        let mut bytes = Vec::new();
        out.take(65537).read_to_end(&mut bytes)?;
        Ok::<_, std::io::Error>(bytes)
    })?;
    let deadline = Deadline::seconds(30);
    loop {
        check_cancel(cancel)?;
        deadline.check()?;
        if let Some(status) = probe.child.try_wait()? {
            ensure!(
                status.success(),
                "The engine stopped during the device check. Check its system requirements."
            );
            break;
        }
        thread::sleep(TICK);
    }
    // A child of the probe could still hold stdout open. Release its job or
    // process group before joining the reader.
    drop(probe);
    let bytes = read
        .join()
        .map_err(|_| anyhow::anyhow!("The engine check was interrupted."))??;
    check_cancel(cancel)?;
    ensure!(bytes.len() <= 65536, "Unexpected engine check output.");
    let devices = std::str::from_utf8(&bytes).context("Unreadable engine check output.")?;
    if backend == "cpu" {
        return Ok("none".into());
    }
    Ok(device_id(devices, backend, gpu, required_gpu_bytes)?.to_owned())
}

pub(super) fn command(
    spec: &Launch,
    cancel: &AtomicBool,
    key: &str,
    alias: &str,
    placement: bool,
) -> Result<(Command, String)> {
    ensure!(spec.model.is_file(), "The verified model is missing.");
    ensure!(
        matches!(spec.backend.as_str(), "cpu" | "cuda" | "vulkan" | "metal"),
        "Unknown runtime backend."
    );
    ensure!(
        matches!(spec.cache.as_str(), "f16" | "bf16" | "q8_0" | "q4_0"),
        "Unsupported cache format."
    );
    ensure!(
        spec.layers <= 999
            && spec.cpu_experts <= 999
            && (1..=4096).contains(&spec.threads)
            && (1..=1_048_576).contains(&spec.context),
        "Invalid local model settings."
    );
    let mut cmd = executable(&spec.dir)?;
    let device = select_device(spec, cancel)?;
    cmd.env("LLAMA_API_KEY", key)
        .args([
            "--host",
            "127.0.0.1",
            "--port",
            "0",
            "--offline",
            "--no-webui",
            "--no-agent",
            "--no-webui-mcp-proxy",
            "--cors-origins",
            "localhost",
            "--no-cors-credentials",
            "--no-slots",
            "--parallel",
            "1",
            "--reasoning",
            "off",
            "--fit",
            "off",
            "--split-mode",
            "none",
            "--device",
            &device,
            "--cache-ram",
            "0",
            "--no-cache-prompt",
            "--no-context-shift",
            "--no-log-prefix",
            "--no-log-timestamps",
            "--log-colors",
            "off",
            "--alias",
            alias,
            "--cache-type-k",
            &spec.cache,
            "--cache-type-v",
            &spec.cache,
        ])
        .arg("--model")
        .arg(std::path::absolute(&spec.model)?)
        .arg("--ctx-size")
        .arg(spec.context.to_string())
        .arg("--threads")
        .arg(spec.threads.to_string())
        .arg("--gpu-layers")
        .arg(spec.layers.to_string());
    if placement {
        // b13171 maps the loader's GGML info messages to trace (4).
        // The normal server threshold (3) suppresses the offload report.
        cmd.args(["--verbosity", "4"]);
    }
    if spec.layers == 0 {
        cmd.args(["--no-kv-offload", "--no-op-offload"]);
    }
    if spec.cpu_experts > 0 {
        cmd.arg("--n-cpu-moe").arg(spec.cpu_experts.to_string());
    }
    if spec.cache.starts_with('q') {
        cmd.args(["--flash-attn", "on"]);
    }
    Ok((cmd, device))
}

#[derive(Debug, PartialEq)]
enum Notice {
    Port(u16),
    Placement(u32, u32),
    ModelBuffers(u64, u64),
    CacheBuffers(Option<CacheBuffers>, Option<CacheBuffers>),
    Failure(&'static str),
}

fn hundredths(amount: &str) -> Option<u64> {
    let (whole, fraction) = amount.split_once('.')?;
    if fraction.len() != 2
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some(u64::from(whole.parse::<u32>().ok()?) * 100 + fraction.parse::<u64>().ok()?)
}

fn notice(line: &str) -> Option<Notice> {
    let line = line.trim();
    if let Some(addr) = line.strip_prefix("srv  server_on_li: listening on http://127.0.0.1:") {
        return addr
            .parse::<u16>()
            .ok()
            .filter(|n| *n > 0)
            .map(Notice::Port);
    }
    if let Some(rest) = line.strip_prefix("load_tensors: offloaded ") {
        let (done, total) = rest.strip_suffix(" layers to GPU")?.split_once('/')?;
        if !done
            .bytes()
            .chain(total.bytes())
            .all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let (done, total) = (done.parse().ok()?, total.parse().ok()?);
        return (done <= total && total > 0).then_some(Notice::Placement(done, total));
    }
    let lower = line.to_ascii_lowercase();
    if [
        "out of memory",
        "failed to allocate",
        "cannot allocate memory",
        "std::bad_alloc",
        "insufficient memory",
        "outofdevicememory",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
    {
        return Some(Notice::Failure(
            "The runtime ran out of memory. Try a smaller model or context.",
        ));
    }
    if lower.contains("couldn't bind http server socket") {
        return Some(Notice::Failure(
            "Could not open a private local port. Retry the test.",
        ));
    }
    None
}

// b13171 prints model buffers in hundredths of a MiB between the offload
// report and context construction. Match every device row against the exact
// runtime ID passed to --device. Sensor indices can be in a different order.
#[derive(Default)]
struct ModelBuffers {
    host: u64,
    device: u64,
}

impl ModelBuffers {
    fn add(mut self, row: &str, selected: &str) -> Option<Self> {
        let (name, size) = row.split_once(" model buffer size =")?;
        let amount = hundredths(size.trim().strip_suffix(" MiB")?)?;
        let name = name.trim();
        if matches!(name, "CPU" | "CPU_Mapped" | "CUDA_Host" | "Vulkan_Host") {
            self.host = self.host.checked_add(amount)?;
        } else if name == selected {
            self.device = self.device.checked_add(amount)?;
        } else {
            return None;
        }
        Some(self)
    }
}

fn loader_notice(line: &str, selected: &str, pending: &mut Option<ModelBuffers>) -> Option<Notice> {
    let line = line.trim();
    if line == "llama_context: constructing llama_context" {
        let sizes = pending.take()?;
        return (sizes.host > 0 && sizes.device > 0)
            .then_some(Notice::ModelBuffers(sizes.host, sizes.device));
    }
    if let Some(row) = line.strip_prefix("load_tensors:")
        && row.contains("model buffer")
    {
        *pending = pending.take().and_then(|sizes| sizes.add(row, selected));
        return None;
    }
    let event = notice(line)?;
    if let Notice::Placement(layers, _) = event {
        *pending = (layers > 0 && (is_device(selected, "CUDA") || is_device(selected, "Vulkan")))
            .then(ModelBuffers::default);
    }
    Some(event)
}

pub(super) struct Diagnostics(mpsc::Receiver<Notice>);

impl Diagnostics {
    pub fn attach(child: &mut Owned, selected: &str) -> Result<Self> {
        let input = child
            .child
            .stderr
            .take()
            .context("Missing runtime diagnostics.")?;
        let (tx, rx) = mpsc::sync_channel(32);
        let selected = selected.to_owned();
        thread::Builder::new().spawn(move || Self::drain(input, &selected, tx))?;
        Ok(Self(rx))
    }

    // Never log, persist or forward raw lines. Keep draining the pipe
    // during inference, including long metadata and malformed UTF-8.
    fn drain(input: impl Read, selected: &str, tx: mpsc::SyncSender<Notice>) {
        let mut reader = BufReader::new(input);
        let mut line = Vec::new();
        let mut pending = None;
        let mut cache = cache::Capture::default();
        while let Ok(n) = (&mut reader).take(4096).read_until(b'\n', &mut line) {
            if n == 0 {
                break;
            }
            let event = if line.last() != Some(&b'\n') && n == 4096 {
                pending = None;
                if reader.skip_until(b'\n').is_err() {
                    break;
                }
                cache.discard()
            } else {
                let row = String::from_utf8_lossy(&line);
                let event = loader_notice(&row, selected, &mut pending);
                let report = cache.observe(row.trim(), selected, event.as_ref());
                event.or(report)
            };
            if let Some(event) = event {
                let _ = tx.try_send(event);
            }
            line.clear();
        }
    }

    pub fn poll(&self, progress: &dyn Fn(Event)) -> Result<Option<u16>> {
        let mut port = None;
        for event in self.0.try_iter() {
            match event {
                Notice::Failure(msg) => bail!(msg),
                Notice::Port(value) => port = Some(value),
                Notice::Placement(gpu_layers, total_layers) => progress(Event::Placement {
                    gpu_layers,
                    total_layers,
                }),
                Notice::ModelBuffers(host, device) => progress(Event::ModelBuffers {
                    host_mib: host as f64 / 100.,
                    device_mib: device as f64 / 100.,
                }),
                Notice::CacheBuffers(kv, recurrent) => {
                    progress(Event::CacheBuffers { kv, recurrent })
                }
            }
        }
        Ok(port)
    }

    /// The cause can still be in the pipe when the process or its connection
    /// closes. Call this after the exit so that the reader can finish.
    pub fn failure(&self) -> Option<Error> {
        let end = Instant::now() + Duration::from_secs(1);
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if let Notice::Failure(msg) = self.0.recv_timeout(left).ok()? {
                return Some(anyhow!(msg));
            }
        }
    }

    pub fn wait_for_port(
        &self,
        child: &mut Owned,
        check: &mut impl FnMut() -> Result<()>,
        progress: &dyn Fn(Event),
    ) -> Result<u16> {
        let deadline = Deadline::seconds(600);
        loop {
            check()?;
            deadline.check()?;
            let reported = self.poll(progress)?;
            if !child.alive() {
                return Err(self.failure().unwrap_or_else(|| anyhow!(STARTUP)));
            }
            if let Some(port) = port::listener(child.child.id()).or(reported) {
                return Ok(port);
            }
            thread::sleep(TICK);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn chooses_one_matching_backend_device() {
        let rows = "Available devices:\n\
            CUDA0: NVIDIA RTX 2080 (8192 MiB, 5 MiB free)\n\
            CUDA1: NVIDIA RTX 4090 (24576 MiB, 400 MiB free)\n\
            Vulkan0: AMD Radeon RX 7900 (RADV NAVI31) (32000 MiB, 8 MiB free)\n\
            Vulkan1,RPC: remote (12 MiB, 12 MiB free)\n\
            MTL0: Apple M3 (16000 MiB, 8000 MiB free)\n";
        assert_eq!(
            device_id(rows, "cuda", Some("NVIDIA RTX 4090"), 0).unwrap(),
            "CUDA1"
        );
        assert_eq!(
            device_id(rows, "vulkan", Some("AMD Radeon RX 7900"), 0).unwrap(),
            "Vulkan0"
        );
        assert_eq!(device_id(rows, "metal", None, 0).unwrap(), "MTL0");
        assert!(device_id(rows, "cuda", None, 0).is_err());
        assert!(device_id(rows, "vulkan", Some("remote"), 0).is_err());
        assert!(device_id(rows, "cuda", Some("NVIDIA RTX 409"), 0).is_err());
        assert!(device_id("CUDA: GPU (12 MiB, 8 MiB free)", "cuda", None, 0).is_err());
        let twins = format!("{rows}CUDA2: NVIDIA RTX 4090 (24576 MiB, 500 MiB free)\n");
        assert!(
            device_id(&twins, "cuda", Some("NVIDIA RTX 4090"), 0)
                .unwrap_err()
                .is::<GraphicsUnavailable>()
        );
        for bad in [
            "CUDA0: GPU (unknown MiB free)",
            "CUDA0: GPU (RADV Other) (12 MiB, 8 MiB free)",
            "Vulkan0: GPU (12 MiB, 8 MiB free)",
        ] {
            assert!(device_id(bad, "cuda", Some("GPU"), 0).is_err());
        }
    }

    #[test]
    fn only_a_definite_shortfall_on_the_selected_card_blocks_a_transfer() {
        const MIB: u64 = 1 << 20;
        let rows = "CUDA0: Other (12 MiB, 12 MiB free)\nCUDA1: GPU (12 MiB, 8 MiB free)";
        assert_eq!(
            device_id(rows, "cuda", Some("GPU"), 9 * MIB - 1).unwrap(),
            "CUDA1"
        );
        let error = device_id(rows, "cuda", Some("GPU"), 9 * MIB).unwrap_err();
        assert!(!error.is::<GraphicsUnavailable>());
        for (backend, row) in [
            ("cuda", "CUDA0: GPU (0 MiB, 0 MiB free)"),
            ("metal", "MTL0: GPU (12 MiB, 1 MiB free)"),
            ("vulkan", "Vulkan0: GPU (0 MiB, 0 MiB free)"),
        ] {
            assert!(device_id(row, backend, Some("GPU"), 9 * MIB).is_ok());
        }
        assert!(device_id("Vulkan0: GPU (12 MiB, 0 MiB free)", "vulkan", None, MIB).is_err());
    }

    #[test]
    fn private_options_are_unambiguous() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("Élan تشغيل");
        fs::create_dir(&dir).unwrap();
        fs::write(
            dir.join(format!("llama-server{}", env::consts::EXE_SUFFIX)),
            [],
        )
        .unwrap();
        let model = dir.join("a --host 0.0.0.0.gguf");
        fs::write(&model, []).unwrap();
        let mut spec = Launch {
            dir,
            model,
            layers: 0,
            cpu_experts: 3,
            threads: 4,
            context: 1024,
            backend: "cpu".into(),
            cache: "q8_0".into(),
            gpu: None,
        };
        let cancel = AtomicBool::new(false);
        let (cmd, device) = command(&spec, &cancel, "fixture-key", "alias", false).unwrap();
        assert_eq!(device, "none");
        let args: Vec<_> = cmd.get_args().map(|v| v.to_str().unwrap()).collect();
        assert!(!args.contains(&"fixture-key"));
        assert!(!args.contains(&"--verbosity"));
        let (traced, _) = command(&spec, &cancel, "fixture-key", "alias", true).unwrap();
        let traced_args: Vec<_> = traced.get_args().map(|v| v.to_str().unwrap()).collect();
        assert!(
            traced_args
                .windows(2)
                .any(|pair| pair == ["--verbosity", "4"])
        );
        assert!(
            !traced_args
                .iter()
                .any(|arg| matches!(*arg, "--log-file" | "--log-verbosity" | "--verbose"))
        );
        assert!(
            cmd.get_envs()
                .any(|(k, v)| k == "LLAMA_API_KEY" && v.unwrap() == "fixture-key")
        );
        for pair in [
            ["--host", "127.0.0.1"],
            ["--port", "0"],
            ["--device", "none"],
            ["--gpu-layers", "0"],
            ["--parallel", "1"],
            ["--reasoning", "off"],
            ["--n-cpu-moe", "3"],
            ["--cache-type-k", "q8_0"],
            ["--cache-type-v", "q8_0"],
            ["--flash-attn", "on"],
            ["--model", spec.model.to_str().unwrap()],
        ] {
            assert!(args.windows(2).any(|window| window == pair));
        }
        assert_eq!(args.iter().filter(|&&a| a == "--host").count(), 1);
        for flag in [
            "--offline",
            "--no-webui",
            "--no-agent",
            "--no-op-offload",
            "--no-kv-offload",
        ] {
            assert!(args.contains(&flag));
        }
        spec.cache = "--agent".into();
        assert!(command(&spec, &cancel, "k", "a", false).is_err());
    }

    #[test]
    fn loader_buffers_require_a_complete_single_device_report() {
        let heading = "load_tensors: offloaded 33/33 layers to GPU\r\n";
        let host = "load_tensors:   CPU_Mapped model buffer size =   545.62 MiB\r\n";
        let device = "load_tensors:        CUDA0 model buffer size =  4861.28 MiB\r\n";
        let end = "llama_context: constructing llama_context\r\n";
        let report_for = |selected: &str, rows: &[&str]| {
            let mut pending = None;
            for row in rows {
                loader_notice(row, selected, &mut pending);
            }
            loader_notice(end, selected, &mut pending)
        };
        let report = |rows: &[&str]| report_for("CUDA0", rows);
        assert_eq!(
            report(&[heading, host, device]),
            Some(Notice::ModelBuffers(54562, 486128))
        );
        assert_eq!(
            report(&[heading, host, device, host]),
            Some(Notice::ModelBuffers(109124, 486128))
        );
        for (selected, pinned) in [("CUDA1", "CUDA_Host"), ("Vulkan2", "Vulkan_Host")] {
            let pinned_host = host.replace("CPU_Mapped", pinned);
            let selected_row = device.replace("CUDA0", selected);
            assert_eq!(
                report_for(selected, &[heading, host, &selected_row]),
                Some(Notice::ModelBuffers(54562, 486128))
            );
            assert_eq!(
                report_for(selected, &[heading, &pinned_host, &selected_row]),
                Some(Notice::ModelBuffers(54562, 486128))
            );
            assert_eq!(report_for(selected, &[heading, host, device]), None);
            assert_eq!(report(&[heading, host, &selected_row]), None);
        }
        for selected in ["none", "MTL0", "Vulkan0", "CUDA00"] {
            assert_eq!(report_for(selected, &[heading, host, device]), None);
        }
        assert_eq!(
            report(&[&heading.replace("33/33", "0/33"), host, device]),
            None
        );
        assert_eq!(report(&[host, device]), None);
        assert_eq!(report(&[heading, host]), None);
        assert_eq!(report(&[heading, device]), None);
        assert_eq!(report(&[heading, host, device, end]), None);
        for unsupported in [
            device.replace("CUDA0", "CUDA1"),
            device.replace("CUDA0", "Vulkan0"),
            device.replace("CUDA0", "redacted"),
            device.replace("4861.28", "-6.00"),
            device.replace("4861.28", "NaN"),
            device.replace("MiB", "MB"),
        ] {
            assert_eq!(report(&[heading, host, device, &unsupported]), None);
            assert_eq!(report(&[heading, host, &unsupported, device]), None);
        }
    }

    #[test]
    fn diagnostics_remain_numeric_or_static() {
        assert_eq!(
            notice("load_tensors: offloaded 33/33 layers to GPU\r\n"),
            Some(Notice::Placement(33, 33))
        );
        assert_eq!(
            notice("load_tensors: offloading 31 repeating layers to GPU\r\n"),
            None
        );
        assert_eq!(
            notice("load_tensors: offloaded 9/12 layers to GPU"),
            Some(Notice::Placement(9, 12))
        );
        assert_eq!(notice("load_tensors: offloaded 9/8 layers to GPU"), None);
        assert_eq!(
            notice("model.description: offloaded 9/12 layers to GPU"),
            None
        );
        let (sender, inbox) = mpsc::channel();
        sender.send(Notice::Placement(9, 12)).unwrap();
        let received = std::cell::Cell::new(None);
        Diagnostics(inbox).poll(&|e| received.set(Some(e))).unwrap();
        assert_eq!(
            received.take(),
            Some(Event::Placement {
                gpu_layers: 9,
                total_layers: 12
            })
        );
        assert_eq!(notice("key: secret /home/you/name"), None);
        assert_eq!(
            notice("srv  server_on_li: listening on http://127.0.0.1:14123"),
            Some(Notice::Port(14123))
        );
        assert_eq!(
            notice("srv  server_on_li: listening on http://0.0.0.0:14123"),
            None
        );
        assert_eq!(
            notice("srv  server_on_li: listening on http://127.0.0.1:1234/url"),
            None
        );
        for line in [
            "ggml_backend_cuda_buffer_type_alloc_buffer: allocating 4861.28 MiB on device 0: out of memory",
            "ggml_vulkan: vk::Device::allocateMemory: ErrorOutOfDeviceMemory",
            "ggml_aligned_malloc: insufficient memory (attempted to allocate 4861.28 MB)",
            "error: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)",
            "alloc_tensor_range: failed to allocate CPU buffer of size 5097422848",
            "llama_mmap: mmap failed: Cannot allocate memory",
            "  what():  std::bad_alloc",
        ] {
            assert!(
                matches!(notice(line), Some(Notice::Failure(msg)) if msg.contains("memory")),
                "{line}"
            );
        }
        let Some(Notice::Failure(msg)) = notice("out of memory secret /home/you/name") else {
            panic!()
        };
        assert!(!msg.contains("secret") && !msg.contains('/'));
    }
}
