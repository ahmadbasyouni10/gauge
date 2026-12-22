use super::*;
use serde_json::{Value, json};

const ORIGINAL: &str = include_str!("../../../web/coding-sample.mjs");
const CURRENT: &str = include_str!("../../../web/transfer-sample.mjs");

fn json_text(sample: &str) -> &str {
    sample.strip_prefix("export default ").unwrap().trim()
}

fn sample(source: &str) -> Value {
    serde_json::from_str(json_text(source)).unwrap()
}

fn import(report: &Value) -> Result<Study> {
    parse(&serde_json::to_vec(report)?, &Catalog::bundled()?)
}

fn row<'a>(study: &'a Study, model: &str, client: &str) -> &'a Row {
    study
        .rows
        .iter()
        .find(|r| r.model_id == model && r.client.id == client)
        .unwrap()
}

// Rebuild pack.mjs's two hashes without a Node installation or a grader.
// The order of definition fields and editable filenames matters to JSON.stringify.
#[test]
fn pinned_manifests_match_the_local_task_sources() {
    #[derive(Deserialize, Serialize)]
    #[serde(deny_unknown_fields)]
    struct Definition {
        id: String,
        title: String,
        kind: String,
        description: String,
        tags: Vec<String>,
        prompt: String,
        editable: Vec<String>,
    }
    fn names(code: &str) -> Vec<&str> {
        code.lines()
            .filter_map(|line| {
                line.strip_prefix("test('")?
                    .split_once('\'')
                    .map(|(name, _)| name)
            })
            .collect()
    }
    fn verify(raw: &str, files: &[(&str, &str)], public: &str, hidden: &str) {
        let def: Definition = serde_json::from_str(raw).unwrap();
        assert!(
            def.editable
                .iter()
                .map(String::as_str)
                .eq(files.iter().map(|f| f.0))
        );
        let inputs = files
            .iter()
            .copied()
            .chain([("public.mjs", public)])
            .map(|(name, body)| format!("{}:{}", json!(name), json!(body)))
            .collect::<Vec<_>>()
            .join(",");
        let source = format!(
            "[{},{{{inputs}}},{}]",
            serde_json::to_string(&def).unwrap(),
            json!(hidden)
        );
        let mut task = json!(def);
        task["before"] = json!(
            files
                .iter()
                .copied()
                .collect::<std::collections::BTreeMap<_, _>>()
        );
        task["tests"] = json!({"public": names(public), "hidden": names(hidden)});
        task["fingerprint"] = json!(format!("{:x}", Sha256::digest(source)));
        let manifest: wire::Task = serde_json::from_value(task).unwrap();
        manifest.summary().unwrap();
    }
    macro_rules! pin {
        ($id:literal, $($file:literal),+) => {
            verify(
                include_str!(concat!("../../../coding/tasks/", $id, "/task.json")),
                &[$(($file, include_str!(concat!("../../../coding/tasks/", $id, "/fixture/", $file)))),+],
                include_str!(concat!("../../../coding/tasks/", $id, "/fixture/public.mjs")),
                include_str!(concat!("../../../coding/tasks/", $id, "/hidden.mjs")),
            );
        };
    }
    pin!("csv", "csv.mjs");
    pin!("intervals", "ranges.mjs");
    pin!("lru", "cache.mjs");
    pin!("pages", "merge.mjs", "sync.mjs");
    pin!("pool", "pool.mjs");
    pin!("transfer", "replay-data.mjs");
}

#[test]
fn original_scores_match_the_web_scorer_including_failures() {
    let catalog = Catalog::bundled().unwrap();
    let s = parse(json_text(ORIGINAL).as_bytes(), &catalog).unwrap();
    assert_eq!((s.started_at, s.at), (1_797_190_137_224, 1_797_191_195_560));
    assert_eq!((s.rounds, s.context, s.cache.as_str()), (2, 16384, "q8_0"));
    assert_eq!((s.tasks.len(), s.rows.len()), (5, 4));
    for (id, client, solved, reliable, public, hidden, output, wall, median) in [
        ("q4-35", "opencode", 6, 3, 24, 52, 8878, 348997, 29585.5),
        ("q4-35", "aider", 5, 2, 26, 49, 3676, 170733, 16440.5),
        ("q35-9", "opencode", 0, 0, 6, 8, 14764, 333161, 44112.5),
        ("q35-9", "aider", 0, 0, 23, 35, 7209, 178086, 13292.0),
    ] {
        let r = row(&s, id, client);
        assert_eq!(r.identity, catalog.get(id).unwrap().identity());
        assert_eq!(
            (r.layers, r.cpu_experts),
            (99, if id == "q4-35" { 29 } else { 0 })
        );
        assert_eq!((r.solved, r.reliable, r.attempts), (solved, reliable, 10));
        assert_eq!((r.public_passed, r.hidden_passed), (public, hidden));
        assert_eq!((r.public_total, r.hidden_total), (30, 60));
        assert_eq!((r.output, r.wall_ms, r.median_ms), (output, wall, median));
    }
    let failures = &row(&s, "q35-9", "opencode").outcomes;
    assert_eq!(
        failures
            .iter()
            .filter(|o| o.status == "incomplete tests")
            .count(),
        2
    );
    assert_eq!(failures.iter().filter(|o| o.status == "budget").count(), 6);
    assert_eq!(
        s,
        serde_json::from_slice::<Study>(&serde_json::to_vec(&s).unwrap()).unwrap()
    );
}

#[test]
fn current_producer_reports_keep_per_model_placement() {
    let catalog = Catalog::bundled().unwrap();
    let s = parse(json_text(CURRENT).as_bytes(), &catalog).unwrap();
    let r = row(&s, "q4-35", "opencode");
    assert_eq!((r.layers, r.cpu_experts, r.reliable), (99, 29, 1));
    assert_eq!(
        (r.solved, r.attempts, r.public_passed, r.hidden_passed),
        (2, 2, 6, 16)
    );
    assert_eq!((r.wall_ms, r.median_ms, r.output), (56482, 28241.0, 1178));
    assert_eq!(r.client.version, "1.19.6");
    assert_eq!(s.tasks[0].id, "transfer");
    let mut v = sample(CURRENT);
    v["attempts"].as_array_mut().unwrap().reverse();
    assert_eq!(s, import(&v).unwrap());
}

#[test]
fn native_flags_and_requested_counts_are_preserved() {
    let mut v = sample(CURRENT);
    v["engine"] = json!("llama.cpp b13171");
    v["hardware"] = json!("NVIDIA GeForce RTX 3060 · 12 GiB VRAM · 31.1 GiB RAM");
    v["models"][0]["extra"] = json!(["-ngl", "33"]);
    v["models"][1]["extra"] = json!(["-ngl", "42", "--n-cpu-moe", "29"]);
    v["arguments"][3] = json!("f16");
    v["arguments"][5] = json!("f16");
    v["arguments"][7] = json!("8192");
    v["arguments"].as_array_mut().unwrap().extend(
        [
            "--no-webui",
            "--no-webui-mcp-proxy",
            "--no-slots",
            "--no-cors-credentials",
            "--no-context-shift",
            "--split-mode",
            "none",
            "--fit",
            "off",
            "--threads",
            "8",
            "--verbosity",
            "4",
            "--device",
            "CUDA0",
            "--no-cache-prompt",
            "--no-log-prefix",
            "--no-log-timestamps",
            "--log-colors",
            "off",
        ]
        .map(Value::from),
    );
    let s = import(&v).unwrap();
    assert_eq!(s.hardware, v["hardware"]);
    assert_eq!(
        s.arguments,
        serde_json::from_value::<Vec<String>>(v["arguments"].clone()).unwrap()
    );
    assert_eq!((s.context, s.cache.as_str()), (8192, "f16"));
    assert_eq!(row(&s, "q35-9", "aider").layers, 33);
    assert_eq!(row(&s, "q4-35", "aider").layers, 42);
    for (raw, expected) in [
        ("31.7 GiB RAM", "31.7 GiB RAM"),
        (
            "NVIDIA GeForce RTX 3060 · 11.99609375 GiB VRAM · 31.7 GiB RAM",
            "NVIDIA GeForce RTX 3060 · 11.99609375 GiB VRAM · 31.7 GiB RAM",
        ),
        (
            "NVIDIA GeForce RTX 4070 Laptop GPU · 8 GiB VRAM · 15.7 GiB RAM",
            "NVIDIA GeForce RTX 4070 Laptop GPU · 8 GiB VRAM · 15.7 GiB RAM",
        ),
        (
            "AMD Radeon RX 7900 XTX · 24 GiB VRAM · 62.7 GiB RAM",
            "AMD Radeon RX 7900 XTX · 24 GiB VRAM · 62.7 GiB RAM",
        ),
        (
            "RTX 4090 · 24 GiB VRAM · 64 GB RAM",
            "RTX 4090 · 24 GiB VRAM · 64 GB RAM",
        ),
        (
            "NVIDIA GeForce RTX 4090 (private@example.org) · 24 GiB VRAM · 63.7 GiB RAM",
            "24 GiB VRAM · 63.7 GiB RAM",
        ),
        (
            "/private/device · 12 GiB VRAM · 31.7 GiB RAM",
            "12 GiB VRAM · 31.7 GiB RAM",
        ),
        ("12 GiB VRAM · /private/31.7 GiB RAM", "Local device"),
    ] {
        v["hardware"] = json!(raw);
        assert_eq!(import(&v).unwrap().hardware, expected);
    }
    for device in ["Vulkan1", "MTL0", "none"] {
        let mut cpu = v.clone();
        let args = cpu["arguments"].as_array_mut().unwrap();
        let index = args.iter().position(|v| v == "CUDA0").unwrap();
        args[index] = json!(device);
        args.extend(["--no-kv-offload", "--no-op-offload"].map(Value::from));
        cpu["models"][0]["extra"] = json!(["-ngl", "0"]);
        assert_eq!(row(&import(&cpu).unwrap(), "q35-9", "aider").layers, 0);
    }
}

#[test]
fn no_imported_source_prompts_paths_or_untrusted_labels_survive() {
    let mut v = sample(ORIGINAL);
    let private = r"C:\private-marker\file.mjs";
    v["models"][0]["title"] = json!("Qwen4");
    v["models"][0]["variant"] = json!(private);
    v["hardware"] = json!(private);
    v["attempts"][0]["edits"]["ranges.mjs"] = json!(private);
    v["attempts"][0]["calls"][0]["tools"][0] = json!(private);
    v["attempts"][1]["error"] = json!(private);
    let s = import(&v).unwrap();
    assert_eq!(row(&s, "q35-9", "opencode").title, "Qwen3.5 9B");
    let json = serde_json::to_string(&s).unwrap();
    for forbidden in [
        "private-marker",
        ".mjs",
        "mergeBusy",
        "prompt",
        "before",
        "edits\":{",
        "gauge-9b",
        "accessOrder",
    ] {
        assert!(!json.contains(forbidden), "{forbidden}");
    }
    v[private] = json!(private);
    assert!(!format!("{:#}", import(&v).unwrap_err()).contains("private-marker"));
}

#[test]
fn zero_credit_for_timeouts_and_no_solve_for_unchanged_submissions() {
    for status in [
        "timeout",
        "grader timeout",
        "client error",
        "out of scope",
        "missing file",
        "failed",
        "HTTP 503",
        "fetch failed",
    ] {
        let mut v = sample(CURRENT);
        let a = &mut v["attempts"][2];
        assert_eq!(a["model"], "gauge-q4");
        assert_eq!(a["client"], "opencode");
        a["status"] = json!(status);
        a["edits"] = json!({});
        for side in ["public", "hidden"] {
            a[side].as_array_mut().unwrap().fill(Value::Null);
        }
        a["wallMs"] = json!(180001);
        let s = import(&v).unwrap();
        let r = row(&s, "q4-35", "opencode");
        assert_eq!((r.solved, r.reliable, r.attempts), (1, 0, 2));
        assert_eq!((r.public_passed, r.hidden_passed), (3, 8));
        assert_eq!((r.public_total, r.hidden_total), (6, 16));
        assert_eq!(r.output, 1178);
        assert_eq!(r.outcomes[0].status, status);
        assert_eq!(r.wall_ms, 180001 + r.outcomes[1].wall_ms);
        v["attempts"][2]["status"] = json!("grader error");
        assert!(import(&v).is_err());
    }
    let mut v = sample(CURRENT);
    v["attempts"][2]["edits"] = json!({});
    let s = import(&v).unwrap();
    let r = row(&s, "q4-35", "opencode");
    assert_eq!(r.solved, 1);
    assert!(!r.outcomes[0].edited);
    v["attempts"][2]["edits"] = v["tasks"][0]["before"].clone();
    assert!(import(&v).is_err());
}

#[test]
fn a_deadline_during_a_request_keeps_wall_time_and_only_finished_usage() {
    let mut v = sample(CURRENT);
    let a = &mut v["attempts"][2];
    let first = a["calls"][0].clone();
    a["status"] = json!("timeout");
    a["wallMs"] = json!(180005);
    a["interruptedMs"] = json!(179000);
    a["calls"] = json!([]);
    a["edits"] = json!({});
    for side in ["public", "hidden"] {
        a[side].as_array_mut().unwrap().fill(Value::Null);
    }
    let study = import(&v).unwrap();
    let r = row(&study, "q4-35", "opencode");
    let attempt = &r.outcomes[0];
    assert_eq!(attempt.interrupted_ms, Some(179000));
    assert_eq!((attempt.output, attempt.calls), (0, 0));
    assert_eq!((r.solved, r.reliable, r.attempts), (1, 0, 2));
    assert_eq!(r.wall_ms, 180005 + r.outcomes[1].wall_ms);
    assert_eq!(r.output, r.outcomes[1].output);
    assert_eq!(
        study,
        serde_json::from_slice::<Study>(&serde_json::to_vec(&study).unwrap()).unwrap()
    );
    for (key, bad) in [
        ("status", json!("client error")),
        ("status", json!("complete")),
        ("wallMs", json!(179999)),
        ("wallMs", json!(240001)),
        ("interruptedMs", json!(0)),
        ("interruptedMs", json!(180006)),
        ("interruptedMs", Value::Null),
        (
            "hidden",
            json!([true, null, null, null, null, null, null, null]),
        ),
    ] {
        let mut bad_report = v.clone();
        bad_report["attempts"][2][key] = bad;
        assert!(import(&bad_report).is_err(), "{key}");
    }
    let mut missing = v.clone();
    missing["attempts"][2]
        .as_object_mut()
        .unwrap()
        .remove("interruptedMs");
    assert!(import(&missing).is_err());
    v["attempts"][2]["calls"] = json!([first]);
    v["attempts"][2]["interruptedMs"] = json!(180005);
    assert!(import(&v).is_err());
    v["attempts"][2]["interruptedMs"] = json!(100000);
    let study = import(&v).unwrap();
    let r = row(&study, "q4-35", "opencode");
    assert_eq!(r.outcomes[0].calls, 1);
    assert_eq!(json!(r.outcomes[0].output), first["output"]);
    v["attempts"][2]["calls"][0]["output"] = json!(2048);
    assert!(import(&v).is_err());
    v["attempts"][2]["calls"] = json!(vec![
        json!({"input":1,"cached":0,"output":1,"ms":1,"tools":[]});
        8
    ]);
    assert!(import(&v).is_err());
}

#[test]
fn clock_rounding_is_bounded_and_budget_is_cumulative() {
    let mut v = sample(CURRENT);
    let calls = v["attempts"][0]["calls"].as_array().unwrap();
    assert_eq!(calls.len(), 4);
    let ms: u64 = calls.iter().map(|c| c["ms"].as_u64().unwrap()).sum();
    v["attempts"][0]["wallMs"] = json!(ms - 2);
    assert!(import(&v).is_ok());
    v["attempts"][0]["wallMs"] = json!(ms - 3);
    assert!(import(&v).is_err());

    let mut v = sample(CURRENT);
    let c = &mut v["attempts"][0]["calls"][0];
    let ms = c["ms"].as_u64().unwrap();
    c["readMs"] = json!(1.0);
    c["writeMs"] = json!(ms);
    assert!(import(&v).is_ok());
    v["attempts"][0]["calls"][0]["writeMs"] = json!(ms as f64 + 0.1);
    assert!(import(&v).is_err());

    let mut v = sample(CURRENT);
    v["attempts"][0]["calls"][0]["output"] = json!(2047);
    assert!(import(&v).is_err());
    let mut v = sample(CURRENT);
    let c = &mut v["attempts"][0]["calls"][1];
    c["cached"] = json!(c["input"].as_u64().unwrap() + 1);
    assert!(import(&v).is_err());
}

#[test]
fn reject_invalid_and_ambiguous_identities() {
    let v = sample(CURRENT);
    let mut swapped = v.clone();
    swapped["models"][1]["sha256"]
        .as_array_mut()
        .unwrap()
        .reverse();
    assert!(import(&swapped).is_err());
    let mut short = v.clone();
    short["models"][1]["sha256"].as_array_mut().unwrap().pop();
    assert!(import(&short).is_err());
    let mut joined = v.clone();
    joined["models"][1]["sha256"] =
        json!([Catalog::bundled().unwrap().get("q4-35").unwrap().identity()]);
    assert!(import(&joined).is_err());
    let mut duplicate = v.clone();
    duplicate["models"][1]["sha256"] = v["models"][0]["sha256"].clone();
    duplicate["models"][1]["extra"] = v["models"][0]["extra"].clone();
    assert!(import(&duplicate).is_err());
    for field in ["models", "clients", "attempts"] {
        let mut modified = v.clone();
        modified[field][1] = v[field][0].clone();
        assert!(import(&modified).is_err(), "{field}");
    }
    let mut tasks = sample(ORIGINAL);
    tasks["tasks"][0] = tasks["tasks"][1].clone();
    assert!(import(&tasks).is_err());
    let mut missing = v;
    missing["attempts"].as_array_mut().unwrap().pop();
    assert!(import(&missing).is_err());
}

#[test]
fn reject_unrecognized_versions_flags_and_malformed_attempts() {
    let v = sample(CURRENT);
    for (path, value) in [
        ("/schema", json!("gauge.coding.v2")),
        ("/engine", json!("llama.cpp b13172")),
        ("/environment", json!("private/PATH")),
        ("/rounds", json!(11)),
        ("/policy/tokens", json!(2049)),
        ("/policy/seed", json!(0)),
        ("/clients/0/version", json!("2.0.0")),
        ("/clients/1/mode", json!("review")),
        ("/models/0/id", json!("BAD")),
        ("/models/0/extra", json!([])),
        ("/models/0/extra/1", json!("1000")),
        ("/models/1/extra/3", json!("1025")),
        ("/arguments/3", json!("f16")),
        ("/arguments/7", json!("8192.5")),
        ("/arguments/12", json!("--online")),
        ("/tasks/0/prompt", json!("changed")),
        ("/tasks/0/tests/hidden/0", json!("new check")),
        ("/tasks/0/before/replay-data.mjs", json!("mismatch")),
        ("/tasks/0/fingerprint", json!("x")),
        ("/attempts/0/fingerprint", json!("x")),
        ("/attempts/0/taskId", json!("lru")),
        ("/attempts/0/round", json!(3)),
        ("/attempts/0/status", json!("grader error")),
        ("/attempts/0/status", json!("timeout")),
        ("/attempts/0/status", json!("unrecognized")),
        ("/attempts/0/started", json!("invalid")),
        ("/attempts/0/edits", json!({"public.mjs":"edited"})),
        ("/attempts/0/public/0", Value::Null),
        ("/attempts/0/hidden", json!([true])),
        ("/attempts/0/wallMs", json!(180001)),
        ("/attempts/0/wallMs", json!(1)),
        ("/attempts/0/calls", json!([])),
        ("/attempts/0/calls/0/ms", json!(9999999999_u64)),
        ("/attempts/0/calls/0/readMs", json!(-1)),
        ("/attempts/0/calls/0/writeMs", json!(900000)),
        ("/attempts/0/calls/0/cached", json!(1)),
        ("/attempts/0/calls/0/input", json!(1.5)),
        ("/attempts/0/calls/0/output", json!(2049)),
    ] {
        let mut modified = v.clone();
        *modified.pointer_mut(path).unwrap() = value;
        assert!(import(&modified).is_err(), "{path}");
    }
    for tail in [
        json!(["-ngl", "99"]),
        json!(["-np", "1"]),
        json!(["--device", "CUDA0:private"]),
        json!(["--device"]),
        json!(["--host", "example.com"]),
    ] {
        let mut modified = v.clone();
        modified["arguments"]
            .as_array_mut()
            .unwrap()
            .extend(tail.as_array().unwrap().clone());
        assert!(import(&modified).is_err(), "{tail}");
    }
}

#[test]
fn reject_oversize_bad_json_and_duplicate_keys() {
    let catalog = Catalog::bundled().unwrap();
    let duplicate = json_text(CURRENT).replacen(
        r#""edits": {"#,
        r#""edits": {"replay-data.mjs":"first","replay-data.mjs":"second","#,
        1,
    );
    assert!(parse(duplicate.as_bytes(), &catalog).is_err());
    let duplicate =
        json_text(CURRENT).replacen(r#""schema":"#, r#""schema":"unknown","schema":"#, 1);
    assert!(parse(duplicate.as_bytes(), &catalog).is_err());
    assert!(parse(ORIGINAL.as_bytes(), &catalog).is_err());
    assert!(parse(&vec![b' '; LIMIT + 1], &catalog).is_err());
    let mut v = sample(CURRENT);
    v["attempts"][0]["edits"]["replay-data.mjs"] = json!("x".repeat(65_537));
    assert!(import(&v).is_err());
}

#[test]
fn reject_positional_arrays_instead_of_json_objects() {
    let v = sample(CURRENT);
    for (path, fields) in [
        ("/clients/0", &["id", "title", "version", "mode"][..]),
        (
            "/policy",
            &["tokens", "calls", "seconds", "temperature", "seed"][..],
        ),
        ("/tasks/0/tests", &["public", "hidden"][..]),
        (
            "/models/0",
            &["id", "title", "variant", "sha256", "extra"][..],
        ),
    ] {
        let mut malformed = v.clone();
        let obj = malformed.pointer_mut(path).unwrap();
        *obj = Value::Array(fields.iter().map(|key| obj[*key].clone()).collect());
        assert!(import(&malformed).is_err(), "{path}");
    }
}

#[test]
fn truncated_last_replies_cannot_earn_credit() {
    let pilot = import(&sample(CURRENT)).unwrap();
    let old = row(&pilot, "q35-9", "aider");
    assert!(
        old.outcomes
            .iter()
            .all(|o| o.status == "truncated" && !o.solved && !o.edited)
    );
    let mut report = sample(ORIGINAL);
    let a = report["attempts"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["status"] == "complete")
        .unwrap();
    a["calls"].as_array_mut().unwrap().last_mut().unwrap()["finish"] = json!("length");
    assert!(import(&report).is_err());
    let a = report["attempts"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["status"] == "complete")
        .unwrap();
    a["status"] = json!("truncated");
    a["edits"] = json!({});
    for key in ["public", "hidden"] {
        a[key].as_array_mut().unwrap().fill(Value::Null);
    }
    a.as_object_mut().unwrap().remove("error");
    import(&report).unwrap();
    let a = report["attempts"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["status"] == "truncated")
        .unwrap();
    a["calls"].as_array_mut().unwrap().last_mut().unwrap()["finish"] = json!("stop");
    assert!(import(&report).is_err());
}
