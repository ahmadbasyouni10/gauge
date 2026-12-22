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

#[cfg(unix)]
#[test]
fn a_program_starting_elsewhere_cannot_keep_a_finished_download_locked() -> Result<()> {
    let (_artifact, _root, _dest, part) = fixture();
    let held = partial(&part)?;
    // What a new process holds for the instant before it runs its own code.
    let _copy = held.try_clone()?;
    drop(held);
    partial(&part)?;
    Ok(())
}

#[test]
fn a_disk_that_fills_mid_transfer_keeps_a_resumable_part_and_never_a_model() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    // Save what still fits, then fail as a full disk does.
    let fill = |fits: &'static [u8], expected: u64, rest: &'static [u8]| {
        let error = transfer(
            &artifact,
            &dest,
            &cancel,
            &|_, _| {},
            |offset| {
                assert_eq!(offset, expected);
                Ok(stream(offset, rest))
            },
            |file, _| {
                file.write_all(fits)?;
                Err(ErrorKind::StorageFull.into())
            },
        )
        .unwrap_err();
        assert_eq!(error.to_string(), UNSAVED);
        assert!(!dest.exists());
    };
    let check = || check_file_in(root.path(), &artifact, &dest, &cancel, &|_, _| {});
    fill(b"a", 0, b"abc");
    fill(b"", 1, b"bc");
    assert_eq!(fs::read(&part)?, b"a");
    assert_eq!(
        planned_file_bytes(root.path(), &dest, 3, &artifact.sha256)?,
        2
    );
    assert!(!check()?);
    download(&artifact, &dest, &cancel, &|_, _| {}, |offset| {
        assert_eq!(offset, 1);
        Ok(stream(offset, b"bc"))
    })?;
    assert_eq!(fs::read(&dest)?, b"abc");
    assert!(!part.exists());

    // A full disk can keep the length but lose the bytes. Even a part of the
    // right size must fail its hash and start again.
    fs::remove_file(&dest)?;
    fill(b"\0\0\0", 0, b"abc");
    assert!(check().unwrap_err().is::<crate::TransferError>());
    assert!(!dest.exists());
    assert_eq!(part.metadata()?.len(), 0);
    download(&artifact, &dest, &cancel, &|_, _| {}, |offset| {
        assert_eq!(offset, 0);
        Ok(stream(offset, b"abc"))
    })?;
    assert_eq!(fs::read(&dest)?, b"abc");
    Ok(())
}

// Blocks after the first bytes are on disk, until its process is killed.
struct Stalled(bool);

impl Read for Stalled {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if !self.0 {
            self.0 = true;
            buf[..2].copy_from_slice(b"ab");
            return Ok(2);
        }
        fs::write(std::env::var_os("GAUGE_TEST_READY").unwrap(), [])?;
        std::thread::sleep(Duration::from_secs(30));
        Ok(0)
    }
}

#[test]
#[ignore = "helper invoked as a subprocess by the force-quit test"]
fn downloader() {
    let Some(dest) = std::env::var_os("GAUGE_TEST_DEST") else {
        return;
    };
    let (artifact, ..) = fixture();
    let _ = download(
        &artifact,
        Path::new(&dest),
        &AtomicBool::new(false),
        &|_, _| {},
        |offset| Ok((offset, Box::new(Stalled(false)))),
    );
}

#[test]
fn a_force_quit_mid_transfer_releases_the_part_and_resumes() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let ready = root.path().join("ready");
    let mut owner = std::process::Command::new(std::env::current_exe()?)
        .args(["--exact", "download::tests::downloader", "--ignored"])
        .env("GAUGE_TEST_DEST", &dest)
        .env("GAUGE_TEST_READY", &ready)
        .stdout(std::process::Stdio::null())
        .spawn()?;
    let start = Instant::now();
    while !ready.exists() && start.elapsed() < Duration::from_secs(20) {
        std::thread::sleep(Duration::from_millis(20));
    }
    let blocked = download(&artifact, &dest, &cancel, &|_, _| {}, never);
    owner.kill()?;
    owner.wait()?;
    assert_eq!(
        blocked.unwrap_err().to_string(),
        "This download is already in use."
    );
    // Windows can release a dead process's file locks a moment later.
    let start = Instant::now();
    while partial(&part).is_err() {
        assert!(start.elapsed() < Duration::from_secs(20));
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(!dest.exists());
    assert_eq!(fs::read(&part)?, b"ab");
    download(&artifact, &dest, &cancel, &|_, _| {}, |offset| {
        assert_eq!(offset, 2);
        Ok(stream(offset, b"c"))
    })?;
    assert_eq!(fs::read(&dest)?, b"abc");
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

#[test]
fn local_check_never_fetches_or_creates_a_missing_shard_and_publishes_only_verified_parts()
-> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let checked = Cell::new(0);
    let inspect = || {
        check_file_in(root.path(), &artifact, &dest, &cancel, &|n, _| {
            checked.set(n)
        })
    };
    assert!(!inspect()?);
    assert!(!part.exists() && !dest.exists());
    fs::write(&part, b"ab")?;
    assert!(!inspect()?);
    assert_eq!(checked.get(), 0);
    assert_eq!(fs::read(&part)?, b"ab");
    fs::write(&part, b"bad")?;
    assert!(inspect().unwrap_err().is::<crate::TransferError>());
    assert_eq!(part.metadata()?.len(), 0);
    assert!(!dest.exists());

    fs::write(&part, b"abc")?;
    let result = check_file_in(root.path(), &artifact, &dest, &cancel, &|_, _| {
        cancel.store(true, Ordering::Relaxed)
    });
    assert!(result.is_err());
    assert_eq!(fs::read(&part)?, b"abc");
    assert!(!dest.exists());
    cancel.store(false, Ordering::Relaxed);
    assert!(inspect()?);
    assert!(!part.exists());
    assert_eq!(fs::read(&dest)?, b"abc");
    checked.set(0);
    assert!(inspect()?);
    assert_eq!(checked.get(), 3);
    fs::write(&dest, b"bad")?;
    assert_eq!(
        planned_file_bytes(root.path(), &dest, 3, &artifact.sha256)?,
        0
    );
    assert!(inspect().unwrap_err().is::<crate::ExistingFileMismatch>());
    assert_eq!(fs::read(&dest)?, b"bad");
    Ok(())
}

#[test]
fn only_published_destinations_can_be_shared_or_read_only() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let inspect = || check_file_in(root.path(), &artifact, &dest, &cancel, &|_, _| {});
    let quote = || planned_file_bytes(root.path(), &dest, 3, &artifact.sha256);
    let user = root.path().join("my-copy");
    fs::write(&user, b"abc")?;
    fs::hard_link(&user, &part)?;
    assert!(quote().is_err());
    assert!(inspect().unwrap_err().is::<crate::ExistingFileMismatch>());
    fs::rename(&part, &dest)?;
    let permissions = user.metadata()?.permissions();
    let mut read_only = permissions.clone();
    read_only.set_readonly(true);
    fs::set_permissions(&user, read_only)?;
    assert_eq!(quote()?, 0);
    assert!(inspect()?);
    download(&artifact, &dest, &cancel, &|_, _| {}, never)?;
    assert_eq!(fs::read(&user)?, b"abc");
    fs::set_permissions(&user, permissions)?;
    Ok(())
}

#[test]
fn entire_local_check_refuses_wrong_length_or_occupied_partial_paths() -> Result<()> {
    let (artifact, root, dest, part) = fixture();
    let cancel = AtomicBool::new(false);
    let rejected = || {
        let quote = planned_file_bytes(root.path(), &dest, 3, &artifact.sha256);
        assert!(quote.unwrap_err().is::<crate::ExistingFileMismatch>());
        let result = check_file_in(root.path(), &artifact, &dest, &cancel, &|_, _| panic!());
        assert!(result.unwrap_err().is::<crate::ExistingFileMismatch>());
    };
    fs::create_dir(&part)?;
    rejected();
    fs::remove_dir(&part)?;
    fs::write(&part, b"oversized")?;
    rejected();
    assert_eq!(fs::read(&part)?, b"oversized");
    fs::write(&part, b"abc")?;
    let lock = partial(&part)?;
    rejected();
    drop(lock);
    fs::write(&dest, b"x")?;
    rejected();
    assert_eq!(fs::read(&part)?, b"abc");
    assert_eq!(fs::read(&dest)?, b"x");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_path_changed_during_the_hash_cannot_supply_a_verified_shard() -> Result<()> {
    for published in [true, false] {
        let (artifact, root, dest, part) = fixture();
        let path = if published { &dest } else { &part };
        fs::write(path, b"abc")?;
        let changed = Cell::new(false);
        let result = check_file_in(
            root.path(),
            &artifact,
            &dest,
            &AtomicBool::new(false),
            &|done, _| {
                if done == 3 && !changed.replace(true) {
                    fs::rename(path, root.path().join("previous")).unwrap();
                    fs::write(path, b"bad").unwrap();
                }
            },
        );
        assert!(changed.get());
        assert!(result.unwrap_err().is::<crate::ExistingFileMismatch>());
        assert_eq!(fs::read(path)?, b"bad");
        assert_eq!(dest.exists(), published);
    }
    Ok(())
}
