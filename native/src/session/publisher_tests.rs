use super::*;
use crate::catalog::Catalog;
use sha2::{Digest, Sha256};
use std::fs;

// A matching digest and a valid 2,048-token layout, quoted at 4,096.
fn short_window() -> Result<(Setup, Vec<u8>)> {
    fn string(value: &str) -> Vec<u8> {
        let mut bytes = (value.len() as u64).to_le_bytes().to_vec();
        bytes.extend(value.as_bytes());
        bytes
    }
    let mut bytes = b"GGUF".to_vec();
    bytes.extend(3u32.to_le_bytes());
    bytes.extend(1u64.to_le_bytes());
    bytes.extend(5u64.to_le_bytes());
    for (key, value) in [
        ("general.type", "model"),
        ("general.architecture", "qwen35"),
    ] {
        bytes.extend(string(key));
        bytes.extend(8u32.to_le_bytes());
        bytes.extend(string(value));
    }
    for (key, value) in [
        ("general.file_type", 14u32),
        ("qwen35.block_count", 24),
        ("qwen35.context_length", 2048),
    ] {
        bytes.extend(string(key));
        bytes.extend(4u32.to_le_bytes());
        bytes.extend(value.to_le_bytes());
    }
    bytes.extend([0; 64]);
    let mut s = plan::simulate("cpu", &Choices::default())?.setup;
    s.model = Catalog::bundled()?.get("q35-08")?.clone();
    s.model.quant = "Q4_K_S".into();
    let part = &mut s.model.files[0];
    part.name = "Qwen3.5-0.8B-Q4_K_S.gguf".into();
    part.source = part.name.clone();
    part.bytes = bytes.len() as u64;
    part.sha256 = format!("{:x}", Sha256::digest(&bytes));
    s.model.id = format!("hub-{}", &part.sha256[..24]);
    s.model_bytes = part.bytes;
    s.runtime_bytes = 1;
    s.context = 4096;
    Ok((s, bytes))
}

#[test]
fn a_local_publisher_file_must_fit_the_requested_context_before_engine_setup() -> Result<()> {
    for resume in [false, true] {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let _lease = lease(root)?;
        let (mut s, bytes) = short_window()?;
        let mut catalog = Catalog::bundled()?;
        catalog.models.push(s.model.clone());
        catalog.validate()?;
        let dir = root.join("models").join(&s.model.id);
        fs::create_dir_all(&dir)?;
        let part = &s.model.files[0];
        let file = dir.join(&part.name);
        if resume {
            s.resumable_bytes = part.bytes;
            fs::write(dir.join(format!(".gauge-{}.part", part.sha256)), &bytes)?;
        } else {
            s.installed = true;
            s.model_bytes = 0;
            fs::write(&file, &bytes)?;
        }
        let lib = Library::from_dirs(root, vec![dir], &[], &catalog);
        let p = Progress::begin(Job::Test);
        let err = prepare(
            &lib,
            &s,
            &p,
            &p.cancelled,
            || panic!("engine download"),
            || panic!("model transfer"),
        )
        .err()
        .unwrap();
        assert!(err.to_string().contains("context length"), "{err:#}");
        assert_eq!(p.lock().stage, Stage::Verify);
        assert_eq!(fs::read(&file)?, bytes);

        // The same file must pass with a compatible quote.
        s.context = 2048;
        let prepared = prepare(
            &lib,
            &s,
            &p,
            &p.cancelled,
            || Ok(root.to_owned()),
            || panic!("model transfer"),
        )?;
        assert_eq!(prepared.spec.model, file);
    }
    Ok(())
}

#[cfg(unix)]
#[test]
fn new_publisher_weights_still_need_a_layout_check_after_acquisition() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let _lease = lease(root)?;
    let (s, bytes) = short_window()?;
    let lib = Library::from_dirs(root, vec![], &[], &Catalog::bundled()?);
    let engine = device_tests::test_engine(root, "echo 'Available devices:'")?;
    let file = lib.paths(&s.model).remove(0);
    let p = Progress::begin(Job::Test);
    let err = prepare(
        &lib,
        &s,
        &p,
        &p.cancelled,
        || Ok(engine.clone()),
        || {
            // Exercise the acquisition loop offline after the device check.
            assert!(engine.join("checked").is_file());
            let dir = file.parent().unwrap();
            fs::create_dir_all(dir)?;
            let hash = &s.model.files[0].sha256;
            fs::write(dir.join(format!(".gauge-{hash}.part")), &bytes)?;
            Ok(())
        },
    )
    .err()
    .unwrap();
    assert_eq!(fs::read(file)?, bytes);
    assert!(err.to_string().contains("context length"), "{err:#}");
    assert_eq!(p.lock().stage, Stage::Verify);
    Ok(())
}
