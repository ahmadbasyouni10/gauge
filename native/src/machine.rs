use crate::{model::Model, process};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::Path,
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use sysinfo::System;

#[derive(Serialize, Deserialize, Debug)]
pub struct Device {
    pub name: String,
    pub used_mib: u64,
    pub total_mib: u64,
    pub driver: String,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Snapshot {
    pub platform: String,
    pub arch: String,
    pub wsl: bool,
    pub logical_cpus: usize,
    pub total_kib: u64,
    pub available_kib: u64,
    pub nvidia: Option<Vec<Device>>,
    pub unix_seconds: u64,
}

#[derive(Serialize)]
pub struct Doctor {
    pub schema: &'static str,
    pub machine: Snapshot,
    pub runtime: Runtime,
    pub model: Option<Model>,
    pub notes: Vec<&'static str>,
}

#[derive(Serialize)]
pub struct Runtime {
    pub source: &'static str,
    pub bench: bool,
    pub server: bool,
    pub cli: bool,
}

pub fn program(base: &str) -> String {
    format!("{base}{}", env::consts::EXE_SUFFIX)
}

fn exists(file: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.metadata()
            .is_ok_and(|m| m.is_file() && (m.permissions().mode() & 0o111) != 0)
    }
    #[cfg(not(unix))]
    {
        file.is_file()
    }
}

impl Runtime {
    pub fn discover(dir: Option<&Path>) -> Self {
        let search = match dir {
            Some(path) => vec![path.to_owned()],
            None => env::var_os("PATH")
                .map(|s| env::split_paths(&s).filter(|p| p.is_absolute()).collect())
                .unwrap_or_default(),
        };
        let found = |name: &str| search.iter().any(|path| exists(&path.join(program(name))));
        Self {
            source: if dir.is_some() { "directory" } else { "PATH" },
            bench: found("llama-bench"),
            server: found("llama-server"),
            cli: found("llama-cli"),
        }
    }
}

fn parse_gpu(line: &str) -> Result<Device> {
    let fields: Vec<_> = line.split(',').map(str::trim).collect();
    ensure!(fields.len() == 4, "unexpected nvidia-smi CSV fields");
    let device = Device {
        name: fields[0].to_string(),
        used_mib: fields[1].parse()?,
        total_mib: fields[2].parse()?,
        driver: fields[3].to_string(),
    };
    device.validate()?;
    Ok(device)
}

impl Device {
    fn validate(&self) -> Result<()> {
        ensure!(
            !self.name.is_empty()
                && self.name.len() <= 180
                && !self.name.contains([',', '\\', '/'])
                && !self.name.chars().any(char::is_control),
            "invalid GPU name"
        );
        ensure!(
            !self.driver.is_empty()
                && self.driver.len() <= 64
                && self.driver.chars().all(|c| c.is_ascii_digit() || c == '.'),
            "invalid driver version"
        );
        ensure!(
            self.total_mib > 0 && self.used_mib <= self.total_mib,
            "invalid GPU memory"
        );
        Ok(())
    }
    pub fn csv(&self) -> String {
        format!(
            "{}, {}, {}, {}",
            self.name, self.used_mib, self.total_mib, self.driver
        )
    }
}

fn devices(path: &Path) -> Result<Vec<Device>> {
    let args = [
        "--query-gpu=name,memory.used,memory.total,driver_version".into(),
        "--format=csv,noheader,nounits".into(),
    ];
    let bytes = process::invoke(path, &args, 5, 64 * 1024)?;
    let list: Vec<_> = std::str::from_utf8(&bytes)?
        .lines()
        .map(parse_gpu)
        .collect::<Result<_>>()?;
    ensure!(!list.is_empty(), "no devices reported by nvidia-smi");
    Ok(list)
}

impl Snapshot {
    pub fn capture(nvidia_smi: Option<&Path>) -> Result<Self> {
        let mut sys = System::new();
        sys.refresh_memory();
        let mut total = sys.total_memory();
        let mut available = sys.available_memory();
        if let Some(limit) = sys.cgroup_limits()
            && limit.total_memory > 0
            && limit.total_memory < total
        {
            total = limit.total_memory;
            available = available.min(limit.free_memory);
        }
        let wsl = cfg!(target_os = "linux")
            && fs::read_to_string("/proc/sys/kernel/osrelease")
                .is_ok_and(|s| s.to_ascii_lowercase().contains("microsoft"));
        let snap = Self {
            platform: env::consts::OS.into(),
            arch: env::consts::ARCH.into(),
            wsl,
            logical_cpus: thread::available_parallelism()?.get(),
            total_kib: total / 1024,
            available_kib: available / 1024,
            nvidia: nvidia_smi.map(devices).transpose()?,
            unix_seconds: SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs(),
        };
        snap.validate()?;
        Ok(snap)
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.total_kib > 0 && self.available_kib <= self.total_kib,
            "RAM counters unavailable or inconsistent"
        );
        ensure!(
            self.logical_cpus > 0 && self.unix_seconds > 0,
            "invalid machine snapshot"
        );
        for name in [&self.platform, &self.arch] {
            ensure!(
                !name.is_empty()
                    && name.len() <= 40
                    && name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'),
                "invalid platform or CPU architecture"
            );
        }
        if let Some(devices) = &self.nvidia {
            ensure!(devices.len() <= 128, "unexpected GPU count");
            for gpu in devices {
                gpu.validate()?
            }
        }
        Ok(())
    }

    pub fn notes(&self, model: Option<&Model>) -> Vec<&'static str> {
        let mut notes = Vec::new();
        if self.wsl {
            notes.push(
                "RAM reflects the Linux VM and any detected container limit, not the Windows host.",
            );
        }
        if let Some(m) = model {
            if m.bytes / 1024 > self.available_kib {
                notes.push("Model files exceed available RAM. Mapped pages, offload, cache and runtime buffers affect actual usage.");
            }
            if let Some(gpus) = &self.nvidia
                && !gpus
                    .iter()
                    .any(|g| m.bytes.div_ceil(1024 * 1024) <= g.total_mib - g.used_mib)
            {
                notes.push("No single measured GPU has free VRAM equal to the model files. Try fewer offloaded layers. File size alone cannot predict residency.");
            }
            notes.push("Header and shard checks do not verify tensor data or runtime architecture support.");
        }
        if self.nvidia.is_none() {
            notes.push("GPU memory unknown. Supply --nvidia-smi with a trusted executable for NVIDIA counters.");
        }
        notes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unsupported_or_inconsistent_counters() {
        for s in [
            "RTX, N/A, 4096, 1.2",
            "RTX, 5, 4, 2.1",
            "RTX, 5, 8",
            "RTX, 1, 2, /private",
        ] {
            assert!(parse_gpu(s).is_err());
        }
        assert_eq!(parse_gpu("NVIDIA RTX, 4, 100, 3.2").unwrap().used_mib, 4);
    }
}
