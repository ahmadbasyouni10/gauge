use crate::{Artifact, Held, check_cancel, http};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{ErrorKind, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub(crate) const BUFFER: usize = 256 * 1024;
const RESERVE: u64 = 64 * 1024 * 1024;
const UNSAVED: &str = "Could not save the download. Free space and retry to resume.";

// Keep small socket reads from flooding the desktop event loop. Cancellation is
// checked separately on every read, even when a progress event is coalesced.
fn sampled(progress: &dyn Fn(u64, u64)) -> impl FnMut(u64, u64) + '_ {
    let mut last = Instant::now();
    move |done, total| {
        if done == 0 || done == total || last.elapsed() >= Duration::from_millis(100) {
            progress(done, total);
            last = Instant::now();
        }
    }
}

/// SHA-256 of a selected regular file. Read-only imports can use cache symlinks.
pub fn hash_file(path: &Path, cancel: &AtomicBool, progress: &dyn Fn(u64, u64)) -> Result<String> {
    check_cancel(cancel)?;
    ensure!(path.metadata()?.is_file(), "Choose a regular file.");
    let hash = hash(&mut File::open(path)?, cancel, progress)?;
    Ok(format!("{hash:x}"))
}

pub(crate) fn hash(
    file: &mut File,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<sha2::digest::Output<Sha256>> {
    let mut progress = sampled(progress);
    let before = file.metadata()?;
    ensure!(before.is_file(), "Choose a regular file.");
    let mut hasher = Sha256::new();
    let mut buf = vec![0; BUFFER];
    let mut done = 0;
    let total = before.len();
    file.rewind()?;
    loop {
        progress(done, total);
        check_cancel(cancel)?;
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        done += n as u64;
        ensure!(done <= total, "The file changed while reading.");
        hasher.update(&buf[..n]);
    }
    let after = file.metadata()?;
    ensure!(
        done == total && after.len() == total && before.modified().ok() == after.modified().ok(),
        "The file changed while reading."
    );
    Ok(hasher.finalize())
}

pub(crate) fn info(path: &Path) -> Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        res => Ok(Some(res?)),
    }
}

pub(crate) fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Also reject junctions and other reparse points.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

// Check from the app root down before looking up a child. Missing folders
// can be created during acquisition but contain no bytes to count now.
pub(crate) fn check_parent(root: &Path, dest: &Path) -> Result<bool> {
    const OUTSIDE: &str = "Choose a file inside the storage folder.";
    let parent = dest
        .parent()
        .and_then(|dir| dir.strip_prefix(root).ok())
        .context(OUTSIDE)?;
    ensure!(
        parent
            .components()
            .all(|c| matches!(c, Component::Normal(_))),
        OUTSIDE
    );
    let mut dir = root.to_owned();
    let mut components = parent.components();
    loop {
        let Some(meta) = info(&dir)? else {
            return Ok(false);
        };
        ensure!(
            meta.is_dir() && !linked(&meta),
            "Choose a storage folder without links."
        );
        let Some(component) = components.next() else {
            return Ok(true);
        };
        dir.push(component);
    }
}

pub(crate) fn owned_dir(dir: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    ensure!(
        meta.is_dir() && !linked(&meta),
        "Choose a storage folder without links."
    );
    Ok(())
}

pub(crate) fn check_space(dir: &Path, needed: u64) -> Result<()> {
    let available = fs4::available_space(dir).context("Could not check free disk space.")?;
    ensure!(
        available.saturating_sub(RESERVE) >= needed,
        "Not enough disk space. Free space and retry."
    );
    Ok(())
}

fn regular_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(
            (rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32,
        );
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    options
}

fn single_link(file: &File) -> Result<bool> {
    #[cfg(unix)]
    let links = std::os::unix::fs::MetadataExt::nlink(&file.metadata()?);
    #[cfg(windows)]
    let links = winapi_util::file::information(file)?.number_of_links();
    Ok(links == 1)
}

// Published files are read only, even if another path names the same file.
// Never apply that exception to an object we might write or truncate.
fn existing_file(path: &Path, total: u64) -> Result<Option<File>> {
    let Some(meta) = info(path)? else {
        return Ok(None);
    };
    let matches = |m: &Metadata| m.is_file() && !linked(m) && m.len() == total;
    ensure!(matches(&meta), crate::ExistingFileMismatch);
    let file = regular_options().open(path)?;
    ensure!(matches(&file.metadata()?), crate::ExistingFileMismatch);
    Ok(Some(file))
}

fn identity(file: &File) -> Result<(u64, u64)> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok((meta.dev(), meta.ino()))
    }
    #[cfg(windows)]
    {
        let meta = winapi_util::file::information(file)?;
        Ok((meta.volume_serial_number(), meta.file_index()))
    }
}

// The named file can be replaced while an open handle is being hashed.
fn still_named(root: &Path, path: &Path, file: &File) -> Result<()> {
    ensure!(check_parent(root, path)?, crate::ExistingFileMismatch);
    let current =
        existing_file(path, file.metadata()?.len())?.context(crate::ExistingFileMismatch)?;
    ensure!(
        identity(file)? == identity(&current)?,
        crate::ExistingFileMismatch
    );
    Ok(())
}

enum PartAccess {
    Inspect,
    Resume,
    Create,
}

fn private_file(path: &Path, access: PartAccess) -> Result<Held> {
    if let Some(meta) = info(path)? {
        ensure!(meta.is_file() && !linked(&meta), "Unsafe partial download.");
    }
    let write = !matches!(access, PartAccess::Inspect);
    let file = regular_options()
        .write(write)
        .create(matches!(access, PartAccess::Create))
        .truncate(false)
        .open(path)?;
    if write {
        file.try_lock()
    } else {
        file.try_lock_shared()
    }
    .context("This download is already in use.")?;
    let file = Held::new(file);
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && !linked(&meta) && !meta.permissions().readonly() && single_link(&file)?,
        "Unsafe partial download."
    );
    Ok(file)
}

pub(crate) fn partial(path: &Path) -> Result<Held> {
    private_file(path, PartAccess::Create)
}

fn target<'a>(dest: &'a Path, total: u64, sha256: &str) -> Result<(&'a Path, String)> {
    let digest = sha256.to_ascii_lowercase();
    ensure!(
        total > 0 && digest.len() == 64 && digest.bytes().all(|c| c.is_ascii_hexdigit()),
        "The catalog needs a valid file size and SHA-256."
    );
    let parent = dest.parent().context("Choose a file destination.")?;
    let name = dest
        .file_name()
        .context("Choose a file name.")?
        .to_string_lossy();
    ensure!(
        !name.to_ascii_lowercase().starts_with(".gauge-") && !name.contains(':'),
        "Choose a different file name."
    );
    let parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    Ok((parent, digest))
}

fn part_path(parent: &Path, digest: &str) -> PathBuf {
    parent.join(format!(".gauge-{digest}.part"))
}

enum LocalFile {
    Missing,
    Published(File),
    Partial {
        path: PathBuf,
        file: Held,
        remaining: u64,
    },
}

impl LocalFile {
    fn space(&self, total: u64) -> u64 {
        match self {
            Self::Missing => total,
            Self::Published(_) => 0,
            Self::Partial { remaining, .. } => *remaining,
        }
    }
}

fn local_file(
    root: &Path,
    dest: &Path,
    total: u64,
    sha256: &str,
    access: PartAccess,
) -> Result<LocalFile> {
    let (parent, digest) = target(dest, total, sha256)?;
    if !check_parent(root, dest)? {
        return Ok(LocalFile::Missing);
    }
    if let Some(file) = existing_file(dest, total)? {
        return Ok(LocalFile::Published(file));
    }
    let path = part_path(parent, &digest);
    if info(&path)?.is_none() {
        return Ok(LocalFile::Missing);
    }
    let file = private_file(&path, access)?;
    let remaining = total
        .checked_sub(file.metadata()?.len())
        .context("The partial download is too large. Check the storage folder.")?;
    Ok(LocalFile::Partial {
        path,
        file,
        remaining,
    })
}

/// Conservative storage estimate for caches. Never a transfer limit.
pub fn file_storage_bytes(root: &Path, dest: &Path, total: u64, sha256: &str) -> u64 {
    match local_file(root, dest, total, sha256, PartAccess::Inspect) {
        Ok(LocalFile::Published(file)) if !single_link(&file).unwrap_or(false) => total,
        Ok(local) => local.space(total),
        Err(_) => total,
    }
}

/// A model offer must distinguish missing bytes from an occupied destination.
/// This checks metadata only. Existing files still need a hash before use.
pub fn planned_file_bytes(root: &Path, dest: &Path, total: u64, sha256: &str) -> Result<u64> {
    Ok(local_file(root, dest, total, sha256, PartAccess::Inspect)
        .context(crate::ExistingFileMismatch)?
        .space(total))
}

/// Under the worker lease, verify a local destination before any transfer.
/// Publish a complete, verified private part. False means data is still missing.
pub fn check_file_in(
    root: &Path,
    artifact: &Artifact,
    dest: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<bool> {
    check_cancel(cancel)?;
    http::source(&artifact.url)?;
    let local = local_file(
        root,
        dest,
        artifact.bytes,
        &artifact.sha256,
        PartAccess::Resume,
    )
    .context(crate::ExistingFileMismatch)?;
    let digest = artifact.sha256.to_ascii_lowercase();
    match local {
        LocalFile::Published(mut file) => {
            verify_existing(&mut file, &digest, cancel, progress)?;
            still_named(root, dest, &file)?;
        }
        LocalFile::Partial {
            path,
            file,
            remaining: 0,
        } => {
            publish(root, file, path, dest, &digest, cancel, progress)?;
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// Acquire inside the app root. Refuse links in intermediate directories,
/// including a redirected models folder above a per-model destination.
pub fn ensure_file_in(
    root: &Path,
    artifact: &Artifact,
    dest: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<()> {
    check_cancel(cancel)?;
    check_parent(root, dest)?;
    ensure_file(artifact, dest, cancel, progress)
}

/// Verify an existing file or fetch it into private storage. Existing destination
/// files are never replaced. Interruptions leave a resumable, digest-keyed part.
pub fn ensure_file(
    artifact: &Artifact,
    dest: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<()> {
    download(artifact, dest, cancel, progress, |offset| {
        http::request(artifact, offset, cancel)
    })
}

fn download(
    artifact: &Artifact,
    dest: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
    fetch: impl FnOnce(u64) -> Result<(u64, Box<dyn Read>)>,
) -> Result<()> {
    transfer(artifact, dest, cancel, progress, fetch, |file, bytes| {
        file.write_all(bytes)
    })
}

fn transfer(
    artifact: &Artifact,
    dest: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
    fetch: impl FnOnce(u64) -> Result<(u64, Box<dyn Read>)>,
    save: impl Fn(&mut File, &[u8]) -> std::io::Result<()>,
) -> Result<()> {
    check_cancel(cancel)?;
    let total = artifact.bytes;
    let (parent, digest) = target(dest, total, &artifact.sha256)?;
    http::source(&artifact.url)?;
    owned_dir(parent)?;
    let part = part_path(parent, &digest);
    if let Some(mut file) = existing_file(dest, total)? {
        return verify_existing(&mut file, &digest, cancel, progress);
    }

    let mut file = partial(&part)?;
    let mut done = file.metadata()?.len();
    ensure!(
        done <= total,
        "The partial download is too large. Check the storage folder."
    );
    progress(done, total);
    check_cancel(cancel)?;
    if done < total {
        check_space(parent, total - done)?;
        let (start, mut body) = fetch(done)?;
        check_cancel(cancel)?;
        if start == 0 && done != 0 {
            // A server that ignored Range sent the complete object.
            file.set_len(0)?;
            // A sparse or compressed prefix may free fewer bytes than its length.
            check_space(parent, total)?;
            done = 0;
            progress(0, total);
        }
        file.seek(SeekFrom::Start(done))?;
        let mut progress = sampled(progress);
        let mut buf = vec![0; BUFFER];
        loop {
            check_cancel(cancel)?;
            let read = body.read(&mut buf);
            check_cancel(cancel)?;
            let n = read.map_err(|_| crate::TransferError::Interrupted)?;
            if n == 0 {
                break;
            }
            ensure!(
                n as u64 <= total - done,
                "The download exceeded the catalog size."
            );
            save(&mut file, &buf[..n]).context(UNSAVED)?;
            done += n as u64;
            progress(done, total);
        }
        ensure!(done == total, crate::TransferError::Interrupted);
    }

    publish(parent, file, part, dest, &digest, cancel, &|_, _| {})
}

fn verify_existing(
    file: &mut File,
    digest: &str,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<()> {
    let actual = hash(file, cancel, progress)?;
    ensure!(format!("{actual:x}") == digest, crate::ExistingFileMismatch);
    Ok(())
}

fn publish(
    root: &Path,
    mut file: Held,
    part: PathBuf,
    dest: &Path,
    digest: &str,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<()> {
    // Verify the bytes on disk, including any prefix from a previous process.
    // Some disks only report that they are full here.
    file.sync_all().context(UNSAVED)?;
    let actual = hash(&mut file, cancel, progress)?;
    still_named(root, &part, &file)?;
    ensure!(single_link(&file)?, crate::ExistingFileMismatch);
    if format!("{actual:x}") != digest {
        file.set_len(0)?;
        bail!(crate::TransferError::Corrupt);
    }
    check_cancel(cancel)?;
    let mut verified = tempfile::TempPath::try_from_path(part)?;
    // A conflicting destination or transient file lock must not lose the transfer.
    verified.disable_cleanup(true);
    verified
        .persist_noclobber(dest)
        .map_err(|err| err.error)
        .context("Could not publish the verified download. Check the destination.")?;
    Ok(())
}

#[cfg(test)]
#[path = "download_tests.rs"]
mod tests;
