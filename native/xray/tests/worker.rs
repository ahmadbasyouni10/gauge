// Exercise worker dispatch from the same subsystem used by the desktop.
#![cfg_attr(windows, windows_subsystem = "windows")]

use gauge_runner::Launch;
use std::{
    env, fs,
    io::Write,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

fn main() {
    // A test-only child can interrupt a write or stall before replying.
    if env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--gauge-xray-worker")
    {
        let request: serde_json::Value =
            serde_json::from_str(&env::var("GAUGE_XRAY_REQUEST").unwrap()).unwrap();
        let model = request["model"].as_str().unwrap();
        if model.ends_with("pipe-check.gguf") {
            let graph = serde_json::json!({
                "nodes": [{"op":"ADD","stage":"other","shape":[1,1,1,1],"layer":null,"device":null}],
                "omitted": 0
            });
            let fixture = serde_json::json!({"promptTokens":2,"prefill":graph,"decode":graph});
            serde_json::to_writer(std::io::stdout(), &fixture).unwrap();
            std::io::stdout().flush().unwrap();
            return;
        }
        if model.ends_with("interrupted.gguf") {
            std::io::stdout().write_all(b"{\"promptTokens\":").unwrap();
            return;
        }
        if model.ends_with("stalled.gguf") {
            thread::sleep(Duration::from_secs(30));
            return;
        }
    }
    gauge_xray::worker_if_requested();

    let root = env::temp_dir().join(format!("gauge x-ray 日本語 {}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let mut spec = Launch {
        model: root.join("unverified model.gguf"),
        dir: root.clone(),
        layers: 0,
        cpu_experts: 0,
        threads: 2,
        context: 512,
        backend: "cpu".into(),
        gpu: None,
        cache: "f16".into(),
    };
    fs::write(&spec.model, b"GGUF").unwrap();
    let cancelled = gauge_xray::trace(&spec, &AtomicBool::new(true)).unwrap_err();
    assert_eq!(cancelled.to_string(), "Cancelled.");
    let failure = gauge_xray::trace(&spec, &AtomicBool::new(false)).unwrap_err();
    assert!(failure.to_string().contains("verified llama.cpp"));
    assert!(!failure.to_string().contains("unverified model"));
    fs::remove_file(&spec.model).unwrap();

    spec.model = root.join("pipe-check.gguf");
    let pipe_check = gauge_xray::trace(&spec, &AtomicBool::new(false)).unwrap();
    assert_eq!(pipe_check.decode.nodes.len(), 1);

    spec.model = root.join("interrupted.gguf");
    let interrupted = gauge_xray::trace(&spec, &AtomicBool::new(false)).unwrap_err();
    assert_eq!(interrupted.to_string(), "Incomplete X-ray output.");

    spec.model = root.join("stalled.gguf");
    let cancel = AtomicBool::new(false);
    let start = Instant::now();
    thread::scope(|scope| {
        scope.spawn(|| {
            thread::sleep(Duration::from_millis(200));
            cancel.store(true, Ordering::Relaxed);
        });
        let failure = gauge_xray::trace(&spec, &cancel).unwrap_err();
        assert_eq!(failure.to_string(), "Cancelled.");
    });
    assert!(start.elapsed() < Duration::from_secs(10));
    fs::remove_dir(root).unwrap();
}
