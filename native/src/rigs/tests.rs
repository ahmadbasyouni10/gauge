use super::*;
use crate::{
    checks,
    history::{Check, Run},
};
use serde_json::{Value, json};

fn local() -> Run {
    let mut data: Value =
        serde_json::from_str(include_str!("../../../desktop/spec/recorded-splits.json")).unwrap();
    let mut trial: Run = serde_json::from_value(data["setup"]["last"].take()).unwrap();
    trial.check_level = Some(checks::Level::Quick);
    trial.checks = checks::names(checks::Level::Quick)
        .enumerate()
        .map(|(i, name)| Check {
            name: name.into(),
            passed: i != 1,
            detail: "/private/user/private-host SECRET".into(),
        })
        .collect();
    trial.cpu = "SECRET-CPU".into();
    trial.apps = vec!["SECRET".into()];
    trial.title = "SECRET".into();
    trial
}

#[test]
fn every_focused_report_carries_the_job_but_no_prompt_or_answer() -> Result<()> {
    use checks::Level;
    for level in [Level::Json, Level::Tools, Level::Math, Level::Recall] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let mut run = local();
        run.check_level = Some(level);
        for (row, name) in run.checks.iter_mut().zip(checks::names(level)) {
            row.name = name.to_owned();
        }
        db.store(&run)?;
        let copy = preview(root.path(), &run.id)?;
        let report = check_submission(&copy.payload)?.report;
        assert_eq!(report.level, level);
        assert_eq!(report.checks, [true, false, true]);
        assert!(!copy.payload.contains("SECRET"));
        for name in checks::names(level) {
            assert!(!copy.payload.contains(name));
        }
    }
    Ok(())
}

#[test]
fn only_the_exact_public_subset_survives_a_saved_preview() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let run = local();
    db.store(&run)?;
    let result = preview(root.path(), &run.id)?;
    assert!(!result.payload.contains("SECRET"));
    assert!(!result.payload.contains("private"));
    assert!(!result.payload.contains(&run.id));
    assert!(!result.payload.contains(&run.at.to_string()));
    let review = check_submission(&result.payload)?;
    assert_eq!(review.report.checks, [true, false, true]);
    assert_eq!(review.report.model, "q35-9");
    assert_eq!(review.report.hardware.family, "GeForce RTX 3060");
    assert!(!review.duplicate);
    assert_eq!(review.flag, None);
    assert_eq!(db.list()?.len(), 1);
    assert!(preview(root.path(), "../other").is_err());
    assert!(db.by_id("' OR 1=1").unwrap().is_none());
    let mut newer = run.clone();
    newer.trace = None;
    for i in 1..=500 {
        newer.id = format!("newer-{i}");
        newer.at += 1;
        db.store(&newer)?;
    }
    assert!(!db.list()?.iter().any(|r| r.id == run.id));
    assert_eq!(preview(root.path(), &run.id)?.payload, result.payload);
    Ok(())
}

#[test]
fn reject_unknown_keys_and_impossible_or_unreviewed_measurements() -> Result<()> {
    let a = Archive::bundled()?;
    let valid = &a.reports[0].report;
    let raw = serde_json::to_string(valid)?;
    assert!(check_submission(&raw)?.duplicate);
    assert!(check_submission(&raw.replace("{\"schema\":", "{\"schema\":1,\"schema\":")).is_err());
    assert!(
        check_submission(&raw.replace("{\"schema\":", "{\"hostname\":null,\"schema\":")).is_err()
    );
    assert!(check_submission(&format!("{}{}", raw, " ".repeat(MAX_REPORT))).is_err());
    let source = serde_json::to_value(valid)?;
    for (key, value) in [
        ("model", json!("../../project")),
        ("identity", json!("f".repeat(64))),
        ("build", json!("b13171-win-cuda-host")),
        ("schema", json!(2)),
        (
            "hardware",
            json!({"family":"GeForce RTX 3060","pool":"graphics","memoryGiB":12,"sn":"private"}),
        ),
        ("day", json!("2099-01-01")),
        ("day", json!("2026-12-14")),
        ("day", json!("2026-02-30")),
        ("threads", json!(0)),
        ("threads", json!(13)),
        ("output", json!(127)),
        ("layers", json!(0)),
        ("cache", json!("secret")),
        ("context", json!(900)),
        ("cpuExperts", json!(1)),
        ("prompt", json!(0)),
        ("checks", json!([true, false])),
        ("checks", json!([false, false, true, true, true, true])),
        ("checks", json!([true, false, true])),
        ("checks", json!([true, true, true, true, true, null])),
        ("decodeMilli", json!(0)),
        ("firstMs", json!(-5)),
    ] {
        let mut changed = source.clone();
        changed[key] = value;
        assert!(check_submission(&changed.to_string()).is_err(), "{key}");
    }
    let mut cpu = source.clone();
    cpu["hardware"] = json!({"family":"CPU","pool":"shared","memoryGiB":32});
    cpu["layers"] = json!(0);
    cpu["build"] = json!("b13171-win-static");
    assert!(check_submission(&cpu.to_string()).is_err());
    cpu["build"] = json!("b13171-macos-metal-arm64");
    assert!(check_submission(&cpu.to_string()).is_ok());
    Ok(())
}

#[test]
fn invalid_or_legacy_summaries_cannot_claim_a_checked_result() {
    let catalog = Catalog::bundled().unwrap();
    let mut good = local();
    let trace = good.trace.take().unwrap();
    for change in 0..8 {
        let mut run = good.clone();
        let mut trace = trace.clone();
        match change {
            0 => run.checks.clear(),
            1 => run.reported_layers = Some(3),
            2 => run.method = "llama-bench".into(),
            3 => run.id = "import-1".into(),
            4 => run.cache = "secret".into(),
            5 => run.first_ms = Some(20_000),
            6 => trace.started_at = 123,
            _ => run.quant = "unexpected".into(),
        };
        assert!(Report::from_run(&run, &trace, &catalog).is_err());
    }
}

#[test]
fn flag_anomalies_without_turning_a_small_or_different_trial_into_a_baseline() {
    let mut a = Archive::bundled().unwrap();
    let mut row = a.reports[0].clone();
    row.source = Source::Community;
    let mut subject = row.report.clone();
    subject.decode_milli = 500_000;
    a.reports.clear();
    for n in 0..4 {
        row.report.decode_milli = 65_000 + n;
        a.reports.push(row.clone());
    }
    assert_eq!(a.flag(&subject), None);
    row.report.context *= 2;
    a.reports.push(row.clone());
    assert_eq!(a.flag(&subject), None);
    row.report.context /= 2;
    row.report.decode_milli += 1;
    a.reports.push(row.clone());
    assert_eq!(a.flag(&subject), Some(Flag::OutsidePeers));
    subject.decode_milli = 3_000_001;
    assert_eq!(a.flag(&subject), Some(Flag::UnusualRate));
    subject.decode_milli = 62_000;
    subject.first_ms = Some(301_000);
    assert_eq!(a.flag(&subject), Some(Flag::UnusualDelay));
    assert_eq!(a.reports.len(), 6);
}

#[test]
fn reject_a_spoofed_source_and_keep_the_last_reviewed_reports() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let catalog = Catalog::bundled()?;
    let mut a = Archive::bundled()?;
    let rev = "a".repeat(40);
    let update = |a: &Archive, r: &str| {
        store::update(&db, &catalog, r, |name, max| {
            assert_eq!(name, "rigs");
            assert_eq!(max, LIMIT as u64);
            Ok(serde_json::to_string(a)?)
        })
    };
    let mut community = a.reports[1].clone();
    a.reports[1].source = Source::Community;
    assert!(update(&a, &rev)?.is_none());
    a.reports[1].source = Source::Project;
    community.report.decode_milli += 10;
    a.reports.push(community);
    assert!(update(&a, &rev)?.is_none());
    a.reports.last_mut().unwrap().source = Source::Community;
    let saved = update(&a, &rev)?.unwrap();
    db.write_index(CACHE, &saved, || Ok(()))?;
    assert_eq!(
        store::current(&db, &catalog)?
            .0
            .reports
            .last()
            .unwrap()
            .source,
        Source::Community
    );
    let mut retired = Catalog::bundled()?;
    retired.models.retain(|m| m.id != a.reports[0].report.model);
    let (active, kept) = store::current(&db, &retired)?;
    assert_eq!(kept.as_ref(), Some(&rev));
    assert_eq!(active.reports.len(), a.reports.len() - 1);
    assert_eq!(active.reports.last().unwrap().source, Source::Community);
    let next = "b".repeat(40);
    a.reports.push(a.reports[0].clone());
    assert!(update(&a, &next)?.is_none());
    assert!(store::update(&db, &catalog, &next, |_, _| anyhow::bail!("offline"))?.is_none());
    assert_eq!(store::current(&db, &catalog)?.1, Some(rev));
    let mut ahead: Value = serde_json::from_str(&saved)?;
    ahead["archive"]["asOf"] = json!("2099-01-03");
    db.write_index(CACHE, &ahead.to_string(), || Ok(()))?;
    assert!(store::current(&db, &catalog)?.1.is_none());
    assert!(update(&Archive::bundled()?, &next)?.is_none());
    db.write_index(CACHE, "broken", || Ok(()))?;
    assert!(store::current(&db, &catalog)?.1.is_none());
    Ok(())
}
