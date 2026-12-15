use super::*;
use crate::history::Check;
use serde_json::{Value, json};

fn trial() -> Run {
    let mut data: Value =
        serde_json::from_str(include_str!("../../../desktop/spec/recorded-splits.json")).unwrap();
    let mut run: Run = serde_json::from_value(data["setup"]["last"].take()).unwrap();
    run.reported_layers = run.trace.take().and_then(|t| t.reported_layers());
    run.title = "/Users/private/model".into();
    run.quant = "private".into();
    run.build = "private".into();
    run.cpu = "private".into();
    run.apps = vec!["private".into()];
    run.check_level = Some(Level::Deep);
    run.checks = checks::names(Level::Deep)
        .take(3)
        .enumerate()
        .map(|(i, name)| Check {
            name: name.into(),
            passed: i == 0,
            detail: "private".into(),
        })
        .collect();
    run
}

#[test]
fn failed_job_names_the_actual_test_on_its_ticket() -> Result<()> {
    let mut run = trial();
    run.check_level = Some(Level::Tools);
    for (row, name) in run.checks.iter_mut().zip(checks::names(Level::Tools)) {
        row.name = name.to_owned();
    }
    let ticket = json!(writing(&run, &Catalog::bundled()?)?);
    assert_eq!(ticket["kind"], "task");
    assert_eq!(ticket["level"], "tools");
    assert_eq!(
        ticket["missed"],
        json!([run.checks[1].name, run.checks[2].name])
    );
    assert!(!ticket.to_string().contains("private"));
    Ok(())
}

#[test]
fn a_ticket_regrades_the_selected_trial_and_keeps_early_stops() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut run = trial();
    run.decode = 52.5;
    History::open(root.path())?.store(&run)?;
    rusqlite::Connection::open(root.path().join("gauge.sqlite3"))?.execute(
        "UPDATE measurements SET payload=json_set(payload,'$.verdict',json(?1))",
        [r#"{"grade":"cooking","reason":"passed","passed":6,"expected":6}"#],
    )?;
    let source = serde_json::from_value(json!({"kind":"run","id":run.id}))?;
    assert_eq!(
        json!(preview(root.path(), source)?),
        json!({
            "day":"2026-12-15","title":"Qwen3.5 9B","quant":"Q4_K_M",
            "device":"GeForce RTX 3060","runtime":"llama.cpp · CUDA","context":4096,
            "kind":"chat","grade":"cooked","reason":"failed","level":"deep",
            "sample":{"benchmark":false,"depth":0,"repeats":1,"output":128},
            "requested":33,"confirmed":null,"cpuExperts":0,
            "passed":1,"attempted":3,"expected":6,"missed":["Follow instructions","Extract JSON"],
            "decode":52.5,"firstMs":92,"temperature":61.0,"client":null,"medianMs":null
        })
    );
    let missing = Source::Run {
        id: "../private".into(),
    };
    assert!(preview(root.path(), missing).is_err());
    Ok(())
}

#[test]
fn imported_speed_keeps_its_rate_without_borrowing_other_readings() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut db = History::open(root.path())?;
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../Baseline.json");
    db.import(&path, &Catalog::bundled()?)?;
    let run = db.list()?.into_iter().find(|r| r.depth == 4096).unwrap();
    let ticket = preview(root.path(), Source::Run { id: run.id })?;
    assert_eq!(
        json!(ticket),
        json!({
            "day":"2026-12-13","title":"Qwen3.5 9B","quant":"Q4_K_M",
            "device":"GeForce RTX 3060","runtime":"llama.cpp · CUDA","context":null,
            "kind":"speed","grade":"ungraded","reason":"speedOnly","level":null,
            "sample":{"benchmark":true,"depth":4096,"repeats":3,"output":128},
            "requested":99,"confirmed":null,"cpuExperts":0,
            "passed":0,"attempted":0,"expected":0,"missed":[],
            "decode":run.decode,"firstMs":null,"temperature":null,"client":null,"medianMs":null
        })
    );
    Ok(())
}

#[test]
fn changing_the_layer_split_changes_the_printed_setup() -> Result<()> {
    let study: Value =
        serde_json::from_str(include_str!("../../../desktop/spec/recorded-splits.json"))?;
    let catalog = Catalog::bundled()?;
    let sample = |index: usize| -> Result<_> {
        writing(
            &serde_json::from_value(study["history"][index].clone())?,
            &catalog,
        )
    };
    let (full, partial) = (sample(0)?, sample(3)?);
    assert_eq!(full.title, partial.title);
    assert_eq!(full.device, partial.device);
    assert_eq!((full.requested, partial.requested), (Some(33), Some(1)));
    assert!(full.decode > partial.decode);
    Ok(())
}

#[test]
fn unknown_labels_and_broken_checks_cannot_supply_printable_text() -> Result<()> {
    let mut run = trial();
    run.gpu.push_str(" /private");
    run.identity = "/private".into();
    run.checks[2].name = "/private".into();
    run.temperature = Some(999.);
    let catalog = Catalog::bundled()?;
    let ticket = writing(&run, &catalog)?;
    assert!(!serde_json::to_string(&ticket)?.contains("private"));
    assert_eq!(ticket.grade, Grade::Ungraded);
    assert!(ticket.missed.is_empty() && ticket.temperature.is_none());
    assert_eq!(ticket.device, "GPU");
    assert_eq!(ticket.title, "Unlisted model");
    assert!(ticket.quant.is_none());
    run.backend = "cpu".into();
    run.temperature = Some(45.);
    let cpu = writing(&run, &catalog)?;
    assert_eq!(cpu.device, "CPU");
    assert!(cpu.temperature.is_none());
    assert_eq!(engine("cuda", "Apple M3").0, "GPU");
    assert_eq!(
        engine("vulkan", "AMD Radeon RX 7900 XTX").0,
        "Radeon RX 7900 XTX"
    );
    assert_eq!(engine("metal", "Apple M3").0, "Apple M3");
    assert_eq!(
        engine("cuda/private", "GeForce RTX 3060"),
        ("Unknown".into(), "llama.cpp")
    );
    run.method = "/private".into();
    let unknown = writing(&run, &catalog)?;
    assert_eq!(unknown.runtime, "Unknown");
    assert_eq!(unknown.device, "Unknown");
    run.at = u64::MAX;
    assert!(writing(&run, &catalog).is_err());
    Ok(())
}

#[test]
fn only_a_public_digest_can_identify_a_new_file() -> Result<()> {
    let mut current = Catalog::bundled()?;
    let file = current.models.iter_mut().find(|m| m.id == "q4-35").unwrap();
    file.title = "private".into();
    file.quant = "private".into();
    file.files[0].sha256 = "a".repeat(64);
    let identity = file.identity();
    current.validate()?;
    assert_eq!(
        labels(&identity, &current)?,
        ("Shard 1 aaaaaaaaaaaa".into(), None)
    );
    let reversed = identity.split('.').rev().collect::<Vec<_>>().join(".");
    assert_eq!(
        labels(&reversed, &current)?,
        ("Unlisted model".into(), None)
    );
    Ok(())
}

#[test]
fn callers_can_only_select_a_result() {
    for value in [
        json!({"kind":"run","id":"id","title":"private"}),
        json!({"kind":"run","id":{"path":"private"}}),
        json!({"kind":"coding","id":"id","row":-1}),
        json!({"kind":"coding","id":"id","row":0,"grade":"cooking"}),
        json!({"kind":"community","id":"id"}),
    ] {
        assert!(serde_json::from_value::<Source>(value).is_err());
    }
}
