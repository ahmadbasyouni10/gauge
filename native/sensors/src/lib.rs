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
mod host;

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
    /// Driver-reported throttling temperature, in degrees Celsius.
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
    let gpus = vec![];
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
        unified: cfg!(all(target_os = "macos", target_arch = "aarch64")),
        busy: host::busy(&apps, &gpus),
        gpus,
        apps,
    }
}
