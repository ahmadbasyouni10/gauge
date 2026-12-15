//! NVIDIA driver API first. No shell, PATH search or CUDA context.
use crate::{Gpu, gpu::Adapter};
use nvml_wrapper::{
    Nvml,
    bitmasks::device::ThrottleReasons,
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

#[derive(Default)]
struct Probe {
    nvml: Option<Nvml>,
    retry_after: Option<Instant>,
}

pub(super) fn adapters() -> Vec<Adapter> {
    static PROBE: OnceLock<Mutex<Probe>> = OnceLock::new();
    static PATHS: OnceLock<(Vec<PathBuf>, Vec<PathBuf>)> = OnceLock::new();
    let (libraries, commands) = PATHS.get_or_init(locations);
    PROBE
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .read(libraries, commands)
}

impl Probe {
    fn read(&mut self, libraries: &[PathBuf], commands: &[PathBuf]) -> Vec<Adapter> {
        // Resolve the library only once. If a driver disappears or a fallback
        // command fails, back off without ever replaying the last measurement.
        let retry = self.retry_after.is_none_or(|at| Instant::now() >= at);
        if self.nvml.is_none() && retry {
            self.nvml = libraries
                .iter()
                .filter(|p| p.is_absolute() && p.is_file())
                .find_map(|lib| Nvml::builder().lib_path(lib.as_os_str()).init().ok());
        }
        let mut devices = Vec::new();
        if let Some(nvml) = &self.nvml {
            if let Ok(count) = nvml.device_count() {
                devices = read_nvml(nvml, count);
                reject_partial_counters(&mut devices, count);
                if devices.len() == count as usize && devices.iter().all(|a| a.gpu.total.is_some())
                {
                    return devices;
                }
            } else {
                self.nvml = None;
            }
        }
        if retry {
            let rows = commands
                .iter()
                .find(|p| p.is_absolute() && p.is_file())
                .map(|path| smi(path))
                .unwrap_or_default();
            if rows.is_empty() {
                self.retry_after = Some(Instant::now() + Duration::from_secs(10));
            }
            fill_gaps(&mut devices, rows);
        }
        devices
    }
}

// A missing device could be a second card with the same name. The command
// fallback cannot recover the identity of an earlier counter observation.
fn reject_partial_counters(devices: &mut [Adapter], expected: u32) {
    if devices.len() != expected as usize {
        for item in devices {
            item.gpu.total_energy_mj = None;
            item.gpu.hw_thermal_slowdown = None;
            item.gpu.sw_thermal_slowdown = None;
        }
    }
}

// Older drivers can lack the v2 memory query. Never infer NVIDIA free
// memory from used bytes because the driver also reserves memory.
fn fill_gaps(devices: &mut Vec<Adapter>, rows: Vec<Adapter>) {
    for row in rows {
        match devices.iter_mut().find(|a| a.gpu.index == row.gpu.index) {
            Some(device)
                if device.gpu.total.is_none()
                    && device.gpu.name == row.gpu.name
                    && device.product.zip(row.product).is_none_or(|(a, b)| a == b) =>
            {
                device.gpu.total = row.gpu.total;
                device.gpu.free = row.gpu.free;
                device.gpu.used = row.gpu.used;
            }
            None => devices.push(row),
            _ => {}
        }
    }
}

fn read_nvml(nvml: &Nvml, count: u32) -> Vec<Adapter> {
    let driver = nvml.sys_driver_version().ok();
    (0..count)
        .filter_map(|index| {
            let device = nvml.device_by_index(index).ok()?;
            let mut gpu = Gpu::new(device.name().ok()?, "nvidia", "cuda", index);
            gpu.driver = driver.clone();
            if let Ok(memory) = device.memory_info()
                && memory.total > 0
            {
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
            gpu.total_energy_mj = device.total_energy_consumption().ok();
            (gpu.hw_thermal_slowdown, gpu.sw_thermal_slowdown) =
                thermal_slowdowns(device.supported_throttle_reasons().ok(), || {
                    device.current_throttle_reasons().ok()
                });
            let product = device
                .pci_info()
                .ok()
                .map(|info| (info.pci_device_id >> 16) as u16);
            Some(Adapter { gpu, product })
        })
        .collect()
}

fn thermal_slowdowns(
    supported: Option<ThrottleReasons>,
    current: impl FnOnce() -> Option<ThrottleReasons>,
) -> (Option<bool>, Option<bool>) {
    // Generic HW_SLOWDOWN can also mean a power brake or clock change.
    let hw = ThrottleReasons::HW_THERMAL_SLOWDOWN;
    let sw = ThrottleReasons::SW_THERMAL_SLOWDOWN;
    let Some(supported) = supported.filter(|flags| flags.intersects(hw | sw)) else {
        return (None, None);
    };
    let Some(active) = current() else {
        return (None, None);
    };
    let observed = |flag| supported.contains(flag).then(|| active.contains(flag));
    (observed(hw), observed(sw))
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
    fn counters_require_a_complete_device_list() {
        let mut gpu = Gpu::new("Card".into(), "nvidia", "cuda", 0);
        gpu.total_energy_mj = Some(80);
        gpu.sw_thermal_slowdown = Some(false);
        gpu.hw_thermal_slowdown = Some(true);
        let mut cards = [Adapter { gpu, product: None }];
        reject_partial_counters(&mut cards, 1);
        assert_eq!(cards[0].gpu.total_energy_mj, Some(80));
        reject_partial_counters(&mut cards, 2);
        assert!(cards[0].gpu.total_energy_mj.is_none());
        assert!(cards[0].gpu.hw_thermal_slowdown.is_none());
        assert!(cards[0].gpu.sw_thermal_slowdown.is_none());
    }

    #[test]
    fn only_supported_thermal_reasons_can_be_active_or_inactive() {
        let hw = ThrottleReasons::HW_THERMAL_SLOWDOWN;
        let sw = ThrottleReasons::SW_THERMAL_SLOWDOWN;
        let other = ThrottleReasons::HW_SLOWDOWN | ThrottleReasons::SW_POWER_CAP;
        for mask in [None, Some(other)] {
            let unread = thermal_slowdowns(mask, || panic!("unneeded read"));
            assert_eq!(unread, (None, None));
        }
        let both = Some(hw | sw);
        for (supported, current, expected) in [
            (both, None, (None, None)),
            (both, Some(other), (Some(false), Some(false))),
            (both, Some(hw), (Some(true), Some(false))),
            (both, both, (Some(true), Some(true))),
            (Some(sw), both, (None, Some(true))),
            (Some(hw), Some(sw), (Some(false), None)),
        ] {
            assert_eq!(thermal_slowdowns(supported, || current), expected);
        }
    }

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
        assert_eq!(gpu.total_energy_mj, None);
        assert!(gpu.hw_thermal_slowdown.is_none());
        assert!(gpu.sw_thermal_slowdown.is_none());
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

    #[test]
    fn missing_driver_returns_empty_and_throttles_failed_lookups() {
        let mut probe = Probe::default();
        assert!(probe.read(&[], &[]).is_empty());
        let retry = probe.retry_after.unwrap();
        assert!(probe.read(&[], &[]).is_empty());
        assert_eq!(probe.retry_after, Some(retry));
    }

    #[test]
    fn fallback_handles_partial_enumeration_without_borrowing_another_cards_reading() {
        let mut devices =
            vec![parse_row("0, 0x123410DE, GPU, 610, -, -, -, 18, 52, 23, 85").unwrap()];
        fill_gaps(
            &mut devices,
            vec![
                parse_row("0, 0x999910DE, GPU, 610, 8192, 6000, 2000, -, -, -, -").unwrap(),
                parse_row("1, 0x999910DE, GPU, 610, 8192, 6000, 2000, -, -, -, -").unwrap(),
            ],
        );
        assert_eq!(devices.len(), 2);
        assert_eq!(devices[0].gpu.free, None);
        assert_eq!(devices[1].gpu.free, Some(6000 << 20));
        fill_gaps(
            &mut devices,
            vec![parse_row("0, 0x123410DE, GPU, 610, 4096, 1234, 2800, -, -, -, -").unwrap()],
        );
        assert_eq!(devices[0].gpu.free, Some(1234 << 20));
        assert_eq!(devices[0].gpu.temperature, Some(52.0));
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
