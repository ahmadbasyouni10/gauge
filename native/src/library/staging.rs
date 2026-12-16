//! llama.cpp infers split siblings from the first local filename. A provider
//! may store the same bytes under different names, or as content-addressed
//! blobs. Keep temporary loader names private and scoped to the running job.
use super::{
    Access, Library, ModelMismatch, Variant, exact_file,
    workspace::{Workspace, identity, ordinary},
};
use anyhow::{Context, Result, ensure};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::SystemTime,
};

// Equal volume IDs alone cannot prove hard links are supported. A failed
// attempt affects later quotes for this source set in this process only.
// Remember multiple sets so a snapshot and its blobs cannot alternate.
static FAILED_LINKS: Mutex<Vec<(PathBuf, PathBuf)>> = Mutex::new(Vec::new());

pub(super) fn needs_copy(root: &Path, first: &Path) -> bool {
    FAILED_LINKS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|(profile, source)| profile == root && source == first)
}

pub(super) fn link_result(result: std::io::Result<()>, root: &Path, first: &Path) -> Result<()> {
    if let Err(error) = result {
        if matches!(
            error.kind(),
            std::io::ErrorKind::AlreadyExists | std::io::ErrorKind::NotFound
        ) {
            anyhow::bail!("The split model files changed. Check the folder again.");
        }
        let mut failed = FAILED_LINKS.lock().unwrap_or_else(|e| e.into_inner());
        if failed.len() == 128 {
            failed.remove(0);
        }
        failed.push((root.to_owned(), first.to_owned()));
        anyhow::bail!(
            "Cannot link these files. Recheck in this desktop session or set GAUGE_COPY_SPLITS=1 in the CLI for a temporary copy estimate. You can also choose a folder with numbered split files."
        );
    }
    Ok(())
}

// The first part can change while a later part is being hashed. This catches
// observed changes at the final check, without claiming immutable Unix files.
#[derive(PartialEq, Eq)]
struct Stamp {
    id: (u64, u64),
    bytes: u64,
    modified: SystemTime,
    #[cfg(unix)]
    change: (i64, i64),
}

fn stamp(file: &File) -> Result<Stamp> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "Expected a regular model file.");
    Ok(Stamp {
        id: identity(file)?,
        bytes: meta.len(),
        modified: meta.modified()?,
        #[cfg(unix)]
        change: (meta.ctime(), meta.ctime_nsec()),
    })
}

#[cfg(unix)]
pub(super) fn link_candidate(root: &Path, path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    matches!((root.metadata(), path.metadata()), (Ok(a), Ok(b)) if a.dev() == b.dev())
}

#[cfg(windows)]
pub(super) fn link_candidate(root: &Path, path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    let volume = |p: &Path| -> Option<u64> {
        let file = File::options()
            .read(true)
            .custom_flags(0x0200_0000) // FILE_FLAG_BACKUP_SEMANTICS for directories.
            .open(p)
            .ok()?;
        Some(
            winapi_util::file::information(&file)
                .ok()?
                .volume_serial_number(),
        )
    };
    // Removing a read-only NTFS alias can require changing the original's
    // attributes. Never do that. An unknown volume also requires a copy quote.
    path.metadata().is_ok_and(|m| !m.permissions().readonly())
        && matches!((volume(root), volume(path)), (Some(a), Some(b)) if a != 0 && a == b)
}

/// Keep the temporary names alive through runtime shutdown. Never reuse a
/// previous job's aliases or expose their paths to the desktop.
pub(crate) struct Prepared {
    pub(crate) first: PathBuf,
    // Readers must be released before removing aliases.
    verified: VerifiedParts,
    _stage: Option<Workspace>,
}

impl Prepared {
    pub(crate) fn recheck(&self, cancel: &AtomicBool) -> Result<()> {
        self.verified.recheck(cancel)
    }
}

// Start tracking each file as soon as it is available. A slow download of
// the next shard must not leave an earlier verified one unguarded.
#[derive(Default)]
pub(crate) struct VerifiedParts {
    parts: BTreeMap<PathBuf, Stamp>,
    #[cfg(windows)]
    readers: Vec<File>,
}

impl VerifiedParts {
    pub(crate) fn recheck(&self, cancel: &AtomicBool) -> Result<()> {
        check(cancel)?;
        for (path, before) in &self.parts {
            ensure!(
                exact_file(path, before.bytes) && stamp(&File::open(path)?)? == *before,
                "A model shard changed during verification."
            );
            check(cancel)?;
        }
        Ok(())
    }

    pub(crate) fn hold(&mut self, path: &Path, bytes: u64) -> Result<()> {
        ensure!(exact_file(path, bytes), "The local model changed size.");
        let mut options = File::options();
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1); // Deny writes and replacement through either name.
        }
        let file = options.read(true).open(path)?;
        let before = stamp(&file)?;
        ensure!(before.bytes == bytes, "The local model changed size.");
        ensure!(
            self.parts.insert(path.to_owned(), before).is_none(),
            "Repeated model file."
        );
        #[cfg(windows)]
        self.readers.push(file);
        Ok(())
    }

    pub(crate) fn finish(self, paths: &[PathBuf], cancel: &AtomicBool) -> Result<Prepared> {
        check(cancel)?;
        let first = paths.first().context("Missing model file.")?;
        ensure!(
            self.parts.len() == paths.len()
                && paths.iter().all(|p| self.parts.contains_key(p))
                && crate::model::parts(first)? == paths
                && (paths.len() == 1 || crate::model::inspect(first)?.files == paths),
            "The split model is incomplete."
        );
        let prepared = Prepared {
            first: first.clone(),
            verified: self,
            _stage: None,
        };
        prepared.recheck(cancel)?;
        Ok(prepared)
    }
}

fn check(cancel: &AtomicBool) -> Result<()> {
    ensure!(!cancel.load(Ordering::Acquire), "Cancelled.");
    Ok(())
}

fn room(root: &Path, needed: u64) -> Result<()> {
    ensure!(
        gauge_sensors::disk(root).is_some_and(|n| n >= needed + 64 * crate::plan::MIB),
        "Check free space for the temporary split model files."
    );
    Ok(())
}

fn copy(
    stage: &Workspace,
    source: &Path,
    dest: &Path,
    bytes: u64,
    cancel: &AtomicBool,
    progress: impl Fn(u64),
) -> Result<()> {
    let mut input = File::open(source)?;
    let mut output = File::create_new(dest)?;
    stage.register(dest, &output)?;
    let mut buffer = vec![0; 1024 * 1024];
    let mut done = 0;
    while done < bytes {
        check(cancel)?;
        let count = (bytes - done).min(buffer.len() as u64) as usize;
        input.read_exact(&mut buffer[..count])?;
        check(cancel)?;
        output.write_all(&buffer[..count])?;
        done += count as u64;
        progress(done);
    }
    check(cancel)?;
    ensure!(input.metadata()?.len() == bytes, "The cached file changed.");
    output.sync_all()?;
    Ok(())
}

impl Library {
    pub(crate) fn prepare(
        &self,
        model: &Variant,
        quoted_copy: u64,
        cancel: &AtomicBool,
        progress: &dyn Fn(u64, u64),
    ) -> Result<Prepared> {
        check(cancel)?;
        let sources = self
            .found
            .get(&model.id)
            .context("The local model moved.")?;
        ensure!(
            !sources.is_empty()
                && sources.len() == model.files.len()
                && quoted_copy == self.local_copy_bytes(model),
            "Local files changed. Check the setup again."
        );
        let staged = sources.iter().any(|s| s.access != Access::Direct);
        let mut stage = staged.then(|| Workspace::new(&self.root)).transpose()?;
        check(cancel)?;
        if quoted_copy > 0 {
            room(&self.root, quoted_copy)?;
        }
        let paths: Vec<_> = match &stage {
            Some(stage) => model
                .files
                .iter()
                .map(|part| stage.dir.join(&part.name))
                .collect(),
            None => self.paths(model),
        };
        ensure!(
            crate::model::parts(&paths[0])? == paths
                && (!staged
                    || model.files.iter().all(|p| {
                        Path::new(&p.name)
                            .file_name()
                            .is_some_and(|n| n == p.name.as_str())
                    })),
            "The selected split layout does not match the file list."
        );
        let total = model.bytes() + quoted_copy;
        let mut before = 0;
        let mut verified = VerifiedParts::default();
        for ((part, source), path) in model.files.iter().zip(sources).zip(&paths) {
            check(cancel)?;
            if let Some(stage) = &mut stage {
                let origin = source
                    .path
                    .canonicalize()
                    .context("The cached model moved.")?;
                ensure!(
                    ordinary(&origin)?.is_file() && exact_file(&origin, part.bytes),
                    "The cached split file changed. Check the model folder."
                );
                match source.access {
                    Access::Link => {
                        ensure!(
                            link_candidate(&self.root, &origin),
                            "Check the local copy cost again."
                        );
                        let original = File::open(&origin)?;
                        link_result(fs::hard_link(&origin, path), &self.root, &sources[0].path)?;
                        ensure!(ordinary(path)?.is_file(), "Expected a regular model file.");
                        stage.register_alias(path, original)?;
                    }
                    Access::Copy => {
                        room(&self.root, part.bytes)?;
                        copy(stage, &origin, path, part.bytes, cancel, |n| progress(before + n, total))
                            .context("Cannot prepare the temporary model copy. Check the file and free space.")?;
                        before += part.bytes;
                    }
                    Access::Direct => anyhow::bail!("Incomplete split layout."),
                }
            }
            verified.hold(path, part.bytes)?;
            let digest =
                gauge_acquire::hash_file(path, cancel, &|n, _| progress(before + n, total))
                    .context("Cannot read the model. Check that its folder is still available.")?;
            ensure!(digest == part.sha256, ModelMismatch);
            before += part.bytes;
        }
        let mut prepared = verified.finish(&paths, cancel)?;
        prepared._stage = stage;
        Ok(prepared)
    }
}
