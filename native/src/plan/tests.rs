//! Synthetic snapshots only. No driver calls, downloads or model launches.
use super::*;
use crate::{
    checks::{self, Level},
    history::Check,
};
use serde_json::json;

mod other_setup;
mod smaller;

const CUDA_DRIVER: &str = "601.23";

fn machine(ram: u64, available: u64) -> Machine {
    Machine {
        platform: "linux".into(),
        arch: "x86_64".into(),
        at: 100,
        unavailable: false,
        cpu: "Fixture CPU".into(),
        threads: 16,
        gpus: vec![],
        unified: false,
        ram_total: ram * GIB,
        ram_available: Some(available * GIB),
        disk_available: Some(128 * GIB),
        apps: vec![],
        apps_known: true,
        busy: false,
    }
}

fn card(name: &str, backend: &str, index: u32, total: u64, free: u64) -> Gpu {
    serde_json::from_value(json!({
        "name":name,"backend":backend,"vendor":"fixture","index":index,
        "total": total*GIB, "free": free*GIB
    }))
    .unwrap()
}

fn desktop() -> Machine {
    let mut host = machine(32, 17);
    host.gpus = vec![
        card("Discrete", "cuda", 0, 12, 10),
        card("Integrated", "vulkan", 1, 1, 0),
    ];
    host.gpus[0].driver = Some(CUDA_DRIVER.into());
    host
}

fn catalog() -> Catalog {
    Catalog::bundled().unwrap()
}

fn model(id: &str) -> Variant {
    catalog().get(id).unwrap().clone()
}

fn auto(m: &Machine, id: &str) -> Setup {
    let mut s = placement(m, &model(id), &Choices::default(), None);
    s.runtime_id = "fixture".into();
    s
}

fn local_file(m: &Machine, id: &str) -> Setup {
    let mut s = auto(m, id);
    s.installed = true;
    s.model_bytes = 0;
    s
}

fn run(s: &Setup, at: u64, speed: f64, verdict: Option<bool>) -> Run {
    let driver = (s.backend == "cuda").then_some(CUDA_DRIVER);
    let mut trial: Run = serde_json::from_value(json!({
        "id":format!("test-{at}"), "at":at,
        "identity":s.model.identity(), "title":s.model.title, "quant":s.model.quant,
        "method":"llama-server · writing v1", "build":s.runtime_id,
        "cpu":"Fixture CPU", "gpu":s.gpu.clone().unwrap_or_default(), "backend":s.backend,
        "threads":s.threads, "layers":s.layers, "cpuExperts":s.cpu_experts,
        "cache":s.cache, "context":s.context, "depth":0, "prompt":45, "output":128,
        "repeats":1, "prefill":100., "decode":speed, "apps":[],
        "environment":{"platform":"linux","arch":"x86_64","threads":16,"driver":driver,"status":"stable"}
    }))
    .unwrap();
    if let Some(passed) = verdict {
        set_checks(&mut trial, Level::Quick, passed);
    }
    trial
}

fn set_checks(trial: &mut Run, level: Level, passed: bool) {
    trial.first_ms = Some(150);
    trial.check_level = Some(level);
    trial.checks = checks::names(level)
        .map(|name| Check {
            name: name.into(),
            passed: true,
            detail: String::new(),
        })
        .collect();
    trial.checks.last_mut().unwrap().passed = passed;
}

fn pick(m: Machine, setups: Vec<Setup>, history: impl evidence::Source, p: Priority) -> Home {
    pick_level(m, setups, history, p, Level::Quick)
}

fn pick_level(
    m: Machine,
    setups: Vec<Setup>,
    history: impl evidence::Source,
    priority: Priority,
    level: Level,
) -> Home {
    let cat = Catalog {
        as_of: "2026-01-01T00:00:00Z".into(),
        models: setups.iter().map(|s| s.model.clone()).collect(),
    };
    select(
        m,
        &cat,
        history,
        &Choices {
            priority,
            level,
            ..Choices::default()
        },
        setups,
    )
    .unwrap()
}

#[test]
fn opaque_gpu_memory_and_ambiguous_cards_never_become_a_pool() {
    let mut m = desktop();
    let mut second = card("Second", "vulkan", 2, 24, 8);
    m.gpus.push(second.clone());
    let s = auto(&m, "q35-9");
    assert_eq!(s.gpu.as_deref(), Some("Discrete"));
    assert_eq!(s.layers, s.model.layers + 1);
    assert!(auto(&m, "q3-coder").layers < model("q3-coder").layers);
    second.free = None;
    m.gpus = vec![second];
    assert_eq!(auto(&m, "q35-9").backend, "cpu");
    m.gpus = vec![
        card("Same", "cuda", 2, 12, 11),
        card("SAME", "cuda", 3, 12, 8),
    ];
    assert!(adapter(&m).is_none());
    let manual = placement(&m, &model("q35-9"), &Choices::default(), Some(1));
    assert_eq!(manual.blocked.as_deref(), Some("gpuUnknown"));
}

#[test]
fn amd_is_eligible_with_usable_memory_but_no_thermometer() {
    let mut m = machine(16, 11);
    m.gpus.push(card("AMD Radeon", "vulkan", 0, 8, 7));
    let s = auto(&m, "q35-4");
    assert_eq!(s.backend, "vulkan");
    assert_eq!(s.blocked, None);
    assert!(s.gpu_needed + s.reserve_gpu <= 7 * GIB);
    let larger = model("q35-9");
    let recurrent = 24 * 2_195_456;
    // The reviewed Q4 file keeps its header and input table in system memory.
    let weights = larger.bytes() - 10_968_288 - 572_129_280;
    let boundary = weights + larger.kv_bytes * 4096 + recurrent + 1536 * MIB;
    m.gpus[0].free = Some(boundary);
    let full = auto(&m, "q35-9");
    assert_eq!(full.layers, larger.layers + 1);
    assert_eq!(full.gpu_needed + full.reserve_gpu, boundary);
    assert_eq!(full.ram_needed, 10_968_288 + 572_129_280 + 384 * MIB);
    assert_eq!(full.blocked, None);
    m.gpus[0].free = Some(boundary - 1);
    assert_eq!(
        placement(&m, &larger, &Choices::default(), Some(larger.layers + 1))
            .blocked
            .as_deref(),
        Some("gpu")
    );
    let smaller_budget = Choices {
        reserve: true,
        ..Choices::default()
    };
    let reserved = placement(&m, &larger, &smaller_budget, None);
    assert!(reserved.layers < auto(&m, "q35-9").layers);
    assert_eq!(reserved.reserve_ram, 3 * GIB);
}

#[test]
fn auto_can_use_a_smaller_workspace_on_shared_memory() {
    let mut m = machine(8, 6);
    m.platform = "macos".into();
    m.arch = "aarch64".into();
    m.unified = true;
    m.gpus.push(card("Apple", "metal", 0, 0, 0));
    let s = auto(&m, "q35-2");
    let required = s.reserve_ram + s.ram_needed;
    assert_eq!(s.backend, "metal");
    for (free, backend, fits) in [
        (required, "metal", true),
        (required - 1, "cpu", true),
        (required - 256 * MIB, "cpu", true),
        (required - 256 * MIB - 1, "metal", false),
    ] {
        m.ram_available = Some(free);
        let choice = auto(&m, "q35-2");
        assert_eq!(choice.backend, backend);
        assert_eq!(choice.blocked.is_none(), fits);
    }
}

#[test]
fn unified_memory_is_charged_once_on_both_large_and_small_macs() {
    for (total, free) in [(8, 4), (128, 96)] {
        let mut m = machine(total, free);
        m.platform = "macos".into();
        m.arch = "aarch64".into();
        m.unified = true;
        let mut gpu = card("Apple", "metal", 0, 0, 0);
        gpu.free = None;
        gpu.total = None;
        m.gpus.push(gpu);
        let s = auto(&m, "q35-9");
        assert_eq!(s.backend, "metal");
        assert_eq!((s.gpu_needed, s.reserve_gpu), (0, 0));
        assert_eq!(
            s.ram_needed,
            s.model.bytes() + s.model.kv_bytes * u64::from(s.context) + 24 * 2_195_456 + 768 * MIB
        );
        assert_eq!(s.blocked.is_none(), total == 128);
        let candidate = pick(
            m.clone(),
            vec![auto(&m, "q35-2"), s],
            vec![],
            Priority::Balanced,
        );
        assert!(candidate.setup.blocked.is_none());
        assert!(candidate.setup.ram_needed + candidate.setup.reserve_ram <= free * GIB);
    }
}

#[test]
fn changes_in_context_consume_the_cache_estimate() {
    let m = desktop();
    let v = model("q35-9");
    let long = Choices {
        context: 32768,
        ..Choices::default()
    };
    let short = auto(&m, "q35-9");
    let long = placement(&m, &v, &long, None);
    assert_eq!(short.layers, long.layers);
    assert_eq!(
        long.gpu_needed - short.gpu_needed,
        v.kv_bytes * (32768 - 4096)
    );
    let mut m = machine(8, 2);
    assert_eq!(auto(&m, "q35-9").blocked.as_deref(), Some("memory"));
    m.ram_available = None;
    assert_eq!(auto(&m, "q35-9").blocked.as_deref(), Some("memoryUnknown"));
}

#[test]
fn manual_zero_means_processor_only_even_with_a_known_gpu() {
    let dir = tempfile::tempdir().unwrap();
    let cat = catalog();
    let lib = Library::from_dirs(dir.path(), vec![], &[], &cat);
    let opts = Choices {
        selected: Some("q25-05".into()),
        layers: Some(0),
        ..Choices::default()
    };
    let m = desktop();
    let plans = proposals(&m, &cat, &lib, &opts, &Default::default(), None);
    let s = select(m, &cat, vec![], &opts, plans).unwrap().setup;
    let cpu = runtime_plan(dir.path(), "cpu").unwrap();
    assert_eq!(s.gpu, None);
    assert_eq!(s.backend, "cpu");
    assert_eq!(s.runtime_id, cpu.id);
    assert_eq!(s.runtime_bytes, cpu.bytes);
    assert_eq!(s.gpu_needed, 0);
    assert_eq!(s.blocked, None);
    let mut invalid = opts.clone();
    invalid.layers = Some(200);
    assert!(choose(desktop(), &cat, &lib, vec![], &invalid).is_err());
    invalid = opts;
    invalid.selected = None;
    assert!(choose(desktop(), &cat, &lib, vec![], &invalid).is_err());
}

#[test]
fn missing_linux_libraries_take_priority_over_memory_on_cpu_and_cuda() {
    let dir = tempfile::tempdir().unwrap();
    let cat = catalog();
    let lib = Library::from_dirs(dir.path(), vec![], &[], &cat);
    for (layers, backend) in [(Some(0), "cpu"), (None, "cuda")] {
        let opts = Choices {
            selected: Some("q35-9".into()),
            layers,
            ..Choices::default()
        };
        let mut m = desktop();
        for free in [17 * GIB, 0] {
            m.ram_available = Some(free);
            let plans = proposals(
                &m,
                &cat,
                &lib,
                &opts,
                &Default::default(),
                Some(prerequisites::LinuxLibrary::Common("libgomp.so.1")),
            );
            let h = select(m.clone(), &cat, vec![], &opts, plans).unwrap();
            assert_eq!(h.setup.backend, backend);
            assert_eq!(h.fits, 0);
            if backend == "cuda" && cfg!(target_os = "macos") {
                assert!(h.setup.runtime_id.is_empty());
            } else {
                assert!(!h.setup.runtime_id.is_empty());
                assert_eq!(h.setup.blocked.as_deref(), Some("libgomp.so.1"));
            }
        }
    }
}

#[cfg(any(target_os = "linux", windows))]
#[test]
fn linux_gpu_library_blocks_only_the_affected_proposals() {
    use prerequisites::LinuxLibrary::{Cuda, Vulkan};
    let dir = tempfile::tempdir().unwrap();
    let cat = catalog();
    let library = Library::from_dirs(dir.path(), vec![], &[], &cat);
    let quote = |m: &Machine, layers, missing| {
        let choices = Choices {
            selected: Some("q35-9".into()),
            layers,
            ..Choices::default()
        };
        let plans = proposals(
            m,
            &cat,
            &library,
            &choices,
            &Default::default(),
            Some(missing),
        );
        select(m.clone(), &cat, vec![], &choices, plans)
            .unwrap()
            .setup
    };
    for (backend, missing, other, name) in [
        ("cuda", Cuda, Vulkan, "libcuda.so.1"),
        ("vulkan", Vulkan, Cuda, "libvulkan.so.1"),
    ] {
        let mut m = desktop();
        m.gpus[0].backend = backend.into();
        let gpu = quote(&m, None, missing);
        assert_eq!(gpu.backend, backend);
        assert_eq!(gpu.blocked.as_deref(), Some(name));
        assert_eq!(quote(&m, Some(1), missing).blocked.as_deref(), Some(name));
        assert_eq!(quote(&m, None, other).blocked, None);
        let cpu = quote(&m, Some(0), missing);
        assert_eq!(cpu.backend, "cpu");
        assert_eq!(cpu.model.id, gpu.model.id);
        assert_eq!(cpu.blocked, None);
        assert_eq!(
            cpu.runtime_bytes,
            runtime_plan(dir.path(), "cpu").unwrap().bytes
        );
        assert_ne!(cpu.runtime_id, gpu.runtime_id);
        m.disk_available = Some(0);
        assert_eq!(quote(&m, None, missing).blocked.as_deref(), Some("disk"));
        m.disk_available = None;
        assert_eq!(
            quote(&m, None, missing).blocked.as_deref(),
            Some("diskUnknown")
        );
        m.disk_available = Some(128 * GIB);
        m.ram_available = Some(0);
        assert_eq!(quote(&m, None, missing).blocked.as_deref(), Some(name));
        m.disk_available = Some(0);
        assert_eq!(quote(&m, Some(1), missing).blocked.as_deref(), Some("disk"));
    }

    let path = library.paths(cat.get("q35-9").unwrap()).remove(0);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, b"short").unwrap();
    assert_eq!(
        quote(&desktop(), None, Cuda).blocked.as_deref(),
        Some("modelCopy")
    );
    let mut full = desktop();
    full.ram_available = Some(0);
    full.disk_available = Some(0);
    assert_eq!(
        quote(&full, Some(1), Cuda).blocked.as_deref(),
        Some("modelCopy")
    );
    assert_eq!(std::fs::read(path).unwrap(), b"short");
}

#[test]
fn auto_prices_the_available_processor_before_ranking_and_never_moves_an_authorized_test() {
    use crate::session::{Job, Offer};
    use prerequisites::LinuxLibrary::Cuda;
    let root = tempfile::tempdir().unwrap();
    let pc = desktop();
    let mut cat = catalog();
    let file = &mut cat
        .models
        .iter_mut()
        .find(|m| m.id == "q35-2")
        .unwrap()
        .files[0];
    file.bytes = 64;
    std::fs::write(root.path().join(&file.name), [0; 64]).unwrap();
    let library = Library::from_dirs(root.path(), vec![root.path().into()], &[], &cat);
    assert!(library.installed(cat.get("q35-2").unwrap()));
    let quote = |c: &Choices, issue| {
        let plans = quotes(&pc, &cat, &library, c, &Default::default(), issue);
        select(pc.clone(), &cat, vec![], c, plans).unwrap()
    };
    let auto = quote(&Choices::default(), Some(Cuda));
    assert_eq!(auto.setup.model.id, "q35-2");
    assert_eq!(auto.setup.graphics_issue, Some("libcuda.so.1"));
    assert_eq!(auto.setup.backend, "cpu");
    assert!(auto.setup.blocked.is_none() && auto.setup.model_bytes == 0);
    assert_eq!(
        auto.setup.runtime_bytes,
        runtime_plan(root.path(), "cpu").unwrap().bytes
    );
    assert!(auto.fits > 0);
    assert_eq!(auto.projection.auto, 0);
    assert_eq!(auto.projection.points.len(), 1);
    assert_eq!(auto.projection.gpu.as_ref(), Some(&pc.gpus[0].name));
    assert_eq!(auto.projection.points[0].gpu_needed, 0);
    let explicit_cpu = quote(
        &Choices {
            selected: Some(auto.setup.model.id.clone()),
            layers: Some(0),
            ..Choices::default()
        },
        Some(Cuda),
    );
    assert_eq!(explicit_cpu.projection.auto, 0);
    assert_eq!(explicit_cpu.projection.points.len(), 1);
    let pinned = Choices {
        selected: Some(auto.setup.model.id.clone()),
        ..Choices::default()
    };
    let approval = Offer::from_home(&auto, Job::Test);
    approval.check(&quote(&pinned, Some(Cuda))).unwrap();
    let available = quote(&pinned, None);
    assert!(approval.check(&available).is_err());
    let original = Offer::from_home(&available, Job::Test);
    assert!(original.check(&auto).is_err());
    let gpu = quote(
        &Choices {
            layers: Some(1),
            ..pinned
        },
        Some(Cuda),
    );
    assert_eq!(gpu.setup.layers, 1);
    assert!(gpu.setup.blocked.is_some());
    assert_eq!(gpu.setup.graphics_issue, Some("libcuda.so.1"));
    assert_eq!(gpu.projection.auto, 0);
    assert_eq!(
        gpu.projection.points[1].blocked.as_deref(),
        Some("libcuda.so.1")
    );
    assert!(gpu.projection.points[0].blocked.is_none());
}

#[test]
fn portable_cpu_is_a_separate_quote_and_cannot_reuse_a_gpu_pass() {
    let dir = tempfile::tempdir().unwrap();
    let cat = catalog();
    let lib = Library::from_dirs(dir.path(), vec![], &[], &cat);
    let mut pc = desktop();
    pc.platform = "windows".into();
    let mut win = prerequisites::Windows::probe("x86_64", |_| false);
    let options = Choices {
        selected: Some("q35-9".into()),
        ..Choices::default()
    };
    let quoted = |windows: &prerequisites::Windows, c: &Choices, history: Vec<Run>| {
        let plans = proposals(&pc, &cat, &lib, c, windows, None);
        select(pc.clone(), &cat, history, c, plans).unwrap()
    };
    let original = auto(&pc, "q35-9");
    assert!(original.layers > 0);
    let mut official = placement(&pc, &original.model, &options, Some(0));
    official.runtime_id = gauge_acquire::runtime_id("cpu").unwrap().into();
    let prior = vec![
        run(&original, 1, 65., Some(true)),
        run(&official, 2, 5., Some(true)),
    ];
    win.bundled = Some(Ok(Runtime {
        id: "static-fixture".into(),
        alternate: false,
        transfer: 0,
        space: 0,
        local: Some(dir.path().join("cpu")),
    }));
    let h = quoted(&win, &options, prior);
    let s = h.setup;
    assert_eq!(s.backend, "cpu");
    assert!(s.bundled_cpu && s.gpu.is_none() && s.blocked.is_none());
    assert_eq!(s.layers, 0);
    assert_eq!(s.runtime_bytes, 0);
    assert_eq!(s.runtime_id, "static-fixture");
    assert!(s.check_run_id.is_none());
    assert_eq!(h.projection.auto, 0);
    assert!(h.projection.gpu.is_none());
    assert_eq!(h.projection.points.len(), 1);
    assert!(h.projection.points[0].measurement.is_none());
    let mut local = run(&s, 3, 4., Some(true));
    let different_os = quoted(&win, &options, vec![local.clone()]);
    assert!(different_os.projection.points[0].measurement.is_none());
    assert_eq!(different_os.setup.last.unwrap().id, "test-3");
    local.environment.as_mut().unwrap().platform = pc.platform.clone();
    let observed = vec![local];
    let h = quoted(&win, &options, observed);
    assert_eq!(
        h.projection.points[0].measurement.as_deref(),
        Some("test-3")
    );
    assert_eq!(h.setup.check_run_id.as_deref(), Some("test-3"));
    let explicit = Choices {
        layers: Some(2),
        ..options.clone()
    };
    let gpu = quoted(&win, &explicit, vec![]).setup;
    assert!(!gpu.bundled_cpu);
    assert_eq!(gpu.layers, 2);
    assert!(gpu.blocked.is_some());
    let plans = quotes(&pc, &cat, &lib, &explicit, &win, None);
    let manual = select(pc.clone(), &cat, vec![], &explicit, plans).unwrap();
    assert_eq!(manual.setup.layers, 2);
    assert_eq!(manual.projection.auto, 0);
    assert_eq!(
        manual.projection.points[2].blocked.as_deref(),
        Some("vcRuntime")
    );
    assert!(manual.projection.points[0].blocked.is_none());
    win.bundled = Some(Err(anyhow::anyhow!("absent")));
    let broken = quoted(&win, &options, vec![]);
    assert_eq!(broken.fits, 0);
    assert_eq!(broken.setup.blocked.as_deref(), Some("cpuPackage"));
}

#[test]
fn windows_can_switch_to_the_included_processor_without_losing_graphics_or_inheriting_results() {
    let root = tempfile::tempdir().unwrap();
    let cat = catalog();
    let lib = Library::from_dirs(root.path(), vec![], &[], &cat);
    let mut pc = desktop();
    pc.platform = "windows".into();
    let mut win = prerequisites::Windows::probe("x86_64", |_| true);
    let options = Choices {
        selected: Some("q35-9".into()),
        ..Choices::default()
    };
    let quote = |win: &prerequisites::Windows, layers, rows: Vec<Run>| {
        let c = Choices {
            layers,
            ..options.clone()
        };
        let plans = proposals(&pc, &cat, &lib, &c, win, None);
        select(pc.clone(), &cat, rows, &c, plans).unwrap()
    };
    let external = quote(&win, Some(0), vec![]).setup;
    assert!(external.runtime_bytes > 0);
    let mut prior = run(&external, 1, 12., Some(true));
    prior.environment.as_mut().unwrap().platform = pc.platform.clone();
    win.bundled = Some(Ok(Runtime {
        id: "static-fixture".into(),
        alternate: false,
        transfer: 0,
        space: 0,
        local: Some(root.path().join("cpu")),
    }));
    let gpu = quote(&win, None, vec![prior.clone()]);
    assert!(gpu.setup.layers > 0 && !gpu.setup.bundled_cpu);
    assert!(gpu.projection.points[0].measurement.is_none());
    let cpu = quote(&win, Some(0), vec![prior.clone()]);
    assert_eq!(cpu.setup.runtime_bytes, 0);
    assert_eq!(cpu.setup.disk_needed, cpu.setup.model_bytes + 64 * MIB);
    assert_eq!(cpu.setup.runtime_id, "static-fixture");
    assert!(cpu.setup.bundled_cpu && cpu.setup.blocked.is_none());
    assert!(cpu.setup.check_run_id.is_none());
    assert_eq!(cpu.projection.auto, gpu.setup.layers);
    assert_eq!(cpu.projection.points.len(), gpu.projection.points.len());
    let mut same = run(&cpu.setup, 2, 11., Some(true));
    same.environment.as_mut().unwrap().platform = pc.platform.clone();
    let gpu = quote(&win, None, vec![prior, same]);
    assert_eq!(
        gpu.projection.points[0].measurement.as_deref(),
        Some("test-2")
    );
    assert!(gpu.projection.points[0].previous.is_empty());
    let old = crate::session::Offer::from_home(&gpu, crate::session::Job::Test);
    assert!(old.check(&cpu).is_err());
}

#[test]
fn system_prerequisites_never_load_a_dll_or_require_a_gpu_for_cpu() {
    use super::prerequisites::Windows;
    let mut m = desktop();
    let gpu = auto(&m, "q35-9");
    let cpu = placement(&m, &gpu.model, &Choices::default(), Some(0));
    let no_drivers = Windows::probe("x86_64", |file| file.contains("140"));
    assert_eq!(no_drivers.missing(&cpu, &m), None);
    m.gpus[0].driver = None;
    assert_eq!(no_drivers.missing(&gpu, &m), Some("cudaDriver"));
    m.gpus[0].driver = Some(CUDA_DRIVER.into());
    assert_eq!(no_drivers.missing(&gpu, &m), None);
    m.gpus[0].backend = "vulkan".into();
    assert_eq!(
        no_drivers.missing(&auto(&m, "q35-9"), &m),
        Some("vulkanDriver")
    );
    let old_vc = Windows::probe("x86_64", |file| file != "vcruntime140_1.dll");
    assert_eq!(old_vc.missing(&cpu, &m), Some("vcRuntime"));
    let arm = Windows::probe("aarch64", |file| file != "vcruntime140_1.dll");
    assert_eq!(arm.missing(&cpu, &m), None);
}

#[test]
fn unknown_disk_blocks_transfers_and_full_disk_blocks_new_writes() {
    let mut s = auto(&desktop(), "q35-9");
    s.disk_needed = s.model_bytes + 64 * MIB;
    check_disk(&mut s, None);
    assert_eq!(s.blocked.as_deref(), Some("diskUnknown"));
    s.blocked = None;
    let too_little = s.disk_needed - 1;
    check_disk(&mut s, Some(too_little));
    assert_eq!(s.blocked.as_deref(), Some("disk"));
    s.blocked = None;
    s.model_bytes = 0;
    s.runtime_bytes = 1;
    check_disk(&mut s, None);
    assert_eq!(s.blocked.as_deref(), Some("diskUnknown"));
    s.blocked = None;
    s.runtime_bytes = 0;
    s.local_copy_bytes = 3 * GIB;
    s.disk_needed = s.local_copy_bytes + 64 * MIB;
    check_disk(&mut s, None);
    assert_eq!(s.blocked.as_deref(), Some("diskUnknown"));
    s.blocked = None;
    check_disk(&mut s, Some(3 * GIB));
    assert_eq!(s.blocked.as_deref(), Some("disk"));
    s.blocked = None;
    check_disk(&mut s, Some(3 * GIB + 64 * MIB));
    assert_eq!(s.blocked, None);
    s.local_copy_bytes = 0;
    s.disk_needed = 64 * MIB;
    check_disk(&mut s, None);
    assert_eq!(s.blocked, None);
    check_disk(&mut s, Some(0));
    assert_eq!(s.blocked.as_deref(), Some("disk"));
}

#[test]
fn game_hint_is_preserved_even_when_the_model_fits() {
    let mut m = desktop();
    m.apps = vec!["game".into()];
    m.busy = true;
    let h = pick(
        m.clone(),
        vec![auto(&m, "q35-4")],
        vec![],
        Priority::Balanced,
    );
    assert!(h.machine.busy);
    assert_eq!(h.fits, 1);
    assert_eq!(h.machine.apps, vec!["game"]);
}

#[test]
fn one_prior_measurement_does_not_transfer_to_another_file_or_machine() {
    let m = desktop();
    let mut installed = auto(&m, "q35-9");
    installed.installed = true;
    installed.model_bytes = 0;
    let mut legacy = run(&installed, 1, 52.44, None);
    legacy.layers = 99;
    legacy.cache = "q8_0".into();
    legacy.context = None;
    legacy.method = "llama-bench".into();
    let mut different = legacy.clone();
    different.cpu = "Different CPU".into();
    different.at = 2;
    let mut deep = legacy.clone();
    deep.depth = 1024;
    deep.at = 3;
    let h = pick(
        m.clone(),
        vec![
            auto(&m, "q35-9-q5_k_m"),
            installed.clone(),
            auto(&m, "q35-4"),
        ],
        vec![legacy.clone(), different, deep],
        Priority::Balanced,
    );
    assert_eq!(h.measured, 1);
    assert_eq!(json!(h)["imported"], 1);
    assert_eq!(h.setup.model.id, "q35-9");
    assert_eq!(h.setup.last.unwrap().at, 1);
    let small = auto(&m, "q35-4");
    let previous = run(&small, 2, 11.0, None);
    let speed = pick(
        m,
        vec![installed, small],
        vec![legacy, previous],
        Priority::Speed,
    );
    assert_eq!(speed.setup.model.id, "q35-4");
    assert_eq!((speed.measured, speed.imported), (2, Some(1)));
}

#[test]
fn local_answers_take_precedence_over_an_import_for_the_same_file() {
    let m = desktop();
    let file = auto(&m, "q35-9");
    let mut local = run(&file, 1, 15., Some(false));
    // A short sample cannot supply a speed, but a missed check still counts.
    local.output = 64;
    let mut bench = run(&file, 2, 52., None);
    bench.method = "llama-bench".into();
    let h = pick_level(
        m,
        vec![file],
        vec![local, bench],
        Priority::Speed,
        Level::Recall,
    );
    assert_eq!(h.measured, 1);
    assert!(json!(h).get("imported").is_none());
    assert_eq!(h.chat_failure_id.as_deref(), Some("test-1"));
    assert_eq!(h.setup.last.unwrap().method, "llama-bench");
    assert!(h.setup.timing.is_none() && h.setup.check_run_id.is_none());
    assert_eq!(h.history.len(), 2);
}

#[test]
fn archived_speed_only_import_stays_reviewable_without_ranking() {
    let root = tempfile::tempdir().unwrap();
    let mut db = History::open(root.path()).unwrap();
    let path = root.path().join("result.json");
    std::fs::write(&path, include_str!("../../../Baseline.json")).unwrap();
    assert_eq!(db.import(&path, &catalog()).unwrap().added, 4);
    let rows = db.list().unwrap();
    let baseline = rows.iter().find(|r| r.depth == 0).unwrap();
    let mut m = desktop();
    m.cpu.clone_from(&baseline.cpu);
    m.gpus[0].name.clone_from(&baseline.gpu);
    let file = auto(&m, "q35-9");
    let other = auto(&m, "q35-4");
    for at in rows[0].at + 1..=rows[0].at + 500 {
        db.store(&run(&other, at, 20., None)).unwrap();
    }
    drop(db);
    let db = History::open(root.path()).unwrap();
    let home = pick(m.clone(), vec![file.clone()], &db, Priority::Balanced);
    assert_eq!(home.measured, 1);
    assert_eq!(home.imported, Some(1));
    assert!(home.setup.timing.is_none() && home.setup.check_run_id.is_none());
    let last = home.setup.last.unwrap();
    assert_eq!(last.id, baseline.id);
    assert!(last.verdict.is_none());
    assert_eq!(home.history.len(), 501);
    assert_eq!(home.history.last().unwrap().id, baseline.id);
    assert_eq!(home.reviewable[&baseline.id], file.model.id);
    assert_eq!(db.list().unwrap().len(), 500);

    // The imported file is still counted when only the winning local file
    // appears in the returned page. A caller cannot count imports there.
    let mut local = run(&other, rows[0].at + 501, 20., None);
    local.cpu.clone_from(&m.cpu);
    db.store(&local).unwrap();
    let ranked = pick(m, vec![file, other], &db, Priority::Speed);
    assert_eq!(ranked.setup.model.id, "q35-4");
    assert_eq!((ranked.measured, ranked.imported), (2, Some(1)));
    assert!(ranked.history.iter().all(|r| r.method != "llama-bench"));
}

#[test]
fn archived_speed_only_appends_preserve_shard_order_and_never_supply_a_rank() {
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let m = desktop();
    let split = auto(&m, "q4-35");
    let other = auto(&m, "q35-4");
    let wrong: [fn(&mut Run); 7] = [
        |r| r.identity = r.identity.split('.').rev().collect::<Vec<_>>().join("."),
        |r| r.identity.truncate(64),
        |r| r.quant.push('0'),
        |r| r.cpu.push('0'),
        |r| r.gpu.push('0'),
        |r| r.depth = 4096,
        |r| r.method = "other".into(),
    ];
    for (i, change) in wrong.into_iter().enumerate() {
        let mut r = run(&split, 50 + i as u64, 99., None);
        change(&mut r);
        db.store(&r).unwrap();
    }
    for at in 100..600 {
        db.store(&run(&other, at, 20., None)).unwrap();
    }
    let review = || pick(m.clone(), vec![split.clone()], &db, Priority::Speed);
    assert_eq!(review().measured, 0);

    // Append backdated samples below the cutoff. Even an apparently matching
    // speed is only a historical observation on this lookup path.
    let changes: [fn(&mut Run); 4] = [
        |r| r.apps.push("browser".into()),
        |r| r.environment.as_mut().unwrap().driver = Some("old".into()),
        |r| r.context = Some(8192),
        |_| {},
    ];
    for (i, change) in changes.into_iter().enumerate() {
        let mut r = run(&split, 1 + i as u64, 1., None);
        change(&mut r);
        db.store(&r).unwrap();
        let home = review();
        assert_eq!(home.measured, 1);
        assert_eq!(home.setup.last.unwrap().id, r.id);
        assert!(home.setup.timing.is_none() && home.setup.check_run_id.is_none());
        assert!(!home.no_good_chat && !home.setup.failed_checks);
        assert_eq!(home.history.len(), 501);
        assert_eq!(home.reviewable[&r.id], split.model.id);
    }
    let mut tied = run(&split, 4, 900., None);
    tied.id.push_str("-later");
    db.store(&tied).unwrap();
    assert_eq!(review().setup.last.unwrap().id, tied.id);
    let ranked = pick(
        m.clone(),
        vec![split.clone(), other.clone()],
        &db,
        Priority::Speed,
    );
    assert_eq!(ranked.measured, 2);
    assert_eq!(ranked.setup.model.id, other.model.id);
    assert_eq!(ranked.history.len(), 500);

    let fresh = run(&split, 600, 40., Some(true));
    db.store(&fresh).unwrap();
    let home = review();
    assert_eq!(home.setup.last.unwrap().id, fresh.id);
    assert!(home.setup.timing.is_some());
    assert_eq!(home.setup.check_run_id.as_deref(), Some(fresh.id.as_str()));
    assert_eq!(home.history.len(), 500);
}

#[test]
fn equal_length_jobs_cannot_repair_or_promote_one_another() {
    let m = desktop();
    let big = auto(&m, "q35-9");
    let small = auto(&m, "q35-4");
    let mut trials = vec![
        run(&big, 1, 90., Some(true)),
        run(&small, 2, 40., Some(false)),
    ];
    for (i, level) in [Level::Json, Level::Tools, Level::Math, Level::Recall]
        .into_iter()
        .enumerate()
    {
        for (setup, speed, passed) in [(&big, 90., false), (&small, 40., true)] {
            let mut attempt = run(setup, trials.len() as u64 + 1, speed, None);
            set_checks(&mut attempt, level, passed);
            trials.push(attempt);
        }
        let choose = |category| {
            pick_level(
                m.clone(),
                vec![big.clone(), small.clone()],
                trials.clone(),
                Priority::Speed,
                category,
            )
        };
        let job = choose(level);
        assert_eq!(job.setup.model.id, "q35-4");
        assert!(!job.setup.failed_checks);
        assert_eq!(job.ruled_out_chat, 1);
        assert_eq!(
            job.setup.check_run_id.unwrap(),
            format!("test-{}", 4 + 2 * i)
        );
        assert_eq!(job.chat_failure_id.as_deref(), Some("test-2"));
        let chat = choose(Level::Quick);
        assert_eq!(chat.setup.model.id, "q35-9");
        assert_eq!(chat.setup.check_run_id.as_deref(), Some("test-1"));
        assert!(chat.chat_failure_id.is_none());
    }
    // Recheck the oldest job after the newer, unrelated trials.
    let json = pick_level(m, vec![big, small], trials, Priority::Balanced, Level::Json);
    assert_eq!(json.setup.check_run_id.as_deref(), Some("test-4"));
}

#[test]
fn focused_failure_needs_a_strictly_newer_pass_in_that_job() {
    let m = desktop();
    let s = auto(&m, "q35-9");
    let mut fail = run(&s, 1, 35., None);
    set_checks(&mut fail, Level::Recall, false);
    let mut tie = fail.clone();
    tie.id = "z-last".into();
    set_checks(&mut tie, Level::Recall, true);
    let mut chat = run(&s, 2, 43., None);
    set_checks(&mut chat, Level::Deep, true);
    let mut other = run(&s, 3, 55., None);
    set_checks(&mut other, Level::Math, true);
    let mut wrong = run(&s, 4, 60., None);
    set_checks(&mut wrong, Level::Recall, true);
    wrong.context = Some(8192);
    let choose = |runs: Vec<Run>| {
        pick_level(
            m.clone(),
            vec![s.clone()],
            runs,
            Priority::Speed,
            Level::Recall,
        )
    };
    let mut runs = vec![fail, tie, chat, other, wrong];
    for _ in 0..2 {
        let failed = choose(runs.clone());
        assert!(failed.no_good_chat && failed.setup.failed_checks);
        assert_eq!(failed.setup.check_run_id.as_deref(), Some("test-1"));
        runs.reverse();
    }
    let mut fixed = run(&s, 5, 39., None);
    set_checks(&mut fixed, Level::Recall, true);
    runs.push(fixed);
    let fresh = choose(runs);
    assert!(!fresh.no_good_chat && !fresh.setup.failed_checks);
    assert_eq!(fresh.setup.check_run_id.as_deref(), Some("test-5"));
}

#[test]
fn unrelated_history_cannot_resurrect_a_slow_focused_pass() {
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let m = desktop();
    let file = auto(&m, "q35-9");
    let other = auto(&m, "q35-4");
    let mut slow = run(&file, 1, 2.5, None);
    set_checks(&mut slow, Level::Math, true);
    db.store(&slow).unwrap();
    let choose = || {
        pick_level(
            m.clone(),
            vec![file.clone(), other.clone()],
            &db,
            Priority::Balanced,
            Level::Math,
        )
    };
    assert_eq!(choose().setup.model.id, other.model.id);
    for at in 4..=503 {
        db.store(&run(&other, at, 26., None)).unwrap();
    }
    assert_eq!(choose().setup.model.id, other.model.id);
    // A more recent writing sample can revise speed without revising the grade.
    db.store(&run(&file, 2, 25., None)).unwrap();
    let mut mismatched = run(&file, 3, 1., None);
    mismatched.context = Some(8192);
    db.store(&mismatched).unwrap();
    let home = choose();
    assert_eq!(home.setup.model.id, file.model.id);
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-1"));
    assert_eq!(home.setup.last.unwrap().id, "test-2");
    assert_eq!(home.history.len(), 502);
    assert_eq!(home.history[500].id, "test-2");
    assert_eq!(home.history[501].id, "test-1");
    db.store(&run(&file, 504, 1., None)).unwrap();
    assert_eq!(choose().setup.model.id, other.model.id);
}

#[test]
fn a_task_keeps_both_decisions_inspectable_past_the_history_page() {
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let m = desktop();
    let s = auto(&m, "q35-9");
    db.store(&run(&s, 1, 45., Some(false))).unwrap();
    let mut passing = run(&s, 2, 45., None);
    set_checks(&mut passing, Level::Json, true);
    db.store(&passing).unwrap();
    for at in 3..=502 {
        db.store(&run(&s, at, 46., None)).unwrap();
    }
    let home = pick_level(m, vec![s.clone()], &db, Priority::Balanced, Level::Json);
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-2"));
    assert_eq!(home.chat_failure_id.as_deref(), Some("test-1"));
    for id in ["test-1", "test-2"] {
        assert_eq!(home.history.iter().filter(|row| row.id == id).count(), 1);
        assert_eq!(home.reviewable[id], s.model.id);
    }
    assert_eq!(
        unresolved_failure(&db, &home).unwrap().unwrap().id,
        "test-1"
    );
    db.store(&run(&s, 503, 45., Some(true))).unwrap();
    assert!(unresolved_failure(&db, &home).unwrap().is_none());
}

#[test]
fn completion_rechecks_the_database_even_if_home_predates_a_cli_failure() {
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let m = desktop();
    let s = auto(&m, "q35-9");
    let home = pick(m, vec![s.clone()], &db, Priority::Balanced);
    assert!(!home.setup.failed_checks);
    let mut missed = run(&s, 10, 50., None);
    set_checks(&mut missed, Level::Deep, false);
    db.store(&missed).unwrap();
    db.store(&run(&s, 11, 51., Some(true))).unwrap();
    let mut clock_rollback = run(&s, 9, 50., None);
    set_checks(&mut clock_rollback, Level::Deep, true);
    db.store(&clock_rollback).unwrap();
    let failure = unresolved_failure(&db, &home).unwrap().unwrap();
    assert_eq!(failure.id, "test-10");
    assert_eq!(failure.check_level, Some(Level::Deep));
    let mut fixed = run(&s, 12, 51., None);
    set_checks(&mut fixed, Level::Deep, true);
    db.store(&fixed).unwrap();
    assert!(unresolved_failure(&db, &home).unwrap().is_none());
}

#[test]
fn fast_failure_does_not_beat_an_unknown_or_get_cleared_by_speed_tests() {
    let m = desktop();
    let big = local_file(&m, "q35-9");
    let small = auto(&m, "q35-4");
    let bad = vec![run(&big, 1, 99.0, Some(false)), run(&big, 2, 101.0, None)];
    for p in [Priority::Balanced, Priority::Quality, Priority::Speed] {
        let h = pick(m.clone(), vec![big.clone(), small.clone()], bad.clone(), p);
        assert_eq!(h.setup.model.id, "q35-4");
        assert_eq!(h.local_review_id.as_deref(), Some("test-1"));
        assert_eq!(h.reviewable["test-1"], big.model.id);
        assert_eq!(h.history.len(), 2);
        assert!(h.setup.check_run_id.is_none() && !h.setup.failed_checks);
    }
    let rejected = pick(
        m.clone(),
        vec![big.clone()],
        bad.clone(),
        Priority::Balanced,
    );
    assert!(rejected.setup.failed_checks);
    assert!(rejected.local_review_id.is_none());
    assert_eq!(rejected.setup.check_run_id.as_deref(), Some("test-1"));
    assert!(rejected.setup.blocked.is_none());
    let mut fixed = bad;
    fixed.push(run(&big, 3, 8.2, Some(true)));
    let h = pick(m, vec![big, small], fixed, Priority::Balanced);
    assert_eq!(h.setup.model.id, "q35-9");
    assert!(!h.setup.failed_checks);
    assert_eq!(h.setup.check_run_id.as_deref(), Some("test-3"));
    assert!(h.local_review_id.is_none());
}

#[test]
fn review_uses_the_closest_then_newest_local_failure_for_the_job() {
    let m = desktop();
    let first = local_file(&m, "q35-9");
    let second = local_file(&m, "q35-4");
    let next = auto(&m, "q35-2");
    let mut deep = run(&first, 2, 51., None);
    set_checks(&mut deep, Level::Deep, false);
    let mut json = run(&second, 6, 61., None);
    set_checks(&mut json, Level::Json, false);
    let mut rows = vec![
        run(&first, 1, 51., Some(false)),
        deep,
        run(&second, 3, 61., Some(false)),
        run(&first, 4, 52., Some(false)),
        run(&first, 5, 53., Some(true)),
        json,
        run(&next, 7, 81., None),
        // The faster local writer has the older unresolved failure.
        run(&first, 8, 78., None),
    ];
    for _ in 0..2 {
        for (job, id, file) in [
            // Five of six right beats a newer two of three.
            (Level::Quick, Some("test-2"), &first),
            (Level::Deep, Some("test-2"), &first),
            (Level::Json, Some("test-6"), &second),
            (Level::Tools, None, &second),
        ] {
            let h = pick_level(
                m.clone(),
                vec![first.clone(), second.clone(), next.clone()],
                rows.clone(),
                Priority::Speed,
                job,
            );
            assert_eq!(h.setup.model.id, next.model.id);
            assert_eq!(h.setup.last.as_ref().unwrap().id, "test-7");
            assert!(h.setup.check_run_id.is_none());
            assert_eq!(h.local_review_id.as_deref(), id);
            assert_eq!((h.fits, h.measured), (3, 3));
            if let Some(id) = id {
                assert_eq!(h.reviewable[id], file.model.id);
                assert_eq!(json!(h)["localReviewId"], id);
            } else {
                assert!(json!(h).get("localReviewId").is_none());
            }
        }
        rows.reverse();
    }
    for (a, b, id) in [(1, 3, "test-3"), (4, 2, "test-4")] {
        let trials = vec![
            run(&first, a, 51., Some(false)),
            run(&second, b, 61., Some(false)),
            run(&next, 7, 81., None),
        ];
        let files = vec![first.clone(), second.clone(), next.clone()];
        let h = pick(m.clone(), files, trials, Priority::Speed);
        // A tie goes to the newer test.
        assert_eq!(h.local_review_id.as_deref(), Some(id));
    }
}

#[test]
fn local_review_requires_an_exact_failure_and_no_install_or_copy() {
    let m = desktop();
    let local = local_file(&m, "q35-9");
    let next = auto(&m, "q35-2");
    let review = |file, trial| {
        let h = pick(
            m.clone(),
            vec![file, next.clone()],
            vec![trial, run(&next, 2, 90., None)],
            Priority::Speed,
        );
        assert_eq!(h.setup.model.id, next.model.id);
        h.local_review_id
    };
    let mut miss = run(&local, 1, 42., Some(false));
    miss.grade();
    assert_eq!(review(local.clone(), miss.clone()), Some(miss.id.clone()));
    let changes: [fn(&mut Setup); 7] = [
        |s| s.runtime_bytes = MIB,
        |s| s.runtime_id.clear(),
        |s| s.model_bytes = MIB,
        |s| s.local_copy_bytes = MIB,
        |s| s.installed = false,
        |s| s.blocked = Some("memory".into()),
        |s| s.model.family = "code".into(),
    ];
    for (i, change) in changes.into_iter().enumerate() {
        let mut file = local.clone();
        change(&mut file);
        let trial = run(&file, 1, 42., Some(false));
        assert!(review(file, trial).is_none(), "setup {i}");
    }
    let changes: [fn(&mut Run); 9] = [
        |r| r.identity = "a".repeat(64),
        |r| r.quant = "Q8_0".into(),
        |r| r.context = Some(8192),
        |r| r.build.push_str("-older"),
        |r| r.cpu.push_str("-other"),
        |r| r.gpu.push_str("-other"),
        |r| r.environment.as_mut().unwrap().status = crate::conditions::Status::Device,
        |r| r.reported_layers = Some(0),
        |r| r.checks[0].name.clear(),
    ];
    for (i, change) in changes.into_iter().enumerate() {
        let mut trial = miss.clone();
        change(&mut trial);
        assert!(review(local.clone(), trial).is_none(), "trial {i}");
    }
    for answers in [None, Some(true)] {
        assert!(review(local.clone(), run(&local, 1, 2., answers)).is_none());
    }
}

#[test]
fn only_a_new_automatic_download_can_suggest_a_local_review() {
    let m = desktop();
    let local = local_file(&m, "q35-9");
    let next = auto(&m, "q35-4");
    let cat = catalog();
    let choose = |machine, offer, opts: Choices, extra: Option<Run>| {
        let mut rows = vec![run(&local, 1, 41., Some(false))];
        rows.extend(extra);
        let h = select(machine, &cat, rows, &opts, vec![local.clone(), offer]).unwrap();
        assert_eq!(h.reviewable["test-1"], local.model.id);
        h.local_review_id
    };
    let changes: [fn(&mut Machine, &mut Choices); 6] = [
        |m, _| m.busy = true,
        |m, _| m.unavailable = true,
        |m, _| m.apps_known = false,
        |_, c| c.selected = Some("q35-4".into()),
        |_, c| c.layers = Some(0),
        |_, c| c.repair_engine = true,
    ];
    for (i, change) in changes.into_iter().enumerate() {
        let mut host = m.clone();
        let mut opts = Choices::default();
        change(&mut host, &mut opts);
        assert!(choose(host, next.clone(), opts, None).is_none(), "case {i}");
    }
    let auto = Choices::default();
    for trial in [run(&next, 2, 35., Some(true)), run(&next, 2, 2., None)] {
        assert!(choose(m.clone(), next.clone(), auto.clone(), Some(trial)).is_none());
    }
    let mut installed = local_file(&m, &next.model.id);
    assert!(choose(m.clone(), installed.clone(), auto.clone(), None).is_none());
    installed.runtime_bytes = MIB;
    assert_eq!(choose(m, installed, auto, None).as_deref(), Some("test-1"));
}

#[test]
fn switching_levels_reuses_the_latest_pass_covering_the_requested_checks() {
    let m = desktop();
    let file = auto(&m, "q35-9");
    let mut deep = run(&file, 1, 30., None);
    set_checks(&mut deep, Level::Deep, true);
    let mut standard = run(&file, 3, 35., None);
    set_checks(&mut standard, Level::Standard, true);
    let quick = run(&file, 4, 40., Some(true));
    let choose =
        |level, rows| pick_level(m.clone(), vec![file.clone()], rows, Priority::Speed, level).setup;
    let rows = vec![deep.clone(), standard.clone(), quick];
    for (level, id) in [
        (Level::Quick, "test-4"),
        (Level::Standard, "test-3"),
        (Level::Deep, "test-1"),
    ] {
        for order in [rows.clone(), rows.iter().rev().cloned().collect()] {
            let setup = choose(level, order);
            assert_eq!(setup.check_run_id.as_deref(), Some(id));
            assert_eq!(setup.last.unwrap().id, "test-4");
        }
    }

    // Standard can resolve a newer Quick failure while Deep stays visible.
    let mut rows = vec![deep, run(&file, 2, 40., Some(false))];
    let failed = choose(Level::Deep, rows.clone());
    assert!(failed.failed_checks);
    assert_eq!(failed.check_run_id.as_deref(), Some("test-2"));
    rows.push(standard);
    let resolved = choose(Level::Deep, rows);
    assert!(!resolved.failed_checks);
    assert_eq!(resolved.check_run_id.as_deref(), Some("test-1"));
}

#[test]
fn matched_writing_speed_breaks_an_answer_tie_in_either_file_order() {
    let m = desktop();
    let a = auto(&m, "q35-2");
    let b = auto(&m, "q35-9");
    let mut json_a = run(&a, 1, 170., None);
    let mut json_b = run(&b, 2, 53., None);
    set_checks(&mut json_a, Level::Json, true);
    set_checks(&mut json_b, Level::Json, true);
    let quick_b = run(&b, 3, 54., Some(true));
    for files in [vec![a.clone(), b.clone()], vec![b.clone(), a.clone()]] {
        let home = pick_level(
            m.clone(),
            files,
            vec![quick_b.clone(), json_a.clone(), json_b.clone()],
            Priority::Balanced,
            Level::Json,
        );
        assert_eq!(home.setup.model.id, a.model.id);
        assert_eq!(home.setup.timing, Some(crate::verdict::Timing::Responsive));
        let other = home.alternative.unwrap();
        assert_eq!(other.checks, json_b.id);
        assert_eq!(other.writing, quick_b.id);
        assert_eq!(home.reviewable[&other.checks], b.model.id);
        assert_eq!(home.reviewable[&other.writing], b.model.id);
    }
    json_b.apps.push("browser".into());
    let home = pick_level(
        m,
        vec![a, b],
        vec![json_a, json_b, quick_b],
        Priority::Balanced,
        Level::Json,
    );
    assert!(
        home.alternative.is_none(),
        "the other answers used different apps"
    );
}

#[test]
fn the_priority_changes_the_choice_without_changing_the_test() {
    let m = desktop();
    let large = auto(&m, "q35-9");
    let medium = auto(&m, "q35-4");
    let small = auto(&m, "q35-2");
    let mut late = run(&large, 1, 80., Some(true));
    late.first_ms = Some(2001);
    let mut full = run(&small, 2, 26., None);
    set_checks(&mut full, Level::Deep, true);
    let fast = run(&medium, 3, 43., Some(true));
    let quick = run(&small, 4, 25., Some(true));
    let choose = |p| {
        pick(
            m.clone(),
            vec![large.clone(), medium.clone(), small.clone()],
            vec![late.clone(), full.clone(), fast.clone(), quick.clone()],
            p,
        )
    };
    let balanced = choose(Priority::Balanced);
    assert_eq!(balanced.setup.model.id, medium.model.id);
    assert!(balanced.alternative.is_some());
    let speed = choose(Priority::Speed);
    assert_eq!(speed.setup.model.id, large.model.id);
    assert_eq!(speed.setup.timing, Some(crate::verdict::Timing::Usable));
    let quality = choose(Priority::Quality);
    assert_eq!(quality.choices.level, Level::Quick);
    assert_eq!(quality.setup.model.id, small.model.id);
    assert_eq!(quality.setup.check_run_id.unwrap(), full.id);
    assert_eq!(quality.setup.last.unwrap().id, quick.id);
    assert!(quality.alternative.is_none());
    let balanced = pick(m, vec![large, medium], vec![late, fast], Priority::Balanced);
    assert_eq!(balanced.setup.model.id, "q35-4");
    assert!(
        balanced.alternative.is_none(),
        "responsiveness decided this choice"
    );
}

#[test]
fn both_matched_speed_and_check_sources_survive_the_history_cutoff() {
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let m = desktop();
    let a = auto(&m, "q35-2");
    let b = auto(&m, "q35-9");
    db.store(&run(&a, 1, 80., Some(true))).unwrap();
    db.store(&run(&b, 2, 41., Some(true))).unwrap();
    let mut writing = run(&b, 3, 40., None);
    writing.first_ms = Some(120);
    db.store(&writing).unwrap();
    let mut other = auto(&m, "q35-4");
    other.context = 8192;
    for t in 4..=503 {
        db.store(&run(&other, t, 25., None)).unwrap();
    }
    let home = pick(m, vec![a, b], &db, Priority::Balanced);
    let second = home.alternative.unwrap();
    assert_eq!(home.setup.model.id, "q35-2");
    assert_eq!(second.checks, "test-2");
    assert_eq!(second.writing, "test-3");
    for id in ["test-1", "test-2", "test-3"] {
        assert_eq!(home.history.iter().filter(|r| r.id == id).count(), 1);
    }
}

#[test]
fn speed_breaks_ties_only_after_covering_the_requested_checks() {
    let m = desktop();
    let fast = auto(&m, "q35-4");
    let thorough = auto(&m, "q35-9");
    let quick = run(&fast, 2, 100., Some(true));
    let mut deep = run(&thorough, 1, 30., None);
    set_checks(&mut deep, Level::Deep, true);
    let choose = |level, trial| {
        pick_level(
            m.clone(),
            vec![fast.clone(), thorough.clone()],
            vec![quick.clone(), trial],
            Priority::Speed,
            level,
        )
        .setup
        .model
        .id
    };
    assert_eq!(choose(Level::Deep, deep.clone()), "q35-9");
    assert_eq!(choose(Level::Standard, deep.clone()), "q35-9");
    assert_eq!(choose(Level::Quick, deep.clone()), "q35-4");
    let mut standard = deep.clone();
    set_checks(&mut standard, Level::Standard, true);
    assert_eq!(choose(Level::Deep, standard), "q35-9");
    deep.decode = 2.9;
    assert_eq!(choose(Level::Deep, deep), "q35-4");
}

#[test]
fn a_deep_failure_survives_faster_shallower_and_incomplete_retests() {
    let m = desktop();
    let big = auto(&m, "q35-9");
    let small = auto(&m, "q35-4");
    let mut deep = run(&big, 1, 75., None);
    set_checks(&mut deep, Level::Deep, false);
    let mut standard = run(&big, 2, 80., None);
    set_checks(&mut standard, Level::Standard, true);
    let mut partial = run(&big, 4, 100., None);
    set_checks(&mut partial, Level::Deep, true);
    partial.verdict = Some(crate::verdict::assess(&partial));
    partial.checks.pop(); // The stored grade no longer describes these checks.
    let mut short = run(&big, 5, 110., None);
    set_checks(&mut short, Level::Deep, true);
    short.output = 127;
    let mut misplaced = run(&big, 6, 120., None);
    set_checks(&mut misplaced, Level::Deep, true);
    misplaced.reported_layers = Some(0);
    let mut trials = vec![
        partial,
        run(&big, 3, 90., Some(true)),
        short,
        misplaced,
        deep,
        run(&big, 7, 125., None),
        standard,
    ];
    for p in [
        Priority::Balanced,
        Priority::Speed,
        Priority::Quiet,
        Priority::Quality,
    ] {
        let home = pick(
            m.clone(),
            vec![big.clone(), small.clone()],
            trials.clone(),
            p,
        );
        assert_eq!(home.setup.model.id, "q35-4");
    }
    let home = pick(
        m.clone(),
        vec![big.clone()],
        trials.clone(),
        Priority::Speed,
    );
    assert_eq!(home.setup.last.unwrap().id, "test-7");
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-1"));
    assert!(home.setup.failed_checks);

    let mut resolved = run(&big, 8, 20., None);
    set_checks(&mut resolved, Level::Deep, true);
    trials.push(resolved);
    let home = pick(m, vec![big, small], trials, Priority::Balanced);
    assert_eq!(home.setup.model.id, "q35-9");
    assert!(!home.setup.failed_checks);
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-8"));
}

#[test]
fn the_deepest_open_failure_names_the_retest_even_after_a_newer_failure() {
    let m = desktop();
    let file = auto(&m, "q35-9");
    let pick_one = |rows| pick(m.clone(), vec![file.clone()], rows, Priority::Balanced).setup;
    let mut older = run(&file, 1, 50., None);
    set_checks(&mut older, Level::Deep, false);
    let mut deeper = run(&file, 2, 49., None);
    set_checks(&mut deeper, Level::Deep, false);
    let mut tied = deeper.clone();
    tied.id.push_str("-second");
    let mut rows = vec![older, tied, deeper, run(&file, 3, 51., Some(false))];
    for quick_pass in [None, Some(run(&file, 4, 48., Some(true)))] {
        rows.extend(quick_pass);
        for order in [rows.clone(), rows.iter().rev().cloned().collect()] {
            let s = pick_one(order);
            assert!(s.failed_checks);
            assert_eq!(s.check_run_id.as_deref(), Some("test-2-second"));
        }
    }
}

#[test]
fn a_quick_pass_at_the_history_boundary_cannot_erase_a_deep_failure() {
    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let m = desktop();
    let file = auto(&m, "q35-9");
    let other = auto(&m, "q35-4");
    let mut deep = run(&file, 1, 50., None);
    set_checks(&mut deep, Level::Deep, false);
    deep.apps.push("browser".into());
    db.store(&deep).unwrap();
    for at in 2..=500 {
        db.store(&run(&other, at, 20., None)).unwrap();
    }
    db.store(&run(&file, 501, 52., Some(true))).unwrap();
    drop(db);
    let db = History::open(root.path()).unwrap();
    let recent = db.list().unwrap();
    assert_eq!(recent.len(), 500);
    assert!(!recent.iter().any(|r| r.id == deep.id));
    let home = pick(m.clone(), vec![file.clone()], &db, Priority::Balanced);
    assert!(home.setup.failed_checks);
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-1"));
    assert_eq!(home.setup.last.unwrap().id, "test-501");
    assert_eq!(home.history.len(), 501);
    assert_eq!(home.history.last().unwrap().id, deep.id);
    let auto = pick(
        m.clone(),
        vec![file.clone(), other.clone()],
        &db,
        Priority::Speed,
    );
    assert_eq!(auto.setup.model.id, "q35-4");
    assert_eq!(auto.history.len(), 500);
    assert!(auto.local_review_id.is_none());

    let local = local_file(&m, "q35-9");
    let review = pick(m.clone(), vec![local, other], &db, Priority::Speed);
    assert_eq!(review.setup.model.id, auto.setup.model.id);
    assert_eq!(review.ruled_out_chat, 1);
    assert_eq!(review.local_review_id.as_deref(), Some("test-1"));
    assert_eq!(review.history.len(), 501);
    assert_eq!(review.history.last().unwrap().id, deep.id);
    assert_eq!(review.reviewable[&deep.id], file.model.id);

    let mut complete = run(&file, 502, 40., None);
    set_checks(&mut complete, Level::Deep, true);
    db.store(&complete).unwrap();
    let home = pick(m, vec![file], &db, Priority::Balanced);
    assert!(!home.setup.failed_checks);
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-502"));
    assert_eq!(home.history.len(), 500);
}

#[test]
fn only_a_complete_matching_retest_can_supersede_an_archived_check() {
    use crate::verdict::{Reason, assess};
    use rusqlite::Connection;

    let root = tempfile::tempdir().unwrap();
    let db = History::open(root.path()).unwrap();
    let m = desktop();
    let file = auto(&m, "q35-9");
    let mut trial = run(&file, 1, 50., None);
    set_checks(&mut trial, Level::Deep, false);
    db.store(&trial).unwrap();
    let mut retest = run(&file, 2, 51., None);
    set_checks(&mut retest, Level::Deep, true);
    db.store_observed(&retest, Some(0)).unwrap(); // Wrong placement, no replay.
    retest.at = 3;
    retest.id = "test-3".into();
    retest.context = Some(8192);
    db.store(&retest).unwrap();

    // An old summary lacks optional fields and carries a stale passing grade.
    // A thousand complete Deep passes with different settings can't clear it.
    let sql = Connection::open(root.path().join("gauge.sqlite3")).unwrap();
    sql.execute(
        "UPDATE measurements SET payload=json_set(
             json_remove(payload, '$.hasTrace', '$.elapsedMs'), '$.verdict', json(?1))
         WHERE id='test-1'",
        [serde_json::to_string(&assess(&retest)).unwrap()],
    )
    .unwrap();
    sql.execute_batch(
        "WITH RECURSIVE times(t) AS (VALUES(4) UNION ALL SELECT t+1 FROM times WHERE t<1004)
         INSERT INTO measurements
         SELECT 'test-'||t, t, identity, json_set(payload, '$.id', 'test-'||t, '$.at', t)
         FROM times, measurements WHERE id='test-3';",
    )
    .unwrap();
    drop(sql);
    drop(db);
    let db = History::open(root.path()).unwrap();
    let home = pick(m.clone(), vec![file.clone()], &db, Priority::Balanced);
    assert!(home.setup.failed_checks);
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-1"));
    assert_eq!(home.history.len(), 501);
    let decisive = home.history.last().unwrap();
    assert_eq!(decisive.id, trial.id);
    assert_eq!(decisive.verdict.unwrap().reason, Reason::Failed);
    assert!(!decisive.has_trace && decisive.trace.is_none());
    assert_eq!(home.setup.last.unwrap().id, trial.id);

    retest.context = Some(file.context);
    retest.id = "test-1005".into();
    retest.at = 1005;
    retest.checks.pop();
    db.store(&retest).unwrap();
    let home = pick(m, vec![file], &db, Priority::Balanced);
    assert_eq!(home.setup.last.unwrap().id, retest.id);
    assert_eq!(home.setup.check_run_id.as_deref(), Some("test-1"));
    assert!(home.setup.failed_checks);
}

#[test]
fn a_pass_clears_only_earlier_failures_covered_by_that_suite() {
    let m = desktop();
    let big = auto(&m, "q35-9");
    let winner = |trials| pick(m.clone(), vec![big.clone()], trials, Priority::Balanced).setup;
    let levels = [Level::Quick, Level::Standard, Level::Deep];
    for (required, failed_level) in levels.into_iter().enumerate() {
        let mut failed = run(&big, 2, 99., None);
        failed.id = "failed".into();
        set_checks(&mut failed, failed_level, false);
        for (retested, pass_level) in levels.into_iter().enumerate() {
            for at in [1, 2, 3] {
                let mut passed = run(&big, at, 35., None);
                passed.id = "passed".into();
                set_checks(&mut passed, pass_level, true);
                let resolved = at > failed.at && retested >= required;
                for rows in [
                    vec![passed.clone(), failed.clone()],
                    vec![failed.clone(), passed.clone()],
                ] {
                    let picked = winner(rows);
                    assert_eq!(picked.failed_checks, !resolved);
                    assert_eq!(
                        picked.check_run_id.as_deref(),
                        Some(if resolved { "passed" } else { "failed" })
                    );
                }
            }
        }
    }
}

#[test]
fn changed_foreground_apps_preserve_answer_failures_but_cannot_supply_speed() {
    let m = desktop();
    let big = auto(&m, "q35-9");
    let small = auto(&m, "q35-4");
    let mut older = run(&big, 1, 50., Some(false));
    older.apps.push("browser".into());
    let mut repeated = run(&big, 4, 500., Some(true));
    repeated.repeats = 2;
    let exact = run(&big, 3, 12., None);
    let h = pick(
        m.clone(),
        vec![big.clone()],
        vec![exact, older, repeated],
        Priority::Balanced,
    );
    assert!(h.setup.failed_checks);
    assert_eq!(h.setup.check_run_id.as_deref(), Some("test-1"));
    assert_eq!(h.setup.last.unwrap().id, "test-3");
    let mut faster = run(&big, 4, 90., None);
    faster.apps.push("browser".into());
    let matching = run(&small, 5, 15., None);
    let h = pick(m, vec![big, small], vec![faster, matching], Priority::Speed);
    assert_eq!(h.setup.model.id, "q35-4");
}

#[test]
fn balanced_keeps_unmatched_runs_in_history_without_ranking_them() {
    let m = desktop();
    let big = auto(&m, "q35-9");
    let small = auto(&m, "q35-4");
    let choose = |rows| {
        pick(
            m.clone(),
            vec![big.clone(), small.clone()],
            rows,
            Priority::Balanced,
        )
    };
    let exact = run(&small, 1, 50., None);
    assert_eq!(choose(vec![]).setup.model.id, "q35-9");
    assert_eq!(choose(vec![exact.clone()]).setup.model.id, "q35-4");
    let mut legacy = exact.clone();
    legacy.environment = None;
    let mut different = exact.clone();
    different.apps.push("browser".into());
    let mut lost_device = exact.clone();
    lost_device.environment.as_mut().unwrap().status = crate::conditions::Status::Device;
    set_checks(&mut lost_device, Level::Quick, true);
    let mut changed = exact;
    changed.environment.as_mut().unwrap().status = crate::conditions::Status::Changed;
    for trial in [legacy, different, changed, lost_device] {
        let home = choose(vec![trial]);
        assert_eq!(home.setup.model.id, "q35-9");
        assert_eq!(home.measured, 1);
        assert_eq!(home.history[0].id, "test-1");
    }
}

#[test]
fn only_a_comparable_driver_can_rule_out_a_slow_setup() {
    for backend in ["cuda", "metal", "vulkan"] {
        let mut m = desktop();
        m.gpus[0].backend = backend.into();
        if backend == "metal" {
            m.platform = "macos".into();
            m.arch = "aarch64".into();
            m.unified = true;
        }
        let file = auto(&m, "q35-4");
        assert_eq!(file.backend, backend);
        let known = Some(CUDA_DRIVER);
        for (saved, current, comparable) in [
            (known, known, true),
            (known, Some("other"), false),
            (known, None, false),
            (None, known, false),
            (None, None, backend != "cuda"),
            (Some("  "), Some("  "), false),
            (Some("unknown"), Some("unknown"), false),
            (Some("N/A"), Some("N/A"), false),
        ] {
            m.gpus[0].driver = current.map(String::from);
            let mut trial = run(&file, 1, 2., Some(true));
            let env = trial.environment.as_mut().unwrap();
            env.platform = m.platform.clone();
            env.arch = m.arch.clone();
            env.driver = saved.map(String::from);
            let home = pick(m.clone(), vec![file.clone()], vec![trial], Priority::Speed);
            assert_eq!(
                home.no_good_chat, comparable,
                "{backend} {saved:?} {current:?}"
            );
            assert_eq!(home.setup.check_run_id.as_deref(), Some("test-1"));
            assert_eq!(home.setup.last.unwrap().id, "test-1");
        }
    }
}

#[test]
fn checking_alternatives_does_not_recommend_the_same_cooked_setup() {
    let m = desktop();
    let mut large = auto(&m, "q35-9");
    large.installed = true;
    let small = auto(&m, "q35-4");
    let slow = run(&large, 1, 2.999, Some(true));
    let miss = run(&small, 2, 40., Some(false));
    for priority in [
        Priority::Balanced,
        Priority::Quiet,
        Priority::Quality,
        Priority::Speed,
    ] {
        let select = |m: Machine, runs| {
            pick(
                m,
                vec![large.clone(), small.clone()],
                runs,
                priority.clone(),
            )
        };
        let h = select(m.clone(), vec![slow.clone()]);
        assert_eq!(h.setup.model.id, "q35-4");
        assert!(!h.no_good_chat);
        assert_eq!(h.ruled_out_chat, 1);
        let h = select(m.clone(), vec![slow.clone(), miss.clone()]);
        assert_eq!(h.ruled_out_chat, 2);
        assert_eq!(h.setup.model.id, "q35-9");
        assert!(h.no_good_chat);
        let mut fewer = m.clone();
        fewer.apps.push("browser".into());
        let h = select(fewer, vec![slow.clone(), miss.clone()]);
        assert!(!h.no_good_chat, "different apps need a new speed sample");
    }
    let mut blocked = small.clone();
    blocked.blocked = Some("memory".into());
    let h = pick(m.clone(), vec![blocked], vec![], Priority::Balanced);
    assert!(!h.no_good_chat, "no fit is not a failed trial");
    let h = pick(
        m.clone(),
        vec![small.clone()],
        vec![miss.clone()],
        Priority::Balanced,
    );
    assert!(h.no_good_chat);
    let opts = Choices {
        selected: Some(small.model.id.clone()),
        ..Default::default()
    };
    let h = select(m, &catalog(), vec![miss], &opts, vec![small]).unwrap();
    assert!(
        !h.no_good_chat,
        "a manual pick says nothing about the other candidates"
    );
}

#[test]
fn a_pass_below_three_tokens_per_second_yields_to_a_usable_pass() {
    let m = desktop();
    let mut large = auto(&m, "q35-9");
    large.installed = true;
    let small = auto(&m, "q35-4");
    let slow = run(&large, 1, 2.999, Some(true));
    let faster = run(&small, 2, 3., Some(true));
    let home = pick(
        m,
        vec![large, small],
        vec![slow, faster],
        Priority::Balanced,
    );
    assert_eq!(home.setup.model.id, "q35-4");
    assert!(!home.setup.failed_checks);
}

#[test]
fn auto_uses_the_requested_workload_and_respects_preferences() {
    let m = desktop();
    let mut medium = auto(&m, "q35-4");
    medium.installed = true;
    let mut coding = auto(&m, "q25-coder");
    coding.installed = true;
    let heap = vec![
        auto(&m, "q35-2"),
        medium.clone(),
        auto(&m, "q35-9"),
        coding.clone(),
    ];
    let rows = vec![run(&coding, 2, 99., Some(true))];
    let select = |p| {
        pick(m.clone(), heap.clone(), rows.clone(), p)
            .setup
            .model
            .id
    };
    assert_eq!(select(Priority::Balanced), "q35-4");
    assert_eq!(select(Priority::Quiet), "q35-2");
    assert_eq!(select(Priority::Quality), "q35-9");
    let quiet = placement(
        &m,
        &medium.model,
        &Choices {
            priority: Priority::Quiet,
            ..Choices::default()
        },
        None,
    );
    assert!(quiet.threads < medium.threads);
    let mut speeds = rows;
    speeds.push(run(&medium, 1, 46., None));
    assert_eq!(
        pick(m, heap, speeds, Priority::Speed).setup.model.id,
        "q35-4"
    );
}

#[test]
fn a_different_harness_cannot_overwrite_the_chat_recommendation() {
    let mut m = desktop();
    m.apps = vec!["browser".into()];
    let big = auto(&m, "q35-9");
    let small = auto(&m, "q35-2");
    let mut chat = run(&big, 1, 39., None);
    chat.apps = m.apps.clone();
    let mut agent = run(&big, 2, 60., Some(false));
    agent.method = "fixture-coding-harness".into();
    let other_load = run(&small, 3, 95., None);
    let h = pick(
        m,
        vec![big, small],
        vec![chat, agent, other_load],
        Priority::Speed,
    );
    assert_eq!(h.setup.model.id, "q35-9");
    assert_eq!(h.setup.last.unwrap().at, 1);
    assert!(!h.setup.failed_checks);
    assert!(h.setup.check_run_id.is_none());
}

#[test]
fn previous_settings_are_visible_without_reusing_their_checks() {
    let m = desktop();
    let file = auto(&m, "q35-9");
    let mut runs = vec![run(&file, 1, 55., Some(false)); 7];
    runs[0].build.push_str("-other");
    runs[1].cache = "q8_0".into();
    runs[2].context = Some(8192);
    runs[3].threads = 1;
    runs[4].layers = 0;
    runs[5].cpu_experts = Some(3);
    runs[6].backend = "vulkan".into();
    for mismatched in runs {
        let h = pick(
            m.clone(),
            vec![file.clone()],
            vec![mismatched],
            Priority::Balanced,
        );
        assert!(h.setup.last.is_some());
        assert!(h.setup.check_run_id.is_none());
        assert!(!h.setup.failed_checks);
    }
}

#[test]
fn only_exact_catalog_files_can_be_reviewed_again() {
    let machine = desktop();
    let file = auto(&machine, "q35-9");
    let original = run(&file, 1, 30., Some(false));
    let mut renamed = run(&file, 2, 31., None);
    renamed.title = "Earlier display name".into();
    let mut other_quant = run(&file, 3, 32., None);
    other_quant.quant = "Q8_0".into();
    let mut other_file = run(&file, 4, 33., None);
    other_file.identity = "a".repeat(64);
    let result = pick(
        machine,
        vec![file],
        vec![original, renamed, other_quant, other_file],
        Priority::Balanced,
    );
    assert_eq!(result.reviewable.len(), 2);
    assert_eq!(result.reviewable["test-1"], "q35-9");
    assert_eq!(result.reviewable["test-2"], "q35-9");
    assert_eq!(result.ruled_out_chat, 1);
}

#[test]
fn a_first_automatic_download_depends_on_capacity_and_the_catalog() {
    let m = desktop();
    let options = vec![
        auto(&m, "q35-9-q5_k_m"),
        auto(&m, "q35-4"),
        auto(&m, "q35-9"),
    ];
    let best = pick(m.clone(), options, vec![], Priority::Balanced);
    assert_eq!(best.setup.model.id, "q35-9");
    let mut smaller = m;
    smaller.gpus[0].free = Some(5 * GIB);
    let options = vec![auto(&smaller, "q35-9"), auto(&smaller, "q35-4")];
    let best = pick(smaller, options, vec![], Priority::Balanced);
    assert_eq!(best.setup.model.id, "q35-4");
    let laptop = machine(8, 4);
    let options = vec![auto(&laptop, "q35-4"), auto(&laptop, "q35-08")];
    let best = pick(laptop, options, vec![], Priority::Balanced);
    assert_eq!(best.setup.backend, "cpu");
    assert_eq!(best.setup.model.id, "q35-08");
}

#[test]
fn first_download_minimizes_the_memory_shortfall_when_no_file_has_room() {
    let mut mac = machine(8, 3);
    mac.platform = "macos".into();
    mac.arch = "aarch64".into();
    mac.unified = true;
    mac.gpus.push(card("Apple", "metal", 0, 0, 0));
    let mut windows = machine(8, 2);
    windows.platform = "windows".into();
    windows.gpus.push(card("Discrete", "cuda", 0, 12, 10));

    let cat = catalog();
    let choices = Choices::default();
    // The extra 256 MiB lets at least one file meet the preferred margin.
    // Before that point, a first download should avoid the biggest shortfall.
    let picks = [
        (machine(8, 2), 2560, "cpu", "q35-08"),
        (mac, 3072, "metal", "q35-2"),
        (windows, 1536, "cuda", "gemma4-e4"),
    ]
    .map(|(host, free, backend, local)| {
        let offer = |free_mib: u64, installed: Option<&str>, expected_backend| {
            let mut m = host.clone();
            m.ram_available = Some(free_mib * MIB);
            let plans = cat
                .models
                .iter()
                .map(|file| {
                    let mut s = placement(&m, file, &choices, None);
                    if installed == Some(file.id.as_str()) {
                        s.installed = true;
                        s.model_bytes = 0;
                    }
                    s
                })
                .collect();
            let s = select(m, &cat, vec![], &choices, plans).unwrap().setup;
            assert_eq!(s.backend, expected_backend);
            assert!(s.blocked.is_none());
            s.model.id
        };
        // The 2B's recurrent state leaves 3 GiB just short of the Metal
        // budget. Its smaller processor workspace still fits the local file.
        if host.unified {
            assert_eq!(offer(free, Some(local), "cpu"), local);
            assert_eq!(offer(3080, Some(local), "cpu"), local);
            assert_eq!(offer(3081, Some(local), "metal"), local);
        } else {
            assert_eq!(offer(free, Some(local), backend), local);
        }
        [offer(free, None, backend), offer(free + 256, None, backend)]
    });
    assert_eq!(
        picks,
        [
            ["granite4-350m", "granite4-350m"],
            ["granite4-350m", "granite4-350m"],
            ["granite4-350m", "q25-05"],
        ]
    );
}

#[test]
fn an_occupied_runtime_folder_cannot_authorize_a_replacement_download() {
    let dir = tempfile::tempdir().unwrap();
    let cat = catalog();
    let cpu = runtime_plan(dir.path(), "cpu").unwrap();
    let conflicting = dir.path().join("runtimes").join(cpu.id);
    std::fs::create_dir_all(&conflicting).unwrap();
    std::fs::write(conflicting.join("other"), b"leave it alone").unwrap();
    let lib = Library::from_dirs(dir.path(), vec![], &[], &cat);
    let mut host = machine(32, 24);
    // Model the same host across all three quotes. Native system libraries
    // belong to the separate dependency checks, not this folder fixture.
    host.platform = "fixture".into();
    let quote = |choices: &Choices| choose(host.clone(), &cat, &lib, vec![], choices).unwrap();
    let h = quote(&Choices::default());
    assert_eq!(h.setup.blocked.as_deref(), Some("runtimeCopy"));
    assert_eq!(h.fits, 0);
    let recovery = Choices {
        repair_engine: true,
        selected: Some(h.setup.model.id.clone()),
        ..Default::default()
    };
    let reviewed = quote(&recovery);
    assert_eq!(reviewed.setup.blocked, None);
    assert_eq!(reviewed.fits, 1);
    assert_eq!(reviewed.setup.runtime_bytes, cpu.bytes);
    assert!(reviewed.setup.alternate_engine);
    assert!(!dir.path().join("repair").exists());
    std::fs::write(dir.path().join("repair"), b"occupied").unwrap();
    let obstructed = quote(&recovery);
    assert_eq!(obstructed.setup.blocked.as_deref(), Some("repairBlocked"));
    assert_eq!(
        std::fs::read(dir.path().join("repair")).unwrap(),
        b"occupied"
    );
    assert_eq!(
        std::fs::read(conflicting.join("other")).unwrap(),
        b"leave it alone"
    );
}

#[test]
fn a_more_recent_partial_split_does_not_hide_the_matching_chat_or_speed() {
    let m = desktop();
    let file = auto(&m, "q35-9");
    let exact = run(&file, 1, 51., None);
    let mut other = run(&file, 2, 13., None);
    other.layers = 12;
    let mut busy = run(&file, 3, 19., None);
    busy.apps.push("game".into());
    let h = pick(m, vec![file], vec![exact, other, busy], Priority::Balanced);
    assert_eq!(h.setup.last.unwrap().at, 1);
}

#[test]
fn reviewed_layers_keep_the_lookup_table_on_the_host() {
    let mut m = desktop();
    let file = model("q4-35");
    let view = |host: &Machine, model: &Variant, layers| {
        placement(host, model, &Choices::default(), layers)
    };
    let mut different = file.clone();
    different.files[0].sha256 = "a".repeat(64);
    for backend in ["cuda", "vulkan"] {
        m.gpus[0].backend = backend.into();
        let last = view(&m, &file, Some(file.layers + 1));
        let wire = serde_json::to_value(&last).unwrap();
        let note = &wire["layout"];
        assert!(note["asOf"].is_string());
        assert_eq!(note["hostBytes"], 1_017_118_720_u64);
        assert_eq!(note["mappedBytes"], 21_760_487_424_u64);
        assert_eq!(wire["backend"], backend);
        assert_eq!(wire["cpuExperts"], 0);
        assert!(last.ram_needed >= file.files[1].bytes);
        assert!(last.gpu_needed < file.files[0].bytes);
        let automatic = view(&m, &file, None);
        assert!(automatic.layers > 0 && automatic.layers <= file.layers);
        assert!(automatic.gpu_needed + automatic.reserve_gpu <= 10 * GIB);
        assert_eq!(automatic.blocked.as_deref(), Some("memory"));
        let over = view(&m, &file, Some(automatic.layers + 1));
        assert_eq!(over.blocked.as_deref(), Some("gpu"));
        assert!(over.ram_needed + over.reserve_ram > m.ram_available.unwrap());
        assert_eq!(
            automatic.ram_needed + automatic.gpu_needed,
            over.ram_needed + over.gpu_needed
        );
        assert!(view(&m, &different, None).layout.is_none());
    }
}

#[test]
fn the_slider_uses_the_execution_planner_and_only_matching_measurements() {
    let m = desktop();
    let file = auto(&m, "q4-35");
    let mut cpu = placement(&m, &file.model, &Choices::default(), Some(0));
    cpu.runtime_id = gauge_acquire::runtime_id("cpu").unwrap().to_owned();
    let mut wrong = run(&cpu, 2, 17., None);
    wrong.context = Some(8192);
    let h = pick(
        m.clone(),
        vec![file.clone()],
        vec![run(&cpu, 1, 9., None), wrong],
        Priority::Balanced,
    );
    assert_eq!(h.projection.auto, file.layers);
    assert_eq!(
        h.projection.points[0].measurement.as_deref(),
        Some("test-1")
    );
    assert_eq!(h.projection.points.len(), (file.model.layers + 2) as usize);
    for (i, p) in h.projection.points.into_iter().enumerate() {
        let s = placement(&m, &file.model, &Choices::default(), Some(i as u32));
        assert_eq!(
            (
                p.gpu_needed,
                p.ram_needed,
                p.reserve_gpu,
                p.reserve_ram,
                p.blocked
            ),
            (
                s.gpu_needed,
                s.ram_needed,
                s.reserve_gpu,
                s.reserve_ram,
                s.blocked
            )
        );
        if i > 0 {
            assert!(p.measurement.is_none());
        }
    }
    let laptop = machine(16, 9);
    let h = pick(
        laptop.clone(),
        vec![auto(&laptop, "q35-4")],
        vec![],
        Priority::Balanced,
    );
    assert_eq!(h.projection.points.len(), 1);
    assert_eq!(h.projection.gpu, None);
}

#[test]
fn windows_loading_room_is_a_preference_not_a_hard_minimum() {
    let mut m = desktop();
    m.platform = "windows".into();
    m.ram_available = Some(5 * GIB);
    let big = auto(&m, "q35-9");
    let compact = auto(&m, "q35-2");
    assert!(big.blocked.is_none());
    assert_eq!(big.loading_ram, Some(big.model.bytes() + 384 * MIB));
    assert!(big.ram_needed < big.loading_ram.unwrap());
    let picked = pick(
        m.clone(),
        vec![big.clone(), compact.clone()],
        vec![],
        Priority::Quality,
    );
    assert_eq!(picked.setup.model.id, "q35-2");
    m.ram_available = Some(16 * GIB);
    assert_eq!(
        pick(m, vec![big, compact], vec![], Priority::Quality)
            .setup
            .model
            .id,
        "q35-9"
    );
}

#[test]
fn shortened_replies_and_contradictory_placement_cannot_win_the_speed_test() {
    let m = desktop();
    let file = auto(&m, "q35-9");
    let other = auto(&m, "q35-4");
    let normal = run(&file, 1, 40., None);
    let mut early = run(&other, 2, 900., None);
    early.output = 2;
    let mut changed = run(&other, 3, 300., None);
    changed.reported_layers = Some(8);
    let h = pick(
        m,
        vec![file, other],
        vec![normal, early, changed],
        Priority::Speed,
    );
    assert_eq!(h.setup.model.id, "q35-9");
    assert_eq!(h.history.len(), 3);
}
