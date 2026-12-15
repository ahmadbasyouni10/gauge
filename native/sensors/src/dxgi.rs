//! Windows hardware inventory. Dedicated usage must be adapter-wide.
//! DXGI QueryVideoMemoryInfo.CurrentUsage only describes our own process.
use crate::{Gpu, gpu::Adapter};
use std::collections::HashSet;
use windows::{
    Win32::{
        Foundation::LUID,
        Graphics::Dxgi::{CreateDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE, IDXGIFactory1},
        System::Performance::{
            PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_HCOUNTER, PDH_HQUERY,
            PDH_RAW_COUNTER, PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
            PdhGetRawCounterValue, PdhOpenQueryW,
        },
    },
    core::HSTRING,
};

pub(super) fn adapters(nvidia: &[Adapter]) -> Vec<Adapter> {
    // SAFETY: windows-rs owns and releases the returned DXGI interfaces.
    // No graphics context, output, swap chain or workload is created.
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for index in 0.. {
        // SAFETY: The factory remains alive during enumeration. Enumerating
        // past the last adapter returns DXGI_ERROR_NOT_FOUND.
        let Ok(board) = (unsafe { factory.EnumAdapters1(index) }) else {
            break;
        };
        let Ok(desc) = (unsafe { board.GetDesc1() }) else {
            continue;
        };
        if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0
            || !seen.insert((desc.AdapterLuid.HighPart, desc.AdapterLuid.LowPart))
        {
            continue;
        }
        let vendor = match desc.VendorId {
            0x1002 => "amd",
            0x8086 => "intel",
            0x10de => "nvidia",
            _ => continue,
        };
        let end = desc
            .Description
            .iter()
            .position(|&v| v == 0)
            .unwrap_or(desc.Description.len());
        let name = String::from_utf16_lossy(&desc.Description[..end])
            .trim()
            .to_owned();
        let product = u16::try_from(desc.DeviceId).ok();
        let mut gpu = Gpu::new(name, vendor, "vulkan", index);
        if desc.DedicatedVideoMemory > 0 {
            let native = vendor == "nvidia"
                && nvidia
                    .iter()
                    .any(|a| product.is_some() && a.product == product);
            let used = if native {
                None
            } else {
                dedicated_usage(desc.AdapterLuid)
            };
            gpu.dedicated(Some(desc.DedicatedVideoMemory as u64), used);
        }
        result.push(Adapter { gpu, product });
    }
    result
}

fn dedicated_usage(id: LUID) -> Option<u64> {
    let path = HSTRING::from(format!(
        r"\GPU Adapter Memory(luid_0x{:08x}_0x{:08x}_phys_0)\Dedicated Usage",
        id.HighPart as u32, id.LowPart
    ));
    // SAFETY: All out-parameters point to initialized, writable locals. The
    // query and counter are used only after successful PDH calls. Closing a
    // query releases its counters, including on partial failure.
    unsafe {
        let mut query = PDH_HQUERY::default();
        if PdhOpenQueryW(None, 0, &mut query) != 0 {
            return None;
        }
        let mut counter = PDH_HCOUNTER::default();
        let mut value = PDH_RAW_COUNTER::default();
        let valid = PdhAddEnglishCounterW(query, &path, 0, &mut counter) == 0
            && PdhCollectQueryData(query) == 0
            && PdhGetRawCounterValue(counter, None, &mut value) == 0
            && matches!(value.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA);
        PdhCloseQuery(query);
        valid
            .then_some(value.FirstValue)
            .and_then(|v| v.try_into().ok())
    }
}
