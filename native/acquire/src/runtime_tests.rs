use super::*;
use std::{
    cell::Cell,
    env,
    io::{Read, Write},
};
use tempfile::tempdir;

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
    assert!(plan.bytes < runtime_storage_bytes("cpu")?);
    assert!(ensure_runtime(&root, "cpu", &AtomicBool::new(true), &|_, _| panic!()).is_err());
    assert!(!root.exists());
    Ok(())
}

#[test]
fn offline_check_rejects_same_size_substitution_extra_library_and_unsafe_model_directory()
-> Result<()> {
    let root = tempdir()?;
    let dir = root.path();
    // The layout pin covers sorted names and lengths. The content pin covers
    // the ordered pair of raw SHA-256 digests of b"abc" and b"def".
    let bundle = Bundle {
        id: "fixture",
        archives: &[],
        expanded: 6,
        layout: "057e22193c62955b8a5811d1e9c2cc20845d9722e4e3ed1dd04f1725642ccee8",
        files: "9c04d30057b754af1b2d2d4f5675782dd61a5a659c34ee6c2af47526b66cafa6",
    };
    let cancel = AtomicBool::new(false);
    let verify = || inspect(&bundle, dir, true, Some(&cancel));
    fs::write(dir.join("bench.exe"), b"abc")?;
    fs::write(dir.join("ggml.dll"), b"def")?;
    verify()?;
    fs::write(dir.join("ggml.dll"), b"xyz")?;
    assert!(inspect(&bundle, dir, false, None).is_ok());
    assert!(verify().is_err());
    fs::write(dir.join("ggml.dll"), b"def")?;
    fs::write(dir.join("extra.dll"), b"abc")?;
    assert!(verify().is_err());
    fs::remove_file(dir.join("extra.dll"))?;
    fs::write(dir.join("metadata.json"), b"{}")?;
    fs::create_dir(dir.join("models"))?;
    fs::write(dir.join("models/a.gguf"), b"fixture")?;
    verify()?;
    assert!(inspect(&bundle, dir, false, None).is_err());
    fs::write(dir.join("models/extra.dll"), b"extra")?;
    assert!(verify().is_err());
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
    assert!(ensure_runtime(root, "cpu", &AtomicBool::new(false), &|_, _| panic!()).is_err());
    assert_eq!(fs::read(dir.join("mine"))?, b"preserve");
    assert!(!root.join("runtimes/.downloads").exists());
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
    let dir = ensure_runtime(&root, "cpu", &cancel, &|n, total| {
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
    assert_eq!(ensure_runtime(&root, "cpu", &cancel, &|_, _| {})?, dir);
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
    assert!(ensure_runtime(&root, "cpu", &cancel, &|_, _| {}).is_err());
    assert_eq!(fs::read(exe)?, bytes);
    Ok(())
}
