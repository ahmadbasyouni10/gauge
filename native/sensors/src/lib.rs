//! Read-only local hardware discovery. Memory, disk and VRAM are in bytes.
//! Call on a worker thread. Missing measurements are `None`, including
//! unsupported counters on an otherwise usable device.

use serde::{Deserialize, Serialize};
use std::{
    env,
    path::Path,
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
#[cfg(target_os = "linux")]
mod cgroup;
#[cfg(target_os = "linux")]
mod drm;
#[cfg(windows)]
mod dxgi;
mod gpu;
mod host;
#[cfg(target_os = "macos")]
mod metal;
#[cfg(any(windows, target_os = "linux"))]
mod nvidia;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    /// Unix milliseconds, taken at sampling time.
    pub at: u64,
    pub platform: String,
    pub arch: String,
    pub cpu: String,
    pub threads: u32,
    /// Effective RAM limit. Zero when the system cannot report a total.
    pub ram_total: u64,
    pub ram_available: Option<u64>,
    pub disk_available: Option<u64>,
    pub unified: bool,
    pub gpus: Vec<Gpu>,
    /// Coarse local activity hints. Never raw process names or paths.
    pub apps: Vec<String>,
    pub busy: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    pub vendor: String,
    /// Identifier within this snapshot. Runtime device order may differ.
    pub index: u32,
    pub total: Option<u64>,
    pub free: Option<u64>,
    pub used: Option<u64>,
    /// GPU utilization, in percent.
    pub utilization: Option<f64>,
    /// Degrees Celsius.
    pub temperature: Option<f64>,
    /// Driver-reported slowdown or critical temperature, in degrees Celsius.
    pub thermal_limit: Option<f64>,
    /// Fan speed, in percent.
    pub fan: Option<f64>,
    pub watts: Option<f64>,
    /// Candidate runtime family. Does not imply an installed runtime.
    pub backend: String,
    pub driver: Option<String>,
}

/// Capture one snapshot. This never writes files or submits any work to a GPU.
pub fn sample(data_root: &Path) -> Machine {
    let cpu = host::cpu();
    let apps = host::apps();
    let disk_available = host::disk(data_root);
    #[cfg(any(windows, target_os = "linux"))]
    let (gpus, unified) = {
        let primary = nvidia::adapters();
        #[cfg(windows)]
        let others = dxgi::adapters(&primary);
        #[cfg(target_os = "linux")]
        let others = drm::adapters();
        (gpu::combine(primary, others), false)
    };
    #[cfg(target_os = "macos")]
    let (gpus, unified) = metal::adapters();
    let (ram_total, ram_available) = host::ram();
    Machine {
        at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        platform: env::consts::OS.to_owned(),
        arch: env::consts::ARCH.to_owned(),
        cpu,
        threads: thread::available_parallelism().map_or(0, |count| count.get() as u32),
        ram_total,
        ram_available,
        disk_available,
        unified,
        busy: host::busy(&apps, &gpus),
        gpus,
        apps,
    }
}

/// The first compositor frame can spike a GPU counter for one sample. Never
/// wait out a recognized game. For other loads, require a quiet reading before
/// allowing work and return the most recent memory budget.
pub fn preflight(root: &Path) -> Machine {
    confirm_activity(sample(root), || {
        thread::sleep(std::time::Duration::from_millis(500));
        sample(root)
    })
}

fn confirm_activity(mut m: Machine, mut read: impl FnMut() -> Machine) -> Machine {
    for _ in 0..3 {
        if !m.busy || m.apps.iter().any(|app| app == "game") {
            break;
        }
        m = read();
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_graphics_highs_are_rechecked_but_games_and_continuous_load_block() {
        let mut high = Machine {
            at: 1,
            platform: "fixture".into(),
            arch: "test".into(),
            cpu: "test".into(),
            threads: 4,
            ram_total: 4096,
            ram_available: Some(2048),
            disk_available: None,
            unified: false,
            gpus: vec![],
            apps: vec![],
            busy: true,
        };
        let quiet = Machine {
            at: 2,
            ram_available: Some(1024),
            busy: false,
            ..high.clone()
        };
        let latest = confirm_activity(high.clone(), || quiet.clone());
        assert!(!latest.busy);
        assert_eq!(latest.ram_available, Some(1024));
        let mut count = 0;
        assert!(
            confirm_activity(high.clone(), || {
                count += 1;
                high.clone()
            })
            .busy
        );
        assert_eq!(count, 3);
        high.apps.push("game".into());
        assert!(confirm_activity(high, || panic!("a game requires no second opinion")).busy);
        assert!(!confirm_activity(quiet, || panic!("fast path unexpectedly stalled")).busy);
    }

    #[test]
    #[ignore = "read-only check of the local machine, run explicitly"]
    fn live_snapshot() {
        let data = std::env::current_dir().unwrap();
        let mut durations = Vec::new();
        for i in 0..11 {
            let started = std::time::Instant::now();
            let machine = sample(&data);
            let elapsed = started.elapsed();
            if i == 0 {
                eprintln!("first read {elapsed:?}");
                eprintln!("{}", serde_json::to_string_pretty(&machine).unwrap());
            } else {
                durations.push(elapsed);
            }
            assert!(machine.at > 0 && machine.threads > 0 && machine.ram_total > 0);
            if let Some(available) = machine.ram_available {
                assert!(available <= machine.ram_total);
            }
            assert!(machine.disk_available.is_some());
            let mut indices = std::collections::HashSet::new();
            for gpu in &machine.gpus {
                assert!(indices.insert(gpu.index));
                if let (Some(free), Some(total)) = (gpu.free, gpu.total) {
                    assert!(free <= total);
                }
            }
        }
        durations.sort_unstable();
        eprintln!(
            "warm sample min {:?}, median {:?}, max {:?}",
            durations[0],
            (durations[4] + durations[5]) / 2,
            durations[9]
        );
    }
}
