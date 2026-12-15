//! One private split workspace at a time under the profile lease. A process
//! kill can skip Drop, so journal each new file before writing model bytes.
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

pub(super) const PREFIX: &str = ".gauge-split-";
const EXT: &str = "pending";
const RANDOM: usize = 16;
// Journal and directory seals, then up to 128 hash + space + filename + LF lines.
const LIMIT: usize = 130 + 128 * (64 + 1 + 170 + 1);

pub(super) fn ordinary(path: &Path) -> io::Result<fs::Metadata> {
    let m = path.symlink_metadata()?;
    #[cfg(not(windows))]
    let linked = m.is_symlink();
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        m.file_attributes() & 0x400 != 0
    };
    if linked {
        return Err(io::Error::other("Unexpected link or reparse point."));
    }
    Ok(m)
}

pub(super) fn identity(file: &File) -> Result<(u64, u64)> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = file.metadata()?;
        Ok((m.dev(), m.ino()))
    }
    #[cfg(windows)]
    {
        let m = winapi_util::file::information(file)?;
        Ok((m.volume_serial_number(), m.file_index()))
    }
}

fn seal(journal: &File, file: &File, path: &Path) -> Result<String> {
    let created = file.metadata()?.created().ok();
    let key = format!(
        "{:?}/{:?}/{created:?}/{path:?}",
        identity(journal)?,
        identity(file)?
    );
    Ok(format!("{:x}", Sha256::digest(key.as_bytes())))
}

fn directory_seal(journal: &File, dir: &Path) -> Result<String> {
    ensure!(ordinary(dir)?.is_dir(), "Unexpected split directory.");
    let mut options = File::options();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0200_0000); // FILE_FLAG_BACKUP_SEMANTICS
    }
    seal(journal, &options.read(true).open(dir)?, dir)
}

fn link_seal(proof: &str) -> String {
    format!("{:x}", Sha256::digest(format!("link {proof}")))
}

fn links(file: &File) -> Result<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(file.metadata()?.nlink())
    }
    #[cfg(windows)]
    {
        Ok(winapi_util::file::information(file)?.number_of_links())
    }
}

pub(super) struct Workspace {
    pub dir: PathBuf,
    journal: Option<File>,
    aliases: HashMap<PathBuf, File>,
}

impl Workspace {
    pub fn new(root: &Path) -> Result<Self> {
        ensure!(ordinary(root)?.is_dir(), "Choose a regular profile folder.");
        // The launch already holds the profile lease. Retry cleanup of any
        // files that were still open when the app first started.
        for dir in pending(root) {
            let _ = reclaim(&dir, None);
        }
        let mut stage = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            stage.permissions(fs::Permissions::from_mode(0o700));
        }
        let temp = stage.prefix(PREFIX).rand_bytes(RANDOM).tempdir_in(root)?;
        let mut journal = File::create_new(temp.path().with_extension(EXT))
            .context("Could not record temporary model files. Check the profile folder.")?;
        let proof = seal(&journal, &journal, temp.path())?;
        let folder = directory_seal(&journal, temp.path())?;
        writeln!(journal, "{proof} {folder}")?;
        journal.sync_data()?;
        Ok(Self {
            dir: temp.keep(),
            journal: Some(journal),
            aliases: HashMap::new(),
        })
    }

    pub fn register_alias(&mut self, path: &Path, original: File) -> Result<()> {
        ensure!(
            identity(&original)? == identity(&File::open(path)?)?,
            "The cached split file changed."
        );
        self.record(path, &original, true)?;
        // A backdated mtime can change birth time on macOS. An open
        // original pins the inode, even during a failed verification.
        #[cfg(unix)]
        self.aliases.insert(path.to_owned(), original);
        Ok(())
    }

    pub fn register(&self, path: &Path, file: &File) -> Result<()> {
        self.record(path, file, false)
    }

    fn record(&self, path: &Path, file: &File, link: bool) -> Result<()> {
        ensure!(
            path.parent() == Some(self.dir.as_path()) && ordinary(path)?.is_file(),
            "Expected a regular model file."
        );
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .context("Invalid shard name.")?;
        let mut journal = self.journal.as_ref().unwrap();
        let proof = seal(journal, file, path)?;
        let proof = if link { link_seal(&proof) } else { proof };
        writeln!(journal, "{proof} {name}")?;
        journal.sync_data()?;
        Ok(())
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        if let Some(journal) = self.journal.take() {
            drop(journal);
            let _ = reclaim(&self.dir, Some(&self.aliases));
        }
    }
}

// Never scan linked libraries or remove a directory recursively. If a path
// was changed or the record is damaged, leave it for manual recovery.
fn reclaim(dir: &Path, aliases: Option<&HashMap<PathBuf, File>>) -> Result<()> {
    let root = dir.parent().context("Missing profile folder.")?;
    let path = dir.with_extension(EXT);
    ensure!(
        ordinary(root)?.is_dir() && ordinary(&path)?.is_file(),
        "Unexpected profile layout."
    );
    let journal = File::open(&path)?;
    let mut text = String::new();
    (&journal)
        .take(LIMIT as u64 + 1)
        .read_to_string(&mut text)?;
    ensure!(
        text.len() <= LIMIT && text.ends_with('\n'),
        "Incomplete split record."
    );
    let mut lines = text.lines();
    let (proof, folder) = lines
        .next()
        .and_then(|s| s.split_once(' '))
        .context("Missing split directory.")?;
    ensure!(
        seal(&journal, &journal, dir)? == proof,
        "Unexpected split folder."
    );
    let remove_journal = || -> Result<()> {
        ensure!(
            ordinary(root)?.is_dir()
                && ordinary(&path)?.is_file()
                && identity(&File::open(&path)?)? == identity(&journal)?,
            "Split journal changed."
        );
        fs::remove_file(&path)?;
        Ok(())
    };
    if matches!(ordinary(dir), Err(e) if e.kind() == ErrorKind::NotFound) {
        // A kill after directory removal leaves only the original journal.
        return remove_journal();
    }
    let check_dir = || -> Result<()> {
        ensure!(
            ordinary(root)?.is_dir() && directory_seal(&journal, dir)? == folder,
            "Split directory changed."
        );
        Ok(())
    };
    for (index, line) in lines.enumerate() {
        let (proof, name) = line.split_once(' ').context("Invalid split record.")?;
        ensure!(
            index < 128
                && name.ends_with(".gguf")
                && name.len() <= 170
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b)),
            "Unexpected split path."
        );
        check_dir()?;
        let file = dir.join(name);
        match ordinary(&file) {
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            data => ensure!(data?.is_file(), "Unexpected split file."),
        }
        let current = File::open(&file)?;
        let linked = if let Some(original) = aliases.and_then(|files| files.get(&file)) {
            ensure!(
                identity(&current)? == identity(original)?,
                "Split alias changed."
            );
            true
        } else {
            let actual = seal(&journal, &current, &file)?;
            let link = link_seal(&actual) == proof;
            ensure!(actual == proof || link, "Split file changed.");
            link
        };
        if linked {
            ensure!(links(&current)? > 1, "The original link is missing.");
        }
        drop(current);
        fs::remove_file(file)?;
    }
    check_dir()?;
    fs::remove_dir(dir)?;
    remove_journal()
}

fn pending(root: &Path) -> Vec<PathBuf> {
    if !ordinary(root).is_ok_and(|m| m.is_dir()) {
        return vec![];
    }
    let Ok(entries) = root.read_dir() else {
        return vec![];
    };
    // Only direct journal siblings in the app profile. A damaged record
    // cannot block cleanup of another job or creation of a fresh workspace.
    entries
        .take(256)
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension().is_some_and(|ext| ext == EXT)
                && p.file_stem()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.strip_prefix(PREFIX))
                    .is_some_and(|s| {
                        s.len() == RANDOM && s.bytes().all(|b| b.is_ascii_alphanumeric())
                    })
        })
        .take(16)
        .map(|path| path.with_extension(""))
        .collect()
}

// A refresh must not disturb a running job. A worker can pass the profile
// lease it already owns, before that worker has created a workspace.
pub(crate) fn recover(root: &Path, lease: Option<&File>) {
    let dirs = pending(root);
    if dirs.is_empty() {
        return;
    }
    let _acquired = if lease.is_none() {
        let Ok(lock) = crate::session::lease(root) else {
            return;
        };
        Some(lock)
    } else {
        None
    };
    for dir in dirs {
        let _ = reclaim(&dir, None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn interrupted(root: &Path) -> PathBuf {
        let mut stage = Workspace::new(root).unwrap();
        let path = stage.dir.join("test-00001-of-00002.gguf");
        let mut file = File::create_new(&path).unwrap();
        stage.register(&path, &file).unwrap();
        file.write_all(b"partial").unwrap();
        // Model an abrupt exit after creating one shard, before normal Drop.
        drop(stage.journal.take());
        path
    }

    #[test]
    fn a_damaged_or_interrupted_workspace_never_blocks_a_fresh_job() {
        for stop in ["empty", "torn", "unregistered", "removed"] {
            let root = tempfile::tempdir().unwrap();
            let root = root.path();
            let _lease = crate::session::lease(root).unwrap();
            let mut previous = Workspace::new(root).unwrap();
            let dir = previous.dir.clone();
            let record = dir.with_extension(EXT);
            drop(previous.journal.take());
            let unknown = dir.join("unregistered.gguf");
            match stop {
                "empty" => fs::write(&record, b"").unwrap(),
                "torn" => File::options()
                    .append(true)
                    .open(&record)
                    .unwrap()
                    .write_all(b"half")
                    .unwrap(),
                "unregistered" => fs::write(&unknown, b"untouched").unwrap(),
                "removed" => fs::remove_dir(&dir).unwrap(),
                _ => unreachable!(),
            }
            // Also exercise retry under an already held lease.
            let recoverable = interrupted(root);
            let fresh = Workspace::new(root).unwrap();
            let fresh_dir = fresh.dir.clone();
            assert_ne!(fresh_dir, dir);
            assert!(!recoverable.exists());
            assert_eq!(record.exists(), stop != "removed");
            assert_eq!(dir.exists(), stop != "removed");
            if stop == "unregistered" {
                assert_eq!(fs::read(unknown).unwrap(), b"untouched");
            }
            drop(fresh);
            assert!(!fresh_dir.exists());
            assert!(!fresh_dir.with_extension(EXT).exists());
        }
    }

    #[test]
    fn every_permitted_split_name_fits_in_the_bounded_journal() {
        let root = tempfile::tempdir().unwrap();
        let mut stage = Workspace::new(root.path()).unwrap();
        for i in 1..=128 {
            let name = format!("{}-{i:05}-of-00128.gguf", "x".repeat(150));
            assert_eq!(name.len(), 170);
            let path = stage.dir.join(name);
            stage
                .register(&path, &File::create_new(&path).unwrap())
                .unwrap();
        }
        let record = stage.dir.with_extension(EXT);
        assert_eq!(fs::metadata(&record).unwrap().len(), LIMIT as u64);
        drop(stage.journal.take());
        recover(root.path(), None);
        assert!(!record.exists());
        assert!(!stage.dir.exists());
    }

    #[test]
    fn cleanup_and_recovery_keep_the_only_remaining_link() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("original.gguf");
        fs::write(&original, b"only copy").unwrap();
        let mut stage = Workspace::new(root.path()).unwrap();
        let alias = stage.dir.join("test.gguf");
        fs::hard_link(&original, &alias).unwrap();
        stage
            .register_alias(&alias, File::open(&original).unwrap())
            .unwrap();
        fs::remove_file(&original).unwrap();
        drop(stage);
        recover(root.path(), None);
        assert_eq!(fs::read(alias).unwrap(), b"only copy");
    }

    #[test]
    fn replacing_a_live_alias_cannot_authorize_deleting_its_replacement() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("original.gguf");
        fs::write(&original, b"private").unwrap();
        let mut stage = Workspace::new(root.path()).unwrap();
        let alias = stage.dir.join("test.gguf");
        fs::hard_link(&original, &alias).unwrap();
        stage
            .register_alias(&alias, File::open(&original).unwrap())
            .unwrap();
        fs::remove_file(&alias).unwrap();
        fs::write(&alias, b"replacement").unwrap();
        drop(stage);
        recover(root.path(), None);
        assert_eq!(fs::read(&alias).unwrap(), b"replacement");
        assert_eq!(fs::read(original).unwrap(), b"private");
    }

    #[test]
    fn even_the_original_shard_cannot_be_removed_from_a_replacement_directory() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let path = interrupted(root);
        let dir = path.parent().unwrap();
        let moved = root.join("moved");
        fs::rename(dir, &moved).unwrap();
        fs::create_dir(dir).unwrap();
        fs::rename(moved.join(path.file_name().unwrap()), &path).unwrap();
        recover(root, None);
        assert_eq!(fs::read(path).unwrap(), b"partial");
    }

    #[cfg(unix)]
    #[test]
    fn a_redirected_journal_cannot_authorize_recovery() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let path = interrupted(root);
        let record = path.parent().unwrap().with_extension(EXT);
        let moved = root.join("moved");
        fs::rename(&record, &moved).unwrap();
        std::os::unix::fs::symlink(&moved, &record).unwrap();
        recover(root, None);
        assert_eq!(fs::read(path).unwrap(), b"partial");
        assert!(record.is_symlink());
    }

    #[test]
    fn a_replaced_record_cannot_claim_an_existing_workspace() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let path = interrupted(root);
        let journal = path.parent().unwrap().with_extension(EXT);
        fs::rename(&journal, root.join("previous")).unwrap();
        fs::copy(root.join("previous"), &journal).unwrap();
        recover(root, None);
        assert_eq!(fs::read(path).unwrap(), b"partial");
    }

    #[test]
    fn cancelled_jobs_skip_staging_but_a_low_space_refusal_still_recovers_old_copies() {
        use crate::library::{Access, Catalog, Library, Source};
        use std::sync::atomic::AtomicBool;
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let _lease = crate::session::lease(root).unwrap();
        let path = interrupted(root);
        let mut model = Catalog::bundled().unwrap().get("q4-35").unwrap().clone();
        // Force a low-space quote without allocating or copying large files.
        model.files[0].bytes = 1 << 60;
        let sources = model
            .files
            .iter()
            .map(|part| Source {
                path: root.join(&part.source),
                access: Access::Copy,
            })
            .collect::<Vec<_>>();
        let lib = Library {
            root: root.to_owned(),
            locations: vec![],
            found: [(model.id.clone(), sources)].into(),
        };
        let error = |cancelled| {
            lib.prepare(
                &model,
                model.bytes(),
                &AtomicBool::new(cancelled),
                &|_, _| {},
            )
            .err()
            .unwrap()
            .to_string()
        };
        assert!(error(true).contains("Cancelled"));
        assert!(path.exists());
        assert!(error(false).contains("free space"));
        assert!(!path.exists());
        assert!(pending(root).is_empty());
    }

    #[test]
    fn refresh_is_read_only_when_idle_and_the_worker_can_reuse_its_lease() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        recover(root, None);
        assert!(!root.join("inference.lock").exists());
        let lease = crate::session::lease(root).unwrap();
        let path = interrupted(root);
        // A competing refresh must not delete an in-use workspace.
        recover(root, None);
        assert!(path.exists());
        recover(root, Some(&lease));
        assert!(!path.parent().unwrap().exists());
        assert!(crate::session::lease(root).is_err());
    }

    #[test]
    fn recovery_needs_the_profile_lease_and_the_original_file() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let lease = crate::session::lease(root).unwrap();
        let path = interrupted(root);
        recover(root, None);
        assert_eq!(fs::read(&path).unwrap(), b"partial");
        drop(lease);
        recover(root, None);
        assert!(!path.parent().unwrap().exists());
        assert!(!path.parent().unwrap().with_extension(EXT).exists());

        let path = interrupted(root);
        fs::rename(&path, root.join("moved")).unwrap();
        fs::write(&path, b"other").unwrap();
        recover(root, None);
        assert_eq!(fs::read(path).unwrap(), b"other");
    }

    #[cfg(unix)]
    #[test]
    fn a_redirected_stage_cannot_remove_the_original_shard() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let path = interrupted(root);
        let dir = path.parent().unwrap();
        let moved = root.join("elsewhere");
        fs::rename(dir, &moved).unwrap();
        std::os::unix::fs::symlink(&moved, dir).unwrap();
        recover(root, None);
        assert_eq!(fs::read(path).unwrap(), b"partial");
    }
}
