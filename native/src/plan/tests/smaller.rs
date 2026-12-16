use super::*;

fn selected() -> Choices {
    Choices {
        selected: Some("q4-35".into()),
        ..Choices::default()
    }
}

#[test]
fn the_processor_suggestion_matches_a_fresh_quote_and_leaves_the_selection_intact() {
    let root = tempfile::tempdir().unwrap();
    let cat = catalog();
    let lib = Library::from_dirs(root.path(), vec![], &[], &cat);
    for (layers, missing) in [
        (None, None),
        (None, Some(prerequisites::LinuxLibrary::Cuda)),
        (Some(0), None),
    ] {
        let mut m = machine(16, 10);
        let mut opts = Choices {
            layers,
            ..selected()
        };
        if layers.is_some() || missing.is_some() {
            // A larger file could fit on this GPU, but not on the processor.
            m.gpus = desktop().gpus;
            m.ram_available = Some(6 * GIB);
            opts.priority = Priority::Quality;
            opts.context = 8192;
            opts.reserve = true;
        }
        let quote = |c: &Choices| {
            let plans = quotes(&m, &cat, &lib, c, &Default::default(), missing);
            select(m.clone(), &cat, vec![], c, plans).unwrap()
        };
        let h = quote(&opts);
        assert_eq!(h.choices, opts);
        assert_eq!(h.setup.model.id, "q4-35");
        assert_eq!(h.setup.backend, "cpu");
        assert_eq!(h.setup.blocked.as_deref(), Some("memory"));
        assert_eq!(h.setup.model_bytes, cat.get("q4-35").unwrap().bytes());
        assert!(h.history.is_empty() && h.alternative.is_none());
        let file = h.smaller.as_ref().unwrap();
        let next = quote(&Choices {
            selected: Some(file.id.clone()),
            ..opts.clone()
        });
        let model = &next.setup.model;
        assert_eq!(next.setup.backend, "cpu");
        assert!(next.setup.blocked.is_none());
        assert!(model.bytes() < h.setup.model.bytes());
        assert_eq!(
            json!(h)["smaller"],
            json!({
                "id":model.id, "title":model.title, "quant":model.quant, "identity":model.identity()
            })
        );
        assert!(json!(next).get("smaller").is_none());
        if layers.is_none() {
            let automatic = quote(&Choices {
                selected: None,
                ..opts
            });
            assert_eq!(automatic.setup.model.id, model.id);
            assert_eq!(automatic.fits, h.fits);
            assert!(automatic.smaller.is_none());
        }
    }
    for bad in [
        Choices {
            context: 0,
            ..selected()
        },
        Choices {
            layers: Some(u32::MAX),
            ..selected()
        },
        Choices {
            selected: Some("missing".into()),
            ..selected()
        },
    ] {
        assert!(choose(machine(16, 10), &cat, &lib, vec![], &bad).is_err());
    }
}

#[test]
fn capacity_uses_the_selected_host_budget_with_the_reserve_and_shared_memory_once() {
    let cat = catalog();
    let review = |m: &Machine, layers| {
        let opts = Choices {
            layers,
            ..selected()
        };
        let mut large = placement(m, cat.get("q4-35").unwrap(), &opts, layers);
        large.runtime_id = "fixture".into();
        let small = auto(m, "q35-2");
        assert_eq!(large.blocked.as_deref(), Some("memory"));
        assert!(small.blocked.is_none());
        select(m.clone(), &cat, vec![], &opts, vec![large, small]).unwrap()
    };
    let mut m = machine(48, 10);
    let setup = auto(&m, "q4-35");
    m.ram_total = setup.ram_needed + setup.reserve_ram;
    assert!(review(&m, None).smaller.is_none());
    m.ram_total -= 1;
    assert!(review(&m, None).smaller.is_some());

    let mut m = desktop();
    let discrete = review(&m, None);
    assert!(discrete.setup.gpu_needed > 0 && discrete.smaller.is_none());
    let manual = review(&m, Some(1));
    assert_eq!(manual.setup.layers, 1);
    assert!(manual.smaller.is_some());
    m.platform = "macos".into();
    m.arch = "aarch64".into();
    m.unified = true;
    m.gpus = vec![card("Apple", "metal", 0, 0, 0)];
    let shared = review(&m, None);
    assert_eq!(shared.setup.gpu_needed, 0);
    assert!(shared.smaller.is_some());
}

#[test]
fn no_suggestion_for_an_uncertain_reading_or_a_different_reason_to_stop() {
    let m = machine(16, 10);
    let cat = catalog();
    let plans = vec![auto(&m, "q4-35"), auto(&m, "q35-2")];
    let changes: [fn(&mut Machine, &mut Choices, &mut Setup); 9] = [
        |m, _, _| m.busy = true,
        |m, _, _| m.unavailable = true,
        |m, _, _| m.apps_known = false,
        |m, _, _| m.ram_available = None,
        |m, _, _| m.ram_available = Some(m.ram_total + 1),
        |m, _, _| m.ram_total = 0,
        |_, c, _| c.repair_engine = true,
        |_, _, s| s.blocked = Some("gpu".into()),
        |_, _, s| s.blocked = Some("disk".into()),
    ];
    for (i, change) in changes.into_iter().enumerate() {
        let (mut host, mut opts, mut plans) = (m.clone(), selected(), plans.clone());
        change(&mut host, &mut opts, &mut plans[0]);
        let h = select(host, &cat, vec![], &opts, plans).unwrap();
        assert!(json!(h).get("smaller").is_none(), "case {i}");
    }
}

#[test]
fn the_requested_job_and_priority_decide_among_viable_smaller_files() {
    let m = machine(16, 10);
    let cat = catalog();
    let large = auto(&m, "q4-35");
    let a = auto(&m, "q35-4");
    let b = auto(&m, "q35-2");
    let plans = vec![large, a.clone(), b.clone()];
    let mut math = run(&a, 3, 20., None);
    set_checks(&mut math, Level::Math, false);
    let mut rows = vec![
        run(&a, 1, 20., Some(true)),
        run(&b, 2, 40., Some(true)),
        math,
    ];
    for (priority, level, id) in [
        (Priority::Quality, Level::Quick, "q35-4"),
        (Priority::Speed, Level::Quick, "q35-2"),
        (Priority::Quality, Level::Math, "q35-2"),
    ] {
        let opts = Choices {
            priority,
            level,
            ..selected()
        };
        let h = select(m.clone(), &cat, rows.clone(), &opts, plans.clone()).unwrap();
        assert_eq!(h.smaller.unwrap().id, id);
        assert!(h.setup.check_run_id.is_none() && h.alternative.is_none());
    }
    rows.extend([run(&a, 4, 20., Some(false)), run(&b, 5, 2., None)]);
    for opts in [selected(), Choices::default()] {
        let h = select(m.clone(), &cat, rows.clone(), &opts, plans.clone()).unwrap();
        assert_eq!(h.ruled_out_chat, 2);
        assert_eq!(h.no_good_chat, opts.selected.is_none());
        assert!(h.smaller.is_none());
    }
}

#[test]
fn only_a_distinct_reviewed_smaller_chat_file_that_can_run_is_eligible() {
    let m = machine(16, 10);
    let large = auto(&m, "q4-35");
    let small = auto(&m, "q35-2");
    let suggest = |other: Setup| {
        let mut cat = catalog();
        cat.models = vec![large.model.clone(), other.model.clone()];
        select(
            m.clone(),
            &cat,
            vec![],
            &selected(),
            vec![large.clone(), other],
        )
        .unwrap()
        .smaller
    };
    let invalid: [fn(&mut Setup); 6] = [
        |s| s.model.id = "hub-other".into(),
        |s| s.model.family = "code".into(),
        |s| s.runtime_id.clear(),
        |s| s.blocked = Some("disk".into()),
        |s| s.blocked = Some("memory".into()),
        |s| s.blocked = Some("modelCopy".into()),
    ];
    for (i, change) in invalid.into_iter().enumerate() {
        let mut other = small.clone();
        change(&mut other);
        assert!(suggest(other).is_none(), "case {i}");
    }
    let mut split = small;
    let bytes = split.model.bytes();
    split.model.files = large.model.files.clone();
    split.model.files[0].bytes = bytes / 2;
    split.model.files[1].bytes = bytes - bytes / 2;
    assert!(suggest(split.clone()).is_none());
    split.model.files[0].sha256 = "a".repeat(64);
    let expected = format!("{}.{}", "a".repeat(64), large.model.files[1].sha256);
    assert_eq!(suggest(split.clone()).unwrap().identity, expected);
    split.model.files[0].bytes += large.model.bytes() - bytes;
    assert!(suggest(split).is_none());
}
