//! Synthetic local trials only. No sensors or model loads.
use super::*;
use crate::{
    checks::{self, Level},
    plan::simulate,
    verdict::{Reason, WRITING, assess},
};
use serde_json::json;

fn fixture() -> (Machine, Setup) {
    let home = simulate("cpu", &Choices::default()).unwrap();
    let mut setup = home.setup;
    setup.blocked = None;
    (home.machine, setup)
}

fn trial(m: &Machine, s: &Setup, at: u64, level: Level, misses: &[usize]) -> Run {
    serde_json::from_value(json!({
        "id": format!("trial-{at}"), "at": at,
        "identity": s.model.identity(), "title": s.model.title, "quant": s.model.quant,
        "method": WRITING, "build": s.runtime_id, "cpu": m.cpu, "gpu": "", "backend": s.backend,
        "threads": s.threads, "layers": s.layers, "cpuExperts": s.cpu_experts, "cache": s.cache,
        "context": s.context, "depth": 0, "prompt": 24, "output": 128, "repeats": 1,
        "prefill": 50., "decode": 20., "firstMs": 100, "apps": [], "checkLevel": level,
        "checks": checks::names(level).enumerate().map(|(i,name)| json!({
            "name": name, "passed": !misses.contains(&i), "detail": format!("{at}-{i}")
        })).collect::<Vec<_>>(),
    }))
    .unwrap()
}

fn file(source: impl evidence::Source, m: &Machine, s: &Setup) -> Entry {
    let catalog = Catalog {
        as_of: "2026-01-01".into(),
        models: vec![s.model.clone()],
    };
    entries(source, m, &catalog, &Choices::default(), vec![s.clone()])
        .unwrap()
        .pop()
        .unwrap()
}

#[test]
fn a_focused_test_never_appears_as_an_answer_in_chat() {
    let (m, s) = fixture();
    let cat = Catalog {
        as_of: "2026-01-01".into(),
        models: vec![s.model.clone()],
    };
    let choices = Choices {
        level: Level::Recall,
        ..Default::default()
    };
    let mut early = trial(&m, &s, 1, Level::Deep, &[0, 1]);
    early.checks.truncate(3);
    let runs = vec![
        early,
        trial(&m, &s, 2, Level::Recall, &[]),
        trial(&m, &s, 3, Level::Quick, &[]),
    ];
    let here = entries(runs.clone(), &m, &cat, &choices, vec![s.clone()])
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(here.focused.unwrap().id, "trial-2");
    assert_eq!(here.setup.check_run_id.as_deref(), Some("trial-2"));
    assert!(!here.ruled_out);
    assert_eq!(here.answer.unwrap().id, "trial-1");
    assert!(!here.task_run_ids.contains_key("Find two records"));
    let general = file(runs, &m, &s);
    assert!(general.focused.is_none());
    assert!(general.ruled_out);
    assert_eq!(general.setup.check_run_id.as_deref(), Some("trial-1"));
}

#[test]
fn latest_json_does_not_replace_the_unresolved_chat_failure() {
    let (m, s) = fixture();
    for passed in [false, true] {
        let deep = trial(&m, &s, 1, Level::Deep, if passed { &[2] } else { &[5] });
        let quick = trial(&m, &s, 2, Level::Quick, if passed { &[] } else { &[2] });
        for runs in [vec![deep.clone(), quick.clone()], vec![quick, deep]] {
            let entry = file(runs, &m, &s);
            assert!(entry.ruled_out && entry.setup.failed_checks);
            assert_eq!(entry.setup.check_run_id.as_deref(), Some("trial-1"));
            let wire = json!(entry);
            assert_eq!(wire["answer"]["id"], "trial-1");
            assert_eq!(wire["answer"]["checks"][2]["passed"], !passed);
            assert_eq!(wire["taskRunIds"]["Extract JSON"], "trial-2");
            assert!(wire["taskRunIds"].get("Find two records").is_none());
            assert!(wire.get("taskRuns").is_none(), "reuse setup.last");
            let last = &wire["setup"]["last"];
            assert_eq!(last["id"], "trial-2");
            assert_eq!(last["checks"][2]["passed"], passed);
            assert_eq!(last["checks"][2]["detail"], "2-2");
            assert_eq!(last["verdict"]["expected"], 3);
        }
    }
}

#[test]
fn archived_speed_only_file_keeps_its_latest_measurement_without_answers() {
    let (m, s) = fixture();
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let mut speed = trial(&m, &s, 1, Level::Quick, &[]);
    speed.checks.clear();
    speed.check_level = None;
    db.store(&speed).unwrap();
    speed.id = "later".into();
    speed.at = 2;
    speed.apps.push("browser".into());
    db.store(&speed).unwrap();
    speed.identity.push('0');
    for at in 3..=502 {
        speed.at = at;
        speed.id = format!("other-{at}");
        db.store(&speed).unwrap();
    }
    let entry = file(&db, &m, &s);
    assert_eq!(entry.setup.last.unwrap().id, "later");
    assert!(entry.setup.timing.is_none());
    assert!(entry.answer.is_none() && entry.focused.is_none());
    assert!(!entry.ruled_out && entry.task_runs.is_empty());
}

#[test]
fn early_stop_keeps_only_real_attempts_even_beyond_the_history_page() {
    let (m, s) = fixture();
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    db.store(&trial(&m, &s, 1, Level::Deep, &[])).unwrap();
    db.store(&trial(&m, &s, 2, Level::Deep, &[5])).unwrap();
    let mut early = trial(&m, &s, 3, Level::Deep, &[0, 2]);
    early.checks.truncate(3);
    db.store(&early).unwrap();
    let mut speed = early.clone();
    speed.checks.clear();
    speed.check_level = None;
    for at in 4..=503 {
        speed.at = at;
        speed.id = format!("speed-{at}");
        db.store(&speed).unwrap();
    }
    let entry = file(&db, &m, &s);
    assert_eq!(entry.setup.last.unwrap().id, "speed-503");
    assert_eq!(entry.answer.unwrap().id, "trial-3");
    assert_eq!(entry.task_run_ids.len(), 3);
    for name in ["Call a tool", "Calculate totals", "Find two records"] {
        assert_eq!(entry.task_run_ids[name], "trial-2");
    }
    assert_eq!(entry.task_runs.len(), 1);
    let trial = &entry.task_runs[0];
    assert_eq!(trial.at, 2);
    assert!(!trial.checks[5].passed);
    assert!(trial.environment.is_none());
    assert_eq!(trial.verdict.unwrap().reason, Reason::Failed);
}

#[test]
fn questions_keep_their_own_conditions_when_only_the_older_speed_matches() {
    use crate::conditions::{Environment, Status};

    let (mut m, s) = fixture();
    m.apps_known = true;
    let mut stable = Environment::capture(&m, &s, None);
    stable.status = Status::Stable;
    let mut deep = trial(&m, &s, 1, Level::Deep, &[5]);
    deep.environment = Some(stable.clone());
    let mut standard = trial(&m, &s, 2, Level::Standard, &[4]);
    standard.environment = Some(stable);
    standard.apps.push("browser".into());
    let mut quick = trial(&m, &s, 3, Level::Quick, &[]);
    quick.environment = Some(Environment::capture(&m, &s, None));
    let entry = file(vec![quick, deep, standard], &m, &s);
    assert_eq!(entry.setup.last.unwrap().id, "trial-1");
    assert_eq!(entry.answer.unwrap().id, "trial-1");
    assert_eq!(entry.task_runs.len(), 2);
    let attempt = |name: &str| {
        entry
            .task_runs
            .iter()
            .find(|r| r.id == entry.task_run_ids[name])
            .unwrap()
    };
    let math = attempt("Calculate totals");
    assert_eq!(math.id, "trial-2");
    assert_eq!(math.apps, ["browser"]);
    assert!(!math.checks[4].passed);
    let json = attempt("Extract JSON");
    assert_eq!(json.id, "trial-3");
    assert_eq!(json.environment.as_ref().unwrap().status, Status::Missing);
    assert!(json.checks[2].passed);
}

#[test]
fn clock_ties_favor_a_miss_on_that_question_then_break_ties_by_id() {
    let (m, s) = fixture();
    let mut deep = trial(&m, &s, 1, Level::Deep, &[5]);
    deep.id = "z".into();
    let mut quick = trial(&m, &s, 1, Level::Quick, &[2]);
    quick.id = "a".into();
    let mut other = quick.clone();
    other.id = "b".into();
    let runs = vec![deep, quick, other];
    for order in [runs.clone(), runs.into_iter().rev().collect()] {
        let entry = file(order, &m, &s);
        assert_eq!(entry.answer.unwrap().id, "z");
        assert_eq!(entry.task_run_ids.len(), 1);
        assert_eq!(entry.task_run_ids["Extract JSON"], "b");
    }
}

#[test]
fn invalid_answers_and_other_setups_cannot_supply_a_task_result() {
    let (m, s) = fixture();
    let deep = trial(&m, &s, 1, Level::Deep, &[2]);
    let mut newer = trial(&m, &s, 2, Level::Quick, &[]);
    newer.verdict = Some(assess(&newer));
    let changes: [fn(&mut Run); 11] = [
        |r| r.identity.push('0'),
        |r| r.quant.push('0'),
        |r| r.cpu.push('0'),
        |r| r.build.push('0'),
        |r| r.context = Some(8192),
        |r| r.reported_layers = Some(1),
        |r| r.output = 127,
        |r| r.depth = 64,
        |r| r.checks.swap(0, 1),
        |r| r.check_level = None,
        |r| r.check_level = Some(Level::Deep),
    ];
    for change in changes {
        let mut invalid = newer.clone();
        change(&mut invalid);
        let entry = file(vec![deep.clone(), invalid], &m, &s);
        let wire = json!(entry);
        assert_eq!(wire["answer"]["id"], deep.id);
        assert!(wire.get("taskRunIds").is_none());
        assert!(wire.get("taskRuns").is_none());
    }
}
