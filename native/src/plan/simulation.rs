//! Local fixtures for the hidden machine inspector. No probes, history or downloads.
use super::{Catalog, Choices, GIB, Gpu, Home, MIB, Machine, placement, select};
use anyhow::{Result, bail};

fn device(vendor: &str, name: &str, backend: &str, total: u64, free: u64) -> Gpu {
    Gpu {
        name: name.into(),
        vendor: vendor.into(),
        backend: backend.into(),
        index: 0,
        total: (total > 0).then_some(total),
        free: (total > 0).then_some(free),
        used: (total > 0).then_some(total - free),
        utilization: None,
        temperature: None,
        thermal_limit: None,
        fan: None,
        watts: None,
        total_energy_mj: None,
        hw_thermal_slowdown: None,
        sw_thermal_slowdown: None,
        driver: None,
    }
}

fn fixture(profile: &str) -> Result<Machine> {
    let mut m = Machine {
        unavailable: false,
        at: 1_797_292_800_000, // Fixture revision, 2026-12-15 UTC.
        platform: "linux".into(),
        arch: "x86_64".into(),
        cpu: "Simulated processor".into(),
        threads: 8,
        ram_total: 16 * GIB,
        ram_available: Some(10 * GIB),
        disk_available: None,
        unified: false,
        gpus: Vec::new(),
        apps: Vec::new(),
        apps_known: false,
        busy: false,
    };
    match profile {
        "apple-8" | "apple-128" => {
            let small = profile == "apple-8";
            m.platform = "macos".into();
            m.arch = "aarch64".into();
            m.cpu = "Apple silicon".into();
            m.ram_total = if small { 8 } else { 128 } * GIB;
            m.ram_available = Some(if small { 4 } else { 96 } * GIB);
            m.unified = true;
            m.gpus.push(device("apple", "Apple silicon", "metal", 0, 0));
        }
        "amd" => {
            let mut gpu = device("amd", "AMD Radeon", "vulkan", 8 * GIB, 5 * GIB);
            gpu.temperature = Some(62.);
            gpu.thermal_limit = Some(95.);
            gpu.utilization = Some(28.);
            m.gpus.push(gpu);
        }
        "intel" => m
            .gpus
            .push(device("intel", "Intel Arc", "vulkan", 8 * GIB, 6 * GIB)),
        "nvidia-8" | "nvidia-24" => {
            let total = if profile == "nvidia-8" { 8 } else { 24 } * GIB;
            let mut gpu = device("nvidia", "NVIDIA card", "cuda", total, total - GIB);
            gpu.temperature = Some(44.);
            gpu.thermal_limit = Some(90.);
            gpu.fan = Some(0.);
            gpu.watts = Some(18.);
            gpu.utilization = Some(3.);
            m.gpus.push(gpu);
        }
        "cpu" => {}
        "low" => {
            m.ram_total = 4 * GIB;
            m.ram_available = Some(640 * MIB);
        }
        "missing" | "offline" | "hot" => {
            let mut gpu = device("nvidia", "Simulated GPU", "cuda", 12 * GIB, 9 * GIB);
            if profile == "missing" {
                m.ram_available = None;
                gpu.used = None;
            } else if profile == "hot" {
                gpu.temperature = Some(92.);
                gpu.thermal_limit = Some(95.);
                gpu.fan = Some(86.);
                gpu.watts = Some(170.);
                gpu.utilization = Some(99.);
                m.busy = true;
            }
            m.gpus.push(gpu);
        }
        _ => bail!("Unknown simulation profile."),
    }
    Ok(m)
}

/// Use real model metadata and the memory planner, with no installed runtimes
/// or speed evidence. This runtime ID cannot match a real session offer.
pub fn simulate(profile: &str, choices: &Choices) -> Result<Home> {
    let m = fixture(profile)?;
    let catalog = Catalog::bundled()?;
    choices.validate(&catalog)?;
    let plans = catalog
        .models
        .iter()
        .map(|file| {
            let layers = choices
                .layers
                .filter(|n| *n == 0 || choices.selected.as_ref() == Some(&file.id));
            placement(&m, file, choices, layers)
        })
        .collect();
    let mut home = select(m, &catalog, Vec::new(), choices, plans)?;
    home.setup.runtime_id = "simulation".into();
    let reason = if profile == "offline" {
        "offline"
    } else {
        "simulation"
    };
    home.setup.blocked.get_or_insert_with(|| reason.into());
    Ok(home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_choices_include_the_ordered_fingerprints_before_selecting_a_file() {
        let catalog = Catalog::bundled().unwrap();
        let home = simulate("cpu", &Choices::default()).unwrap();
        assert_eq!(home.projection.files.len(), catalog.models.len());
        for choice in home.projection.files {
            let file = catalog.get(&choice.id).unwrap();
            let hashes: Vec<_> = file.files.iter().map(|part| part.sha256.as_str()).collect();
            assert_eq!(choice.identity, hashes.join("."));
            assert_eq!(choice.quant, file.quant);
            assert_eq!(choice.bytes, file.bytes());
        }
    }

    #[test]
    fn fixtures_cannot_claim_measured_or_launchable_setups() {
        for name in [
            "apple-8",
            "apple-128",
            "amd",
            "intel",
            "nvidia-8",
            "nvidia-24",
            "cpu",
            "missing",
            "low",
            "offline",
            "hot",
        ] {
            let h = simulate(name, &Choices::default()).unwrap();
            assert_eq!(h.setup.runtime_id, "simulation");
            assert!(!h.setup.installed);
            assert!(h.setup.blocked.is_some());
            assert!(h.setup.local_runtime.is_none());
            assert!(h.setup.last.is_none());
            assert_eq!(h.measured, 0);
            assert!(h.history.is_empty());
            assert!(h.projection.points.iter().all(|p| p.measurement.is_none()));
        }
        assert!(simulate("", &Choices::default()).is_err());
        assert!(simulate("made-up", &Choices::default()).is_err());
    }

    #[test]
    fn real_placement_rules_apply_to_simulated_memory() {
        let opts = Choices {
            selected: Some("q35-9".into()),
            ..Default::default()
        };
        let small = simulate("apple-8", &opts).unwrap();
        let large = simulate("apple-128", &opts).unwrap();
        for h in [&small, &large] {
            assert!(h.machine.unified);
            assert_eq!(h.setup.backend, "metal");
            assert!(
                h.projection
                    .points
                    .iter()
                    .all(|p| p.gpu_needed == 0 && p.reserve_gpu == 0)
            );
        }
        assert!(
            small
                .projection
                .points
                .iter()
                .all(|p| p.blocked.as_deref() == Some("memory"))
        );
        assert!(large.projection.points.iter().all(|p| p.blocked.is_none()));
        let wider = simulate(
            "apple-8",
            &Choices {
                selected: Some("q35-9-q8_0".into()),
                ..opts.clone()
            },
        )
        .unwrap();
        assert_eq!(wider.setup.model.id, "q35-9-q8_0");
        assert!(wider.setup.model.bytes() > wider.machine.ram_total);
        for p in &wider.projection.points {
            assert!(p.ram_needed + p.reserve_ram > wider.machine.ram_total);
        }
        let amd = simulate("amd", &opts).unwrap();
        let reserved = simulate(
            "amd",
            &Choices {
                reserve: true,
                ..opts.clone()
            },
        )
        .unwrap();
        assert_eq!(amd.setup.backend, "vulkan");
        assert!(reserved.projection.auto < amd.projection.auto);
        assert_eq!(amd.setup.model.id, "q35-9");
        assert_eq!(simulate("cpu", &opts).unwrap().projection.points.len(), 1);
        assert_eq!(simulate("low", &opts).unwrap().fits, 0);
        let missing = simulate("missing", &opts).unwrap();
        assert!(missing.machine.gpus[0].used.is_none());
        assert!(missing.machine.gpus[0].fan.is_none());
        assert!(missing.machine.ram_available.is_none());
        assert_eq!(missing.setup.blocked.as_deref(), Some("memoryUnknown"));
        assert_eq!(
            simulate("offline", &opts).unwrap().setup.blocked.as_deref(),
            Some("offline")
        );
        assert!(simulate("hot", &opts).unwrap().machine.busy);
        // Every vendor gets real layer choices, and more memory never means fewer layers.
        let layers = |name| simulate(name, &opts).unwrap().setup.layers;
        assert_eq!(simulate("intel", &opts).unwrap().setup.backend, "vulkan");
        assert!(layers("intel") > 0);
        assert!(layers("nvidia-8") > 0 && layers("nvidia-24") >= layers("nvidia-8"));
    }

    #[test]
    fn profiles_honor_manual_requests_and_reject_invalid_choices() {
        let mut choices = Choices {
            selected: Some("q35-4".into()),
            layers: Some(3),
            ..Default::default()
        };
        assert_eq!(simulate("amd", &choices).unwrap().setup.layers, 3);
        choices.layers = Some(u32::MAX);
        assert!(simulate("amd", &choices).is_err());
        choices.selected = None;
        assert!(simulate("cpu", &choices).is_err());
        choices.layers = None;
        choices.context = u32::MAX;
        assert!(simulate("low", &choices).is_err());
    }
}
