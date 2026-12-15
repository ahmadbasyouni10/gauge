use super::*;
use std::{
    cell::Cell,
    env,
    io::{Read, Write},
};
use tempfile::tempdir;

// The layout covers sorted names and lengths. The content pin covers the
// ordered pair of raw SHA-256 digests of b"abc" and b"def".
const FIXTURE: Bundle = Bundle {
    id: "fixture",
    archives: &[Pin {
        name: "fixture.zip",
        bytes: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    }],
    expanded: 6,
    layout: if cfg!(windows) {
        "d6a3432f22a1cc9ad527c3bf14a2fdfdf75c0d7fee8ac67c2952aabb5b2311d0"
    } else {
        "58cefe8025e0ff987d2b47b5f57d5e29c59331ca1cf6f0572ceb8affde2ee633"
    },
    files: "9c04d30057b754af1b2d2d4f5675782dd61a5a659c34ee6c2af47526b66cafa6",
};

fn fixture(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    fs::write(dir.join("ggml.dll"), b"abc")?;
    let server = dir.join(format!("llama-server{EXE_SUFFIX}"));
    fs::write(&server, b"def")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(server, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

#[track_caller]
fn assert_conflict<T: std::fmt::Debug>(result: Result<T>) {
    let error = result.unwrap_err();
    assert!(error.is::<RuntimeConflict>(), "{error:#}");
}

#[test]
fn exact_platform_and_backend_selection() -> Result<()> {
    for arch in ["x86_64", "aarch64"] {
        for os in ["windows", "linux"] {
            for backend in ["cpu", "cuda", "vulkan"] {
                let bundle = select(os, arch, backend)?;
                assert_eq!(bundle.archives.len(), if backend == "cuda" { 2 } else { 1 });
                assert_eq!(bundle.id.ends_with("-arm64"), arch == "aarch64");
                assert!(bundle.expanded > bundle.bytes());
                for pin in bundle.archives {
                    assert_eq!(pin.sha256.len(), 64);
                    crate::http::source(&pin.artifact().url)?;
                }
            }
            assert!(select(os, arch, "metal").is_err());
        }
    }
    assert_eq!(select("windows", "x86_64", "cuda")?.bytes(), 769_299_696);
    assert_eq!(
        select("macos", "aarch64", "cpu")?.id,
        select("macos", "aarch64", "metal")?.id
    );
    assert!(select("macos", "x86_64", "metal").is_err());
    assert!(select("linux", "riscv64", "cpu").is_err());
    assert!(select("windows", "x86_64", "cuda-arm64").is_err());
    Ok(())
}

#[test]
fn planning_and_pre_cancel_make_no_changes() -> Result<()> {
    let temp = tempdir()?;
    let root = temp.path().join("empty");
    let plan = runtime_plan(&root, "cpu")?;
    assert!(!plan.installed);
    assert_eq!(plan.storage_bytes, runtime_storage_bytes("cpu")?);
    assert!(plan.bytes < runtime_storage_bytes("cpu")?);
    assert!(
        ensure_engine(
            &root,
            "cpu",
            false,
            &AtomicBool::new(true),
            &|_, _| panic!()
        )
        .is_err()
    );
    let cancelled = validate_runtime_cancellable(&root, "cpu", &AtomicBool::new(true)).unwrap_err();
    assert_eq!(cancelled.to_string(), "Cancelled.");
    let active = validate_runtime_cancellable(&root, "cpu", &AtomicBool::new(false)).unwrap_err();
    assert_eq!(
        active.to_string(),
        validate_runtime(&root, "cpu").unwrap_err().to_string()
    );
    assert!(active.is::<std::io::Error>());
    let (spare, local, alternate) = resolve_engine(&root, "cpu", &[], true)?;
    assert!(alternate && !spare.installed && local.is_none());
    assert_eq!(spare.storage_bytes, plan.storage_bytes);
    assert_eq!(spare.bytes, plan.bytes);
    let stopped = ensure_engine(&root, "cpu", true, &AtomicBool::new(true), &|_, _| panic!());
    assert_eq!(stopped.unwrap_err().to_string(), "Cancelled.");
    assert!(!root.exists());
    Ok(())
}

#[test]
fn pinned_cache_only_reduces_space_for_the_matching_release() -> Result<()> {
    let temp = tempdir()?;
    let root = temp.path();
    let cache = root.join("runtimes/.downloads");
    fs::create_dir_all(&cache)?;
    let bundle = select(OS, ARCH, "cpu")?;
    let pin = &bundle.archives[0];
    let partial = format!(".gauge-{}.part", pin.sha256);
    let fresh = runtime_storage_bytes("cpu")?;
    fs::write(root.join(&partial), b"abc")?;
    assert_eq!(runtime_plan(root, "cpu")?.storage_bytes, fresh);
    fs::write(cache.join(&partial), b"abc")?;
    let (plan, local, alternate) = resolve_engine(root, "cpu", &[], false)?;
    assert!(!alternate);
    assert!(!plan.installed && local.is_none());
    assert_eq!(plan.storage_bytes, fresh - 3);
    assert_eq!(runtime_plan(root, "cpu")?.storage_bytes, plan.storage_bytes);
    assert_eq!(plan.bytes, bundle.bytes());
    fs::write(cache.join(pin.name), b"conflict")?;
    assert_eq!(runtime_plan(root, "cpu")?.storage_bytes, fresh);
    assert_conflict(resolve_engine(root, "cpu", &[], false));
    let (repair, local, alternate) = resolve_engine(root, "cpu", &[], true)?;
    assert!(alternate && !repair.installed && local.is_none());
    assert_eq!(repair.storage_bytes, fresh);
    assert!(!root.join("repair").exists());
    let spare = root.join("repair/runtimes/.downloads");
    fs::create_dir_all(&spare)?;
    fs::write(spare.join(&partial), b"xy")?;
    let (retry, _, _) = resolve_engine(root, "cpu", &[], true)?;
    assert_eq!(retry.storage_bytes, fresh - 2);
    assert_eq!(retry.bytes, bundle.bytes());
    assert_eq!(fs::read(spare.join(&partial))?, b"xy");
    assert!(!root.join("repair/runtimes/.install.lock").exists());
    assert_eq!(fs::read(cache.join(&partial))?, b"abc");
    Ok(())
}

#[test]
fn two_archives_keep_the_expansion_allowance_and_count_each_prefix_once() -> Result<()> {
    let temp = tempdir()?;
    let root = temp.path();
    let cache = root.join("runtimes/.downloads");
    fs::create_dir_all(&cache)?;
    let bundle = Bundle {
        id: "fixture",
        archives: &[
            Pin {
                name: "one.zip",
                bytes: 3,
                sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            },
            Pin {
                name: "two.zip",
                bytes: 3,
                sha256: "cb8379ac2098aa165029e3938a51da0bcecfc008fd6795f401178647f96c5b34",
            },
        ],
        expanded: 100,
        layout: "",
        files: "",
    };
    let part = |i: usize| cache.join(format!(".gauge-{}.part", bundle.archives[i].sha256));
    fs::write(cache.join("one.zip"), b"abc")?;
    fs::write(part(0), b"a")?;
    fs::write(part(1), b"de")?;
    let store = Store::new(root, false);
    assert_eq!(store.storage_bytes(&bundle), 101);
    fs::write(part(1), b"def")?;
    assert_eq!(store.storage_bytes(&bundle), 100);
    fs::write(part(1), b"oversized")?;
    assert_eq!(store.storage_bytes(&bundle), 103);
    assert_conflict(plan_engine(root, &bundle, &[], false));
    assert_conflict(install(
        root,
        &bundle,
        false,
        &AtomicBool::new(false),
        &|_, _| panic!(),
    ));
    assert_eq!(fs::read(part(1))?, b"oversized");

    // The first file needs a transfer. Even a same-size edit to the second
    // archive must stop the worker before creating a lock or a partial file.
    let spare = root.join("repair/runtimes/.downloads");
    fs::create_dir_all(&spare)?;
    let first = spare.join(part(0).file_name().unwrap());
    fs::write(&first, b"a")?;
    fs::write(spare.join("two.zip"), b"xyz")?;
    let (plan, _, _) = plan_engine(root, &bundle, &[], true)?;
    assert_eq!(plan.storage_bytes, 102);
    assert_conflict(install(
        root,
        &bundle,
        true,
        &AtomicBool::new(false),
        &|done, _| {
            assert!(matches!(done, 0 | 3), "Started the first archive");
        },
    ));
    assert_eq!(fs::read(first)?, b"a");
    assert_eq!(fs::read(spare.join("two.zip"))?, b"xyz");
    assert_eq!(fs::read_dir(&spare)?.count(), 2);
    assert!(!root.join("repair/runtimes/.install.lock").exists());
    Ok(())
}

#[cfg(unix)]
#[test]
fn linked_runtime_cache_neither_reduces_space_nor_receives_writes() -> Result<()> {
    let app = tempdir()?;
    let root = app.path();
    let user = tempdir()?;
    let pin = &select(OS, ARCH, "cpu")?.archives[0];
    let part = user.path().join(format!(".gauge-{}.part", pin.sha256));
    fs::write(&part, b"user")?;
    fs::create_dir(root.join("runtimes"))?;
    std::os::unix::fs::symlink(user.path(), root.join("runtimes/.downloads"))?;
    let plan = runtime_plan(root, "cpu")?;
    assert_eq!(plan.storage_bytes, runtime_storage_bytes("cpu")?);
    assert_conflict(resolve_engine(root, "cpu", &[], false));
    assert!(
        ensure_engine(
            root,
            "cpu",
            false,
            &AtomicBool::new(false),
            &|_, _| panic!()
        )
        .is_err()
    );
    assert_eq!(fs::read(&part)?, b"user");
    Ok(())
}

#[test]
fn offline_check_rejects_same_size_substitution_extra_library_and_unsafe_model_directory()
-> Result<()> {
    let root = tempdir()?;
    let dir = root.path();
    fixture(dir)?;
    let cancel = AtomicBool::new(false);
    let verify = || inspect(&FIXTURE, dir, true, Some(&cancel));
    verify()?;
    fs::write(dir.join("ggml.dll"), b"xyz")?;
    assert!(inspect(&FIXTURE, dir, false, None).is_ok());
    assert!(verify().is_err());
    fs::write(dir.join("ggml.dll"), b"abc")?;
    fs::write(dir.join("extra.dll"), b"abc")?;
    assert!(verify().is_err());
    fs::remove_file(dir.join("extra.dll"))?;
    fs::write(dir.join("metadata.json"), b"{}")?;
    fs::create_dir(dir.join("models"))?;
    fs::write(dir.join("models/a.gguf"), b"fixture")?;
    verify()?;
    assert!(inspect(&FIXTURE, dir, false, None).is_err());
    fs::write(dir.join("models/extra.dll"), b"extra")?;
    assert!(verify().is_err());
    Ok(())
}

#[test]
fn a_file_in_the_way_of_installation_does_not_hide_an_independent_runtime() -> Result<()> {
    let app = tempdir()?;
    let root = app.path();
    let runtimes = root.join("runtimes");
    fs::write(&runtimes, b"keep this")?;
    let other = tempdir()?;
    let bad = other.path().join("incomplete");
    let good = other.path().join("LocalAI");
    fixture(&bad)?;
    fs::write(bad.join("extra.dll"), b"not pinned")?;
    fixture(&good)?;
    let mut locations = vec![bad];
    assert_conflict(resolve(root, &FIXTURE, &locations));
    locations.push(good.clone());
    let (plan, local) = resolve(root, &FIXTURE, &locations)?;
    assert_eq!(local.as_ref(), Some(&good));
    assert!(plan.installed);
    assert_eq!(plan.storage_bytes, 0);
    inspect(&FIXTURE, &good, true, Some(&AtomicBool::new(false)))?;
    assert!(
        ensure_engine(
            root,
            "cpu",
            false,
            &AtomicBool::new(false),
            &|_, _| panic!()
        )
        .is_err()
    );
    assert_eq!(fs::read(runtimes)?, b"keep this");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_redirected_managed_parent_is_neither_an_installation_nor_an_external_copy() -> Result<()> {
    let app = tempdir()?;
    let root = app.path();
    let other = tempdir()?;
    let runtimes = root.join("runtimes");
    fixture(&other.path().join(FIXTURE.id))?;
    std::os::unix::fs::symlink(other.path(), &runtimes)?;
    let mut locations = vec![runtimes.join(FIXTURE.id)];
    assert_conflict(resolve(root, &FIXTURE, &locations));
    let external = tempdir()?;
    fixture(external.path())?;
    locations.push(external.path().to_owned());
    let (plan, local) = resolve(root, &FIXTURE, &locations)?;
    assert_eq!(local.as_deref(), Some(external.path()));
    assert!(plan.installed && plan.storage_bytes == 0);
    assert!(
        ensure_engine(
            root,
            "cpu",
            false,
            &AtomicBool::new(false),
            &|_, _| panic!()
        )
        .is_err()
    );
    assert_eq!(fs::read_dir(other.path())?.count(), 1);
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_repair_cannot_cross_a_link_or_be_rediscovered_through_a_library_alias() -> Result<()> {
    use std::os::unix::fs::symlink;
    let id = runtime_id("cpu")?;
    for component in [
        "",
        "repair",
        "repair/runtimes",
        "repair/runtimes/.downloads",
        "repair/runtimes/.install.lock",
        &format!("repair/runtimes/{id}"),
    ] {
        let app = tempdir()?;
        let outside = tempdir()?;
        let root = app.path().join("profile");
        let link = if component.is_empty() {
            root.clone()
        } else {
            root.join(component)
        };
        fs::create_dir_all(link.parent().unwrap())?;
        symlink(outside.path(), &link)?;
        assert_conflict(resolve_engine(&root, "cpu", &[], true));
        assert_conflict(ensure_engine(
            &root,
            "cpu",
            true,
            &AtomicBool::new(false),
            &|_, _| panic!(),
        ));
        assert_eq!(fs::read_link(&link)?, outside.path());
        assert_eq!(fs::read_dir(outside.path())?.count(), 0);
        assert!(
            root.join("repair/runtimes/.install.lock").is_symlink()
                || !root.join("repair/runtimes/.install.lock").exists()
        );
    }

    let app = tempdir()?;
    let root = app.path();
    let dir = root.join("repair/runtimes").join(FIXTURE.id);
    fixture(&dir)?;
    // A model alongside the engine passes the external policy only.
    fs::write(dir.join("model.gguf"), b"fixture")?;
    inspect(&FIXTURE, &dir, true, None)?;
    symlink(root.join("repair/runtimes"), root.join("linked"))?;
    let locations = [dir, root.join("linked").join(FIXTURE.id)];
    let (plan, path, alternate) = plan_engine(root, &FIXTURE, &locations, false)?;
    assert!(!alternate && !plan.installed && path.is_none());
    assert_conflict(plan_engine(root, &FIXTURE, &locations, true));
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_parent_redirected_during_verification_cannot_be_returned_for_launch() -> Result<()> {
    use std::os::unix::fs::symlink;
    let app = tempdir()?;
    let root = app.path();
    let repair = root.join("repair");
    let moved = root.join("kept");
    fixture(&repair.join("runtimes").join(FIXTURE.id))?;
    let result = install(root, &FIXTURE, true, &AtomicBool::new(false), &|_, _| {
        fs::rename(&repair, &moved).unwrap();
        symlink(&moved, &repair).unwrap();
    });
    assert_conflict(result);
    assert_eq!(fs::read_dir(moved.join("runtimes"))?.count(), 1);
    Ok(())
}

#[test]
fn a_spare_never_writes_to_a_shared_lock_or_resumable_file() -> Result<()> {
    let pin = &select(OS, ARCH, "cpu")?.archives[0];
    let part = format!(".downloads/.gauge-{}.part", pin.sha256);
    for name in [".install.lock", &part] {
        let app = tempdir()?;
        let root = app.path();
        let original = root.join("original");
        let spare = root.join("repair/runtimes");
        fs::create_dir_all(spare.join(".downloads"))?;
        fs::write(&original, [])?;
        fs::hard_link(&original, spare.join(name))?;
        assert_conflict(resolve_engine(root, "cpu", &[], true));
        assert_conflict(ensure_engine(
            root,
            "cpu",
            true,
            &AtomicBool::new(false),
            &|_, _| panic!(),
        ));
        assert_eq!(original.metadata()?.len(), 0);
        assert!(!root.join("runtimes").exists());
    }
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_dangling_destination_is_occupied() -> Result<()> {
    let app = tempdir()?;
    let root = app.path();
    let runtimes = root.join("runtimes");
    fs::create_dir(&runtimes)?;
    let dest = runtimes.join(runtime_id("cpu")?);
    std::os::unix::fs::symlink("missing", &dest)?;
    assert_conflict(resolve_engine(root, "cpu", &[], false));
    assert!(
        ensure_engine(
            root,
            "cpu",
            false,
            &AtomicBool::new(false),
            &|_, _| panic!()
        )
        .is_err()
    );
    assert_eq!(fs::read_link(dest)?, Path::new("missing"));
    assert!(!runtimes.join(".downloads").exists());
    Ok(())
}

#[test]
fn a_valid_managed_layout_wins_until_it_changes() -> Result<()> {
    let app = tempdir()?;
    let root = app.path();
    let managed = root.join("runtimes").join(FIXTURE.id);
    let external = root.join("LocalAI");
    fixture(&managed)?;
    fixture(&external)?;
    let locations = std::slice::from_ref(&external);
    let (plan, local) = resolve(root, &FIXTURE, locations)?;
    assert!(plan.installed && plan.storage_bytes == 0 && local.is_none());
    fs::write(managed.join("ggml.dll"), b"altered")?;
    assert_conflict(resolve(root, &FIXTURE, &[]));
    let (plan, local) = resolve(root, &FIXTURE, locations)?;
    assert!(plan.installed && plan.storage_bytes == 0);
    assert_eq!(local, Some(external));
    assert_eq!(fs::read(managed.join("ggml.dll"))?, b"altered");
    Ok(())
}

#[cfg(unix)]
#[test]
fn copying_instead_of_preserving_a_library_alias_needs_repair() -> Result<()> {
    let app = tempdir()?;
    let root = app.path();
    let bundle = Bundle {
        layout: "33a6fc4a585e63aaa82b173fcceacf82ff9687c8e56b485834725e3fa54b8573",
        ..FIXTURE
    };
    let managed = root.join("runtimes").join(bundle.id);
    fixture(&managed)?;
    let alias = managed.join("libggml.so");
    std::os::unix::fs::symlink("ggml.dll", &alias)?;
    assert!(resolve(root, &bundle, &[])?.0.installed);
    inspect(&bundle, &managed, false, Some(&AtomicBool::new(false)))?;
    fs::remove_file(&alias)?;
    fs::copy(managed.join("ggml.dll"), &alias)?;
    assert_conflict(resolve(root, &bundle, &[]));
    assert_eq!(fs::read(alias)?, b"abc");
    Ok(())
}

#[test]
fn an_offline_repair_wins_over_a_same_size_bad_installation_on_restart() -> Result<()> {
    use flate2::{Compression, write::GzEncoder};
    use std::sync::OnceLock;

    // Build a tiny, inert archive locally. The independently pinned layout
    // and contents still have to match after publication.
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    let server = format!("llama-server{EXE_SUFFIX}");
    for (name, bytes) in [("ggml.dll", b"abc"), (server.as_str(), b"def")] {
        let mut header = tar::Header::new_gnu();
        header.set_size(3);
        header.set_mode(0o700);
        tar.append_data(&mut header, format!("llama-b13171/{name}"), &bytes[..])?;
    }
    let bytes = tar.into_inner()?.finish()?;
    static HASH: OnceLock<String> = OnceLock::new();
    static PIN: OnceLock<Pin> = OnceLock::new();
    let pin = PIN.get_or_init(|| Pin {
        name: "fixture.tar.gz",
        bytes: bytes.len() as u64,
        sha256: HASH.get_or_init(|| format!("{:x}", Sha256::digest(&bytes))),
    });
    let bundle = Bundle {
        archives: std::slice::from_ref(pin),
        ..FIXTURE
    };
    let app = tempdir()?;
    let root = app.path();
    let primary = root.join("runtimes").join(bundle.id);
    let external = root.join("LocalAI");
    let locations = std::slice::from_ref(&external);
    fixture(&primary)?;
    fixture(&external)?;
    fs::write(primary.join("ggml.dll"), b"xyz")?;
    let cancel = AtomicBool::new(false);
    assert_conflict(install(root, &bundle, false, &cancel, &|_, _| panic!()));
    let (cold, path, alternate) = plan_engine(root, &bundle, locations, true)?;
    assert!(alternate && !cold.installed && path.is_none());
    assert_eq!(cold.storage_bytes, pin.bytes + bundle.expanded);
    assert!(!root.join("repair").exists());

    let spare = root.join("repair/runtimes");
    let cache = spare.join(".downloads");
    fs::create_dir_all(&cache)?;
    let part = cache.join(format!(".gauge-{}.part", pin.sha256));
    fs::write(&part, &bytes)?;
    let (resume, _, _) = plan_engine(root, &bundle, locations, true)?;
    assert_eq!(resume.storage_bytes, bundle.expanded);
    assert_eq!(resume.bytes, pin.bytes);
    assert_eq!(fs::read(&part)?, bytes);
    assert!(!cache.join(pin.name).exists());

    let last = Cell::new(0);
    let repaired = install(root, &bundle, true, &cancel, &|done, total| {
        assert!(done >= last.get() && done <= total);
        last.set(done);
    })?;
    assert_eq!(last.get(), pin.bytes);
    assert_eq!(repaired, spare.join(bundle.id));
    assert_eq!(fs::read(primary.join("ggml.dll"))?, b"xyz");
    for fresh in [false, true] {
        let (plan, path, alternate) = plan_engine(root, &bundle, locations, fresh)?;
        assert!(alternate && plan.installed && plan.storage_bytes == 0);
        assert_eq!(path.as_ref(), Some(&repaired));
    }
    assert_eq!(install(root, &bundle, true, &cancel, &|_, _| {})?, repaired);
    fs::write(repaired.join("ggml.dll"), b"xyz")?;
    assert_conflict(install(root, &bundle, true, &cancel, &|_, _| panic!()));
    assert_eq!(fs::read(repaired.join("ggml.dll"))?, b"xyz");
    Ok(())
}

#[test]
fn unmanaged_runtime_never_gets_replaced() -> Result<()> {
    let temp = tempdir()?;
    let root = temp.path();
    let plan = runtime_plan(root, "cpu")?;
    let dir = root.join("runtimes").join(plan.id);
    fs::create_dir_all(&dir)?;
    fs::write(dir.join("mine"), b"preserve")?;
    assert_conflict(resolve_engine(root, "cpu", &[], false));
    let (repair, local, alternate) = resolve_engine(root, "cpu", &[], true)?;
    assert!(alternate && !repair.installed && local.is_none());
    assert!(!root.join("repair").exists());
    assert!(
        !resolve_engine(root, "unknown", &[], false)
            .unwrap_err()
            .is::<RuntimeConflict>()
    );
    assert!(
        ensure_engine(
            root,
            "cpu",
            false,
            &AtomicBool::new(false),
            &|_, _| panic!()
        )
        .is_err()
    );
    assert_eq!(fs::read(dir.join("mine"))?, b"preserve");
    assert!(!root.join("runtimes/.downloads").exists());
    assert!(!root.join("runtimes/.install.lock").exists());
    let spare = root.join("repair/runtimes").join(&repair.id);
    fs::create_dir_all(&spare)?;
    fs::write(spare.join("other"), b"also keep")?;
    assert_conflict(resolve_engine(root, "cpu", &[], true));
    assert_conflict(ensure_engine(
        root,
        "cpu",
        true,
        &AtomicBool::new(false),
        &|_, _| panic!(),
    ));
    assert_eq!(fs::read(spare.join("other"))?, b"also keep");
    assert_eq!(fs::read_dir(root.join("repair/runtimes"))?.count(), 1);
    assert!(!root.join("repair/repair").exists());
    Ok(())
}

#[test]
#[ignore = "requires local official archives in GAUGE_ARCHIVES"]
fn official_archive_matrix() -> Result<()> {
    let paths = env::var_os("GAUGE_ARCHIVES").context("Set GAUGE_ARCHIVES first.")?;
    let cancel = AtomicBool::new(false);
    for bundle in BUNDLES {
        if !cfg!(unix) && !bundle.id.contains("-win-") {
            continue;
        }
        let mut archives = Vec::new();
        for pin in bundle.archives {
            let path = env::split_paths(&paths)
                .map(|p| p.join(pin.name))
                .find(|p| p.is_file())
                .with_context(|| format!("Missing {}", pin.name))?;
            assert_eq!(path.metadata()?.len(), pin.bytes);
            assert_eq!(crate::hash_file(&path, &cancel, &|_, _| {})?, pin.sha256);
            archives.push(path);
        }
        let stage = tempdir()?;
        check_space(stage.path(), bundle.expanded)?;
        extract::unpack(bundle, &archives, stage.path(), &cancel)?;
        inspect(bundle, stage.path(), false, Some(&cancel))?;
        eprintln!("Verified {} and its installed contents", bundle.id);
    }
    Ok(())
}

#[test]
#[ignore = "requires a pre-existing CUDA release in GAUGE_LOCAL_CUDA"]
fn external_windows_cuda_hashes() -> Result<()> {
    let dir = PathBuf::from(env::var_os("GAUGE_LOCAL_CUDA").context("Set GAUGE_LOCAL_CUDA.")?);
    if cfg!(all(windows, target_arch = "x86_64")) {
        validate_runtime(&dir, "cuda")
    } else {
        inspect(
            select("windows", "x86_64", "cuda")?,
            &dir,
            true,
            Some(&AtomicBool::new(false)),
        )
    }
}

#[test]
#[ignore = "downloads the pinned CPU release, then tests offline reuse and tampering"]
fn official_cpu_round_trip() -> Result<()> {
    let temp = tempdir()?;
    let root = temp.path().join("runtime space Ü");
    let bundle = select(OS, ARCH, "cpu")?;
    let pin = &bundle.archives[0];
    let mut prefix = 0;
    if let Some(path) = env::var_os("GAUGE_CPU_PREFIX") {
        let cache = root.join("runtimes/.downloads");
        fs::create_dir_all(&cache)?;
        let mut part = File::create_new(cache.join(format!(".gauge-{}.part", pin.sha256)))?;
        prefix = std::io::copy(&mut File::open(path)?.take(65536), &mut part)?;
        part.flush()?;
    }
    let last = Cell::new(prefix);
    let cancel = AtomicBool::new(false);
    let dir = ensure_engine(&root, "cpu", false, &cancel, &|n, total| {
        assert!(n >= last.get() && n <= total);
        last.set(n);
    })?;
    assert_eq!(last.get(), bundle.bytes());
    assert!(runtime_plan(&root, "cpu")?.installed);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(dir.metadata()?.permissions().mode() & 0o077, 0);
    }
    assert_eq!(
        ensure_engine(&root, "cpu", false, &cancel, &|_, _| {})?,
        dir
    );
    validate_runtime(&dir, "cpu")?;
    let exe = dir.join(if cfg!(windows) {
        "llama-bench.exe"
    } else {
        "llama-bench"
    });
    assert!(exe.is_file());
    let models = dir.join("model 2");
    fs::create_dir(&models)?;
    fs::write(models.join("shard-1.gguf"), b"fixture")?;
    fs::write(dir.join("config.json"), b"{}")?;
    validate_runtime(&dir, "cpu")?;
    assert!(!runtime_plan(&root, "cpu")?.installed);
    let extra = dir.join("extra.dll");
    fs::write(&extra, b"unexpected")?;
    assert!(validate_runtime(&dir, "cpu").is_err());
    fs::remove_file(extra)?;
    fs::remove_file(dir.join("config.json"))?;
    fs::remove_file(models.join("shard-1.gguf"))?;
    fs::remove_dir(models)?;
    let mut bytes = fs::read(&exe)?;
    bytes[0] ^= 1;
    fs::write(&exe, &bytes)?;
    assert!(validate_runtime(&dir, "cpu").is_err());
    assert!(ensure_engine(&root, "cpu", false, &cancel, &|_, _| {}).is_err());
    assert_eq!(fs::read(exe)?, bytes);
    Ok(())
}
