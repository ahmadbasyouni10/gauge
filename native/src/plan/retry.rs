//! Synthetic disk readings and two tiny shards. No device probes or network.
use super::*;
use crate::session::{Job, Offer, lease};
use gauge_acquire::{Artifact, ensure_file_in, runtime_storage_bytes};
use sha2::{Digest, Sha256};
use std::{fs, sync::atomic::AtomicBool};

fn split() -> Result<Catalog> {
    let mut cat = Catalog::bundled()?;
    cat.models.retain(|m| m.id == "q4-35");
    for (i, part) in cat.models[0].files.iter_mut().enumerate() {
        part.bytes = 64;
        part.sha256 = format!("{:x}", Sha256::digest([i as u8; 64]));
    }
    cat.validate()?;
    Ok(cat)
}

fn quote(root: &Path, cat: &Catalog, disk_available: Option<u64>) -> Result<Home> {
    let machine = Machine {
        platform: "fixture".into(),
        arch: "x86_64".into(),
        at: 10,
        unavailable: false,
        cpu: "Fixture CPU".into(),
        threads: 8,
        gpus: vec![],
        unified: false,
        ram_total: 16 * GIB,
        ram_available: Some(12 * GIB),
        disk_available,
        apps: vec![],
        apps_known: true,
        busy: false,
    };
    let lib = Library::from_dirs(root, vec![root.join("models")], &[], cat);
    let choices = Choices {
        selected: Some(cat.models[0].id.clone()),
        ..Choices::default()
    };
    choose(machine, cat, &lib, vec![], &choices)
}

#[test]
fn retry_requires_only_remaining_space_but_keeps_full_consent_and_rechecks_under_lease()
-> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let cat = split()?;
    let model = &cat.models[0];
    let dir = root.join("models").join(&model.id);
    let fixed = runtime_storage_bytes("cpu")? + 64 * MIB;
    let available = Some(fixed + 20);
    let cold = quote(root, &cat, available)?;
    assert_eq!(cold.setup.disk_needed, fixed + 128);
    assert_eq!(cold.setup.blocked.as_deref(), Some("disk"));
    assert!(!dir.exists());

    fs::create_dir_all(&dir)?;
    fs::write(dir.join(&model.files[0].name), [0; 64])?;
    let partial = dir.join(format!(".gauge-{}.part", model.files[1].sha256));
    fs::write(&partial, [1; 44])?;
    let retry = quote(root, &cat, available)?;
    assert!(!retry.setup.installed);
    assert_eq!(retry.setup.disk_needed, fixed + 20);
    assert_eq!(retry.setup.resumable_bytes, 108);
    assert_eq!(retry.setup.blocked, None);
    let offer = Offer::from_home(&retry, Job::Test);
    let consent = serde_json::to_value(&offer)?;
    assert_eq!(consent["modelBytes"], model.bytes());
    assert_eq!(consent["diskNeeded"], fixed + 20);
    assert_eq!(consent["runtimeBytes"], runtime_plan(root, "cpu")?.bytes);

    let _lease = lease(root)?;
    offer.check(&quote(root, &cat, available)?)?;
    for (disk, reason) in [(Some(fixed + 19), "disk"), (None, "diskUnknown")] {
        let h = quote(root, &cat, disk)?;
        assert_eq!(h.setup.blocked.as_deref(), Some(reason));
        assert!(offer.check(&h).is_err());
    }
    fs::rename(&partial, dir.join("unrelated.part"))?;
    let changed = quote(root, &cat, available)?;
    assert_eq!(changed.setup.disk_needed, fixed + 64);
    assert!(offer.check(&changed).is_err());
    // Extra disk use needs a fresh quote even if it would fit.
    let room = quote(root, &cat, Some(fixed + 128))?;
    assert_eq!(room.setup.blocked, None);
    assert!(offer.check(&room).is_err());

    // A cancellation after the last write still owes verification of both
    // files. Publishing the second one offline makes the set discoverable.
    fs::write(&partial, [1; 64])?;
    let full = quote(root, &cat, Some(fixed))?;
    assert_eq!(full.setup.disk_needed, fixed);
    assert_eq!(full.setup.model_bytes, model.bytes());
    offer.check(&full)?;
    for part in &model.files {
        let asset = Artifact {
            url: model.url(part),
            bytes: part.bytes,
            sha256: part.sha256.clone(),
        };
        ensure_file_in(
            root,
            &asset,
            &dir.join(&part.name),
            &AtomicBool::new(false),
            &|_, _| {},
        )?;
    }
    let complete = quote(root, &cat, Some(fixed))?;
    assert!(complete.setup.installed);
    assert_eq!(complete.setup.model_bytes, 0);
    assert_eq!(complete.setup.resumable_bytes, 0);
    assert_eq!(complete.setup.disk_needed, fixed);
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_link_above_the_model_folder_cannot_authorize_an_off_directory_partial() -> Result<()> {
    let app = tempfile::tempdir()?;
    let user = tempfile::tempdir()?;
    let cat = split()?;
    let model = &cat.models[0];
    let first = &model.files[0];
    let dir = user.path().join(&model.id);
    fs::create_dir(&dir)?;
    let part = dir.join(format!(".gauge-{}.part", first.sha256));
    fs::write(&part, [0; 64])?;
    let models = app.path().join("models");
    std::os::unix::fs::symlink(user.path(), &models)?;
    let required = runtime_storage_bytes("cpu")? + 64 * MIB + model.bytes();
    let h = quote(app.path(), &cat, Some(required - 1))?;
    assert_eq!(h.setup.disk_needed, required);
    assert_eq!(h.setup.blocked.as_deref(), Some("modelCopy"));
    assert!(
        Offer::from_home(&h, Job::Test)
            .check(&h)
            .unwrap_err()
            .is::<crate::library::ModelMismatch>()
    );
    let artifact = Artifact {
        url: model.url(first),
        bytes: first.bytes,
        sha256: first.sha256.clone(),
    };
    let dest = models.join(&model.id).join(&first.name);
    let error = ensure_file_in(
        app.path(),
        &artifact,
        &dest,
        &AtomicBool::new(false),
        &|_, _| panic!(),
    )
    .unwrap_err();
    assert!(error.to_string().contains("without links"));
    assert_eq!(fs::read(part)?, [0; 64]);
    assert!(!dest.exists());
    Ok(())
}

#[test]
fn a_conflicting_second_shard_blocks_the_offer_before_disk_or_the_first_download() -> Result<()> {
    let app = tempfile::tempdir()?;
    let root = app.path();
    let mut cat = Catalog::bundled()?;
    cat.models.retain(|m| m.id == "q4-35");
    let model = &cat.models[0];
    let dir = root.join("models").join(&model.id);
    let first = dir.join(&model.files[0].name);
    let second = dir.join(&model.files[1].name);
    // Use the published sizes. Only the conflict needs bytes on disk.
    let seed = quote(root, &cat, None)?;
    let large_host = |disk| {
        let mut machine = seed.machine.clone();
        machine.ram_total = 128 * GIB;
        machine.ram_available = Some(96 * GIB);
        machine.disk_available = disk;
        let lib = Library::from_dirs(root, vec![root.join("models")], &[], &cat);
        choose(machine, &cat, &lib, vec![], &seed.choices)
    };
    let original = large_host(Some(64 * GIB))?;
    assert_eq!(original.setup.blocked, None);
    let offer = Offer::from_home(&original, Job::Test);
    fs::create_dir_all(&dir)?;
    fs::write(&second, b"x")?;
    let _lock = lease(root)?;
    for free in [Some(64 * GIB), Some(0), None] {
        let blocked = large_host(free)?;
        assert_eq!(blocked.setup.blocked.as_deref(), Some("modelCopy"));
        assert_eq!(blocked.fits, 0);
        assert!(offer.check(&blocked).is_err());
    }
    assert!(!first.exists());
    assert_eq!(fs::read(&second)?, b"x");
    assert!(!root.join("runtimes").exists());

    // Placement problems keep their own explanation.
    let memory = quote(root, &cat, Some(0))?;
    assert_eq!(memory.setup.blocked.as_deref(), Some("memory"));
    Ok(())
}

#[test]
fn a_later_shard_of_the_right_size_still_needs_verification_under_the_lease() -> Result<()> {
    let app = tempfile::tempdir()?;
    let root = app.path();
    let cat = split()?;
    let model = &cat.models[0];
    let dir = root.join("models").join(&model.id);
    fs::create_dir_all(&dir)?;
    let first = dir.join(&model.files[0].name);
    let second = dir.join(&model.files[1].name);
    fs::write(&second, [99; 64])?;
    let h = quote(root, &cat, Some(GIB))?;
    assert_eq!(h.setup.blocked, None);
    assert_eq!(h.setup.model_bytes, model.bytes());
    assert_eq!(
        h.setup.disk_needed,
        runtime_storage_bytes("cpu")? + 64 * MIB + 64
    );
    let _lock = lease(root)?;
    for (i, part) in model.files.iter().enumerate() {
        let asset = Artifact {
            url: model.url(part),
            bytes: part.bytes,
            sha256: part.sha256.clone(),
        };
        let outcome = gauge_acquire::check_file_in(
            root,
            &asset,
            &dir.join(&part.name),
            &AtomicBool::new(false),
            &|_, _| {},
        );
        if i == 0 {
            assert!(!outcome?);
        } else {
            assert!(
                outcome
                    .unwrap_err()
                    .is::<gauge_acquire::ExistingFileMismatch>()
            );
        }
    }
    assert!(!first.exists());
    assert_eq!(fs::read(&second)?, [99; 64]);
    Ok(())
}

#[cfg(unix)]
#[test]
fn even_a_complete_managed_set_cannot_hide_a_linked_parent() -> Result<()> {
    let app = tempfile::tempdir()?;
    let user = tempfile::tempdir()?;
    let cat = split()?;
    let model = &cat.models[0];
    let dir = user.path().join(&model.id);
    fs::create_dir(&dir)?;
    for (i, part) in model.files.iter().enumerate() {
        fs::write(dir.join(&part.name), [i as u8; 64])?;
    }
    std::os::unix::fs::symlink(user.path(), app.path().join("models"))?;
    let h = quote(app.path(), &cat, Some(GIB))?;
    assert!(h.setup.installed);
    assert_eq!(h.setup.blocked.as_deref(), Some("modelCopy"));

    let chosen = app.path().join("selected");
    std::os::unix::fs::symlink(&dir, &chosen)?;
    let external = Library::from_dirs(app.path(), vec![chosen], &[], &cat);
    let repaired = choose(h.machine, &cat, &external, vec![], &h.choices)?;
    assert!(repaired.setup.installed);
    assert_eq!(repaired.setup.blocked, None);
    Ok(())
}
