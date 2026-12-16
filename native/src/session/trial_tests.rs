use super::*;

fn quote(runtime: &str, transfer: u64, storage: u64) -> Offer {
    let choices = Choices {
        selected: Some("q25-05".into()),
        layers: Some(0),
        ..Choices::default()
    };
    let mut home = plan::simulate("apple-8", &choices).unwrap();
    let setup = &mut home.setup;
    setup.runtime_id = runtime.into();
    setup.runtime_bytes = transfer;
    setup.disk_needed = setup.model_bytes + storage + 64 * plan::MIB;
    Offer::from_home(&home, Job::Test)
}

#[test]
fn small_cpu_trial_matches_the_fresh_runtime_plan_on_this_host() -> Result<()> {
    use std::env::consts::{ARCH, OS};
    let profile = tempfile::tempdir()?;
    let supported = matches!(
        (OS, ARCH),
        ("linux" | "windows", "x86_64") | ("macos", "aarch64")
    );
    let Ok(engine) = gauge_acquire::runtime_plan(profile.path(), "cpu") else {
        assert!(!supported);
        return Ok(());
    };
    let offer = quote(&engine.id, engine.bytes, engine.storage_bytes);
    assert_eq!(
        offer.small_cpu_trial(),
        supported && (OS != "windows" || option_env!("GAUGE_CPU_SHA256").is_none())
    );
    Ok(())
}

#[test]
fn small_cpu_trial_binds_the_host_and_the_packaged_windows_fingerprint() {
    let linux = quote("b13171-linux-cpu", 23_947_989, 85_253_843);
    let apple = quote("b13171-macos-metal-arm64", 17_281_988, 62_187_482);
    let pin = "a".repeat(64);
    let mut windows = quote(&format!("b13171-win-static-{pin}"), 0, 0);
    for (os, arch, offer) in [
        ("linux", "x86_64", &linux),
        ("macos", "aarch64", &apple),
        ("windows", "x86_64", &windows),
    ] {
        assert!(offer.small_cpu_trial_on(os, arch, Some(&pin)));
        let other = if arch == "x86_64" {
            "aarch64"
        } else {
            "x86_64"
        };
        assert!(!offer.small_cpu_trial_on(os, other, Some(&pin)));
    }
    assert!(!linux.small_cpu_trial_on("windows", "x86_64", Some(&pin)));
    assert!(!windows.small_cpu_trial_on("linux", "x86_64", Some(&pin)));
    assert!(!windows.first_cpu_trial());
    assert!(!windows.small_cpu_trial_on("windows", "x86_64", None));
    assert!(!windows.small_cpu_trial_on("windows", "x86_64", Some(&"b".repeat(64))));
    let archive = quote("b13171-win-cpu", 25_741_203, 93_282_480);
    assert!(archive.small_cpu_trial_on("windows", "x86_64", None));
    assert!(!archive.small_cpu_trial_on("windows", "x86_64", Some(&pin)));
    assert!(!archive.small_cpu_trial_on("windows", "x86_64", Some("invalid")));
    for invalid in [
        String::new(),
        "a".repeat(63),
        "A".repeat(64),
        "g".repeat(64),
    ] {
        windows.runtime = format!("b13171-win-static-{invalid}");
        assert!(!windows.small_cpu_trial_on("windows", "x86_64", Some(&invalid)));
    }
}

#[test]
fn small_cpu_trial_requires_one_exact_fresh_quick_quote() -> Result<()> {
    let offer = quote("b13171-linux-cpu", 23_947_989, 85_253_843);
    let allowed = |offer: &Offer| offer.small_cpu_trial_on("linux", "x86_64", None);
    let original = json!(offer);
    assert!(allowed(&serde_json::from_value(original.clone())?));
    for (field, value) in [
        ("model", json!("q35-9")),
        ("identity", json!("a".repeat(64))),
        ("sources", json!([])),
        ("sources", json!(["https://example.org/model.gguf"])),
        ("modelBytes", json!(0)),
        ("modelBytes", json!(offer.model_bytes - 1)),
        ("modelBytes", json!(offer.model_bytes + 1)),
        ("runtimeBytes", json!(0)),
        ("runtimeBytes", json!(offer.runtime_bytes + 1)),
        ("runtime", json!("b13171-linux-vulkan")),
        ("alternateEngine", json!(true)),
        ("localCopyBytes", json!(1)),
        ("diskNeeded", json!(offer.disk_needed - 1)),
        ("diskNeeded", json!(offer.disk_needed + 1)),
        ("backend", json!("metal")),
        ("layers", json!(1)),
        ("gpu", json!("Apple silicon")),
        ("adapter", json!({"vendor":"apple", "index":0})),
        ("gpuNeeded", json!(1)),
        ("reserveGpu", json!(1)),
        ("loadingRam", json!(1)),
        ("ramNeeded", json!(offer.ram_needed + 1)),
        ("reserveRam", json!(2048 * plan::MIB + 1)),
        ("threads", json!(0)),
        ("threads", json!(13)),
        ("job", json!("chat")),
        ("job", json!("xray")),
        ("repeatOf", json!("previous")),
    ] {
        let mut changed = original.clone();
        changed[field] = value;
        assert!(!allowed(&serde_json::from_value(changed)?), "{field}");
    }
    for (field, value) in [
        ("selected", Value::Null),
        ("selected", json!("q35-9")),
        ("layers", Value::Null),
        ("layers", json!(1)),
        ("level", json!("standard")),
        ("context", json!(8192)),
        ("priority", json!("quiet")),
        ("reserve", json!(true)),
        ("repairEngine", json!(true)),
    ] {
        let mut changed = original.clone();
        changed["choices"][field] = value;
        assert!(!allowed(&serde_json::from_value(changed)?), "{field}");
    }
    assert!(!allowed(&offer.speed_only()));
    Ok(())
}
