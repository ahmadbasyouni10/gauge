//! Check for common missing runtime files without loading any libraries.
//! Neither a filename nor NVML proves the model can run. The device probe and
//! the real load remain authoritative.
use super::{Machine, Setup};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

// Shared by the pinned b13171 CPU, CUDA and Vulkan builds on both Linux
// architectures. See acquire/README.md for the release's external imports.
const LINUX_LIBRARIES: &[(&str, &str)] = &[
    ("libgomp.so.1", "libgomp1"),
    ("libstdc++.so.6", "libstdc++6"),
    ("libgcc_s.so.1", "libgcc-s1"),
    ("libssl.so.3", "libssl3 or libssl3t64"),
    ("libcrypto.so.3", "libssl3 or libssl3t64"),
];

/// Ubuntu package hint for a known Linux library block.
pub fn linux_package(name: &str) -> Option<&'static str> {
    LINUX_LIBRARIES
        .iter()
        .find_map(|&(lib, package)| (lib == name).then_some(package))
}

pub(super) fn linux(m: &Machine) -> Option<&'static str> {
    if !cfg!(all(target_os = "linux", target_env = "gnu"))
        || m.platform != "linux"
        || m.arch != std::env::consts::ARCH
    {
        return None;
    }
    linux_missing(Path::new("/"), &m.arch)
}

fn linux_missing(root: &Path, arch: &str) -> Option<&'static str> {
    if !matches!(arch, "x86_64" | "aarch64") {
        return None;
    }
    let multiarch = format!("lib/{arch}-linux-gnu");
    let dirs = [
        root.join(&multiarch),
        root.join("usr").join(&multiarch),
        root.join("lib64"),
        root.join("usr/lib64"),
        root.join("lib"),
        root.join("usr/lib"),
        root.join("usr/local/lib"),
        root.join("usr/local/lib64"),
        root.join("usr/local").join(&multiarch),
    ];
    let mut absent = LINUX_LIBRARIES
        .iter()
        .map(|&(name, _)| name)
        .filter(|name| {
            dirs.iter()
                .all(|dir| matches!(dir.join(name).try_exists(), Ok(false)))
        })
        .peekable();
    absent.peek()?;

    // The runner clears LD_LIBRARY_PATH. Other directories, including
    // private installations, can still be registered in the loader cache.
    // Never execute ldconfig, load a library or follow paths from the cache.
    let path = root.join("etc/ld.so.cache");
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return None;
    }
    let mut data = vec![0; meta.len() as usize];
    File::open(path).ok()?.read_exact(&mut data).ok()?;
    let strings = cache_strings(&data)?;
    absent.find(|name| !mentions(strings, name))
}

fn mentions(strings: &[u8], name: &str) -> bool {
    // glibc can share a suffix between a library name and its full path.
    strings
        .split(|&b| b == 0)
        .any(|s| s.ends_with(name.as_bytes()))
}

// Only trust absence in a recognizable, complete glibc 1.1 string table.
// Layout from glibc sysdeps/generic/dl-cache.h, cache_file_new.
fn cache_strings(data: &[u8]) -> Option<&[u8]> {
    if !data.starts_with(b"glibc-ld.so.cache1.1") || !matches!(data.get(28), Some(0 | 2)) {
        return None;
    }
    let entries = u32::from_le_bytes(data[20..24].try_into().ok()?) as usize;
    let size = u32::from_le_bytes(data[24..28].try_into().ok()?) as usize;
    let start = entries.checked_mul(24)?.checked_add(48)?;
    let strings = data.get(start..)?.get(..size)?;
    (entries > 0 && strings.last() == Some(&0) && mentions(strings, "libc.so.6")).then_some(strings)
}

#[derive(Default)]
pub(super) struct Windows {
    pub(super) bundled: Option<Result<super::Runtime, anyhow::Error>>,
    pub(super) missing_vc: bool,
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
        let mut state = Self::probe(&m.arch, |file| {
            system.as_ref().is_some_and(|dir| dir.join(file).is_file())
        });
        if m.arch == "x86_64" && super::bundled::preferred(state.missing_vc) {
            state.bundled = Some(super::bundled::runtime());
        }
        state
    }

    pub(super) fn probe(arch: &str, exists: impl Fn(&str) -> bool) -> Self {
        Self {
            bundled: None,
            missing_vc: !exists("msvcp140.dll")
                || !exists("vcruntime140.dll")
                || (arch == "x86_64" && !exists("vcruntime140_1.dll")),
            missing_vulkan: !exists("vulkan-1.dll"),
            missing_cuda: !exists("nvcuda.dll"),
        }
    }

    pub(super) fn missing(&self, s: &Setup, m: &Machine) -> Option<&'static str> {
        if self.missing_vc && !s.bundled_cpu {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn cache(names: &[&str]) -> Vec<u8> {
        let start = 48 + 24 * names.len();
        let mut data = vec![0; start];
        data[..20].copy_from_slice(b"glibc-ld.so.cache1.1");
        data[20..24].copy_from_slice(&(names.len() as u32).to_le_bytes());
        data[28] = 2;
        for (i, name) in names.iter().enumerate() {
            let entry = 48 + 24 * i;
            let path = data.len() as u32;
            data.extend_from_slice(b"/private/");
            let key = data.len() as u32;
            data.extend_from_slice(name.as_bytes());
            data.push(0);
            data[entry..entry + 4].copy_from_slice(&0x303u32.to_le_bytes());
            data[entry + 4..entry + 8].copy_from_slice(&key.to_le_bytes());
            data[entry + 8..entry + 12].copy_from_slice(&path.to_le_bytes());
        }
        let size = (data.len() - start) as u32;
        data[24..28].copy_from_slice(&size.to_le_bytes());
        data
    }

    #[test]
    fn linux_checks_standard_paths_and_honors_private_loader_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join("etc")).unwrap();
        let path = root.join("etc/ld.so.cache");
        fs::write(&path, cache(&["libc.so.6", "libgomp.so.10"])).unwrap();
        for arch in ["x86_64", "aarch64"] {
            let lib = root.join(format!("usr/lib/{arch}-linux-gnu"));
            fs::create_dir_all(&lib).unwrap();
            for &(name, _) in &LINUX_LIBRARIES[1..] {
                fs::write(lib.join(name), b"").unwrap();
            }
            assert_eq!(linux_missing(root, arch), Some("libgomp.so.1"));
        }
        assert_eq!(linux_missing(root, "other"), None);
        assert_eq!(linux_package("libgomp.so.1"), Some("libgomp1"));
        assert_eq!(linux_package("memory"), None);
        fs::write(&path, cache(&["libc.so.6", "libgomp.so.1"])).unwrap();
        assert_eq!(linux_missing(root, "x86_64"), None);
        assert_eq!(linux_missing(root, "aarch64"), None);
    }

    #[test]
    fn linux_rechecks_the_remaining_dependencies_after_each_fix() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join("etc")).unwrap();
        fs::create_dir(root.join("lib64")).unwrap();
        fs::write(root.join("etc/ld.so.cache"), cache(&["libc.so.6"])).unwrap();
        for &(name, package) in LINUX_LIBRARIES {
            assert_eq!(linux_missing(root, "x86_64"), Some(name));
            assert_eq!(linux_package(name), Some(package));
            fs::write(root.join("lib64").join(name), b"").unwrap();
        }
        assert_eq!(linux_missing(root, "x86_64"), None);
    }

    #[test]
    fn linux_abstains_on_missing_unfamiliar_or_incomplete_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = root.join("etc/ld.so.cache");
        fs::create_dir(root.join("etc")).unwrap();
        assert_eq!(linux_missing(root, "x86_64"), None);
        let valid = cache(&["libc.so.6"]);
        for end in 0..valid.len() {
            assert_eq!(cache_strings(&valid[..end]), None);
        }
        let mut wrong_endian = valid.clone();
        wrong_endian[28] = 3;
        let mut overflow = valid.clone();
        overflow[20..24].copy_from_slice(&u32::MAX.to_le_bytes());
        let mut oversized = valid;
        oversized.resize(1024 * 1024 + 1, 0);
        for data in [
            b"other".to_vec(),
            cache(&["libc.so.5"]),
            wrong_endian,
            overflow,
            oversized,
        ] {
            fs::write(&path, data).unwrap();
            assert_eq!(linux_missing(root, "x86_64"), None);
        }
    }
}
