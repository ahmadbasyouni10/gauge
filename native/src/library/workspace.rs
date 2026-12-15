//! One private split workspace at a time under the profile lease. A process
//! kill can skip Drop, so journal each new file before writing model bytes.
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

pub(super) const PREFIX: &str = ".gauge-split-";
const RECORD: &str = ".gauge-split-v1.pending";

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

fn identity(file: &File) -> Result<(u64, u64)> {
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

pub(super) struct Workspace {
    pub dir: PathBuf,
    journal: Option<File>,
}

impl Workspace {
    pub fn new(root: &Path) -> Result<Self> {
        ensure!(ordinary(root)?.is_dir(), "Choose a regular profile folder.");
        let mut stage = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            stage.permissions(fs::Permissions::from_mode(0o700));
        }
        let temp = stage.prefix(PREFIX).rand_bytes(16).tempdir_in(root)?;
        let mut journal = File::create_new(root.join(RECORD))
            .context("Check the pending split files in the Gauge profile before trying again.")?;
        let folder = temp.path().file_name().unwrap().to_string_lossy();
        let proof = seal(&journal, &journal, temp.path())?;
        writeln!(journal, "{proof} {folder}")?;
        Ok(Self {
            dir: temp.keep(),
            journal: Some(journal),
        })
    }

    pub fn register(&self, path: &Path, file: &File) -> Result<()> {
        ensure!(ordinary(path)?.is_file(), "Expected a regular model file.");
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .context("Invalid shard name.")?;
        let mut journal = self.journal.as_ref().unwrap();
        let proof = seal(journal, file, path)?;
        writeln!(journal, "{proof} {name}")?;
        journal.sync_data()?;
        Ok(())
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        if let Some(journal) = self.journal.take()
            && let Some(root) = self.dir.parent()
        {
            drop(journal);
            let _ = reclaim(root);
        }
    }
}

// Never scan linked libraries or remove a directory recursively. If a path
// was changed or the record is damaged, leave it for manual recovery.
fn reclaim(root: &Path) -> Result<()> {
    let path = root.join(RECORD);
    ensure!(
        ordinary(root)?.is_dir() && ordinary(&path)?.is_file(),
        "Unexpected profile layout."
    );
    let journal = File::open(&path)?;
    let mut text = String::new();
    (&journal).take(32 * 1024 + 1).read_to_string(&mut text)?;
    ensure!(
        text.len() <= 32 * 1024 && text.ends_with('\n'),
        "Incomplete split record."
    );
    let mut lines = text.lines();
    let (proof, folder) = lines
        .next()
        .and_then(|line| line.split_once(' '))
        .context("Missing split directory.")?;
    ensure!(
        folder
            .strip_prefix(PREFIX)
            .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_alphanumeric())),
        "Unexpected split directory."
    );
    let dir = root.join(folder);
    ensure!(
        seal(&journal, &journal, &dir)? == proof && ordinary(&dir)?.is_dir(),
        "Unexpected split folder."
    );
    let mut owned = Vec::new();
    for line in lines {
        let (proof, name) = line.split_once(' ').context("Invalid split record.")?;
        ensure!(
            name.ends_with(".gguf")
                && name.len() <= 170
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b)),
            "Unexpected split path."
        );
        let file = dir.join(name);
        match ordinary(&file) {
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            data => ensure!(data?.is_file(), "Unexpected split file."),
        }
        ensure!(
            seal(&journal, &File::open(&file)?, &file)? == proof,
            "Split file changed."
        );
        owned.push(file);
    }
    for file in owned {
        fs::remove_file(file)?;
    }
    fs::remove_dir(dir)?;
    drop(journal);
    fs::remove_file(path)?;
    Ok(())
}

pub(super) fn recover(root: &Path) {
    if ordinary(root).is_ok_and(|m| m.is_dir())
        && ordinary(&root.join(RECORD)).is_ok_and(|m| m.is_file())
        && let Ok(_lease) = crate::session::lease(root)
    {
        let _ = reclaim(root);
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
    fn a_replaced_record_cannot_claim_an_existing_workspace() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let path = interrupted(root);
        let journal = root.join(RECORD);
        fs::rename(&journal, root.join("previous")).unwrap();
        fs::copy(root.join("previous"), &journal).unwrap();
        recover(root);
        assert_eq!(fs::read(path).unwrap(), b"partial");
    }

    #[test]
    fn recovery_needs_the_profile_lease_and_the_original_file() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let lease = crate::session::lease(root).unwrap();
        let path = interrupted(root);
        recover(root);
        assert_eq!(fs::read(&path).unwrap(), b"partial");
        drop(lease);
        recover(root);
        assert!(!path.parent().unwrap().exists());
        assert!(!root.join(RECORD).exists());

        let path = interrupted(root);
        fs::rename(&path, root.join("moved")).unwrap();
        fs::write(&path, b"other").unwrap();
        recover(root);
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
        recover(root);
        assert_eq!(fs::read(path).unwrap(), b"partial");
    }
}
