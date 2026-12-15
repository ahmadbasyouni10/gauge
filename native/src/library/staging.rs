//! llama.cpp infers split siblings from the first local filename. A provider
//! may store the same bytes under different names, or as content-addressed
//! blobs. Keep temporary loader names private and scoped to the running job.
use super::{
    Access, Library, Variant, exact_file,
    workspace::{Workspace, identity, ordinary},
};
use anyhow::{Context, Result, ensure};
use std::{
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
            "Cannot link these files. In the desktop app, recheck the setup in the same session for a temporary copy estimate. You can also choose a folder with numbered split files."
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

fn stamp(path: &Path) -> Result<Stamp> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let file = File::open(path)?;
    let meta = file.metadata()?;
    Ok(Stamp {
        id: identity(&file)?,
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
    #[cfg(windows)]
    _readers: Vec<File>,
    _stage: Option<Workspace>,
}

// Keep writes and replacement through either name out until server shutdown.
// Readers drop before the workspace so they cannot block alias cleanup.
#[cfg(windows)]
fn reader(path: &Path) -> std::io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    File::options().read(true).share_mode(1).open(path)
}

impl Prepared {
    pub(crate) fn direct(paths: &[PathBuf]) -> Result<Self> {
        Ok(Self {
            first: paths.first().context("Missing model file.")?.clone(),
            #[cfg(windows)]
            _readers: paths
                .iter()
                .map(|p| reader(p))
                .collect::<std::io::Result<_>>()?,
            _stage: None,
        })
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
        if quoted_copy > 0 {
            room(&self.root, quoted_copy)?;
        }
        let staged = sources.iter().any(|s| s.access != Access::Direct);
        let stage = staged.then(|| Workspace::new(&self.root)).transpose()?;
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
        #[cfg(windows)]
        let mut readers = Vec::new();
        let mut stamps = Vec::new();
        for ((part, source), path) in model.files.iter().zip(sources).zip(&paths) {
            check(cancel)?;
            if let Some(stage) = &stage {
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
                        link_result(fs::hard_link(&origin, path), &self.root, &sources[0].path)?;
                        ensure!(ordinary(path)?.is_file(), "Expected a regular model file.");
                        stage.register(path, &File::open(path)?)?;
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
            #[cfg(windows)]
            readers.push(reader(path)?);
            if paths.len() > 1 {
                stamps.push(stamp(path)?);
            }
            ensure!(
                exact_file(path, part.bytes),
                "The local model changed size."
            );
            let digest =
                gauge_acquire::hash_file(path, cancel, &|n, _| progress(before + n, total))
                    .context("Cannot read the model. Check that its folder is still available.")?;
            ensure!(
                digest == part.sha256,
                "The model does not match its published hash. The existing file was left alone."
            );
            before += part.bytes;
        }
        check(cancel)?;
        if paths.len() > 1 {
            ensure!(
                crate::model::inspect(&paths[0])?.files == paths,
                "The split model is incomplete."
            );
            for (path, before) in paths.iter().zip(stamps) {
                ensure!(
                    stamp(path)? == before,
                    "A model shard changed during verification."
                );
            }
        }
        Ok(Prepared {
            first: paths[0].clone(),
            #[cfg(windows)]
            _readers: readers,
            _stage: stage,
        })
    }
}
