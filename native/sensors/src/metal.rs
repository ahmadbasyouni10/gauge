//! Metal does not expose global free VRAM. Its recommended working set
//! and this process's allocations cannot substitute for those counters.
use crate::Gpu;
use objc2_metal::{MTLCopyAllDevices, MTLDevice};

pub(super) fn adapters() -> (Vec<Gpu>, bool) {
    objc2::rc::autoreleasepool(|_| {
        let devices = MTLCopyAllDevices();
        let mut gpus = Vec::new();
        let mut unified = true;
        for i in 0..devices.count() {
            let device = devices.objectAtIndex(i);
            let name = device.name().to_string();
            let vendor = match name.split_whitespace().next() {
                Some("Apple") => "apple",
                Some("AMD" | "Radeon" | "ATI") => "amd",
                Some("Intel" | "Intel(R)") => "intel",
                Some("NVIDIA") => "nvidia",
                _ => continue,
            };
            unified &= if objc2::available!(macos = 10.15) {
                device.hasUnifiedMemory()
            } else {
                vendor == "apple"
            };
            gpus.push(Gpu::new(name, vendor, "metal", i as u32).checked());
        }
        if gpus.is_empty() {
            unified = cfg!(target_arch = "aarch64");
        }
        (gpus, unified)
    })
}
