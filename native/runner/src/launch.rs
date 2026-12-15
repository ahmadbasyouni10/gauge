use crate::{
    Event, Launch, check_cancel, port,
    process::{Deadline, Owned},
};
use anyhow::{Context, Result, bail, ensure};
use std::{
    env,
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, Stdio},
    sync::{atomic::AtomicBool, mpsc},
    thread,
    time::Duration,
};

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

fn device_id<'a>(devices: &'a str, backend: &str, gpu: Option<&str>) -> Result<&'a str> {
    let family = match backend {
        "cuda" => "CUDA",
        "vulkan" => "Vulkan",
        "metal" => "MTL",
        _ => bail!("Unsupported GPU backend."),
    };
    let mut candidates = devices.lines().filter_map(|line| {
        let (id, detail) = line.trim().split_once(": ")?;
        let index = id.strip_prefix(family)?;
        if !index.chars().all(|c| c.is_ascii_digit()) || index.len() > 4 {
            return None;
        }
        let (name, memory) = detail.rsplit_once(" (")?;
        if !memory.ends_with(" MiB free)") {
            return None;
        }
        if let Some(wanted) = gpu {
            // Mesa Vulkan descriptions sometimes append the driver.
            let base = name.split_once(" (RADV ").map_or(name, |(base, _)| base);
            if !name.eq_ignore_ascii_case(wanted.trim())
                && !base.eq_ignore_ascii_case(wanted.trim())
            {
                return None;
            }
        }
        Some(id)
    });
    let id = candidates
        .next()
        .context("The runtime could not find the selected GPU. Try CPU mode.")?;
    ensure!(
        candidates.next().is_none(),
        "More than one GPU matches this selection. Try CPU mode."
    );
    Ok(id)
}

fn select_device(spec: &Launch, cancel: &AtomicBool) -> Result<String> {
    if spec.layers == 0 {
        return Ok("none".into());
    }
    ensure!(spec.backend != "cpu", "CPU mode needs zero GPU layers.");
    let mut cmd = executable(&spec.dir)?;
    cmd.args(["--offline", "--list-devices"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut probe = Owned::launch(&mut cmd)?;
    let out = probe
        .child
        .stdout
        .take()
        .context("Missing GPU probe output.")?;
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
            ensure!(status.success(), "The runtime could not check local GPUs.");
            break;
        }
        thread::sleep(TICK);
    }
    let bytes = read
        .join()
        .map_err(|_| anyhow::anyhow!("The GPU probe was interrupted."))??;
    ensure!(bytes.len() <= 65536, "Unexpected GPU probe output.");
    let devices = String::from_utf8_lossy(&bytes);
    Ok(device_id(&devices, &spec.backend, spec.gpu.as_deref())?.to_owned())
}

pub(super) fn command(
    spec: &Launch,
    cancel: &AtomicBool,
    key: &str,
    alias: &str,
    placement: bool,
) -> Result<Command> {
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
    Ok(cmd)
}

#[derive(Debug, PartialEq)]
enum Notice {
    Port(u16),
    Placement(u32, u32),
    Failure(&'static str),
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
        let (done, total) = (done.parse().ok()?, total.parse().ok()?);
        return (done <= total && total > 0).then_some(Notice::Placement(done, total));
    }
    let lower = line.to_ascii_lowercase();
    if [
        "out of memory",
        "failed to allocate",
        "cannot allocate memory",
        "std::bad_alloc",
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

pub(super) struct Diagnostics(mpsc::Receiver<Notice>);

impl Diagnostics {
    pub fn attach(child: &mut Owned) -> Result<Self> {
        let input = child
            .child
            .stderr
            .take()
            .context("Missing runtime diagnostics.")?;
        let (tx, rx) = mpsc::sync_channel(32);
        // Never log, persist or forward raw lines. Keep draining the pipe
        // during inference, including long metadata and malformed UTF-8.
        thread::Builder::new().spawn(move || {
            let mut reader = BufReader::new(input);
            let mut line = Vec::new();
            while let Ok(n) = (&mut reader).take(4096).read_until(b'\n', &mut line) {
                if n == 0 {
                    break;
                }
                if line.last() != Some(&b'\n') && n == 4096 {
                    if reader.skip_until(b'\n').is_err() {
                        break;
                    }
                } else if let Some(event) = notice(&String::from_utf8_lossy(&line)) {
                    let _ = tx.try_send(event);
                }
                line.clear();
            }
        })?;
        Ok(Self(rx))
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
            }
        }
        Ok(port)
    }

    pub fn wait_for_port(
        &self,
        child: &mut Owned,
        cancel: &AtomicBool,
        progress: &dyn Fn(Event),
    ) -> Result<u16> {
        let deadline = Deadline::seconds(600);
        loop {
            check_cancel(cancel)?;
            deadline.check()?;
            let reported = self.poll(progress)?;
            ensure!(
                child.alive(),
                "The local runtime stopped during startup. Check memory and runtime compatibility."
            );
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
            device_id(rows, "cuda", Some("NVIDIA RTX 4090")).unwrap(),
            "CUDA1"
        );
        assert_eq!(
            device_id(rows, "vulkan", Some("AMD Radeon RX 7900")).unwrap(),
            "Vulkan0"
        );
        assert_eq!(device_id(rows, "metal", None).unwrap(), "MTL0");
        assert!(device_id(rows, "cuda", None).is_err());
        assert!(device_id(rows, "vulkan", Some("remote")).is_err());
        assert!(device_id(rows, "cuda", Some("NVIDIA RTX 409")).is_err());
        let twins = format!("{rows}CUDA2: NVIDIA RTX 4090 (24576 MiB, 500 MiB free)\n");
        assert!(device_id(&twins, "cuda", Some("NVIDIA RTX 4090")).is_err());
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
        let cmd = command(&spec, &cancel, "fixture-key", "alias", false).unwrap();
        let args: Vec<_> = cmd.get_args().map(|v| v.to_str().unwrap()).collect();
        assert!(!args.contains(&"fixture-key"));
        assert!(!args.contains(&"--verbosity"));
        let traced = command(&spec, &cancel, "fixture-key", "alias", true).unwrap();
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
        let Some(Notice::Failure(msg)) = notice("out of memory secret /home/you/name") else {
            panic!()
        };
        assert!(!msg.contains("secret") && !msg.contains('/'));
    }
}
