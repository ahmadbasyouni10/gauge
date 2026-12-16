use serde_json::{Value, json};
use std::{
    env, fs,
    path::PathBuf,
    process::{Command, Output},
    sync::atomic::{AtomicUsize, Ordering},
};

struct Sandbox(PathBuf);
impl Sandbox {
    fn create() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = env::temp_dir().join(format!("gauge-fixture-{}-{id}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn gauge(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_gauge"))
            .args(args)
            .current_dir(&self.0)
            .env("GAUGE_HOME", &self.0)
            .output()
            .unwrap()
    }

    fn model(&self, name: &str) {
        let mut data = [0u8; 64];
        data[..4].copy_from_slice(b"GGUF");
        data[4] = 3;
        data[8] = 1;
        fs::write(self.0.join(name), data).unwrap();
    }

    fn raw(&self, name: &str) {
        let mut source: Value = serde_json::from_str(include_str!("../../Baseline.json")).unwrap();
        let rows = source["rows"].as_array_mut().unwrap();
        rows.truncate(2);
        for row in &mut *rows {
            row["model_filename"] = json!(format!("/home/private/{name}"));
        }
        fs::write(self.0.join("raw.json"), serde_json::to_vec(rows).unwrap()).unwrap();
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn parse(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn history_keeps_the_plain_array_and_resumes_across_invocations() {
    use gauge_local::history::{History, Run};
    let sandbox = Sandbox::create();
    let db = History::open(&sandbox.0).unwrap();
    let mut fixture: Value =
        serde_json::from_str(include_str!("../../desktop/spec/recorded-splits.json")).unwrap();
    let mut run: Run = serde_json::from_value(fixture["setup"]["last"].take()).unwrap();
    run.trace = None;
    for i in 0..41 {
        run.id = format!("cli-{i:02}");
        assert!(db.store(&run).unwrap());
    }
    let recent = parse(sandbox.gauge(&["history"]));
    assert_eq!(recent, json!(db.list().unwrap()));
    let page = parse(sandbox.gauge(&["history", "--page"]));
    assert_eq!(
        page["runs"].as_array().unwrap(),
        &recent.as_array().unwrap()[..40]
    );
    assert_eq!(page["skipped"], 0);
    let token = page["next"].as_str().unwrap();
    let tail = parse(sandbox.gauge(&["history", "--after", token]));
    assert_eq!(tail["runs"], json!([recent[40]]));
    assert_eq!(tail["reviewable"], json!({"cli-00":"q35-9"}));
    assert_eq!(tail["next"], Value::Null);
    let bad = sandbox.gauge(&["history", "--after", "bad"]);
    assert!(!bad.status.success() && bad.stdout.is_empty());
}

#[test]
fn checks_shards_without_loading_tensors() {
    let s = Sandbox::create();
    let name = "example-00001-of-00002.gguf";
    s.model(name);
    let args = ["doctor", "--runtime-dir", ".", "--model", name];
    assert!(!s.gauge(&args).status.success());
    s.model("example-00002-of-00002.gguf");
    let result = parse(s.gauge(&args));
    assert_eq!(result["model"]["shards"], 2);
    assert_eq!(result["model"]["bytes"], 128);
    assert_eq!(result["runtime"]["bench"], false);
    assert!(result["machine"]["nvidia"].is_null());
    assert!(result["machine"]["total_kib"].as_u64().unwrap() > 0);
    fs::write(s.0.join(name), b"unexpected file").unwrap();
    assert!(!s.gauge(&args).status.success());
}

#[test]
fn ingests_with_snapshot_and_protects_existing_files() {
    let s = Sandbox::create();
    s.raw("local.gguf");
    let save = ["doctor", "--output", "hardware.json"];
    assert!(s.gauge(&save).status.success());
    assert!(!s.gauge(&save).status.success());
    let result = parse(s.gauge(&[
        "ingest",
        "--snapshot",
        "hardware.json",
        "--input",
        "raw.json",
        "--profile",
        "quiet",
    ]));
    assert_eq!(result["meta"]["schema"], 1);
    assert_eq!(result["meta"]["profile"], "Quiet");
    assert_eq!(result["meta"]["source"], "import");
    assert!(!result.to_string().contains("private"));
    fs::write(s.0.join("result.json"), result.to_string()).unwrap();
    let checked = parse(s.gauge(&["check", "--input", "result.json"]));
    assert_eq!(checked["trialsPerPhase"], 3);
}

#[test]
fn terminal_runs_share_the_desktop_lease() {
    let sandbox = Sandbox::create();
    let _live = gauge_local::session::lease(&sandbox.0).unwrap();
    let output = sandbox.gauge(&[
        "run",
        "--runtime-dir",
        ".",
        "--profile",
        "quiet",
        "--model",
        "missing.gguf",
    ]);
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("Another Gauge session"));
}

#[cfg(unix)]
fn mock(dir: &std::path::Path, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let file = dir.join("llama-bench");
    fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
#[test]
fn runner_passes_one_model_argument_and_checks_requested_depths() {
    let s = Sandbox::create();
    let name = "a b; echo hello.gguf";
    s.model(name);
    s.raw(name);
    mock(
        &s.0,
        r#"test "$1" = "-m" && test "$(basename "$2")" = 'a b; echo hello.gguf' && cat raw.json"#,
    );
    let args = [
        "run",
        "--runtime-dir",
        ".",
        "--profile",
        "busy",
        "--model",
        name,
    ];
    let result = parse(s.gauge(&args));
    assert_eq!(result["meta"]["sha256"].as_str().unwrap().len(), 64);
    assert_eq!(result["meta"]["suite"], "Quick");
    assert_eq!(result["meta"]["source"], "native");
    let mut wrong = args.to_vec();
    wrong.extend(["--depths", "0,512", "--output", "wrong.json"]);
    assert!(!s.gauge(&wrong).status.success());
    assert!(!s.0.join("wrong.json").exists());
}

#[cfg(unix)]
#[test]
fn failed_or_timed_out_processes_leave_no_report() {
    let s = Sandbox::create();
    s.model("a.gguf");
    s.raw("a.gguf");
    let args = [
        "run",
        "--runtime-dir",
        ".",
        "--profile",
        "desktop",
        "--model",
        "a.gguf",
        "--timeout",
        "1",
        "--output",
        "out.json",
    ];
    for script in ["cat raw.json; exit 1", "exec sleep 10"] {
        mock(&s.0, script);
        let output = s.gauge(&args);
        assert!(!output.status.success());
        assert!(!s.0.join("out.json").exists());
        if script.starts_with("exec") {
            assert!(String::from_utf8_lossy(&output.stderr).contains("exceeded"));
        }
    }
}
