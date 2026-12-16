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
    let mut models = Catalog::bundled()?;
    // Publisher previews use an extra file at the same revision. The placement
    // must use its own bytes and cannot inherit the anchor's tensor spans.
    let examples: Value =
        serde_json::from_str(include_str!("../../desktop/spec/publisher-files.json"))?;
    for key in ["files", "tiny"] {
        let report = &examples[key];
        let snapshot = &report["data"]["value"];
        let base = models
            .get(report["choices"][0]["id"].as_str().unwrap())?
            .clone();
        assert_eq!(snapshot["revision"], base.revision);
        assert_eq!(snapshot["repo"], base.repo);
        for (i, choice) in report["choices"].as_array().unwrap().iter().enumerate() {
            if choice["kind"] == "additional" {
                let mut model = base.clone();
                let file = &snapshot["files"][i];
                model.id = choice["id"].as_str().unwrap().into();
                model.files = serde_json::from_value(file["files"].clone())?;
                model.quant = file["quant"].as_str().unwrap().into();
                assert_eq!(model.id, format!("hub-{}", &model.files[0].sha256[..24]));
                models.models.push(model);
            }
        }
    }
    for model in models.models {
        let mut setup = serde_json::to_value(plan::placement(&machine, &model, &choices, None))?;
        // Keep only placement estimates. Common settings already in the recording
        // can be inherited, but no measurement or installation state travels here.
        setup
            .as_object_mut()
            .unwrap()
            .retain(|key, value| match key.as_str() {
                "gpuNeeded" | "ramNeeded" | "loadingRam" | "layout" | "layers" | "blocked"
                | "contextMemory" | "cacheProfileDate" => true,
                "backend" | "gpu" | "threads" | "context" | "cache" | "cpuExperts"
                | "reserveGpu" | "reserveRam" => *value != home["setup"][key],
                _ => false,
            });
        rows.push(format!("  {}: {setup}", serde_json::to_string(&model.id)?));
    }
    let expected = format!("{{\n{}\n}}\n", rows.join(",\n"));
    check("catalog-placements", &expected)
}

// Retain the original recorded-splits.json, including the estimates it used at
// capture. Project the same computer again for the guide and interactive tests.
#[test]
fn guide_uses_todays_planner_on_the_recorded_machine() -> anyhow::Result<()> {
    let mut home: Value =
        serde_json::from_str(include_str!("../../desktop/spec/recorded-splits.json"))?;
    let machine = serde_json::from_value(home["machine"].take())?;
    let choices = serde_json::from_value(home["choices"].take())?;
    let catalog = Catalog::bundled()?;
    let v = catalog.get(home["setup"]["model"]["id"].as_str().unwrap())?;
    assert_eq!(v.identity(), home["setup"]["last"]["identity"]);
    let mut rows = Vec::new();
    for n in 0..=v.layers + 1 {
        let s = plan::placement(&machine, v, &choices, Some(n));
        let old = &home["projection"]["points"][n as usize];
        assert!(s.blocked.is_none() && s.layers == n);
        assert_eq!(old["reserveGpu"], s.reserve_gpu);
        assert_eq!(old["reserveRam"], s.reserve_ram);
        let point = serde_json::json!({
            "gpuNeeded": s.gpu_needed,
            "ramNeeded": s.ram_needed,
            "contextMemory": s.context_memory,
        });
        rows.push(format!("  {point}"));
    }
    check(
        "slider-placements",
        &format!("[\n{}\n]\n", rows.join(",\n")),
    )
}

fn check(name: &str, expected: &str) -> anyhow::Result<()> {
    let path = format!("../desktop/spec/{name}.json");
    if env::var("GAUGE_UPDATE_PLACEMENTS").as_deref() == Ok("1") {
        fs::write(&path, expected)?;
    }
    assert_eq!(fs::read_to_string(path)?, expected, "Refresh {name}");
    Ok(())
}
