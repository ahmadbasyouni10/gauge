//! Read-only local hardware discovery. Memory, disk and VRAM are in bytes.
//! Call on a worker thread. Missing measurements are `None`, including
//! unsupported counters on an otherwise usable device.

use serde::{Deserialize, Serialize};
use std::{
    env,
    path::Path,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
#[cfg(target_os = "linux")]
mod cgroup;
#[cfg(target_os = "linux")]
mod drm;
#[cfg(windows)]
mod dxgi;
mod gpu;
mod host;
pub use host::disk;
#[cfg(target_os = "macos")]
mod metal;
#[cfg(any(windows, target_os = "linux"))]
mod nvidia;
mod timeout;

const POLL_WAIT: Duration = Duration::from_millis(500);
const RECHECK_DELAY: Duration = Duration::from_millis(500);
// A cold driver may need the full three-second fallback command timeout.
const PREFLIGHT_READ: Duration = Duration::from_millis(3500);
const PREFLIGHT_WAIT: Duration = Duration::from_secs(6);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    /// Unix milliseconds when the reading or failed attempt finished.
    pub at: u64,
    /// The probe failed as a whole. Empty counters cannot authorize a launch.
    #[serde(default)]
    pub unavailable: bool,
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
    /// A usable process scan finished. An empty list alone cannot establish this.
    #[serde(default)]
    pub apps_known: bool,
    /// Meaningful only for a completed probe (`unavailable == false`).
    pub busy: bool,
}

impl Machine {
    pub fn has_game(&self) -> bool {
        host::has_game(&self.apps)
    }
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
    /// Hardware thermal clock slowdown at this sample, if supported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hw_thermal_slowdown: Option<bool>,
    /// Software thermal clock slowdown at this sample, if supported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sw_thermal_slowdown: Option<bool>,
    /// Fan speed, in percent.
    pub fan: Option<f64>,
    pub watts: Option<f64>,
    /// Whole-GPU millijoules since the last driver reload. Live reads only.
    #[serde(skip)]
    pub total_energy_mj: Option<u64>,
    /// Candidate runtime family. Does not imply an installed runtime.
    pub backend: String,
    pub driver: Option<String>,
}

/// Read a snapshot without writing files or submitting GPU work. A stalled
/// poll yields an unavailable snapshot after 500 ms so the recorder can stop.
pub fn sample(data_root: &Path) -> Machine {
    timeout::read(data_root, Instant::now() + POLL_WAIT)
}

/// A positive result identifies a recognized game even on a partial scan.
/// Missing readings cannot establish that a computer is idle.
pub fn game_running() -> Option<bool> {
    timeout::game(Instant::now() + POLL_WAIT)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn unavailable() -> Machine {
    Machine {
        at: now_ms(),
        unavailable: true,
        platform: env::consts::OS.to_owned(),
        arch: env::consts::ARCH.to_owned(),
        cpu: String::new(),
        threads: 0,
        ram_total: 0,
        ram_available: None,
        disk_available: None,
        unified: cfg!(all(target_os = "macos", target_arch = "aarch64")),
        gpus: Vec::new(),
        apps: Vec::new(),
        apps_known: false,
        busy: false,
    }
}

// Keep every OS call on the bounded reader, including disk and process queries.
fn probe(data_root: &Path) -> Machine {
    let cpu = host::cpu();
    let (apps, apps_known) = host::apps();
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
    let threads = thread::available_parallelism().map_or(0, |count| count.get() as u32);
    let (ram_total, ram_available) = host::ram();
    Machine {
        at: now_ms(),
        unavailable: false,
        platform: env::consts::OS.to_owned(),
        arch: env::consts::ARCH.to_owned(),
        cpu,
        threads,
        ram_total,
        ram_available,
        disk_available,
        unified,
        busy: host::busy(&apps, &gpus),
        gpus,
        apps,
        apps_known,
    }
}

/// The first compositor frame can spike a GPU counter for one sample. Never
/// wait out a recognized game. For other loads, require a quiet reading before
/// allowing work and return the most recent memory budget.
pub fn preflight(root: &Path) -> Machine {
    let deadline = Instant::now() + PREFLIGHT_WAIT;
    let read = || timeout::read(root, deadline.min(Instant::now() + PREFLIGHT_READ));
    confirm_activity(read(), || {
        if Instant::now() + RECHECK_DELAY >= deadline {
            return unavailable();
        }
        thread::sleep(RECHECK_DELAY);
        read()
    })
}

fn confirm_activity(mut m: Machine, mut read: impl FnMut() -> Machine) -> Machine {
    for _ in 0..3 {
        if m.unavailable || !m.busy || m.has_game() {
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
    fn older_snapshots_preserve_hints_without_claiming_a_complete_scan() {
        let mut snapshot = Machine {
            unavailable: false,
            apps_known: true,
            ..unavailable()
        };
        let empty = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(empty["appsKnown"].as_bool(), Some(true));
        assert!(serde_json::from_value::<Machine>(empty).unwrap().apps_known);

        snapshot.apps.push("browser".into());
        let mut legacy = serde_json::to_value(snapshot).unwrap();
        legacy.as_object_mut().unwrap().remove("appsKnown");
        let restored: Machine = serde_json::from_value(legacy).unwrap();
        assert_eq!(restored.apps, ["browser"]);
        assert!(!restored.apps_known);
    }

    #[test]
    fn transient_graphics_highs_are_rechecked_but_games_and_continuous_load_block() {
        let mut high = Machine {
            at: 1,
            unavailable: false,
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
            apps_known: true,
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
        let lost = confirm_activity(high.clone(), unavailable);
        assert!(lost.unavailable && lost.ram_available.is_none() && lost.disk_available.is_none());
        assert!(lost.gpus.is_empty() && lost.apps.is_empty() && lost.at > 0);
        assert!(!lost.apps_known);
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
