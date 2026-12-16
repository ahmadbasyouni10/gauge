use gauge_local::{catalog::Catalog, plan};
use serde_json::Value;
use std::{env, fs};

// Keep browser tests usable without Cargo. To refresh from the repository root:
// GAUGE_UPDATE_PLACEMENTS=1 cargo test --manifest-path native/Cargo.toml --test catalog_placements
#[test]
fn explore_uses_auto_for_each_bundled_file() -> anyhow::Result<()> {
    let mut home: Value = serde_json::from_str(include_str!("../../desktop/spec/rtx3060.json"))?;
    let machine = serde_json::from_value(home["machine"].take())?;
    let choices = serde_json::from_value(home["choices"].take())?;
    let mut rows = Vec::new();
    for model in Catalog::bundled()?.models {
        let mut setup = serde_json::to_value(plan::placement(&machine, &model, &choices, None))?;
        // Keep only placement estimates. Common settings already in the recording
        // can be inherited, but no measurement or installation state travels here.
        setup
            .as_object_mut()
            .unwrap()
            .retain(|key, value| match key.as_str() {
                "gpuNeeded" | "ramNeeded" | "loadingRam" | "layout" | "layers" | "blocked" => true,
                "backend" | "gpu" | "threads" | "context" | "cache" | "cpuExperts"
                | "reserveGpu" | "reserveRam" => *value != home["setup"][key],
                _ => false,
            });
        rows.push(format!("  {}: {setup}", serde_json::to_string(&model.id)?));
    }
    let expected = format!("{{\n{}\n}}\n", rows.join(",\n"));
    let path = "../desktop/spec/catalog-placements.json";
    if env::var("GAUGE_UPDATE_PLACEMENTS").as_deref() == Ok("1") {
        fs::write(path, &expected)?;
    }
    assert_eq!(
        fs::read_to_string(path)?,
        expected,
        "Refresh catalog placements"
    );
    Ok(())
}
