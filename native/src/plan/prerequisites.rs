//! Check for common missing Windows runtime files without loading any DLLs.
//! Neither a filename nor NVML proves the model can run. The device probe and
//! the real load remain authoritative.
use super::{Machine, Setup};
use std::path::PathBuf;

#[derive(Default)]
pub(super) struct Windows {
    missing_vc: bool,
    missing_vulkan: bool,
    missing_cuda: bool,
}

impl Windows {
    pub(super) fn inspect(m: &Machine) -> Self {
        if m.platform != "windows" {
            return Self::default();
        }
        let system = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|root| root.is_absolute())
            .map(|root| root.join("System32"));
        Self::probe(&m.arch, |file| {
            system.as_ref().is_some_and(|dir| dir.join(file).is_file())
        })
    }

    pub(super) fn probe(arch: &str, exists: impl Fn(&str) -> bool) -> Self {
        Self {
            missing_vc: !exists("msvcp140.dll")
                || !exists("vcruntime140.dll")
                || (arch == "x86_64" && !exists("vcruntime140_1.dll")),
            missing_vulkan: !exists("vulkan-1.dll"),
            missing_cuda: !exists("nvcuda.dll"),
        }
    }

    pub(super) fn missing(&self, s: &Setup, m: &Machine) -> Option<&'static str> {
        if self.missing_vc {
            return Some("vcRuntime");
        }
        match s.backend.as_str() {
            "vulkan" if self.missing_vulkan => Some("vulkanDriver"),
            "cuda" if self.missing_cuda => {
                let responsive = m.gpus.iter().any(|g| {
                    g.backend == "cuda"
                        && Some(&g.name) == s.gpu.as_ref()
                        && g.driver
                            .as_ref()
                            .is_some_and(|driver| !driver.trim().is_empty())
                });
                (!responsive).then_some("cudaDriver")
            }
            _ => None,
        }
    }
}
