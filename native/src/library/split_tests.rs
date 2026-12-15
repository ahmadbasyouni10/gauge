use super::*;
use sha2::{Digest, Sha256};
use std::{
    cell::Cell,
    sync::atomic::{AtomicBool, Ordering},
};
use tempfile::TempDir;

// Real split layout and source paths, tiny distinguishable test headers.
fn bytes(n: usize) -> [u8; 64] {
    let mut data = [0; 64];
    data[..4].copy_from_slice(b"GGUF");
    data[4] = 3;
    data[8] = 1;
    data[63] = n as u8;
    data
}

fn fixture() -> (TempDir, Catalog) {
    let root = tempfile::tempdir().unwrap();
    let mut cat = Catalog::bundled().unwrap();
    cat.models.retain(|m| m.id == "q4-35");
    for (i, part) in cat.models[0].files.iter_mut().enumerate() {
        part.bytes = bytes(i).len() as u64;
        part.sha256 = format!("{:x}", Sha256::digest(bytes(i)));
    }
    cat.validate().unwrap();
    (root, cat)
}

fn write(path: &Path, i: usize) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes(i)).unwrap();
}

fn collect(root: &Path, cat: &Catalog) -> Library {
    Library::from_dirs(root, vec![root.join("models")], &[root.join("hub")], cat)
}

fn snapshot(root: &Path, m: &Variant) -> PathBuf {
    root.join("hub")
        .join(format!("models--{}", m.repo.replace('/', "--")))
        .join("snapshots")
        .join(&m.revision)
}

fn sources(root: &Path, m: &Variant) -> Vec<PathBuf> {
    let dir = snapshot(root, m);
    m.files
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let file = dir.join(&p.source);
            write(&file, i);
            file
        })
        .collect()
}

fn no_stage(root: &Path) -> bool {
    !children(root, 1024).iter().any(|path| {
        path.file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with(workspace::PREFIX)
    })
}

#[test]
fn choosing_a_new_copy_survives_reopening_without_promoting_a_runtime() {
    use crate::history::History;

    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let mut cat = Catalog::bundled().unwrap();
    cat.models.retain(|m| m.id == "q35-9");
    let part = &mut cat.models[0].files[0];
    part.bytes = bytes(0).len() as u64;
    part.sha256 = format!("{:x}", Sha256::digest(bytes(0)));
    cat.validate().unwrap();
    let m = &cat.models[0];
    let name = &m.files[0].name;
    let models = root.join("models");
    let bad = models.join(&m.id).join(name);
    let older = root.join("older");
    let chosen = root.join("新しい copy");
    let runtime = root.join("LocalAI");
    write(&bad, 99);
    write(&older.join(name), 98);
    write(&chosen.join(name), 0);
    let scan = || {
        let links = History::open(root).unwrap().links().unwrap();
        Library::from_sources(
            root,
            &links,
            vec![models.clone(), runtime.clone()],
            &[],
            &cat,
        )
    };
    let stop = AtomicBool::new(false);
    let prepare = |lib: &Library| lib.prepare(m, 0, &stop, &|_, _| {});
    let error = prepare(&scan()).err().unwrap();
    assert!(error.is::<ModelMismatch>());
    assert!(error.to_string().contains("Choose another model folder"));
    assert!(error.to_string().contains("gauge link FOLDER"));
    History::open(root).unwrap().link(&older).unwrap();
    assert_eq!(scan().paths(m), [older.join(name)]);
    assert_eq!(Library::count_folder(root, &chosen, &cat), 1);
    History::open(root).unwrap().link(&chosen).unwrap();
    let lib = scan();
    assert_eq!(
        lib.locations,
        [
            models.clone(),
            runtime.clone(),
            older.clone(),
            chosen.clone()
        ]
    );
    assert_eq!(prepare(&lib).unwrap().first, chosen.join(name));
    assert_eq!(fs::read(&bad).unwrap(), bytes(99));
    assert_eq!(fs::read(older.join(name)).unwrap(), bytes(98));
    assert_eq!(fs::read(chosen.join(name)).unwrap(), bytes(0));

    // The folder preference never grants trust to changed contents.
    write(&chosen.join(name), 97);
    assert!(prepare(&lib).err().unwrap().is::<ModelMismatch>());

    // Choosing the first folder again must not promote the other engine.
    History::open(root).unwrap().link(&older).unwrap();
    let reselected = scan();
    assert_eq!(reselected.paths(m), [older.join(name)]);
    assert_eq!(reselected.locations, lib.locations);
}

#[test]
fn chosen_split_set_keeps_its_copy_cost_and_never_borrows_another_shard() {
    let (root, cat) = fixture();
    let root = root.path();
    let m = &cat.models[0];
    let models = root.join("models");
    let chosen = root.join("chosen");
    let child = chosen.join("blobs");
    let other = root.join("other");
    let first = child.join(&m.files[0].sha256);
    let second = child.join(&m.files[1].sha256);
    let scan = || {
        Library::from_sources(
            root,
            &LinkedFolders {
                models: vec![chosen.clone(), other.clone()],
                runtimes: vec![other.clone(), chosen.clone()],
            },
            vec![models.clone()],
            &[],
            &cat,
        )
    };
    write(&first, 0);
    write(&other.join(&m.files[1].sha256), 1);
    assert!(!scan().installed(m));
    for (i, part) in m.files.iter().enumerate() {
        write(&models.join(&m.id).join(&part.name), i);
    }
    let fallback = scan();
    assert!(fallback.installed(m));
    assert_eq!(fallback.paths(m), collect(root, &cat).paths(m));
    write(&second, 1);
    let denied = Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
    assert!(staging::link_result(denied, root, &first).is_err());
    let lib = scan();
    assert_eq!(lib.paths(m), [first, second.clone()]);
    assert_eq!(lib.local_copy_bytes(m), m.bytes());
    let stop = AtomicBool::new(false);
    let prepare = |cost| lib.prepare(m, cost, &stop, &|_, _| {});
    assert!(prepare(0).is_err());
    let prepared = prepare(m.bytes()).unwrap();
    assert_eq!(fs::read(&prepared.first).unwrap(), bytes(0));
    drop(prepared);
    write(&second, 0);
    assert!(prepare(m.bytes()).err().unwrap().is::<ModelMismatch>());
    assert_eq!(fs::read(second).unwrap(), bytes(0));
    assert!(no_stage(root));
}

#[test]
fn loader_ready_shards_win_even_after_a_complete_zero_copy_cache() {
    let (root, cat) = fixture();
    let root = root.path();
    let m = &cat.models[0];
    sources(root, m);
    let numbered = root.join("numbered");
    for (i, part) in m.files.iter().enumerate() {
        write(&numbered.join(&part.name), i);
    }
    let lib = Library::from_dirs(root, vec![snapshot(root, m), numbered.clone()], &[], &cat);
    let prepared = lib
        .prepare(m, 0, &AtomicBool::new(false), &|_, _| {})
        .unwrap();
    assert_eq!(prepared.first, numbered.join(&m.files[0].name));
    assert!(no_stage(root));
}

#[test]
fn a_failed_link_requires_a_new_quote_in_the_same_profile_for_that_source() {
    let (root, cat) = fixture();
    let root = root.path();
    let m = &cat.models[0];
    let paths = sources(root, m);
    let first = &paths[0];
    assert!(!staging::needs_copy(root, first));
    let unsupported = Err(std::io::Error::from(std::io::ErrorKind::Unsupported));
    assert!(staging::link_result(unsupported, root, first).is_err());
    assert!(!staging::needs_copy(&root.join("other"), first));
    assert!(!staging::needs_copy(root, &root.join("other")));
    let denied = Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
    assert!(staging::link_result(denied, root, &root.join("other")).is_err());
    let lib = collect(root, &cat);
    assert_eq!(lib.local_copy_bytes(m), m.bytes());
    let stop = AtomicBool::new(false);
    assert!(lib.prepare(m, 0, &stop, &|_, _| {}).is_err());
    assert!(no_stage(root));
    let prepared = lib.prepare(m, m.bytes(), &stop, &|_, _| {}).unwrap();
    assert_eq!(fs::read(&prepared.first).unwrap(), bytes(0));
    drop(prepared);
    assert!(no_stage(root));
}

#[test]
fn downloaded_files_keep_the_first_shard_and_guard_every_path_on_windows() {
    let (root, cat) = fixture();
    let m = &cat.models[0];
    let paths = collect(root.path(), &cat).paths(m);
    let single = [root.path().join("single.gguf")];
    let stop = AtomicBool::new(false);
    assert!(VerifiedParts::default().finish(&[], &stop).is_err());
    for files in [&single[..], &paths[..]] {
        let mut guard = VerifiedParts::default();
        for (i, path) in files.iter().enumerate() {
            write(path, i);
            guard.hold(path, m.files[i].bytes).unwrap();
        }
        let prepared = guard.finish(files, &stop).unwrap();
        assert_eq!(prepared.first, files[0]);
        #[cfg(windows)]
        for path in files {
            assert!(fs::File::options().write(true).open(path).is_err());
        }
        drop(prepared);
        for path in files {
            assert!(fs::File::options().write(true).open(path).is_ok());
        }
    }
    let mut guard = VerifiedParts::default();
    guard.hold(&paths[0], m.files[0].bytes).unwrap();
    assert!(guard.finish(&paths, &stop).is_err());
    let mut guard = VerifiedParts::default();
    guard.hold(&single[0], m.files[0].bytes).unwrap();
    stop.store(true, Ordering::Release);
    assert!(guard.finish(&single, &stop).is_err());
    assert!(fs::File::options().write(true).open(&single[0]).is_ok());
}

fn change_first(path: &Path, replace: bool) -> std::io::Result<()> {
    use std::io::{Seek, SeekFrom, Write};
    if replace {
        let new = path.with_extension("replacement");
        let mut file = fs::File::create_new(&new)?;
        file.write_all(&bytes(99))?;
        file.set_modified(path.metadata()?.modified()?)?;
        drop(file);
        fs::rename(new, path)
    } else {
        let mut file = fs::File::options().write(true).open(path)?;
        file.seek(SeekFrom::Start(63))?;
        file.write_all(&[99])?;
        // Make even a coarse timestamp change deterministic.
        file.set_modified(std::time::SystemTime::UNIX_EPOCH)
    }
}

#[test]
fn publishing_a_later_shard_cannot_hide_edits_or_replacement_of_the_first() {
    for replace in [false, true] {
        let (root, cat) = fixture();
        let m = &cat.models[0];
        let paths = collect(root.path(), &cat).paths(m);
        let stop = AtomicBool::new(false);
        let attempted = Cell::new(false);
        let mut guard = VerifiedParts::default();
        for (i, (path, part)) in paths.iter().zip(&m.files).enumerate() {
            // A complete resumable download exercises verification and
            // publication without requesting any bytes from the network.
            let partial = path.with_file_name(format!(".gauge-{}.part", part.sha256));
            write(&partial, i);
            let asset = gauge_acquire::Artifact {
                url: m.url(part),
                bytes: part.bytes,
                sha256: part.sha256.clone(),
            };
            gauge_acquire::ensure_file(&asset, path, &stop, &|_, _| {
                if i == 1 && !attempted.replace(true) {
                    let change = change_first(&paths[0], replace);
                    #[cfg(unix)]
                    change.unwrap();
                    #[cfg(windows)]
                    assert!(change.is_err());
                }
            })
            .unwrap();
            guard.hold(path, part.bytes).unwrap();
        }
        assert!(attempted.get());
        let result = guard.finish(&paths, &stop);
        #[cfg(unix)]
        assert!(
            result
                .err()
                .unwrap()
                .to_string()
                .contains("changed during verification")
        );
        #[cfg(windows)]
        assert!(result.is_ok());
    }
}

#[test]
fn a_verified_earlier_shard_cannot_be_changed_unnoticed_while_hashing_the_next() {
    for direct in [true, false] {
        let (root, cat) = fixture();
        let root = root.path();
        let m = &cat.models[0];
        if direct {
            for (i, part) in m.files.iter().enumerate() {
                write(&root.join("models").join(&part.name), i);
            }
        } else {
            sources(root, m);
        }
        let lib = collect(root, &cat);
        let first = &lib.paths(m)[0];
        let attempted = Cell::new(false);
        let result = lib.prepare(m, 0, &AtomicBool::new(false), &|n, _| {
            if n <= m.files[0].bytes || attempted.replace(true) {
                return;
            }
            let change = change_first(first, false);
            #[cfg(windows)]
            assert!(change.is_err());
            #[cfg(unix)]
            change.unwrap();
        });
        assert!(attempted.get());
        #[cfg(windows)]
        {
            let prepared = result.unwrap();
            assert!(fs::File::options().write(true).open(first).is_err());
            drop(prepared);
            assert!(fs::File::options().write(true).open(first).is_ok());
        }
        #[cfg(unix)]
        assert!(
            result
                .err()
                .unwrap()
                .to_string()
                .contains("changed during verification")
        );
        assert!(no_stage(root));
    }
}

#[test]
fn provider_shards_and_blobs_get_private_ordered_names_until_shutdown() {
    for layout in ["snapshot", "blobs", "ollama"] {
        let (root, cat) = fixture();
        let root = root.path();
        let m = &cat.models[0];
        let paths = if layout == "snapshot" {
            sources(root, m)
        } else {
            let blobs = snapshot(root, m)
                .parent()
                .unwrap()
                .parent()
                .unwrap()
                .join("blobs");
            m.files
                .iter()
                .enumerate()
                .map(|(i, part)| {
                    let file = if layout == "blobs" {
                        blobs.join(&part.sha256)
                    } else {
                        root.join("hub").join(format!("sha256-{}", part.sha256))
                    };
                    write(&file, i);
                    file
                })
                .collect()
        };
        // A conflicting partial Gauge installation must remain untouched.
        let conflict = root.join("models").join(&m.id).join(&m.files[1].name);
        write(&conflict, 99);
        let lib = collect(root, &cat);
        assert!(lib.installed(m));
        assert_eq!(lib.paths(m), paths);
        assert!(no_stage(root));
        let cost = lib.local_copy_bytes(m);
        #[cfg(unix)]
        assert_eq!(cost, 0);
        let cancel = AtomicBool::new(false);
        let complete = Cell::new(false);
        let prepared = lib
            .prepare(m, cost, &cancel, &|n, total| complete.set(n == total))
            .unwrap();
        assert!(complete.get());
        let first = &prepared.first;
        assert_eq!(first.parent().unwrap().parent(), Some(root));
        let active = crate::model::inspect(first).unwrap();
        assert_eq!(active.files.len(), m.files.len());
        for (i, file) in active.files.iter().enumerate() {
            assert_eq!(file.file_name().unwrap(), m.files[i].name.as_str());
            assert_eq!(fs::read(file).unwrap(), bytes(i));
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                assert_eq!(
                    file.metadata().unwrap().ino(),
                    paths[i].metadata().unwrap().ino()
                );
            }
        }
        drop(prepared);
        assert!(no_stage(root));
        assert_eq!(fs::read(&conflict).unwrap(), bytes(99));
        for (i, path) in paths.iter().enumerate() {
            assert_eq!(fs::read(path).unwrap(), bytes(i));
        }
    }
}

#[test]
fn incomplete_or_mixed_sets_never_authorize_partial_cache_reuse() {
    let (root, cat) = fixture();
    let root = root.path();
    let m = &cat.models[0];
    let dir = snapshot(root, m);
    write(&dir.join(&m.files[0].source), 0);
    write(&dir.join(&m.files[1].sha256), 1);
    write(&root.join("hub").join(&m.files[1].source), 1);
    let lib = collect(root, &cat);
    assert!(!lib.installed(m));
    assert!(
        lib.paths(m)
            .iter()
            .all(|path| path.starts_with(root.join("models")))
    );
    assert!(no_stage(root));
    let stale = root.join(format!("{}abandoned", workspace::PREFIX));
    for (i, part) in m.files.iter().enumerate() {
        write(&stale.join(&part.name), i);
    }
    assert_eq!(Library::count_folder(root, root, &cat), 0);
    assert_eq!(Library::count_folder(root, &stale, &cat), 0);
    assert!(stale.is_dir());
}

#[cfg(unix)]
#[test]
fn snapshot_links_are_resolved_to_regular_files_before_naming_them() {
    use std::os::unix::fs::symlink;
    let (root, cat) = fixture();
    let root = root.path();
    let m = &cat.models[0];
    let dir = snapshot(root, m);
    for (i, part) in m.files.iter().enumerate() {
        let blob = root.join("blobs").join(&part.sha256);
        write(&blob, i);
        let link = dir.join(&part.source);
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        symlink(&blob, &link).unwrap();
    }
    let lib = collect(root, &cat);
    let prepared = lib
        .prepare(m, 0, &AtomicBool::new(false), &|_, _| {})
        .unwrap();
    assert!(prepared.first.symlink_metadata().unwrap().is_file());
    drop(prepared);
    assert!(dir.join(&m.files[1].source).is_symlink());
    assert!(no_stage(root));
}

#[test]
fn altered_declaration_or_corrupt_source_never_reaches_the_loader() {
    let (root, cat) = fixture();
    let root = root.path();
    let m = &cat.models[0];
    let paths = sources(root, m);
    let lib = collect(root, &cat);
    let stop = AtomicBool::new(false);
    let verify = |v: &Variant| lib.prepare(v, lib.local_copy_bytes(v), &stop, &|_, _| {});
    let mut changed = m.clone();
    changed.files[1].name = "different.gguf".into();
    assert!(verify(&changed).is_err());
    changed.files.truncate(1);
    assert!(verify(&changed).is_err());
    write(&paths[1], 7);
    assert!(
        verify(m)
            .err()
            .unwrap()
            .to_string()
            .contains("published hash")
    );
    assert!(no_stage(root));
    assert_eq!(fs::read(&paths[1]).unwrap(), bytes(7));
}

#[test]
fn a_copy_requires_its_exact_quote_and_is_removed_on_stop_or_failed_launch() {
    let (root, cat) = fixture();
    let root = root.path();
    let m = &cat.models[0];
    let paths = sources(root, m);
    let mut lib = collect(root, &cat);
    // Exercise the cross-volume branch even on a single-volume test host.
    for file in lib.found.get_mut(&m.id).unwrap() {
        file.access = Access::Copy;
    }
    let stop = AtomicBool::new(false);
    let cost = lib.local_copy_bytes(m);
    assert_eq!(cost, m.bytes());
    assert!(lib.prepare(m, 0, &stop, &|_, _| {}).is_err());
    assert!(no_stage(root));
    let result = lib.prepare(m, cost, &stop, &|n, _| {
        if n > 0 {
            stop.store(true, Ordering::Release);
        }
    });
    assert!(result.is_err());
    assert!(stop.load(Ordering::Acquire));
    assert!(no_stage(root));
    stop.store(false, Ordering::Release);
    let interrupted = || -> Result<()> {
        let model = lib.prepare(m, cost, &stop, &|_, _| {})?;
        assert_eq!(fs::read(&model.first)?, bytes(0));
        anyhow::bail!("Launch interrupted.")
    };
    assert_eq!(
        interrupted().unwrap_err().to_string(),
        "Launch interrupted."
    );
    assert!(no_stage(root));
    assert_eq!(fs::read(&paths[0]).unwrap(), bytes(0));
}

#[test]
fn a_replacement_folder_needs_the_exact_set_and_all_of_its_parts() {
    let (root, cat) = fixture();
    let root = root.path();
    let dir = root.join("another copy Ω");
    let model = &cat.models[0];
    let matches = |id: &str| Library::matching_sets(root, &dir, &cat, Some(id));
    for (i, file) in model.files.iter().enumerate() {
        assert_eq!(matches(&model.identity()), 0);
        write(&dir.join(&file.name), i);
    }
    assert_eq!(matches(&model.identity()), 1);
    assert_eq!(matches(&model.files[0].sha256), 0);
    assert_eq!(matches(""), 0);
}

#[test]
fn an_owned_model_beyond_the_scan_limit_is_visible_only_in_the_right_folder() {
    let (root, mut cat) = fixture();
    let root = root.path();
    let models = root.join("models");
    let folders: Vec<_> = (0..130)
        .map(|i| models.join(format!("example-{i}")))
        .collect();
    for path in &folders {
        fs::create_dir_all(path).unwrap();
    }
    let sampled = children(&models, 128);
    let dir = folders.iter().find(|p| !sampled.contains(p)).unwrap();
    cat.models[0].id = dir.file_name().unwrap().to_str().unwrap().into();
    let m = &cat.models[0];
    for (i, part) in m.files.iter().enumerate() {
        write(&dir.join(&part.name), i);
    }
    let lib = collect(root, &cat);
    assert!(lib.installed(m));
    assert_eq!(lib.local_copy_bytes(m), 0);
    let active = lib
        .prepare(m, 0, &AtomicBool::new(false), &|_, _| {})
        .unwrap();
    assert_eq!(active.first, dir.join(&m.files[0].name));
    let selected = Library::from_sources(
        root,
        &LinkedFolders {
            models: vec![models.clone()],
            runtimes: vec![models.clone()],
        },
        vec![models.clone()],
        &[],
        &cat,
    );
    assert!(selected.installed(m));
    assert_eq!(selected.locations, [models]);
    assert_eq!(selected.paths(m), lib.paths(m));
    assert!(no_stage(root));
    let other = root.join("other");
    fs::create_dir(&other).unwrap();
    assert_eq!(Library::count_folder(root, &other, &cat), 0);
}
