//! Decode into an empty private directory. Archive paths never decide a parent
//! directory. Library aliases are created only after all regular files exist.
use crate::{Bundle, check_cancel, download::BUFFER};
use anyhow::{Context, Result, bail, ensure};
use flate2::read::GzDecoder;
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

const LIMIT: usize = 256;

pub(crate) fn safe_name(name: &str) -> bool {
    let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    name.len() <= 180
        && name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && !name.ends_with('.')
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._+".contains(&c))
        && !matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !((base.starts_with("COM") || base.starts_with("LPT"))
            && base.len() == 4
            && base.as_bytes()[3].is_ascii_digit())
}

pub(crate) fn unpack(
    bundle: &Bundle,
    archives: &[PathBuf],
    dir: &Path,
    cancel: &AtomicBool,
) -> Result<()> {
    ensure!(
        archives.len() == bundle.archives.len(),
        "Missing runtime archive."
    );
    let mut state = Extraction {
        dir,
        cancel,
        remaining: bundle.expanded,
        names: HashSet::new(),
        links: BTreeMap::new(),
        buf: vec![0; BUFFER],
    };
    for (pin, path) in bundle.archives.iter().zip(archives) {
        check_cancel(cancel)?;
        let file = File::open(path)?;
        if pin.name.ends_with(".zip") {
            state.zip(file)?;
        } else {
            let root = if pin.name.starts_with("cudart-") {
                pin.name
                    .strip_suffix(".tar.gz")
                    .context("Unknown runtime archive.")?
            } else {
                "llama-b13171"
            };
            state.tar(file, root)?;
        }
    }
    ensure!(state.remaining == 0, "Incomplete runtime archive.");
    state.finish_links()
}

struct Extraction<'a> {
    dir: &'a Path,
    cancel: &'a AtomicBool,
    remaining: u64,
    names: HashSet<String>,
    links: BTreeMap<String, String>,
    buf: Vec<u8>,
}

impl Extraction<'_> {
    fn register(&mut self, name: &str) -> Result<()> {
        ensure!(
            self.names.len() < LIMIT
                && safe_name(name)
                && self.names.insert(name.to_ascii_lowercase()),
            "Unsafe or duplicate runtime file."
        );
        Ok(())
    }

    fn write(
        &mut self,
        name: &str,
        size: u64,
        executable: bool,
        mut input: impl Read,
    ) -> Result<()> {
        self.register(name)?;
        ensure!(
            size <= self.remaining,
            "Runtime exceeds its installed size."
        );
        let mut output = File::create_new(self.dir.join(name))?;
        let mut left = size;
        loop {
            check_cancel(self.cancel)?;
            let n = input.read(&mut self.buf)?;
            if n == 0 {
                break;
            }
            ensure!(n as u64 <= left, "Archive file is too large.");
            output
                .write_all(&self.buf[..n])
                .context("Could not unpack the engine. Free space and retry.")?;
            left -= n as u64;
        }
        ensure!(left == 0, "Truncated runtime archive.");
        #[cfg(unix)]
        if executable {
            use std::os::unix::fs::PermissionsExt;
            output.set_permissions(std::fs::Permissions::from_mode(0o700))?;
        }
        #[cfg(not(unix))]
        let _ = executable;
        self.remaining -= size;
        Ok(())
    }

    fn zip(&mut self, file: File) -> Result<()> {
        let mut archive = zip::ZipArchive::new(BufReader::new(file))?;
        ensure!(
            archive.len() <= LIMIT && !archive.has_duplicate_names(),
            "Invalid ZIP directory."
        );
        for index in 0..archive.len() {
            check_cancel(self.cancel)?;
            let mut entry = archive.by_index(index)?;
            ensure!(
                entry.is_file()
                    && !entry.encrypted()
                    && matches!(entry.unix_mode().unwrap_or(0) & 0o170000, 0 | 0o100000),
                "Unsupported ZIP entry."
            );
            let name = std::str::from_utf8(entry.name_raw())?.to_owned();
            self.write(&name, entry.size(), false, &mut entry)?;
        }
        Ok(())
    }

    fn tar(&mut self, file: File, root: &str) -> Result<()> {
        let mut archive = tar::Archive::new(GzDecoder::new(BufReader::new(file)));
        let prefix = format!("{root}/");
        // The pinned tarballs need no PAX, long-path or sparse-file extensions.
        for (i, entry) in archive.entries()?.raw(true).enumerate() {
            check_cancel(self.cancel)?;
            ensure!(i < LIMIT, "Too many runtime files.");
            let mut entry = entry?;
            let kind = entry.header().entry_type();
            let path = std::str::from_utf8(&entry.path_bytes())?.to_owned();
            if kind.is_dir() && (path == root || path == prefix) && entry.size() == 0 {
                continue;
            }
            let name = path
                .strip_prefix(&prefix)
                .context("Unexpected runtime archive folder.")?;
            if kind.is_file() {
                let executable = entry.header().mode()? & 0o111 != 0;
                self.write(name, entry.size(), executable, &mut entry)?;
            } else if kind.is_symlink() && entry.size() == 0 {
                self.register(name)?;
                let target = entry.link_name_bytes().context("Missing library target.")?;
                let target = std::str::from_utf8(&target)?;
                ensure!(
                    safe_name(target)
                        && [name, target].iter().all(|s| s.starts_with("lib")
                            && (s.ends_with(".dylib") || s.ends_with(".so") || s.contains(".so."))),
                    "Unsafe runtime library link."
                );
                self.links.insert(name.to_owned(), target.to_owned());
            } else {
                bail!("Unsupported tar entry.");
            }
        }
        Ok(())
    }

    fn finish_links(&self) -> Result<()> {
        for target in self.links.values() {
            let mut current = target;
            let mut visited = HashSet::new();
            while let Some(next) = self.links.get(current) {
                ensure!(visited.insert(current), "Circular runtime library link.");
                current = next;
            }
            ensure!(
                self.dir
                    .join(current)
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file()),
                "Missing runtime library target."
            );
        }
        #[cfg(unix)]
        for (name, target) in &self.links {
            std::os::unix::fs::symlink(target, self.dir.join(name))?;
        }
        #[cfg(not(unix))]
        ensure!(self.links.is_empty(), "This platform needs a ZIP runtime.");
        Ok(())
    }
}

#[cfg(test)]
#[path = "extract_tests.rs"]
mod tests;
