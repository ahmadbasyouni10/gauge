//! Linux DRM card nodes. Never mistake GTT, a PCI BAR or a host-memory
//! aperture for dedicated memory, even on an integrated GPU.
use crate::{Gpu, gpu::Adapter};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
    sync::{Mutex, OnceLock},
};

pub(super) fn adapters() -> Vec<Adapter> {
    scan(Path::new("/sys/class/drm"))
}

fn scan(root: &Path) -> Vec<Adapter> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut devices: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let index = entry
                .file_name()
                .to_str()?
                .strip_prefix("card")?
                .parse::<u32>()
                .ok()?;
            let device = entry.path().join("device").canonicalize().ok()?;
            Some((index, device))
        })
        .collect();
    devices.sort_unstable();
    let mut seen = HashSet::new();
    devices
        .into_iter()
        .filter_map(|(index, device)| {
            if !seen.insert(device.clone()) {
                return None;
            }
            let vendor_id = hex(&read(&device, "vendor")?)?;
            let vendor = match vendor_id {
                0x1002 => "amd",
                0x8086 => "intel",
                0x10de => "nvidia",
                _ => return None,
            };
            let product = read(&device, "device").as_deref().and_then(hex);
            let revision = read(&device, "revision").as_deref().and_then(hex);
            let name = read(&device, "product_name")
                .or_else(|| name_from_ids(vendor_id, product?, revision))
                .unwrap_or_else(|| match product {
                    Some(code) => format!("{} GPU {code:04X}", vendor.to_uppercase()),
                    None => format!("{} GPU", vendor.to_uppercase()),
                });
            let mut gpu = Gpu::new(name, vendor, "vulkan", index);
            gpu.driver = read(&device, "driver/module/version");
            gpu.utilization = number(&device, "gpu_busy_percent");
            let mut total = number(&device, "mem_info_vram_total");
            let mut used = number(&device, "mem_info_vram_used");
            if vendor == "intel" {
                total = total
                    .or_else(|| number(&device, "lmem_total_bytes"))
                    .or_else(|| number(&device, "tile0/vram0/total_bytes"))
                    .or_else(|| number(&device, "tile0/physical_vram_size_bytes"));
                used = used
                    .or_else(|| number(&device, "lmem_used_bytes"))
                    .or_else(|| number(&device, "tile0/vram0/used_bytes"));
            }
            gpu.dedicated(total, used);
            if let Ok(sensors) = fs::read_dir(device.join("hwmon")) {
                for entry in sensors.flatten() {
                    let path = entry.path();
                    if gpu.temperature.is_none() {
                        gpu.temperature = number::<f64>(&path, "temp1_input").map(|v| v / 1000.0);
                        gpu.thermal_limit = number::<f64>(&path, "temp1_crit").map(|v| v / 1000.0);
                    }
                    gpu.watts = gpu.watts.or_else(|| {
                        number::<f64>(&path, "power1_input")
                            .or_else(|| number(&path, "power1_average"))
                            .map(|v| v / 1_000_000.0)
                    });
                    if let (Some(rpm), Some(max)) = (
                        number::<f64>(&path, "fan1_input"),
                        number::<f64>(&path, "fan1_max"),
                    ) && max > 0.0
                    {
                        gpu.fan = Some(100.0 * rpm / max);
                    }
                }
            }
            Some(Adapter { gpu, product })
        })
        .collect()
}

fn read(dir: &Path, name: &str) -> Option<String> {
    let value = fs::read_to_string(dir.join(name)).ok()?;
    let value = value.trim();
    (!value.is_empty() && value.len() < 256 && !value.chars().any(char::is_control))
        .then(|| value.to_owned())
}

fn number<T: std::str::FromStr>(dir: &Path, file: &str) -> Option<T> {
    read(dir, file)?.parse().ok()
}

fn hex(value: &str) -> Option<u16> {
    u16::from_str_radix(value.trim().trim_start_matches("0x"), 16).ok()
}

// Most consumer cards lack product_name. Resolve identifiers from local
// distro data only. Cache the handful of labels, not the entire PCI database.
fn name_from_ids(vendor: u16, product: u16, revision: Option<u16>) -> Option<String> {
    type Cache = Mutex<HashMap<(u16, u16, Option<u16>), Option<String>>>;
    static NAMES: OnceLock<Cache> = OnceLock::new();
    NAMES
        .get_or_init(Cache::default)
        .lock()
        .ok()?
        .entry((vendor, product, revision))
        .or_insert_with(|| {
            if vendor == 0x1002
                && let Some(rev) = revision
                && let Ok(ids) = fs::read_to_string("/usr/share/libdrm/amdgpu.ids")
                && let Some(name) = amd_name(&ids, product, rev)
            {
                return Some(name);
            }
            [
                "/usr/share/hwdata/pci.ids",
                "/usr/share/misc/pci.ids",
                "/usr/share/pci.ids",
            ]
            .iter()
            .find_map(|path| pci_name(&fs::read_to_string(path).ok()?, vendor, product))
        })
        .clone()
}

fn amd_name(data: &str, product: u16, revision: u16) -> Option<String> {
    data.lines().find_map(|line| {
        let mut values = line.splitn(3, ',');
        if hex(values.next()?)? != product || hex(values.next()?)? != revision {
            return None;
        }
        Some(values.next()?.trim().to_owned())
    })
}

fn pci_name(data: &str, vendor: u16, product: u16) -> Option<String> {
    let mut found = false;
    for line in data.lines() {
        if line.is_empty() || line.starts_with('#') || line.starts_with("\t\t") {
            continue;
        }
        if !line.starts_with('\t') {
            if found {
                break;
            }
            found = line.split_whitespace().next().and_then(hex) == Some(vendor);
        } else if found
            && let Some((id, name)) = line.trim().split_once(char::is_whitespace)
            && hex(id) == Some(product)
        {
            return Some(name.trim().to_owned());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(root: &Path, card: &str, files: &[(&str, &str)]) {
        let device = root.join(card).join("device");
        for (name, value) in files {
            let path = device.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, value).unwrap();
        }
    }

    #[test]
    fn amd_counters_are_per_card_and_convert_kernel_units() {
        let root = tempfile::tempdir().unwrap();
        fixture(
            root.path(),
            "card1",
            &[
                ("vendor", "0x1002"),
                ("product_name", "AMD Radeon fixture\n"),
                ("mem_info_vram_total", "12884901888"),
                ("mem_info_vram_used", "2147483648"),
                ("mem_info_gtt_total", "51539607552"),
                ("gpu_busy_percent", "25\n"),
                ("hwmon/hwmon4/temp1_input", "55600"),
                ("hwmon/hwmon4/temp1_crit", "99000"),
                ("hwmon/hwmon4/fan1_input", "800"),
                ("hwmon/hwmon4/fan1_max", "2000"),
                ("hwmon/hwmon4/power1_average", "84250000"),
            ],
        );
        fixture(root.path(), "card1-DP-1", &[("vendor", "0x1002")]);
        std::os::unix::fs::symlink(root.path().join("card1"), root.path().join("card7")).unwrap();
        let gpus = crate::gpu::combine(vec![], scan(root.path()));
        assert_eq!(gpus.len(), 1);
        let gpu = &gpus[0];
        assert_eq!(gpu.index, 1);
        assert_eq!(gpu.vendor, "amd");
        assert_eq!(gpu.name, "AMD Radeon fixture");
        assert_eq!((gpu.total, gpu.free), (Some(12 << 30), Some(10 << 30)));
        assert_eq!(gpu.utilization, Some(25.0));
        assert_eq!(
            (gpu.temperature, gpu.thermal_limit),
            (Some(55.6), Some(99.0))
        );
        assert_eq!((gpu.fan, gpu.watts), (Some(40.0), Some(84.25)));
    }

    #[test]
    fn intel_handles_discrete_and_integrated_cards_without_using_system_ram() {
        let root = tempfile::tempdir().unwrap();
        fixture(
            root.path(),
            "card10",
            &[
                ("vendor", "0x8086"),
                ("tile0/physical_vram_size_bytes", "8589934592"),
            ],
        );
        fixture(
            root.path(),
            "card2",
            &[
                ("vendor", "0x8086"),
                ("mem_info_gtt_total", "2147483648"),
                ("gpu_busy_percent", "error"),
                ("hwmon/hwmon1/pwm1", "128"),
            ],
        );
        fixture(root.path(), "card3", &[("vendor", "0x0000")]);
        let gpus = crate::gpu::combine(vec![], scan(root.path()));
        assert_eq!(gpus.len(), 2);
        assert_eq!((gpus[0].index, gpus[0].total, gpus[0].fan), (2, None, None));
        assert_eq!(gpus[0].utilization, None);
        assert_eq!(
            (gpus[1].index, gpus[1].total, gpus[1].free),
            (10, Some(8 << 30), None)
        );
        assert!(scan(&root.path().join("unavailable")).is_empty());
    }

    #[test]
    fn gpu_names_match_vendor_product_and_revision() {
        let pci = "1002  AMD\n\t1234  First\n\t\t1234  Subsystem\n8086  Intel\n\t1234  Second\n";
        assert_eq!(pci_name(pci, 0x8086, 0x1234).as_deref(), Some("Second"));
        let ids = "1234,\tA0,\tFirst\n1234,\tA1,\tSecond\n";
        assert_eq!(amd_name(ids, 0x1234, 0xa1).as_deref(), Some("Second"));
        assert_eq!(amd_name(ids, 0x1234, 0xa2), None);
    }
}
