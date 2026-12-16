use super::*;
use crate::verdict::Reason;

fn partial_gpu(at: u64, level: Level, passed: bool) -> Run {
    let mut gpu = auto(&desktop(), "q35-9");
    gpu.layers = 16;
    let mut r = run(&gpu, at, 13.55, None);
    r.reported_layers = Some(16);
    set_checks(&mut r, level, passed);
    r
}

#[test]
fn an_old_graphics_check_is_visible_without_changing_the_cpu_offer() {
    let cpu = machine(32, 17);
    let file = local_file(&cpu, "q35-9");
    let smaller = auto(&cpu, "q35-4");
    let home = |rows| {
        pick(
            cpu.clone(),
            vec![smaller.clone(), file.clone()],
            rows,
            Priority::Balanced,
        )
    };
    let fresh = home(vec![]);
    assert_eq!(fresh.setup.model.id, file.model.id);
    assert_eq!(fresh.setup.backend, "cpu");
    assert!(json!(fresh).get("otherSetupId").is_none());
    for passed in [false, true] {
        let mut old = partial_gpu(1, Level::Quick, passed);
        old.title = "Earlier name".into();
        let h = home(vec![old]);
        assert_eq!(json!(h)["otherSetupId"], "test-1");
        assert_eq!(h.reviewable["test-1"], file.model.id);
        assert_eq!(h.history.len(), 1);
        let saved = &h.history[0];
        assert_eq!(saved.id, "test-1");
        assert_eq!(saved.layers, 16);
        assert_eq!(saved.verdict.unwrap().reason == Reason::Failed, !passed);
        assert_eq!(json!(h.setup), json!(fresh.setup));
        assert_eq!(json!(h.projection), json!(fresh.projection));
        assert_eq!(h.fits, fresh.fits);
        assert_eq!(h.measured, 0);
        assert_eq!(h.ruled_out_chat, 0);
        assert!(!h.no_good_chat);
        assert!(h.local_review_id.is_none() && h.chat_failure_id.is_none());
    }
}

#[test]
fn exact_answers_take_precedence_but_writing_alone_does_not() {
    let m = desktop();
    let file = auto(&m, "q35-9");
    let home = |rows| pick(m.clone(), vec![file.clone()], rows, Priority::Speed);
    let old = partial_gpu(2, Level::Deep, false);
    let timed = run(&file, 3, 40., None);
    let h = home(vec![old.clone(), timed.clone()]);
    assert_eq!(h.other_setup_id.as_deref(), Some("test-2"));
    assert!(h.setup.check_run_id.is_none() && !h.setup.failed_checks);
    assert_eq!(h.setup.last.unwrap().id, timed.id);
    assert!(h.setup.timing.is_some());
    for passed in [false, true] {
        let mut exact = run(&file, 1, 20., Some(passed));
        exact.apps.push("browser".into());
        exact.environment.as_mut().unwrap().driver = Some("earlier".into());
        let h = home(vec![exact, old.clone(), timed.clone()]);
        assert_eq!(h.setup.check_run_id.as_deref(), Some("test-1"));
        assert!(json!(h).get("otherSetupId").is_none());
        assert_eq!(h.setup.failed_checks, !passed);
    }
}

#[test]
fn other_setups_must_match_the_ordered_files_quant_and_actual_job() {
    let m = desktop();
    let file = auto(&m, "q4-35");
    let home = |rows, level| {
        pick_level(
            m.clone(),
            vec![file.clone()],
            rows,
            Priority::Balanced,
            level,
        )
    };
    let mut old = run(&file, 1, 18., Some(false));
    old.build.push_str("-earlier");
    let invalid: [fn(&mut Run); 14] = [
        |r| r.identity = r.identity.split('.').rev().collect::<Vec<_>>().join("."),
        |r| r.identity.truncate(64),
        |r| r.quant.push('0'),
        |r| r.method.push_str("-unknown"),
        |r| r.check_level = None,
        |r| r.checks.clear(),
        |r| r.checks.swap(0, 1),
        |r| r.checks[0].name.push_str("-new-version"),
        |r| r.reported_layers = Some(0),
        |r| r.has_trace = true,
        |r| r.environment.as_mut().unwrap().status = crate::conditions::Status::Device,
        |r| r.context = None,
        |r| r.depth = 512,
        |r| r.backend = "cpu".into(),
    ];
    for (i, change) in invalid.into_iter().enumerate() {
        let mut r = old.clone();
        r.grade();
        change(&mut r);
        let h = home(vec![r], Level::Quick);
        assert!(h.other_setup_id.is_none(), "invalid trial {i}");
    }
    old.environment = None; // Checks from before app tracking remain readable.
    let mut rows = vec![old];
    let jobs = [Level::Json, Level::Tools, Level::Recall, Level::Math];
    for (i, level) in jobs.into_iter().enumerate() {
        assert!(home(rows.clone(), level).other_setup_id.is_none());
        let mut focused = run(&file, i as u64 + 2, 20., None);
        focused.context = Some(8192);
        set_checks(&mut focused, level, true);
        rows.push(focused);
    }
    for (i, level) in std::iter::once(Level::Deep).chain(jobs).enumerate() {
        let h = home(rows.clone(), level);
        assert_eq!(h.other_setup_id, Some(format!("test-{}", i + 1)));
        assert!(h.setup.check_run_id.is_none() && h.chat_failure_id.is_none());
    }
}

#[test]
fn a_focused_history_link_cannot_clear_an_exact_chat_failure() {
    let cpu = machine(32, 17);
    let file = auto(&cpu, "q35-9");
    let rows = vec![
        partial_gpu(2, Level::Json, true),
        run(&file, 1, 12., Some(false)),
        partial_gpu(3, Level::Quick, true),
    ];
    let h = pick_level(cpu, vec![file], rows, Priority::Balanced, Level::Json);
    assert_eq!(h.chat_failure_id.as_deref(), Some("test-1"));
    assert_eq!(h.other_setup_id.as_deref(), Some("test-2"));
    assert!(h.setup.check_run_id.is_none());
}

#[test]
fn the_latest_setup_keeps_its_own_deep_miss_across_the_history_boundary() {
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let cpu = machine(32, 17);
    let file = auto(&cpu, "q35-9");
    let unrelated = auto(&cpu, "q35-4");
    let home = || pick(cpu.clone(), vec![file.clone()], &db, Priority::Quality);
    let mut deep = partial_gpu(1, Level::Deep, false);
    deep.environment = None;
    db.store(&deep).unwrap();
    let mut different = partial_gpu(2, Level::Deep, true);
    different.build.push_str("-other");
    db.store(&different).unwrap();
    for at in 3..=502 {
        db.store(&run(&unrelated, at, 40., None)).unwrap();
    }
    let h = home();
    assert_eq!(h.other_setup_id.as_deref(), Some("test-2"));
    assert_eq!(h.history.len(), 501);
    assert_eq!(h.history.last().unwrap().id, different.id);

    // A newer Quick pass returns to the original build. The other build's
    // Deep pass cannot cover its old failure, even across the page boundary.
    let mut quick = partial_gpu(503, Level::Quick, true);
    quick.apps.push("browser".into());
    quick.cpu = "  fixture  CPU".into();
    quick.gpu = "discrete".into();
    db.store_observed(&quick, Some(16)).unwrap();
    let h = home();
    assert_eq!(h.other_setup_id.as_deref(), Some("test-1"));
    assert_eq!(h.history.len(), 501);
    let miss = h.history.last().unwrap();
    assert_eq!(miss.id, deep.id);
    assert_eq!(miss.verdict.unwrap().reason, Reason::Failed);
    assert_eq!(h.reviewable[&deep.id], file.model.id);
    assert!(unresolved_failure(&db, &h).unwrap().is_none());
    assert_eq!(db.list().unwrap().len(), 500);

    db.store(&partial_gpu(504, Level::Deep, true)).unwrap();
    assert_eq!(home().other_setup_id.as_deref(), Some("test-504"));
    db.store(&partial_gpu(505, Level::Quick, true)).unwrap();
    let h = home();
    assert_eq!(h.other_setup_id.as_deref(), Some("test-505"));
    assert_eq!(h.history.len(), 500);
}
