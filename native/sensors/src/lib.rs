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
use sysinfo::System;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    /// Unix milliseconds, taken at sampling time.
    pub at: u64,
    pub platform: String,
    pub arch: String,
    pub cpu: String,
    pub threads: u32,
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

/// Capture one local snapshot. No requests to the network or external services.
pub fn sample(_data_root: &Path) -> Machine {
    let mut system = System::new();
    system.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());
    system.refresh_memory();
    let ram_total = system.total_memory();
    let available = system.available_memory();
    Machine {
        at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        platform: env::consts::OS.to_owned(),
        arch: env::consts::ARCH.to_owned(),
        cpu: system
            .cpus()
            .first()
            .map(|cpu| cpu.brand().trim().to_owned())
            .unwrap_or_default(),
        threads: thread::available_parallelism().map_or(0, |count| count.get() as u32),
        ram_total,
        ram_available: (ram_total != 0 && available <= ram_total).then_some(available),
        disk_available: None,
        unified: cfg!(all(target_os = "macos", target_arch = "aarch64")),
        gpus: vec![],
        apps: vec![],
        busy: false,
    }
}
