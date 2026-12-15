//! Disposable command-line fixtures. No model server, network or GPU is needed.
use super::*;
use gauge_runner::{probe_device, select_device};
use std::{fs, os::unix::fs::PermissionsExt};

fn test_engine(root: &Path, script: &str) -> Result<PathBuf> {
    let dir = root.join("check engine");
    fs::create_dir(&dir)?;
    let exe = dir.join("llama-server");
    let body = format!(
        r#"#!/bin/sh
[ "$#" -eq 2 ] && [ "$*" = '--offline --list-devices' ] || exit 2
[ -z "$LLAMA_API_KEY" ] || exit 3
echo $$ > checked
{script}
"#
    );
    fs::write(&exe, body)?;
    fs::set_permissions(exe, fs::Permissions::from_mode(0o700))?;
    Ok(dir)
}

#[test]
fn a_wrong_device_blocks_the_first_download_and_the_first_split_copy() -> Result<()> {
    for copy in [false, true] {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("profile");
        let cache = temp.path().join("cache");
        let engine = test_engine(temp.path(), "echo 'CUDA0: Other GPU (8 MiB, 4 MiB free)'")?;
        let mut cat = crate::catalog::Catalog::bundled()?;
        let mut s = plan::simulate("offline", &Choices::default())?.setup;
        s.model = cat.get("q4-35")?.clone();
        // An absent profile volume forces an actual copy quote. Use bad
        // hashes so preparing even one part first would fail this test.
        if copy {
            fs::create_dir(&cache)?;
            for part in &mut s.model.files {
                part.bytes = 64;
                fs::write(cache.join(&part.sha256), [7; 64])?;
            }
        } else {
            // Even a regression would fail the disk check before network I/O.
            s.model.files[0].bytes = 1 << 60;
        }
        cat.models = vec![s.model.clone()];
        let lib = Library::from_dirs(&root, vec![cache], &[], &cat);
        s.installed = copy;
        s.local_copy_bytes = lib.local_copy_bytes(&s.model);
        s.model_bytes = if copy { 0 } else { s.model.bytes() };
        assert_eq!(s.local_copy_bytes > 0, copy);
        fs::create_dir(&root)?;
        let _lease = lease(&root)?;
        let p = Progress::begin(Job::Test);
        // The production resolver must reject the fake before execution.
        s.local_runtime = Some(engine.clone());
        let conflict = files(&lib, &s, &p, &p.cancelled).err().unwrap();
        assert!(conflict.is::<RuntimeConflict>());
        assert!(!engine.join("checked").exists());
        s.runtime_bytes = 1;
        if copy {
            let error = prepare(&lib, &s, &p, &p.cancelled, || panic!("engine download"))
                .err()
                .unwrap();
            assert!(error.is::<crate::library::ModelMismatch>());
            s.runtime_bytes = 0;
        }
        let p = Progress::begin(if copy { Job::Chat } else { Job::Test });
        let err = prepare(&lib, &s, &p, &p.cancelled, || Ok(engine.clone()))
            .err()
            .unwrap();
        assert!(err.is::<GraphicsUnavailable>(), "{err:#}");
        assert!(engine.join("checked").is_file());
        assert_eq!(p.lock().stage, Stage::Device);
        assert!(p.lock().fraction.is_none());
        assert_eq!(fs::read_dir(&root)?.count(), 1); // Only the lease.
        p.finish(Err(err));
        let state = serde_json::to_value(&*p.lock())?;
        assert_eq!(state["stage"], "failed");
        assert_eq!(state["interruption"], "graphics");
        assert_eq!(state["retryDownload"], false);
        assert!(state["run"].is_null() && state["graph"].is_null());
    }
    Ok(())
}

#[test]
fn a_cached_chat_requires_the_selected_metal_device_at_launch() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let _lease = lease(root)?;
    let dir = test_engine(root, "exec /bin/cat devices")?;
    let list = dir.join("devices");
    let cancel = AtomicBool::new(false);
    let mut cat = crate::catalog::Catalog::bundled()?;
    let mut s = plan::simulate("apple-128", &Choices::default())?.setup;
    s.model = cat.get("q35-2")?.clone();
    let part = &mut s.model.files[0];
    let cache = root.join("cache");
    fs::create_dir(&cache)?;
    let file = cache.join(&part.name);
    fs::write(&file, [7; 64])?;
    part.bytes = 64;
    part.sha256 = gauge_acquire::hash_file(&file, &cancel, &|_, _| {})?;
    cat.models = vec![s.model.clone()];
    let lib = Library::from_dirs(root, vec![cache], &[], &cat);
    s.installed = true;
    s.model_bytes = 0;
    let p = Progress::begin(Job::Chat);
    let prepared = prepare(&lib, &s, &p, &cancel, || Ok(dir.clone()))?;
    assert_eq!(prepared.spec.model, file);
    let discover = || select_device(&prepared.spec, &cancel);
    fs::write(&list, "Available devices:\n")?;
    assert!(discover().unwrap_err().is::<GraphicsUnavailable>());
    fs::write(&list, "MTL0: Apple silicon (0 MiB, 0 MiB free)\n")?;
    assert_eq!(discover()?, "MTL0");
    fs::write(&list, "MTL0: Different GPU (0 MiB, 0 MiB free)\n")?;
    assert!(discover().unwrap_err().is::<GraphicsUnavailable>());
    Ok(())
}

#[test]
fn cpu_accepts_an_empty_list_and_closes_an_inherited_output_pipe() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = test_engine(temp.path(), "/bin/sleep 10 &\necho 'Available devices:'")?;
    let start = Instant::now();
    assert_eq!(
        probe_device(&dir, "cpu", None, &AtomicBool::new(false))?,
        "none"
    );
    assert!(start.elapsed() < Duration::from_secs(5));
    Ok(())
}

#[test]
fn a_broken_engine_does_not_imply_a_graphics_fault() -> Result<()> {
    for script in [
        "echo private >&2; exit 127",
        "printf '%65537s' x",
        "printf '\\377'",
    ] {
        let temp = tempfile::tempdir()?;
        let engine = test_engine(temp.path(), script)?;
        let err = probe_device(&engine, "cuda", Some("test"), &AtomicBool::new(false)).unwrap_err();
        assert!(!err.is::<GraphicsUnavailable>());
        assert!(!err.to_string().contains("private"));
    }
    Ok(())
}

#[test]
fn cancelling_a_stalled_engine_check_reaps_the_probe_before_transfer() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let _lease = lease(root)?;
    let engine = test_engine(root, "exec /bin/sleep 10")?;
    let cat = crate::catalog::Catalog::bundled()?;
    let lib = Library::from_dirs(root, vec![], &[], &cat);
    let mut s = plan::simulate("offline", &Choices::default())?.setup;
    s.model.files[0].bytes = 1 << 60;
    let p = Progress::begin(Job::Test);
    let start = Instant::now();
    thread::scope(|scope| {
        let worker = scope.spawn(|| prepare(&lib, &s, &p, &p.cancelled, || Ok(engine.clone())));
        while fs::read_to_string(engine.join("checked"))
            .unwrap_or_default()
            .trim()
            .is_empty()
        {
            assert!(start.elapsed() < Duration::from_secs(5));
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(serde_json::to_value(p.lock().stage).unwrap(), "device");
        p.stop(None);
        p.finish(Err(worker.join().unwrap().err().unwrap()));
    });
    assert!(start.elapsed() < Duration::from_secs(6));
    assert_eq!(p.lock().stage, Stage::Cancelled);
    assert!(p.lock().interruption.is_none() && !root.join("models").exists());
    #[cfg(target_os = "linux")]
    {
        let pid = fs::read_to_string(engine.join("checked"))?;
        assert!(!Path::new("/proc").join(pid.trim()).exists());
    }
    Ok(())
}
