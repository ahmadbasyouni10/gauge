use crate::{
    Artifact, Bundle, Pin, RuntimePlan, check_cancel,
    download::{check_parent, check_space, hash, info, linked, owned_dir, partial},
    ensure_file_in, extract, file_storage_bytes,
    pins::BUNDLES,
};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    env::consts::{ARCH, OS},
    fs::{self, File},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

impl Pin {
    fn artifact(&self) -> Artifact {
        Artifact {
            url: format!(
                "https://github.com/ggml-org/llama.cpp/releases/download/b13171/{}",
                self.name
            ),
            bytes: self.bytes,
            sha256: self.sha256.to_owned(),
        }
    }
}

impl Bundle {
    fn bytes(&self) -> u64 {
        self.archives.iter().map(|p| p.bytes).sum()
    }

    fn storage_bytes(&self, root: &Path) -> u64 {
        let cache = root.join("runtimes").join(".downloads");
        self.expanded
            + self
                .archives
                .iter()
                .map(|pin| file_storage_bytes(root, &cache.join(pin.name), pin.bytes, pin.sha256))
                .sum::<u64>()
    }
}

fn select(os: &str, arch: &str, backend: &str) -> Result<&'static Bundle> {
    let os = if os == "windows" { "win" } else { os };
    let suffix = match arch {
        "x86_64" => "",
        "aarch64" => "-arm64",
        _ => bail!("No pinned runtime for this processor."),
    };
    ensure!(
        matches!(backend, "cpu" | "vulkan" | "cuda" | "metal"),
        "Unknown runtime backend."
    );
    // The Apple Silicon release supports both modes. Keep one copy on disk.
    let backend = if (os, arch, backend) == ("macos", "aarch64", "cpu") {
        "metal"
    } else {
        backend
    };
    let id = format!("b13171-{os}-{backend}{suffix}");
    BUNDLES
        .iter()
        .find(|b| b.id == id)
        .context("No pinned runtime for this backend on this computer.")
}

/// Identify the pinned backend without reading the filesystem.
pub fn runtime_id(backend: &str) -> Result<&'static str> {
    Ok(select(OS, ARCH, backend)?.id)
}

/// Local and read-only. This checks the entire layout without reading model or library contents.
pub fn runtime_plan(root: &Path, backend: &str) -> Result<RuntimePlan> {
    let bundle = select(OS, ARCH, backend)?;
    let dir = root.join("runtimes").join(bundle.id);
    let installed = check_parent(root, &dir)? && inspect(bundle, &dir, false, None).is_ok();
    Ok(RuntimePlan {
        id: bundle.id.to_owned(),
        bytes: bundle.bytes(),
        storage_bytes: if installed {
            0
        } else {
            bundle.storage_bytes(root)
        },
        installed,
    })
}

/// Peak bytes for a fresh install, before the 64 MiB free-space reserve.
pub fn runtime_storage_bytes(backend: &str) -> Result<u64> {
    let bundle = select(OS, ARCH, backend)?;
    Ok(bundle.bytes() + bundle.expanded)
}

/// Match only an external folder's layout while quoting a transfer. This avoids
/// rereading large libraries for each preference change. Never execute a candidate
/// without a fresh validate_runtime check of every digest.
pub fn runtime_candidate(dir: &Path, backend: &str) -> Result<()> {
    let bundle = select(OS, ARCH, backend)?;
    inspect(bundle, dir, true, None)
}

/// Verify a pre-existing release, including its libraries, without launching it.
/// Only passive data files and model shard folders are allowed beside the runtime.
pub fn validate_runtime(dir: &Path, backend: &str) -> Result<()> {
    let bundle = select(OS, ARCH, backend)?;
    inspect(bundle, dir, true, Some(&AtomicBool::new(false)))
}

fn data_file(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|s| s.to_str()),
        Some("gguf" | "json" | "txt" | "md")
    )
}

fn model_folder(path: &Path) -> Result<bool> {
    if !path.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
        !n.is_empty()
            && n.chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' '))
    }) {
        return Ok(false);
    }
    let mut model = false;
    for (index, entry) in fs::read_dir(path)?.enumerate() {
        let path = entry?.path();
        let meta = path.symlink_metadata()?;
        if index >= 512 || linked(&meta) || !meta.is_file() || !data_file(&path) {
            return Ok(false);
        }
        model |= path.extension().is_some_and(|s| s == "gguf");
    }
    Ok(model)
}

// The pins are generated from verified release archives. No editable local
// checksum file can authorize a newly added DLL or a substituted executable.
fn inspect(bundle: &Bundle, dir: &Path, external: bool, verify: Option<&AtomicBool>) -> Result<()> {
    let dir_meta = dir.symlink_metadata()?;
    ensure!(
        dir_meta.is_dir() && !linked(&dir_meta),
        "Unsafe runtime folder."
    );
    let mut entries = Vec::new();
    for (index, entry) in fs::read_dir(dir)?.enumerate() {
        ensure!(index < 1024, "Too many files in the runtime folder.");
        let entry = entry?;
        let path = entry.path();
        let meta = path.symlink_metadata()?;
        if external
            && !linked(&meta)
            && ((meta.is_file() && data_file(&path)) || (meta.is_dir() && model_folder(&path)?))
        {
            continue;
        }
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("Invalid runtime file name."))?;
        ensure!(extract::safe_name(&name), "Unexpected runtime file name.");
        entries.push((name, meta));
    }
    entries.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    let mut layout = Sha256::new();
    let mut files = Vec::new();
    for (name, meta) in entries {
        let path = dir.join(&name);
        if meta.is_symlink() {
            let link = fs::read_link(&path)?;
            let target = link.to_str().context("Invalid runtime link.")?;
            ensure!(extract::safe_name(target), "Unsafe runtime link.");
            layout.update(format!("{name} -> {target}\n"));
        } else {
            ensure!(
                meta.is_file() && !linked(&meta),
                "Unexpected runtime entry."
            );
            #[cfg(unix)]
            if matches!(name.as_str(), "llama-bench" | "llama-cli" | "llama-server") {
                use std::os::unix::fs::PermissionsExt;
                ensure!(
                    meta.permissions().mode() & 0o6100 == 0o100,
                    "Check runtime permissions."
                );
            }
            layout.update(format!("{name} {}\n", meta.len()));
            files.push(path);
        }
    }
    ensure!(
        format!("{:x}", layout.finalize()) == bundle.layout,
        "The runtime files don't match the pinned release."
    );
    if let Some(cancel) = verify {
        let mut contents = Sha256::new();
        for path in files {
            check_cancel(cancel)?;
            contents.update(hash(&mut File::open(path)?, cancel, &|_, _| {})?);
        }
        ensure!(
            format!("{:x}", contents.finalize()) == bundle.files,
            "Runtime SHA-256 mismatch."
        );
    }
    Ok(())
}

/// Recheck an existing installation offline or publish a fully verified release.
/// The returned directory directly contains llama-bench, llama-server and llama-cli.
pub fn ensure_runtime(
    root: &Path,
    backend: &str,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<PathBuf> {
    install(root, select(OS, ARCH, backend)?, cancel, progress)
}

fn install(
    root: &Path,
    bundle: &Bundle,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<PathBuf> {
    check_cancel(cancel)?;
    let runtimes = root.join("runtimes");
    let dest = runtimes.join(bundle.id);
    owned_dir(root)?;
    owned_dir(&runtimes)?;
    let _lock = partial(&runtimes.join(".install.lock"))?;
    let total = bundle.bytes();
    if info(&dest)?.is_some() {
        inspect(bundle, &dest, false, Some(cancel))?;
        progress(total, total);
        check_cancel(cancel)?;
        return Ok(dest);
    }
    let cache = runtimes.join(".downloads");
    owned_dir(&cache)?;
    check_space(&runtimes, bundle.storage_bytes(root))?;
    let mut archives = Vec::new();
    let mut created = Vec::new();
    let mut done = 0;
    for pin in bundle.archives {
        let path = cache.join(pin.name);
        if info(&path)?.is_none() {
            created.push(path.clone());
        }
        ensure_file_in(root, &pin.artifact(), &path, cancel, &|n, _| {
            progress(done + n, total)
        })?;
        archives.push(path);
        done += pin.bytes;
    }
    check_space(&runtimes, bundle.expanded)?;
    let mut staging = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        staging.permissions(fs::Permissions::from_mode(0o700));
    }
    let stage = staging
        .prefix(".install-")
        .tempdir_in(&runtimes)
        .map_err(|_| anyhow::anyhow!("Could not create the temporary runtime folder."))?;
    extract::unpack(bundle, &archives, stage.path(), cancel)?;
    inspect(bundle, stage.path(), false, Some(cancel))?;
    check_cancel(cancel)?;
    #[cfg(unix)]
    {
        use rustix::fs::{CWD, RenameFlags, renameat_with};
        renameat_with(CWD, stage.path(), CWD, &dest, RenameFlags::NOREPLACE)?;
    }
    #[cfg(windows)]
    {
        ensure!(
            info(&dest)?.is_none(),
            "The runtime folder is already in use."
        );
        fs::rename(stage.path(), &dest)?;
    }
    let _ = stage.keep();
    for path in created {
        // Recovery archives that predated this request are left untouched.
        let _ = fs::remove_file(path);
    }
    Ok(dest)
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
