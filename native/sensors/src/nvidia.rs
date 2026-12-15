//! NVIDIA driver API first. No shell, PATH search or CUDA context.
use crate::{Gpu, gpu::Adapter};
use nvml_wrapper::{
    Nvml,
    enum_wrappers::device::{TemperatureSensor, TemperatureThreshold},
};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

#[cfg(target_os = "linux")]
fn locations() -> (Vec<PathBuf>, Vec<PathBuf>) {
    let libraries = [
        "/usr/lib/wsl/lib",
        "/usr/lib/x86_64-linux-gnu",
        "/usr/lib/aarch64-linux-gnu",
        "/usr/lib64",
        "/usr/lib",
        "/usr/lib/nvidia",
        "/run/opengl-driver/lib",
        "/usr/local/nvidia/lib64",
    ]
    .map(|dir| Path::new(dir).join("libnvidia-ml.so.1"));
    let commands = [
        "/usr/lib/wsl/lib/nvidia-smi",
        "/usr/bin/nvidia-smi",
        "/usr/local/nvidia/bin/nvidia-smi",
    ];
    (libraries.into(), commands.map(PathBuf::from).into())
}

#[cfg(windows)]
fn locations() -> (Vec<PathBuf>, Vec<PathBuf>) {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buffer = [0u16; 32768];
    // SAFETY: The API receives a writable slice including space for a terminator.
    let len = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    if len == 0 || len >= buffer.len() {
        return (Vec::new(), Vec::new());
    }
    let system = PathBuf::from(OsString::from_wide(&buffer[..len]));
    let mut dirs = vec![system];
    if let Some(drive) = dirs[0].ancestors().last() {
        dirs.push(drive.join(r"Program Files\NVIDIA Corporation\NVSMI"));
    }
    (
        dirs.iter().map(|p| p.join("nvml.dll")).collect(),
        dirs.iter().map(|p| p.join("nvidia-smi.exe")).collect(),
    )
}

pub(super) fn adapters() -> Vec<Adapter> {
    // The library resolves hundreds of symbols. Keep one initialized handle,
    // but re-read every counter. A failed load is retried on the next sample.
    static PATHS: OnceLock<(Vec<PathBuf>, Vec<PathBuf>)> = OnceLock::new();
    static NVML: Mutex<Option<Nvml>> = Mutex::new(None);
    let (libraries, commands) = PATHS.get_or_init(locations);
    let mut handle = NVML.lock().unwrap_or_else(|poison| poison.into_inner());
    if handle.is_none() {
        *handle = libraries
            .iter()
            .filter(|p| p.is_absolute() && p.is_file())
            .find_map(|lib| Nvml::builder().lib_path(lib.as_os_str()).init().ok());
    }
    let mut devices = handle.as_ref().map(read_nvml).unwrap_or_default();
    if !devices.is_empty() && devices.iter().all(|a| a.gpu.total.is_some()) {
        return devices;
    }
    // Some older drivers lack the NVML v2 memory function. Match fallback
    // rows by NVIDIA index only. Never fill free space by subtracting used
    // from total, since the driver also reserves memory.
    if let Some(path) = commands.iter().find(|p| p.is_absolute() && p.is_file()) {
        for fallback in smi(path) {
            match devices
                .iter_mut()
                .find(|a| a.gpu.index == fallback.gpu.index)
            {
                Some(device)
                    if device.gpu.total.is_none() && device.gpu.name == fallback.gpu.name =>
                {
                    device.gpu.total = fallback.gpu.total;
                    device.gpu.free = fallback.gpu.free;
                    device.gpu.used = fallback.gpu.used;
                }
                None => devices.push(fallback),
                _ => {}
            }
        }
    }
    devices
}

fn read_nvml(nvml: &Nvml) -> Vec<Adapter> {
    let driver = nvml.sys_driver_version().ok();
    let count = nvml.device_count().unwrap_or(0);
    (0..count)
        .filter_map(|index| {
            let device = nvml.device_by_index(index).ok()?;
            let mut gpu = Gpu::new(device.name().ok()?, "nvidia", "cuda", index);
            gpu.driver = driver.clone();
            if let Ok(memory) = device.memory_info() {
                gpu.total = Some(memory.total);
                gpu.free = Some(memory.free);
                gpu.used = Some(memory.used);
            }
            gpu.utilization = device.utilization_rates().ok().map(|u| u.gpu as f64);
            gpu.temperature = device
                .temperature(TemperatureSensor::Gpu)
                .ok()
                .map(f64::from);
            gpu.thermal_limit = device
                .temperature_threshold(TemperatureThreshold::Slowdown)
                .ok()
                .map(f64::from);
            gpu.fan = device.fan_speed(0).ok().map(f64::from);
            gpu.watts = device.power_usage().ok().map(|mw| mw as f64 / 1000.0);
            let product = device
                .pci_info()
                .ok()
                .map(|info| (info.pci_device_id >> 16) as u16);
            Some(Adapter { gpu, product })
        })
        .collect()
}

const QUERY: &str = "--query-gpu=index,pci.device_id,name,driver_version,memory.total,memory.free,memory.used,utilization.gpu,temperature.gpu,fan.speed,power.draw";

fn smi(path: &Path) -> Vec<Adapter> {
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.args([QUERY, "--format=csv,noheader,nounits"])
        .env("LC_ALL", "C");
    bounded_output(cmd, Duration::from_secs(3))
        .unwrap_or_default()
        .lines()
        .filter_map(parse_row)
        .collect()
}

fn bounded_output(mut cmd: Command, timeout: Duration) -> Option<String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = thread::Builder::new().spawn(move || {
        let mut bytes = String::new();
        stdout.take(65537).read_to_string(&mut bytes).ok()?;
        (bytes.len() <= 65536).then_some(bytes)
    });
    let started = Instant::now();
    while started.elapsed() < timeout && reader.is_ok() {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return reader.ok()?.join().ok()?,
            Ok(Some(_)) => return None,
            Err(_) => break,
            Ok(None) => thread::sleep(Duration::from_millis(10)),
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

fn parse_row(line: &str) -> Option<Adapter> {
    let fields: Vec<_> = line.split(',').map(str::trim).collect();
    let [
        index,
        id,
        name,
        driver,
        total,
        free,
        used,
        load,
        temp,
        fan,
        power,
    ] = fields.as_slice()
    else {
        return None;
    };
    if name.is_empty()
        || name.len() > 200
        || name.contains(['\\', '/'])
        || name.chars().any(char::is_control)
    {
        return None;
    }
    let mut gpu = Gpu::new(name.to_string(), "nvidia", "cuda", index.parse().ok()?);
    let bytes = |value: &str| value.parse::<u64>().ok()?.checked_mul(1024 * 1024);
    gpu.total = bytes(total);
    gpu.free = bytes(free);
    gpu.used = bytes(used);
    gpu.driver = (!driver.is_empty() && driver.chars().all(|c| c.is_ascii_digit() || c == '.'))
        .then(|| driver.to_string());
    gpu.utilization = load.parse().ok();
    gpu.temperature = temp.parse().ok();
    gpu.fan = fan.parse().ok();
    gpu.watts = power.parse().ok();
    let product = u32::from_str_radix(id.trim_start_matches("0x"), 16)
        .ok()
        .map(|v| (v >> 16) as u16);
    Some(Adapter { gpu, product })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_retains_reported_free_bytes_and_independent_missing_counters() {
        let row = parse_row(
            "1, 0x248710DE, NVIDIA GPU, 600.01, 12288, 10897, 1212, 37, 52.25, [N/A], 26.01",
        )
        .unwrap();
        let gpu = row.gpu.checked();
        assert_eq!(row.product, Some(0x2487));
        assert_eq!(
            (gpu.index, gpu.free, gpu.used),
            (1, Some(10897 << 20), Some(1212 << 20))
        );
        assert_eq!(gpu.fan, None);
        assert_eq!(gpu.temperature, Some(52.25));
        assert_eq!(gpu.watts, Some(26.01));
        let incomplete = parse_row("0, -, GPU, N/A, 8192, N/A, 0, 120, -, No, NaN")
            .unwrap()
            .gpu
            .checked();
        assert_eq!(incomplete.free, None);
        assert_eq!(incomplete.used, Some(0));
        assert_eq!(incomplete.utilization, None);
        assert_eq!(incomplete.watts, None);
        assert_eq!(incomplete.driver, None);
        assert!(parse_row("No devices were found").is_none());
        assert!(parse_row("0, -, /private/path, -, -, -, -, -, -, -, -").is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn stalled_command_is_reaped() {
        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let before = Instant::now();
        assert_eq!(bounded_output(command, Duration::from_millis(50)), None);
        assert!(before.elapsed() < Duration::from_secs(5));
    }
}
