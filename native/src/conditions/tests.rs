use super::*;
use crate::{
    checks::{self, Level},
    history::Check,
};
use serde_json::Value;

const MINUTE: u64 = 60_000;
const WEEK_MS: u64 = 7 * 24 * 60 * MINUTE;
const BASE: u64 = 2 * WEEK_MS;
const NOW: u64 = 4 * WEEK_MS;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../desktop/spec/recorded-splits.json")).unwrap()
}

fn date(r: &mut Run, at: u64) {
    r.at = at;
    r.id = format!("local-{at}-{}", &r.identity[..12]);
    let t = r.trace.as_mut().unwrap();
    t.started_at = at - t.done_ms;
}

// Preserve the recorded placement and arrival offsets. Dates, app categories,
// observation flags and answers below are synthetic inputs to the comparison.
fn trial(at: u64, apps: &[&str]) -> Run {
    let mut data = fixture();
    let mut r: Run = serde_json::from_value(data["setup"]["last"].take()).unwrap();
    let m: Machine = serde_json::from_value(data["machine"].take()).unwrap();
    date(&mut r, at);
    r.apps = apps.iter().map(|s| (*s).to_owned()).collect();
    r.environment = Some(Environment {
        platform: m.platform,
        arch: m.arch,
        threads: m.threads,
        driver: Some("fixture".into()),
        status: Status::Stable,
    });
    r.check_level = Some(Level::Deep);
    r.check_ms = Some(2_000);
    r.checks = checks::names(Level::Deep)
        .map(|name| Check {
            name: name.into(),
            passed: true,
            detail: "internal-only".into(),
        })
        .collect();
    let t = r.trace.as_mut().unwrap();
    for s in &mut t.samples {
        s.observation = Some(if s.ms < t.prompt_ms {
            Observation::Before
        } else {
            Observation::Running
        });
    }
    r
}

fn saved(runs: &[&Run]) -> Result<(tempfile::TempDir, History)> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    for run in runs {
        assert!(db.store(run)?);
    }
    Ok((root, db))
}

fn offload_one_less(r: &mut Run) {
    r.layers -= 1;
    let t = r.trace.as_mut().unwrap();
    t.placement.as_mut().unwrap().gpu_layers -= 1;
}

#[test]
fn comparisons_name_the_job_and_never_pair_it_with_three_chat_checks() -> Result<()> {
    let mut chat = trial(BASE, &[]);
    chat.check_level = Some(Level::Quick);
    chat.checks.truncate(3);
    let mut job = trial(BASE + MINUTE, &["browser"]);
    job.check_level = Some(Level::Json);
    job.checks.truncate(3);
    for (row, name) in job.checks.iter_mut().zip(checks::names(Level::Json)) {
        row.name = name.into();
    }
    let (_root, db) = saved(&[&chat, &job])?;
    let read = |r: &Run| -> Result<Value> { Ok(serde_json::to_value(compare(&db, &r.id, NOW)?)?) };
    assert_eq!(read(&chat)?["selected"]["checkLevel"], "quick");
    assert_eq!(read(&job)?["selected"]["checkLevel"], "json");
    let mut repeat = job.clone();
    repeat.apps.clear();
    date(&mut repeat, BASE + 2 * MINUTE);
    db.store(&repeat)?;
    let pair = read(&job)?;
    assert_eq!(pair["fewer"]["id"], repeat.id);
    assert_eq!(pair["fewer"]["checkLevel"], "json");
    assert_eq!(pair["more"]["checkLevel"], "json");
    Ok(())
}

#[test]
fn nearest_strict_superset_keeps_each_runs_own_readings_and_early_stop() -> Result<()> {
    let a = trial(BASE, &["browser"]);
    let mut b = trial(BASE + MINUTE, &["browser", "voice chat"]);
    b.checks.truncate(3);
    b.checks[0].passed = false;
    b.checks[2].passed = false;
    b.decode = 17.25;
    let start = &mut b.trace.as_mut().unwrap().samples[0];
    start.ram_available = Some(12_000_000_000);
    start.vram_free = None;

    let same = trial(BASE - 15_000, &["browser"]);
    let swap = trial(BASE - 30_000, &["editor", "music"]);
    let mut faster = trial(BASE - 2 * MINUTE, &[]);
    faster.decode = 75.5;
    let (_root, db) = saved(&[&faster, &same, &swap, &a, &b])?;
    for id in [&a.id, &b.id] {
        let result = compare(&db, id, NOW)?;
        assert!(!serde_json::to_string(&result)?.contains("internal-only"));
        let Comparison::Pair {
            fewer,
            more,
            shared,
            driver_checked,
        } = result
        else {
            panic!("expected two comparable trials");
        };
        assert!(!shared && driver_checked);
        assert_eq!(fewer.id, a.id);
        assert_eq!(more.id, b.id);
        assert_eq!(fewer.apps, ["browser"]);
        assert_eq!(more.apps, ["browser", "voice chat"]);
        assert_eq!(more.decode, 17.25);
        assert_eq!(
            fewer.graphics_free,
            a.trace.as_ref().unwrap().samples[0].vram_free
        );
        assert_eq!(more.graphics_free, None);
        assert_eq!(more.ram_free, Some(12_000_000_000));
        assert_eq!((fewer.passed, fewer.attempted, fewer.expected), (6, 6, 6));
        assert_eq!((more.passed, more.attempted, more.expected), (1, 3, 6));
    }
    Ok(())
}

#[test]
fn an_explicit_repeat_keeps_the_selected_baseline_after_reopening_history() -> Result<()> {
    let mut browser = trial(BASE, &["browser"]);
    browser.decode = 20.;
    let mut editor = trial(BASE + MINUTE, &["editor"]);
    editor.decode = 10.;
    let mut both = trial(BASE + 2 * MINUTE, &["browser", "editor"]);
    both.decode = 15.;
    both.repeat_of = Some(browser.id.clone());
    let (dir, db) = saved(&[&browser, &editor, &both])?;
    drop(db);
    let db = History::open(dir.path())?;
    let Comparison::Pair { fewer, more, .. } = compare(&db, &both.id, NOW)? else {
        panic!("missing selected pair")
    };
    assert_eq!(fewer.id, browser.id);
    assert_eq!(more.id, both.id);
    assert!(fewer.decode > more.decode);

    // Absence, a changed setup or an expired baseline cannot fall back to editor.
    let mut wrong = browser.clone();
    wrong.context = Some(8192);
    let mut old = browser.clone();
    date(&mut old, BASE - WEEK_MS);
    for baseline in [None, Some(wrong), Some(old)] {
        let (other, db) = saved(&[&editor])?;
        if let Some(r) = baseline {
            both.repeat_of = Some(r.id.clone());
            db.store(&r)?;
        }
        db.store(&both)?;
        assert!(matches!(
            compare(&db, &both.id, NOW)?,
            Comparison::Single { .. }
        ));
        drop(db);
        drop(other);
    }
    Ok(())
}

#[test]
fn repeat_review_rechecks_capacity_and_start_requires_a_new_comparable_app_set() -> Result<()> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    let r = trial(now - MINUTE, &["browser"]);
    let (dir, _db) = saved(&[&r])?;
    let mut h = plan::simulate(
        "offline",
        &plan::Choices {
            level: Level::Deep,
            selected: Some("q35-9".into()),
            layers: Some(33),
            ..Default::default()
        },
    )?;
    h.machine = serde_json::from_value(fixture()["machine"].take())?;
    h.machine.apps_known = true;
    h.machine.gpus[0].driver = Some("fixture".into());
    h.setup.gpu = Some(r.gpu.clone());
    h.setup.runtime_id = r.build.clone();
    h.setup.threads = r.threads;
    let review = |h: &plan::Home| can_repeat(dir.path(), &r.id, h, RepeatStep::Review);
    let accepted = |h: &plan::Home| can_repeat(dir.path(), &r.id, h, RepeatStep::Start);
    for (apps, ok) in [
        (vec!["browser"], false),
        (vec!["editor"], false),
        (vec!["browser", "inference"], false),
        (vec!["browser", "editor"], true),
        (vec![], true),
    ] {
        h.machine.apps = apps.into_iter().map(String::from).collect();
        assert!(review(&h)?);
        assert_eq!(accepted(&h)?, ok);
    }
    h.machine.apps_known = false;
    assert!(!accepted(&h)?);
    h.machine.apps_known = true;
    h.machine.ram_total -= 4096;
    assert!(review(&h)?);
    h.machine.ram_total -= 1 << 30;
    assert!(!review(&h)? && !accepted(&h)?);
    h.machine.ram_total += (1 << 30) + 4096;
    h.machine.unified = true;
    assert!(!review(&h)?);
    h.machine.unified = false;
    h.machine.gpus[0].total = None;
    assert!(!review(&h)?);
    Ok(())
}

#[test]
fn earlier_match_wins_by_distance_and_newer_breaks_a_tie() -> Result<()> {
    let anchor = trial(BASE, &["editor", "music"]);
    let earlier = trial(BASE - MINUTE, &["editor"]);
    let later = trial(BASE + 2 * MINUTE, &["music"]);
    let (_root, db) = saved(&[&anchor, &later, &earlier])?;
    let picked = || -> Result<String> {
        let Comparison::Pair { fewer, more, .. } = compare(&db, &anchor.id, NOW)? else {
            panic!("expected a nearby match");
        };
        assert_eq!(more.id, anchor.id);
        Ok(fewer.id)
    };
    assert_eq!(picked()?, earlier.id);
    let tie = trial(BASE + MINUTE, &[]);
    assert!(db.store(&tie)?);
    assert_eq!(picked()?, tie.id);
    Ok(())
}

#[test]
fn same_file_with_other_placements_cannot_bury_the_only_match() -> Result<()> {
    let a = trial(BASE, &[]);
    let b = trial(BASE + 502 * MINUTE, &["editor"]);
    let (_root, db) = saved(&[&a, &b])?;
    let mut noise = b.clone();
    offload_one_less(&mut noise);
    for n in 1..=501 {
        date(&mut noise, BASE + n * MINUTE);
        assert!(db.store(&noise)?);
    }
    assert!(!db.list()?.iter().any(|r| r.id == a.id));
    for id in [&a.id, &b.id] {
        assert!(
            matches!(compare(&db, id, NOW)?, Comparison::Pair { fewer, more, .. }
            if fewer.id == a.id && more.id == b.id)
        );
    }
    Ok(())
}

fn both_directions(a: &Run, b: &Run, pair: bool) -> Result<()> {
    let (_root, db) = saved(&[a, b])?;
    for id in [&a.id, &b.id] {
        let result = compare(&db, id, NOW)?;
        assert!(
            matches!(
                (pair, &result),
                (true, Comparison::Pair { .. }) | (false, Comparison::Single { .. })
            ),
            "{id} gave {result:?}"
        );
    }
    Ok(())
}

#[test]
fn include_exactly_seven_days_but_exclude_checks_touching_the_next_start() -> Result<()> {
    let a = trial(BASE, &[]);
    let mut b = trial(BASE + WEEK_MS, &["music"]);
    both_directions(&a, &b, true)?;
    date(&mut b, BASE + WEEK_MS + 1);
    both_directions(&a, &b, false)?;

    let boundary = a.at + a.check_ms.unwrap() + b.trace.as_ref().unwrap().done_ms;
    date(&mut b, boundary + 1);
    both_directions(&a, &b, true)?;
    date(&mut b, boundary);
    both_directions(&a, &b, false)?;
    date(&mut b, boundary - 1);
    both_directions(&a, &b, false)
}

#[test]
fn wall_clock_tolerance_must_not_allow_overlapping_recordings() -> Result<()> {
    let mut a = trial(BASE, &["music"]);
    a.trace.as_mut().unwrap().started_at += 3_000;
    let mut b = trial(BASE + MINUTE, &[]);
    let at = BASE + 2_500 + b.trace.as_ref().unwrap().done_ms;
    date(&mut b, at);
    both_directions(&a, &b, false)
}

type Change = (&'static str, fn(&mut Run));

#[test]
fn every_setup_difference_excludes_a_nearby_result() -> Result<()> {
    let a = trial(BASE, &[]);
    let (_root, db) = saved(&[&a])?;
    let changes: &[Change] = &[
        ("file with matching ID prefix", |r| {
            r.identity.replace_range(12.., &"f".repeat(52))
        }),
        ("runtime", |r| r.build.push_str("-other")),
        ("quantization", |r| r.quant = "Q5_K_M".into()),
        ("processor", |r| r.cpu.push_str(" v2")),
        ("GPU", |r| r.gpu.push_str(" Ti")),
        ("backend", |r| r.backend = "vulkan".into()),
        ("worker threads", |r| r.threads -= 1),
        ("placement", offload_one_less),
        ("CPU experts", |r| r.cpu_experts = Some(1)),
        ("cache", |r| r.cache = "q8_0".into()),
        ("context", |r| r.context = Some(8192)),
        ("prompt length", |r| r.prompt += 1),
        ("suite", |r| {
            r.check_level = Some(Level::Quick);
            r.checks.truncate(3);
        }),
        ("OS", |r| {
            r.environment.as_mut().unwrap().platform = "linux".into()
        }),
        ("architecture", |r| {
            r.environment.as_mut().unwrap().arch = "aarch64".into()
        }),
        ("host threads", |r| {
            r.environment.as_mut().unwrap().threads += 1
        }),
        ("driver", |r| {
            r.environment.as_mut().unwrap().driver = Some("other".into())
        }),
        ("missing driver", |r| {
            r.environment.as_mut().unwrap().driver = None
        }),
        ("RAM capacity", |r| {
            *r.trace.as_mut().unwrap().ram_total.as_mut().unwrap() += 1 << 30
        }),
        ("VRAM capacity", |r| {
            *r.trace.as_mut().unwrap().vram_total.as_mut().unwrap() += 1
        }),
    ];
    for (i, (field, change)) in changes.iter().enumerate() {
        let mut b = trial(BASE + (i as u64 + 1) * MINUTE, &["browser"]);
        change(&mut b);
        assert!(db.store(&b)?);
        assert!(
            matches!(compare(&db, &a.id, NOW)?, Comparison::Single { selected }
            if selected.id == a.id),
            "{field}"
        );
    }
    Ok(())
}

#[test]
fn invalid_timing_or_partial_evidence_disqualifies_either_side() -> Result<()> {
    let a = trial(BASE, &[]);
    let (_root, db) = saved(&[&a])?;
    let changes: &[Change] = &[
        ("legacy", |r| r.environment = None),
        ("no replay", |r| r.trace = None),
        ("busy preflight", |r| {
            r.trace.as_mut().unwrap().samples[0].busy = true
        }),
        ("missing capacity", |r| {
            r.trace.as_mut().unwrap().ram_total = None
        }),
        ("repeated app", |r| r.apps.push("browser".into())),
        ("unsorted apps", |r| r.apps.insert(0, "music".into())),
        ("unrecognized category", |r| {
            r.apps.push("unrecognized".into())
        }),
        ("method", |r| r.method = "llama-bench".into()),
        ("depth", |r| r.depth = 512),
        ("repetitions", |r| r.repeats = 2),
        ("short generation", |r| {
            r.output -= 1;
            r.trace.as_mut().unwrap().token_ms = None;
        }),
        ("unconfirmed placement", |r| r.layers -= 1),
        ("missing one answer", |r| r.checks.truncate(5)),
        ("impossible early stop", |r| {
            r.checks[0].passed = false;
            r.checks.truncate(3);
        }),
        ("missing check time", |r| r.check_ms = None),
        ("overflowing check time", |r| r.check_ms = Some(u64::MAX)),
        ("future finish", |r| r.check_ms = Some(NOW - r.at + 1)),
        ("future sample", |r| date(r, NOW + 1)),
        ("first arrival", |r| {
            let t = r.trace.as_ref().unwrap();
            r.first_ms = Some(t.delta_ms[0] - t.prompt_ms + 2);
        }),
        ("wall clock", |r| {
            r.trace.as_mut().unwrap().started_at -= 10_001
        }),
    ];
    for (i, (field, change)) in changes.iter().enumerate() {
        let mut b = trial(BASE + (i as u64 + 1) * MINUTE, &["browser"]);
        change(&mut b);
        assert!(db.store(&b)?);
        assert!(
            matches!(compare(&db, &b.id, NOW)?, Comparison::Unavailable { .. }),
            "{field}"
        );
        assert!(
            matches!(compare(&db, &a.id, NOW)?, Comparison::Single { .. }),
            "{field}"
        );
    }
    Ok(())
}

#[test]
fn only_the_owned_engine_is_optional_during_startup() -> Result<()> {
    let mut m: Machine = serde_json::from_value(fixture()["machine"].take())?;
    m.apps.clear();
    m.apps_known = false;
    assert_eq!(Observation::read(&m, &[], false), Observation::Unknown);
    m.apps_known = true;
    assert_eq!(Observation::read(&m, &[], false), Observation::Before);
    assert_eq!(Observation::read(&m, &[], true), Observation::Unknown);
    m.apps.push("inference".into());
    assert_eq!(Observation::read(&m, &m.apps, false), Observation::Conflict);
    assert_eq!(Observation::read(&m, &[], false), Observation::Before);
    assert_eq!(Observation::read(&m, &[], true), Observation::Running);
    m.apps.push("music".into());
    assert_eq!(Observation::read(&m, &[], true), Observation::Changed);
    for group in ["another inference app", "game"] {
        m.apps[1] = group.into();
        for ready in [false, true] {
            assert_eq!(Observation::read(&m, &[], ready), Observation::Conflict);
        }
    }
    m.unavailable = true;
    assert_eq!(Observation::read(&m, &[], true), Observation::Unknown);
    Ok(())
}

#[test]
fn one_bad_sample_defeats_a_stable_summary_even_when_the_last_reading_recovers() -> Result<()> {
    use Observation::{Before, Changed, Conflict, Running, Unknown};
    let a = trial(BASE, &[]);
    let (_root, db) = saved(&[&a])?;
    let cases = [
        (0, Some(Running), false, Status::Unknown),
        (1, Some(Conflict), false, Status::Conflict),
        (2, Some(Changed), false, Status::Changed),
        (4, Some(Before), false, Status::Unknown),
        (5, Some(Running), true, Status::Unknown),
        (5, None, false, Status::Unknown),
        (5, Some(Before), false, Status::Unknown),
        (6, Some(Changed), false, Status::Changed),
        (6, Some(Conflict), false, Status::Conflict),
        (8, Some(Unknown), false, Status::Unknown),
    ];
    for (i, (index, observation, unavailable, expected)) in cases.into_iter().enumerate() {
        let mut b = trial(BASE + (i as u64 + 1) * MINUTE, &["music"]);
        let s = &mut b.trace.as_mut().unwrap().samples[index];
        s.observation = observation;
        s.unavailable = unavailable;
        assert!(db.store(&b)?);
        assert!(
            matches!(compare(&db, &b.id, NOW)?, Comparison::Unavailable { reason }
            if reason == expected),
            "sample {index}, {observation:?}"
        );
    }
    assert!(matches!(
        compare(&db, &a.id, NOW)?,
        Comparison::Single { .. }
    ));
    Ok(())
}

#[test]
fn no_driver_comparison_never_claims_a_verified_driver_or_invents_a_second_pool() -> Result<()> {
    for backend in ["metal", "vulkan", "cpu"] {
        let mut a = trial(BASE, &[]);
        a.backend = backend.into();
        let env = a.environment.as_mut().unwrap();
        env.driver = None;
        let t = a.trace.as_mut().unwrap();
        if backend == "metal" {
            t.unified = true;
            env.platform = "macos".into();
            env.arch = "aarch64".into();
            a.gpu = "Fixture GPU".into();
        }
        if backend == "cpu" {
            a.gpu.clear();
            a.layers = 0;
            t.placement = None;
        }
        if backend != "vulkan" {
            t.model_buffers = None;
            t.vram_total = None;
            for s in &mut t.samples {
                s.vram_free = None;
                s.vram_used = None;
            }
        }
        let mut b = a.clone();
        date(&mut b, BASE + MINUTE);
        b.apps.push("music".into());
        let (_root, db) = saved(&[&a, &b])?;
        let Comparison::Pair {
            fewer,
            more,
            shared,
            driver_checked,
        } = compare(&db, &b.id, NOW)?
        else {
            panic!("expected a {backend} pair");
        };
        assert!(!driver_checked);
        assert_eq!(shared, backend == "metal");
        for reading in [fewer, more] {
            assert!(reading.ram_free.is_some());
            assert_eq!(reading.graphics_free.is_some(), backend == "vulkan");
        }
        if backend == "vulkan" {
            b.environment.as_mut().unwrap().driver = Some("known".into());
            both_directions(&a, &b, false)?;
        }
    }
    Ok(())
}

#[test]
fn two_unknown_cuda_drivers_are_not_a_match() -> Result<()> {
    for driver in [None, Some("  ".to_owned())] {
        let mut a = trial(BASE, &[]);
        let mut b = trial(BASE + MINUTE, &["music"]);
        for r in [&mut a, &mut b] {
            r.environment.as_mut().unwrap().driver = driver.clone();
        }
        let (_root, db) = saved(&[&a, &b])?;
        for id in [&a.id, &b.id] {
            assert!(!matches!(compare(&db, id, NOW)?, Comparison::Pair { .. }));
        }
    }
    Ok(())
}
