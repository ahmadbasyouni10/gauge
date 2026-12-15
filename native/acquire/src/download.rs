use crate::{Artifact, check_cancel, http};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{ErrorKind, Read, Seek, SeekFrom, Write},
    path::Path,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub(crate) const BUFFER: usize = 256 * 1024;
const RESERVE: u64 = 64 * 1024 * 1024;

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

pub(crate) fn partial(path: &Path) -> Result<File> {
    if let Some(meta) = info(path)? {
        ensure!(meta.is_file() && !linked(&meta), "Unsafe partial download.");
    }
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path)?;
    file.try_lock()
        .context("This download is already in use.")?;
    let meta = file.metadata()?;
    #[cfg(unix)]
    let links = std::os::unix::fs::MetadataExt::nlink(&meta);
    #[cfg(windows)]
    let links = winapi_util::file::information(&file)?.number_of_links();
    ensure!(
        meta.is_file() && !linked(&meta) && links == 1,
        "Unsafe partial download."
    );
    Ok(file)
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
    check_cancel(cancel)?;
    let total = artifact.bytes;
    let digest = artifact.sha256.to_ascii_lowercase();
    ensure!(
        total > 0 && digest.len() == 64 && digest.bytes().all(|c| c.is_ascii_hexdigit()),
        "The catalog needs a valid file size and SHA-256."
    );
    http::source(&artifact.url)?;
    let parent = dest.parent().context("Choose a file destination.")?;
    let parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    let name = dest
        .file_name()
        .context("Choose a file name.")?
        .to_string_lossy();
    ensure!(
        !name.to_ascii_lowercase().starts_with(".gauge-") && !name.contains(':'),
        "Choose a different file name."
    );
    owned_dir(parent)?;
    let part = parent.join(format!(".gauge-{digest}.part"));
    if let Some(meta) = info(dest)? {
        ensure!(
            meta.is_file()
                && !linked(&meta)
                && meta.len() == total
                && hash_file(dest, cancel, progress)? == digest,
            "The existing file doesn't match the catalog. Choose a different destination."
        );
        return Ok(());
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
            let n = read.map_err(|_| anyhow::anyhow!("Download interrupted. Retry to resume."))?;
            if n == 0 {
                break;
            }
            ensure!(
                n as u64 <= total - done,
                "The download exceeded the catalog size."
            );
            file.write_all(&buf[..n])
                .context("Could not save the download. Check free space.")?;
            done += n as u64;
            progress(done, total);
        }
        ensure!(done == total, "Download interrupted. Retry to resume.");
    }

    // Verify the bytes on disk, including any prefix from a previous process.
    file.sync_all()?;
    let actual = hash(&mut file, cancel, &|_, _| {})?;
    if format!("{actual:x}") != digest {
        file.set_len(0)?;
        bail!("SHA-256 mismatch. Retry to download a fresh copy.");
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
