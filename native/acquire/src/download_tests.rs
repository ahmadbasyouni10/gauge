use super::*;
use std::{cell::Cell, io::Cursor, path::PathBuf, sync::atomic::Ordering};
use tempfile::{TempDir, tempdir};

fn fixture() -> (Artifact, TempDir, PathBuf, PathBuf) {
    let artifact = Artifact {
        url: "https://huggingface.co/example/model/resolve/revision/example.gguf".into(),
        bytes: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
    };
    let root = tempdir().unwrap();
    let dest = root.path().join("ملف 例.gguf");
    let part = root.path().join(format!(".gauge-{}.part", artifact.sha256));
    (artifact, root, dest, part)
}

fn stream(offset: u64, bytes: &'static [u8]) -> (u64, Box<dyn Read>) {
    (offset, Box::new(Cursor::new(bytes)))
}

fn never(_: u64) -> Result<(u64, Box<dyn Read>)> {
    panic!("This path must not open the network")
}

#[cfg(unix)]
#[test]
fn private_storage_only_sets_permissions_on_new_directories() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let root = tempdir()?;
    let existing = root.path().join("existing");
    fs::create_dir(&existing)?;
    fs::set_permissions(&existing, fs::Permissions::from_mode(0o750))?;
    let fresh = existing.join("new");
    owned_dir(&existing)?;
    owned_dir(&fresh)?;
    assert_eq!(existing.metadata()?.permissions().mode() & 0o777, 0o750);
    assert_eq!(fresh.metadata()?.permissions().mode() & 0o077, 0);
    Ok(())
}

#[test]
fn hash_known_value_and_detect_change() -> Result<()> {
    let (artifact, _root, dest, _) = fixture();
    let cancel = AtomicBool::new(false);
    fs::write(&dest, b"abc")?;
    let last = Cell::new(0);
    let digest = hash_file(&dest, &cancel, &|done, total| {
        assert_eq!(total, 3);
        last.set(done);
    })?;
    assert_eq!(digest, artifact.sha256);
    assert_eq!(last.get(), 3);
    let changed = hash_file(&dest, &cancel, &|done, _| {
        if done != 0 {
            fs::write(&dest, b"abcd").unwrap();
        }
    });
    assert!(changed.is_err());
    let cancelled = hash_file(&dest, &cancel, &|_, _| {
        cancel.store(true, Ordering::Relaxed)
    });
    assert!(cancelled.is_err());
    Ok(())
}

#[test]
fn interruption_then_resume_and_verified_offline_reuse() -> Result<()> {
    let (mut artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let progress = |_, _| {};
    let short = download(&artifact, &dest, &cancel, &progress, |offset| {
        Ok(stream(offset, b"ab"))
    });
    assert!(short.unwrap_err().is::<crate::TransferError>());
    assert!(!dest.exists());
    assert_eq!(fs::read(&part)?, b"ab");
    assert_eq!(
        file_storage_bytes(root.path(), &dest, 3, &artifact.sha256),
        1
    );
    download(&artifact, &dest, &cancel, &progress, |offset| {
        assert_eq!(offset, 2);
        Ok(stream(offset, b"c"))
    })?;
    assert_eq!(fs::read(&dest)?, b"abc");
    assert!(!part.exists());
    artifact.sha256.make_ascii_uppercase();
    assert_eq!(
        file_storage_bytes(root.path(), &dest, 3, &artifact.sha256),
        0
    );
    download(&artifact, &dest, &cancel, &progress, never)?;
    Ok(())
}

#[test]
fn only_an_unambiguous_ordinary_file_can_reduce_disk_space() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let needed = || file_storage_bytes(root.path(), &dest, artifact.bytes, &artifact.sha256);
    assert_eq!(needed(), 3);
    assert!(!part.exists());
    fs::create_dir(&part)?;
    assert_eq!(needed(), 3);
    fs::remove_dir(&part)?;
    fs::write(&part, b"abcd")?;
    assert_eq!(needed(), 3);
    assert!(download(&artifact, &dest, &AtomicBool::new(false), &|_, _| {}, never).is_err());
    assert_eq!(fs::read(&part)?, b"abcd");
    fs::write(&part, b"ab")?;
    let other = root.path().join("user");
    fs::hard_link(&part, &other)?;
    assert_eq!(needed(), 3);
    fs::remove_file(&other)?;
    assert_eq!(needed(), 1);
    let permissions = part.metadata()?.permissions();
    let mut read_only = permissions.clone();
    read_only.set_readonly(true);
    fs::set_permissions(&part, read_only)?;
    assert_eq!(needed(), 3);
    fs::set_permissions(&part, permissions)?;
    assert_eq!(
        file_storage_bytes(root.path(), &dest, 3, &"0".repeat(64)),
        3
    );
    assert_eq!(file_storage_bytes(root.path(), &dest, 3, "../bad"), 3);
    fs::write(&dest, b"a")?;
    assert_eq!(needed(), 3); // A conflicting destination hides the part.
    let rejected =
        || download(&artifact, &dest, &AtomicBool::new(false), &|_, _| {}, never).unwrap_err();
    assert!(rejected().is::<crate::ExistingFileMismatch>());
    fs::write(&dest, b"bad")?;
    assert_eq!(needed(), 0); // Space only. Still verify before use.
    assert!(rejected().is::<crate::ExistingFileMismatch>());
    fs::hard_link(&dest, &other)?;
    assert_eq!(needed(), 3);
    assert_eq!(fs::read(&dest)?, b"bad");
    assert_eq!(fs::read(&part)?, b"ab");
    Ok(())
}

#[test]
fn a_matching_partial_outside_the_storage_root_is_never_touched() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let app = root.path().join("app");
    fs::create_dir(&app)?;
    fs::write(&part, b"abc")?;
    for path in [app.join("..").join(dest.file_name().unwrap()), dest.clone()] {
        assert_eq!(file_storage_bytes(&app, &path, 3, &artifact.sha256), 3);
        assert!(
            ensure_file_in(
                &app,
                &artifact,
                &path,
                &AtomicBool::new(false),
                &|_, _| panic!()
            )
            .is_err()
        );
    }
    assert_eq!(fs::read(&part)?, b"abc");
    assert!(!dest.exists());
    Ok(())
}

#[test]
fn cancellation_can_resume_even_after_the_last_write() -> Result<()> {
    let (artifact, _root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let result = download(
        &artifact,
        &dest,
        &cancel,
        &|n, _| {
            if n == 3 {
                cancel.store(true, Ordering::Relaxed);
            }
        },
        |offset| Ok(stream(offset, b"abc")),
    );
    assert!(result.is_err());
    assert!(!dest.exists());
    assert_eq!(fs::read(&part)?, b"abc");
    cancel.store(false, Ordering::Relaxed);
    download(&artifact, &dest, &cancel, &|_, _| {}, never)?;
    assert_eq!(fs::read(&dest)?, b"abc");
    Ok(())
}

#[test]
fn ignored_range_restarts_without_duplicating_prefix() -> Result<()> {
    let (artifact, _root, dest, part) = fixture();
    fs::write(&part, b"ab")?;
    download(
        &artifact,
        &dest,
        &AtomicBool::new(false),
        &|_, _| {},
        |offset| {
            assert_eq!(offset, 2);
            Ok(stream(0, b"abc"))
        },
    )?;
    assert_eq!(fs::read(&dest)?, b"abc");
    Ok(())
}

#[test]
fn corruption_and_oversize_never_reach_destination() -> Result<()> {
    let (artifact, _root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    fs::write(&part, b"x")?;
    assert!(
        download(&artifact, &dest, &cancel, &|_, _| {}, |offset| Ok(stream(
            offset, b"bc"
        )))
        .is_err()
    );
    assert_eq!(part.metadata()?.len(), 0);
    assert!(!dest.exists());
    assert!(
        download(&artifact, &dest, &cancel, &|_, _| {}, |offset| Ok(stream(
            offset, b"abcd"
        )))
        .is_err()
    );
    assert!(!dest.exists());
    download(&artifact, &dest, &cancel, &|_, _| {}, |offset| {
        Ok(stream(offset, b"abc"))
    })?;
    assert_eq!(fs::read(&dest)?, b"abc");
    Ok(())
}

#[test]
fn no_clobber_before_and_during_download() -> Result<()> {
    let (artifact, _root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let result = download(&artifact, &dest, &cancel, &|_, _| {}, |offset| {
        fs::write(&dest, b"own")?;
        Ok(stream(offset, b"abc"))
    });
    assert!(result.is_err());
    assert_eq!(fs::read(&dest)?, b"own");
    assert_eq!(fs::read(&part)?, b"abc");
    assert!(download(&artifact, &dest, &cancel, &|_, _| {}, never).is_err());
    assert_eq!(fs::read(&dest)?, b"own");
    Ok(())
}

#[test]
fn competing_writer_and_hardlinked_part_are_refused() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    fs::write(&part, b"a")?;
    let lock = partial(&part)?;
    assert_eq!(
        file_storage_bytes(root.path(), &dest, 3, &artifact.sha256),
        3
    );
    assert!(download(&artifact, &dest, &cancel, &|_, _| {}, never).is_err());
    drop(lock);
    assert_eq!(
        file_storage_bytes(root.path(), &dest, 3, &artifact.sha256),
        2
    );
    let own = root.path().join("own");
    fs::write(&part, b"own")?;
    fs::hard_link(&part, &own)?;
    assert!(download(&artifact, &dest, &cancel, &|_, _| {}, never).is_err());
    assert_eq!(fs::read(&own)?, b"own");
    Ok(())
}

#[cfg(unix)]
#[test]
fn links_cannot_redirect_writes_but_explicit_read_only_hashes_can_follow_them() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let own = root.path().join("own");
    fs::write(&own, b"abc")?;
    std::os::unix::fs::symlink(&own, &part)?;
    assert_eq!(
        file_storage_bytes(root.path(), &dest, 3, &artifact.sha256),
        3
    );
    assert!(download(&artifact, &dest, &cancel, &|_, _| {}, never).is_err());
    std::os::unix::fs::symlink(&own, &dest)?;
    assert_eq!(
        file_storage_bytes(root.path(), &dest, 3, &artifact.sha256),
        3
    );
    assert!(download(&artifact, &dest, &cancel, &|_, _| {}, never).is_err());
    assert_eq!(fs::read(&own)?, b"abc");
    assert_eq!(hash_file(&dest, &cancel, &|_, _| {})?, artifact.sha256);
    Ok(())
}

#[test]
fn cancelled_bad_manifest_or_full_disk_stops_before_transfer() -> Result<()> {
    let (mut artifact, _root, dest, part) = fixture();
    let cancel = AtomicBool::new(true);
    assert!(download(&artifact, &dest, &cancel, &|_, _| panic!(), never).is_err());
    assert!(!part.exists());
    cancel.store(false, Ordering::Relaxed);
    let digest = artifact.sha256.clone();
    for bad in ["", "abc", &"x".repeat(64)] {
        artifact.sha256 = bad.into();
        assert!(download(&artifact, &dest, &cancel, &|_, _| {}, never).is_err());
    }
    artifact.sha256 = digest;
    artifact.bytes = u64::MAX;
    let err = download(&artifact, &dest, &cancel, &|_, _| {}, never).unwrap_err();
    assert!(err.to_string().contains("disk space"));
    assert!(!dest.exists());
    Ok(())
}
