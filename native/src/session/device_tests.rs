//! Disposable command-line fixtures. No model server, network or GPU is needed.
use super::*;
use gauge_runner::{probe_device, select_device};
use std::{fs, os::unix::fs::PermissionsExt};

fn no_transfer() -> Result<()> {
    panic!("The worker must not reach the transfer check.")
}

pub(super) fn test_engine(root: &Path, script: &str) -> Result<PathBuf> {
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
        let conflict = files(&lib, &s, &p, &p.cancelled, None).err().unwrap();
        assert!(conflict.is::<RuntimeConflict>());
        assert!(!engine.join("checked").exists());
        s.runtime_bytes = 1;
        if copy {
            let error = prepare(
                &lib,
                &s,
                &p,
                &p.cancelled,
                || panic!("engine download"),
                no_transfer,
            )
            .err()
            .unwrap();
            assert!(error.is::<crate::library::ModelMismatch>());
            s.runtime_bytes = 0;
        }
        let p = Progress::begin(if copy { Job::Chat } else { Job::Test });
        let err = prepare(
            &lib,
            &s,
            &p,
            &p.cancelled,
            || Ok(engine.clone()),
            no_transfer,
        )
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
fn the_engine_must_see_room_for_the_model_and_reserve_before_download() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let _lease = lease(root)?;
    let engine = test_engine(root, "exec /bin/cat devices")?;
    let cat = crate::catalog::Catalog::bundled()?;
    let lib = Library::from_dirs(root, vec![], &[], &cat);
    let mut s = plan::simulate("offline", &Choices::default())?.setup;
    // Keep network impossible even if acquisition moves ahead of the check.
    s.model.files[0].bytes = 1 << 60;
    for free in [0, s.gpu_needed.div_ceil(plan::MIB)] {
        fs::write(
            engine.join("devices"),
            format!("CUDA0: Simulated GPU (12288 MiB, {free} MiB free)"),
        )?;
        let p = Progress::begin(Job::Test);
        let err = prepare(
            &lib,
            &s,
            &p,
            &p.cancelled,
            || Ok(engine.clone()),
            no_transfer,
        )
        .err()
        .unwrap();
        assert!(err.to_string().contains("free graphics memory"));
        assert!(!err.is::<GraphicsUnavailable>());
        assert_eq!(p.lock().stage, Stage::Device);
        assert!(!root.join("models").exists());
    }
    Ok(())
}

#[test]
fn a_fresh_system_reading_can_stop_the_first_split_copy_after_a_successful_probe() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("profile");
    let cache = tmp.path().join("cache");
    let engine = test_engine(
        tmp.path(),
        "echo 'CUDA0: Simulated GPU (0 MiB, 0 MiB free)'",
    )?;
    let mut h = plan::simulate("offline", &Choices::default())?;
    let mut cat = crate::catalog::Catalog::bundled()?;
    let mut model = cat.get("q4-35")?.clone();
    fs::create_dir(&cache)?;
    for part in &mut model.files {
        part.bytes = 64;
        fs::write(cache.join(&part.sha256), [7; 64])?;
    }
    cat.models = vec![model.clone()];
    let lib = Library::from_dirs(&root, vec![cache], &[], &cat);
    h.setup = plan::placement(&h.machine, &model, &h.choices, Some(1));
    h.setup.installed = true;
    h.setup.model_bytes = 0;
    h.setup.local_copy_bytes = lib.local_copy_bytes(&model);
    assert_eq!(h.setup.local_copy_bytes, model.bytes());
    fs::create_dir(&root)?;
    let _lease = lease(&root)?;
    h.machine.disk_available = Some(64 * plan::MIB + model.bytes());
    let offer = Offer::from_home(&h, Job::Chat);
    offer.check(&h)?;
    offer.check_transfer(&h.machine, &lib, &h.setup)?;
    let p = Progress::begin(Job::Chat);
    let err = prepare(
        &lib,
        &h.setup,
        &p,
        &p.cancelled,
        || Ok(engine.clone()),
        || {
            assert!(engine.join("checked").exists());
            let mut fresh = h.machine.clone();
            fresh.ram_available = Some(h.setup.ram_needed + h.setup.reserve_ram - 1);
            offer.check_transfer(&fresh, &lib, &h.setup)
        },
    )
    .err()
    .unwrap();
    assert!(err.to_string().contains("Available memory"));
    assert_eq!(p.lock().stage, Stage::Device);
    assert_eq!(fs::read_dir(root)?.count(), 1); // Only the lease.
    Ok(())
}

#[test]
fn a_complete_private_part_needs_no_transfer_or_extra_probe() -> Result<()> {
    use sha2::{Digest, Sha256};

    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let _lease = lease(root)?;
    let cat = crate::catalog::Catalog::bundled()?;
    let lib = Library::from_dirs(root, vec![], &[], &cat);
    let mut s = plan::simulate("cpu", &Choices::default())?.setup;
    s.model = cat.get("q35-2")?.clone();
    let file = lib.paths(&s.model).remove(0);
    let dir = file.parent().unwrap();
    fs::create_dir_all(dir)?;
    let part = &mut s.model.files[0];
    part.bytes = 64;
    part.sha256 = format!("{:x}", Sha256::digest([1; 64]));
    fs::write(dir.join(format!(".gauge-{}.part", part.sha256)), [1; 64])?;
    s.model_bytes = part.bytes;
    s.resumable_bytes = part.bytes;
    let p = Progress::begin(Job::Test);
    let prepared = prepare(
        &lib,
        &s,
        &p,
        &p.cancelled,
        || Ok(root.to_owned()),
        no_transfer,
    )?;
    assert_eq!(prepared.spec.model, file);
    assert_eq!(fs::read(file)?, [1; 64]);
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
    let prepared = prepare(&lib, &s, &p, &cancel, || Ok(dir.clone()), no_transfer)?;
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
fn a_test_that_runs_out_of_memory_while_loading_stores_nothing() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let lock = lease(root)?;
    let dir = root.join("engine");
    fs::create_dir(&dir)?;
    let exe = dir.join("llama-server");
    fs::write(
        &exe,
        "#!/bin/sh\necho $$ > started\n\
         echo 'alloc_tensor_range: failed to allocate CPU buffer of size 5097422848' >&2\n\
         echo 'llama_model_load: error loading model: /home/private/model.gguf' >&2\nexit 1\n",
    )?;
    fs::set_permissions(exe, fs::Permissions::from_mode(0o700))?;
    let mut cat = crate::catalog::Catalog::bundled()?;
    let mut h = plan::simulate("cpu", &Choices::default())?;
    let mut model = cat.get("q35-2")?.clone();
    let part = &mut model.files[0];
    let cache = root.join("cache");
    fs::create_dir(&cache)?;
    let file = cache.join(&part.name);
    fs::write(&file, [7; 64])?;
    part.bytes = 64;
    part.sha256 = gauge_acquire::hash_file(&file, &AtomicBool::new(false), &|_, _| {})?;
    cat.models = vec![model.clone()];
    let lib = Library::from_dirs(root, vec![cache], &[], &cat);
    h.setup.model = model;
    h.setup.installed = true;
    h.setup.model_bytes = 0;
    h.setup.runtime_bytes = 0;
    let p = Arc::new(Progress::begin(Job::Test));
    let resolve = || Ok(dir.clone());
    let prepared = prepare(&lib, &h.setup, &p, &p.cancelled, resolve, no_transfer)?;
    let ready = Ready {
        began: Instant::now(),
        machine: h.machine.clone(),
        sampled_at: Instant::now(),
        prepared,
        home: h,
    };
    let offer = Offer::from_home(&ready.home, Job::Test);
    let (_messages, inbox) = mpsc::sync_channel(1);
    p.finish(perform(root, offer, &p, inbox, ready));
    drop(lock);
    let state = serde_json::to_value(&*p.lock())?;
    assert_eq!(state["stage"], "failed");
    assert_eq!(
        state["error"],
        "The runtime ran out of memory. Try a smaller model or context."
    );
    assert_eq!(state["retryDownload"], false);
    assert!(state["run"].is_null() && state["interruption"].is_null());
    assert!(History::open(root)?.list()?.is_empty());
    let pid = fs::read_to_string(dir.join("started"))?;
    assert!(!pid.trim().is_empty());
    #[cfg(target_os = "linux")]
    assert!(!Path::new("/proc").join(pid.trim()).exists());
    lease(root)?;
    Ok(())
}

#[test]
fn cpu_accepts_an_empty_list_and_closes_an_inherited_output_pipe() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = test_engine(temp.path(), "/bin/sleep 10 &\necho 'Available devices:'")?;
    let start = Instant::now();
    assert_eq!(
        probe_device(&dir, "cpu", None, 0, &AtomicBool::new(false))?,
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
        let err =
            probe_device(&engine, "cuda", Some("test"), 0, &AtomicBool::new(false)).unwrap_err();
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
        let worker = scope.spawn(|| {
            prepare(
                &lib,
                &s,
                &p,
                &p.cancelled,
                || Ok(engine.clone()),
                no_transfer,
            )
        });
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

#[test]
fn a_verified_shard_replaced_during_engine_setup_stops_the_first_transfer() -> Result<()> {
    changed_shard(Arrival::Replacement)
}

#[test]
fn an_invalid_shard_arriving_during_engine_setup_stops_the_first_transfer() -> Result<()> {
    changed_shard(Arrival::Corrupt)
}

#[test]
fn a_valid_late_shard_can_finish_offline_or_stop_before_the_first_transfer() -> Result<()> {
    changed_shard(Arrival::Valid)?;
    changed_shard(Arrival::Cancel)
}

enum Arrival {
    Replacement,
    Corrupt,
    Valid,
    Cancel,
}

fn changed_shard(arrival: Arrival) -> Result<()> {
    use sha2::{Digest, Sha256};
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let _lease = lease(root)?;
    let engine = test_engine(root, "echo 'Available devices:'")?;
    let mut cat = crate::catalog::Catalog::bundled()?;
    cat.models.retain(|m| m.id == "q4-35");
    let bytes = |n: u8| {
        let mut data = [0; 64];
        data[..4].copy_from_slice(b"GGUF");
        data[4] = 3;
        data[8] = 1;
        data[63] = n;
        data
    };
    for (i, part) in cat.models[0].files.iter_mut().enumerate() {
        part.bytes = 64;
        part.sha256 = format!("{:x}", Sha256::digest(bytes(i as u8)));
    }
    cat.validate()?;
    let model = &cat.models[0];
    let folder = root.join("models").join(&model.id);
    fs::create_dir_all(&folder)?;
    let first = folder.join(&model.files[0].name);
    let last = folder.join(&model.files[1].name);
    let already_verified = matches!(arrival, Arrival::Replacement);
    let valid = matches!(arrival, Arrival::Valid | Arrival::Cancel);
    let contents = bytes(if valid { 1 } else { 2 });
    if already_verified {
        fs::write(&last, bytes(1))?;
    }
    let lib = Library::from_dirs(root, vec![root.join("models")], &[], &cat);
    let mut machine = plan::simulate("cpu", &Choices::default())?.machine;
    machine.platform = "fixture".into();
    machine.disk_available = Some(16 << 30);
    let h = plan::choose(machine, &cat, &lib, vec![], &Choices::default())?;
    assert_eq!(
        h.setup.resumable_bytes,
        if already_verified { 64 } else { 0 }
    );
    let offer = Offer::from_home(&h, Job::Test);
    offer.check(&h)?;
    let p = Progress::begin(Job::Test);
    let err = prepare(
        &lib,
        &h.setup,
        &p,
        &p.cancelled,
        || {
            // The lease excludes other Gauge jobs, not external file changes.
            let replacement = folder.join("replacement");
            fs::write(&replacement, contents)?;
            fs::rename(&replacement, &last)?;
            Ok(engine)
        },
        || {
            if valid {
                assert_eq!(p.lock().stage, Stage::Verify);
            }
            offer.check_transfer(&h.machine, &lib, &h.setup)?;
            // A complete private part exercises the acquisition loop offline.
            let partial = folder.join(format!(".gauge-{}.part", model.files[0].sha256));
            fs::write(partial, bytes(0))?;
            if matches!(arrival, Arrival::Cancel) {
                p.stop(None);
            }
            Ok(())
        },
    )
    .err()
    .unwrap();
    assert_eq!(fs::read(last)?, contents);
    match arrival {
        Arrival::Replacement => {
            assert!(err.to_string().contains("shard changed"), "{err:#}");
            assert_eq!(p.lock().stage, Stage::Device);
        }
        Arrival::Corrupt => assert!(err.is::<crate::library::ModelMismatch>(), "{err:#}"),
        Arrival::Valid => {
            // Both shards are ready. The final engine check must reject the fixture.
            assert_eq!(fs::read(first)?, bytes(0));
            assert!(err.is::<RuntimeConflict>(), "{err:#}");
            assert_eq!(p.lock().stage, Stage::Runtime);
            return Ok(());
        }
        Arrival::Cancel => {
            p.finish(Err(err));
            assert_eq!(p.lock().stage, Stage::Cancelled);
        }
    }
    assert!(!first.exists());
    Ok(())
}
