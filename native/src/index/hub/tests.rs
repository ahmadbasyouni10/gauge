use super::*;
use serde_json::{Value, json};

const REPO: &str = "publisher/Name-GGUF";

fn blob(name: &str, id: u32) -> Value {
    json!({"rfilename":name,"size":127,"lfs":{"size":127,"sha256":format!("{id:064x}")}})
}

fn response(names: &[&str]) -> Value {
    json!({
        "id": REPO, "modelId": REPO, "sha": "a".repeat(40), "lastModified": "2026-03-02T14:08:36.000Z",
        "private": false, "disabled": false, "gated": false, "pipeline_tag": "image-text-to-text",
        "tags": ["gguf", "base_model:studio/Name", "base_model:quantized:studio/Name", "license:apache-2.0"],
        "gguf": {"architecture":"qwen35", "totalFileSize": 1},
        "cardData":{"base_model":["studio/Name"],"license":"apache-2.0"},
        "siblings": names.iter().enumerate().map(|(index,name)| blob(name,index as u32+1)).collect::<Vec<_>>()
    })
}

fn read(input: &Value) -> HubFiles {
    parse(REPO, &input.to_string()).unwrap()
}

#[test]
fn hidden_split_conflicts_withdraw_a_repository_wide_memory_estimate() {
    let mut item = response(&["Name-Q4_0.gguf"]);
    item["pipeline_tag"] = json!("text-generation");
    item["gguf"] = json!({"architecture":"qwen3", "total":256, "context_length":16384});
    let prior = read(&item);
    assert!(prior.dimensions.is_some());
    for (quant, ids) in [("Q6_K", [2, 3, 4]), ("Q8_0", [5, 3, 6])] {
        for (i, id) in ids.into_iter().enumerate() {
            let path = format!("Name-{quant}-{:05}-of-00003.gguf", i + 1);
            item["siblings"]
                .as_array_mut()
                .unwrap()
                .push(blob(&path, id));
        }
    }
    let mut ambiguous = read(&item);
    assert_eq!(ambiguous.files.len(), 1);
    assert_eq!(ambiguous.conflicting_splits, Some(2));
    assert!(ambiguous.dimensions.is_none());
    assert!(ambiguous.preserves_files(&prior));
    assert!(!prior.preserves_files(&ambiguous));
    item["siblings"]
        .as_array_mut()
        .unwrap()
        .push(blob("Name-Q2_0-00001-of-00002.gguf", 7));
    let mixed = read(&item);
    assert_eq!(mixed.unmatched_splits, Some(1));
    assert!(mixed.preserves_files(&prior));
    assert!(mixed.dimensions.is_none());
    item["gguf"]["total"] = json!(257);
    assert!(!read(&item).preserves_files(&prior));
    ambiguous.dimensions = prior.dimensions;
    assert!(ambiguous.validate().is_err());
}

#[test]
fn original_settings_require_one_unambiguous_text_series() {
    let mut item = response(&["Name-UD-IQ2_M.gguf", "name.Q4_K_M.gguf"]);
    item["pipeline_tag"] = json!(null);
    item["tags"]
        .as_array_mut()
        .unwrap()
        .push(json!("conversational"));
    item["gguf"] = json!({"architecture":"qwen3", "total":256, "context_length":16384});
    let listed = read(&item);
    assert_eq!(listed.dimensions.unwrap().context_limit, 16384);
    let mut pair = item.clone();
    // The Hub can offer two names for the same additional file. Neither
    // participates in the estimate, but other distinct copies still can.
    for name in ["Name-Q2_K.gguf", "Name-Q2_K_L.gguf"] {
        pair["siblings"].as_array_mut().unwrap().push(blob(name, 3));
    }
    assert_eq!(read(&pair).files.len(), 2);
    assert_eq!(read(&pair).dimensions, listed.dimensions);
    for (key, change) in [
        ("pipeline_tag", json!("image-text-to-text")),
        (
            "gguf",
            json!({"architecture":"qwen3","total":"256","context_length":16384}),
        ),
        (
            "gguf",
            json!({"architecture":"qwen3moe","total":256,"context_length":16384}),
        ),
        (
            "gguf",
            json!({"architecture":"qwen3","total":9000,"context_length":16384}),
        ),
        (
            "gguf",
            json!({"architecture":"qwen3","total":256,"context_length":0}),
        ),
        (
            "siblings",
            json!([blob("Name-Q8_0.gguf", 1), blob("Name-plus-Q4_0.gguf", 2)]),
        ),
    ] {
        let mut other = item.clone();
        other[key] = change;
        let unpriced = read(&other);
        assert!(unpriced.dimensions.is_none());
        assert!(!unpriced.preserves_files(&listed));
    }
    item["gguf"] = json!(["qwen3", 256, 16384]);
    assert!(parse(REPO, &item.to_string()).is_err());
}

#[test]
fn public_listing_uses_each_lfs_file_and_groups_in_shard_order() {
    let result = read(&response(&[
        "BF16/Model-BF16-00002-of-00002.gguf",
        "Name-UD-Q4_K_XL.gguf",
        "Name.q4_0.gguf",
        "BF16/Model-BF16-00001-of-00002.gguf",
        "IQ3_XXS/Name.gguf",
        "Name-Q4_K_S.gguf",
        "other/Name-Q4_K_M.gguf",
    ]));
    assert_eq!(result.source.as_deref(), Some("studio/Name"));
    assert_eq!(result.architecture.as_deref(), Some("qwen35"));
    assert_eq!(result.license.as_deref(), Some("apache-2.0"));
    assert_eq!(result.updated, "2026-03-02T14:08:36.000Z");
    assert_eq!(
        result
            .files
            .iter()
            .map(|f| f.quant.as_str())
            .collect::<Vec<_>>(),
        ["BF16", "IQ3_XXS", "Q4_0", "Q4_K_M", "Q4_K_S", "UD-Q4_K_XL"]
    );
    let parts = &result.files[0].files;
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].source, "BF16/Model-BF16-00001-of-00002.gguf");
    assert_eq!(parts[0].name, "Model-BF16-00001-of-00002.gguf");
    assert_eq!(parts[0].bytes, 127);
    assert_eq!(parts[0].sha256, format!("{:064x}", 4));
    assert_eq!(parts[1].sha256, format!("{:064x}", 1));
}

#[test]
fn shared_middle_parts_do_not_join_or_relabel_the_published_sets() -> Result<()> {
    // Public API /revision/{sha}?blobs=true, projected onto the fields read
    // by observe. The 77 sibling names and LFS sizes and hashes are unchanged.
    let body = include_str!("tests/flash-next.json");
    let data: Response = serde_json::from_str(body)?;
    let catalog = crate::catalog::Catalog::bundled()?;
    let (listing, confirmed, alias) = observe(&data.id, body, &catalog.models)?;
    assert!(confirmed.is_empty() && !alias && listing.dimensions.is_none());
    assert_eq!(listing.license.as_deref(), Some("other"));
    assert_eq!(listing.license_name.as_deref(), Some("qwen-community-1.0"));
    assert_eq!(listing.unmatched_splits, None);
    assert!(listing.unmatched_quants.is_empty());
    assert_eq!(listing.conflicting_splits, Some(3));
    let groups = listing
        .files
        .iter()
        .map(|f| (f.quant.as_str(), f.files.len()))
        .collect::<Vec<_>>();
    assert_eq!(
        groups,
        [
            ("BF16", 8),
            ("UD-IQ1_M", 3),
            ("UD-IQ1_S", 3),
            ("UD-IQ2_XS", 3),
            ("UD-IQ3_XXS", 4),
            ("UD-IQ4_XS", 4),
            ("UD-Q2_0", 3),
            ("UD-Q2_K_XL", 4),
            ("UD-Q3_K_XL", 4),
            ("UD-Q4_K_XL", 4),
        ]
    );
    let q2 = &listing.files[6].files;
    assert_eq!(q2.iter().map(|p| p.bytes).sum::<u64>(), 70_549_891_738);
    assert_eq!(q2[2].sha256, listing.files[1].files[2].sha256);

    // Simulate an independent review of Q8_0 only. UD-Q5_K_XL and UD-Q6_K_XL
    // share parts 2 and 3, but their last three parts differ. The proof must
    // neither cover those sets nor change the ordinary discovery result.
    let mut pin = catalog.get("q4-35")?.clone();
    pin.repo = data.id.clone();
    pin.revision = data.sha;
    pin.quant = "Q8_0".into();
    pin.files = data
        .siblings
        .into_iter()
        .filter(|b| b.rfilename.starts_with("Q8_0/"))
        .map(|b| b.part().unwrap())
        .collect();
    assert_eq!(pin.files.len(), 6);
    let (reviewed, matches, alias) = observe(&data.id, body, std::slice::from_ref(&pin))?;
    assert!(!alias);
    assert_eq!(matches, [confirmation(&pin)]);
    assert_eq!(json!(reviewed), json!(listing));
    pin.files[3].bytes += 1;
    assert!(observe(&data.id, body, &[pin])?.1.is_empty());
    Ok(())
}

#[test]
fn no_automatic_join_to_either_of_qwen4s_two_tables() {
    let mut listing = response(&[
        "Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf",
        "Qwen4-35B-A3B-GSQ-RCO-Q4_K_S-00001-of-00002.gguf",
        "ngram/Qwen4-35B-A3B-ngram-Q8_0.gguf",
        "ngram/Qwen4-35B-A3B-ngram-BF16.gguf",
        "mmproj-Qwen4-35B-A3B-BF16.gguf",
    ]);
    let catalog = crate::catalog::Catalog::bundled().unwrap();
    let model = catalog.get("q4-35").unwrap();
    listing["id"] = json!(model.repo);
    listing["modelId"] = json!(model.repo);
    for (position, p) in [0, 2].into_iter().zip(&model.files) {
        listing["siblings"][position] = json!({
            "rfilename":p.source, "size":p.bytes, "lfs":{"size":p.bytes,"sha256":p.sha256}
        });
    }
    let body = listing.to_string();
    let summary = parse(&model.repo, &body).unwrap();
    assert!(summary.files.is_empty());
    assert_eq!(summary.unmatched_splits, Some(2));
    assert_eq!(summary.unmatched_quants, ["IQ3_XXS", "Q4_K_S"]);
    let (reviewed, matches, ..) = observe(&model.repo, &body, &catalog.models).unwrap();
    assert_eq!(matches, [confirmation(model)]);
    assert_eq!(serde_json::to_value(reviewed).unwrap(), json!(summary));
}

#[test]
fn split_summary_counts_sets_once_and_lists_unique_precisions() {
    let mut input = response(&[
        "a/One-Q4_K_M-00003-of-00004.gguf",
        "b/One-Q4_K_M-00001-of-00004.gguf",
        "a/One-Q4_K_M-00001-of-00004.gguf",
        "Two-UD_Q3_K_XL-00001-of-00002.gguf",
        "Three-IQ3_S.gguf",
    ]);
    let listing = read(&input);
    assert_eq!(listing.files.len(), 1);
    let saved = json!(listing);
    assert_eq!(saved["unmatchedSplits"], 3);
    assert_eq!(saved["unmatchedQuants"], json!(["Q4_K_M", "UD-Q3_K_XL"]));
    input["siblings"].as_array_mut().unwrap().reverse();
    assert_eq!(saved, json!(read(&input)));
    serde_json::from_value::<HubFiles>(saved.clone())
        .unwrap()
        .validate()
        .unwrap();

    for (key, bad) in [
        ("unmatchedSplits", json!(0)),
        ("unmatchedSplits", json!(1)),
        ("unmatchedSplits", json!(4096)), // one complete file already present
        ("unmatchedSplits", json!(4097)),
        ("unmatchedSplits", Value::Null),
        ("unmatchedQuants", json!([])),
        ("unmatchedQuants", json!(["Q4_K_M", "Q4_K_M"])),
        ("unmatchedQuants", json!(["Q8_0", "Q4_K_M"])),
        ("unmatchedQuants", json!(["<script>"])),
        ("unmatchedQuants", json!(["UD-unknown"])),
    ] {
        let mut tampered = saved.clone();
        tampered[key] = bad;
        assert!(
            serde_json::from_value::<HubFiles>(tampered)
                .unwrap()
                .validate()
                .is_err()
        );
    }
}

#[test]
fn split_summary_is_bounded_by_the_listing_size() {
    let mut input = response(&[]);
    input["siblings"] = Value::Array(
        (1..=4096)
            .map(|i| blob(&format!("M{i}-Q4_0-00001-of-00002.gguf"), i))
            .collect(),
    );
    let mut listing = read(&input);
    assert_eq!(listing.unmatched_splits, Some(4096));
    assert_eq!(listing.unmatched_quants, ["Q4_0"]);
    listing.unmatched_splits = Some(4097);
    assert!(listing.validate().is_err());
}

#[test]
fn conflicting_counts_exclude_single_files_and_incomplete_sets() {
    let mut input = response(&[
        "A-Q4_0-00001-of-00002.gguf",
        "A-Q4_0-00002-of-00002.gguf",
        "Alias-Q4_0.gguf",
        "Partial-PTQ1_0-00001-of-00002.gguf",
        "Distinct-Q8_0.gguf",
    ]);
    input["siblings"][2] = blob("Alias-Q4_0.gguf", 1);
    let mut result = read(&input);
    assert_eq!(result.files.len(), 1);
    assert_eq!(result.conflicting_splits, Some(1));
    assert_eq!(result.unmatched_splits, Some(1));
    assert_eq!(result.unmatched_quants, ["PTQ1_0"]);
    input["siblings"].as_array_mut().unwrap().reverse();
    assert_eq!(json!(result), json!(read(&input)));
    result.conflicting_splits = Some(2047);
    result.validate().unwrap();
    for n in [0, 2048, u16::MAX] {
        result.conflicting_splits = Some(n);
        assert!(result.validate().is_err());
    }
}

#[test]
fn hidden_groups_preserve_the_exact_shard_order_across_a_restart() {
    let mut input = response(&[
        "Name-Q8_0-00001-of-00003.gguf",
        "Name-Q8_0-00002-of-00003.gguf",
        "Name-Q8_0-00003-of-00003.gguf",
    ]);
    let prior = read(&input);
    input["siblings"]
        .as_array_mut()
        .unwrap()
        .push(blob("Name-Q2_0.gguf", 1));
    let current = read(&input);
    assert!(current.files.is_empty());
    let mut saved: HubFiles = serde_json::from_value(json!(current)).unwrap();
    saved.validate().unwrap();
    assert!(saved.preserves_files(&prior));
    assert!(!prior.preserves_files(&saved));
    for (i, id) in [(1, 3), (2, 2)] {
        input["siblings"][i]["lfs"]["sha256"] = json!(format!("{id:064x}"));
    }
    let reordered = read(&input);
    assert!(!reordered.preserves_files(&prior));
    assert!(!reordered.preserves_files(&saved));
    saved.conflicts.reverse();
    assert!(saved.validate().is_err());
    saved.conflicts = vec!["invalid".into()];
    assert!(saved.validate().is_err());
}

#[test]
fn invalid_or_ambiguous_parts_do_not_imply_missing_files() {
    let first = "Model-Q4_0-00001-of-00004.gguf";
    for other in [
        blob(first, 2),
        blob("Model-Q4_0-00002-of-00003.gguf", 2),
        blob("Model-Q4_0-00005-of-00004.gguf", 2),
        blob("Model-Q4_0-00002-of-00004.gguf", 1),
        blob("Model-Q4_0.gguf", 2),
        json!({"rfilename":"Model-Q4_0-00002-of-00004.gguf","size":127}),
    ] {
        let mut listing = response(&[first]);
        listing["siblings"].as_array_mut().unwrap().push(other);
        assert!(read(&listing).unmatched_splits.is_none());
    }
    let mut listing = response(&[first]);
    listing["siblings"][0]["lfs"]["sha256"] = json!("bad");
    assert!(read(&listing).unmatched_splits.is_none());
    let mut listing = response(&[first]);
    listing["tags"] = json!(["adapter"]);
    assert!(read(&listing).unmatched_splits.is_none());
}

#[test]
fn only_an_unambiguous_base_and_license_are_recorded() {
    let mut value = response(&[]);
    value["cardData"] = Value::Null;
    value["pipeline_tag"] = Value::Null;
    value["gguf"] = Value::Null;
    value["tags"]
        .as_array_mut()
        .unwrap()
        .push(json!("conversational"));
    let parsed = read(&value);
    assert_eq!(parsed.source.as_deref(), Some("studio/Name"));
    assert_eq!(parsed.license.as_deref(), Some("apache-2.0"));
    assert!(parsed.architecture.is_none());

    value["cardData"] = json!({"base_model":"other/Name", "license":"mit"});
    let parsed = read(&value);
    assert!(parsed.source.is_none() && parsed.license.is_none());
    value["tags"] = json!(["text-generation"]);
    assert_eq!(read(&value).source.as_deref(), Some("other/Name"));
    for bad in [
        json!(["a/b", "b/a"]),
        json!("../../private"),
        json!("me/repo/resolve/file"),
        json!(REPO),
    ] {
        value["cardData"]["base_model"] = bad;
        assert!(read(&value).source.is_none());
    }
}

#[test]
fn custom_license_names_require_the_other_marker_and_a_safe_identifier() {
    let mut input = response(&["M-Q2_0.gguf"]);
    input["cardData"]["license_name"] = json!("custom-1.0");
    assert!(read(&input).license_name.is_none());
    input["cardData"]["license"] = json!("other");
    assert!(read(&input).license_name.is_none()); // tag still says apache-2.0
    input["tags"][3] = json!("license:other");
    let parsed = read(&input);
    assert_eq!(parsed.license.as_deref(), Some("other"));
    assert_eq!(json!(parsed)["licenseName"], "custom-1.0");
    let mut bad = parsed.clone();
    bad.license = Some("apache-2.0".into());
    assert!(bad.validate().is_err());
    for invalid in [
        Value::Null,
        json!(["custom-1.0"]),
        json!(""),
        json!("OTHER"),
        json!("license\nname"),
        json!("https://example.com"),
        json!("x".repeat(61)),
    ] {
        input["cardData"]["license_name"] = invalid.clone();
        let fallback = read(&input);
        assert_eq!(fallback.license.as_deref(), Some("other"));
        assert_eq!(fallback.files.len(), 1);
        assert!(json!(fallback).get("licenseName").is_none());
        if let Some(s) = invalid.as_str() {
            let mut cached = parsed.clone();
            cached.license_name = Some(s.to_owned());
            assert!(cached.validate().is_err());
        }
    }
}

#[test]
fn rejects_an_unrelated_private_oversized_or_non_text_response() {
    for (key, bad) in [
        ("id", json!("another/Name-GGUF")),
        ("modelId", json!("another/Name-GGUF")),
        ("private", json!(true)),
        ("disabled", json!(true)),
        ("gated", json!("manual")),
        ("gated", json!(true)),
        ("pipeline_tag", json!("text-to-image")),
        ("sha", json!("A".repeat(40))),
        ("sha", json!("main")),
        ("lastModified", json!("2026-02-31T14:08:36.000Z")),
        ("lastModified", json!("1995-02-01T14:08:36.000Z")),
        ("tags", json!(["text-generation", 42])),
        ("siblings", json!(vec![json!({"rfilename":"unused"}); 4097])),
    ] {
        let mut value = response(&[]);
        value[key] = bad;
        assert!(parse(REPO, &value.to_string()).is_err(), "{key}");
    }
    let mut value = response(&[]);
    value["private"] = Value::Null;
    assert!(parse(REPO, &value.to_string()).is_err());
    value["extra"] = json!("x".repeat(2 * 1024 * 1024));
    value["private"] = json!(false);
    assert!(parse(REPO, &value.to_string()).is_err());
}

#[test]
fn unknowns_sidecars_and_unsafe_paths_do_not_hide_good_files() {
    for bad in [
        "mmproj-F16",
        "a-MMPROJ-f32",
        "MTP/mtp-model-Q8_0",
        "aux/Name-Q4_0",
        "clip-Q4_0",
        "imatrix-Q4_0",
        "dspark-DeepSeek-V4.1-Flash-1214-Q8_0",
        "dspark/dspark-DeepSeek-V4.1-Flash-1214-BF16",
        "DSpark2/Name-Q4_K_M",
        "Name.draft3.Q4_0",
        "eagle3-Q4_0",
        "dflash-Name-Q4_0",
        "dflash2/Name-Q4_0",
        "LoRA/A-Q4_0",
        "a.adapter.Q4_0",
        "Projector.F16",
        "Unknown",
        "a-Q99_DANGER",
        "a-Q4_K_XXX",
        "a-IQ4_CRAZY",
        "../x-Q4_0",
        "sub/../x-Q4_0",
        "x\\y-Q4_0",
        "/x-Q4_0",
        "x//y-Q4_0",
        "-x-Q4_0",
        "D:x-Q4_0",
        "a%2fb-Q4_0",
        "line\nbreak-Q4_0",
        "CON.txt/x-Q4_0",
        "COM1.Q4_0",
        "a-Q4_0-00000-of-00002",
        "a-Q4_0-00001-of-00129",
        "a-Q4_0-1-of-1",
        "a-Q4_0-00002-of-00002",
        "Q8_0/Model-Q4_K_M",
        "Q8_0/Model-Q99_BAD",
        "Q8_0/Model-UD-Q2_0",
        "Q8_0/Model-PTQ1_BAD",
        "Q8_0/Model-F8_E4M3_V2",
        "M-PTQ1_0-Q4_K_M",
        "M-F8_E4M3-Q4_K_M",
        "M-MXFP4_MOE-Q4_K_M",
        "X-Q4_K_M-Q8_0",
        "Q8_0/Name-00001-OF-00002",
    ] {
        let value = response(&[&format!("{bad}.gguf"), "ok-Q5_K_M.gguf"]);
        let parsed = read(&value);
        assert_eq!(parsed.files.len(), 1, "{bad}");
        assert_eq!(parsed.files[0].quant, "Q5_K_M");
    }
}

#[test]
fn draft_repositories_do_not_turn_plain_files_into_models() {
    for label in ["DSpark", "DSpark2", "Draft3", "EAGLE3", "dflash2"] {
        let repo = format!("studio/Name-{label}-GGUF");
        let mut value = response(&["Name-BF16.gguf", "Name-Q8_0-00001-of-00002.gguf"]);
        let mut cached = read(&value);
        cached.repo = repo.clone();
        assert!(cached.validate().is_err());
        value["id"] = json!(repo);
        value["modelId"] = json!(repo);
        let listing = parse(&repo, &value.to_string()).unwrap();
        assert!(listing.files.is_empty(), "{repo}");
        assert_eq!(listing.unmatched_splits, None);
        assert_eq!(json!(listing)["excluded"], "component");
    }
    assert!(!sidecar_repo("dspark/Name-GGUF"));
    assert_eq!(
        read(&response(&["Drafting-Q4_0.gguf", "EagleEye-BF16.gguf"]))
            .files
            .len(),
        2
    );
}

#[test]
fn reject_missing_or_ambiguous_siblings_as_a_group() {
    let first = "q4/A-Q4_0-00001-of-00002.gguf";
    let second = "q4/A-Q4_0-00002-of-00002.gguf";
    let mut value = response(&[first, second]);
    for file in [
        blob(first, 2),
        blob(second, 1),
        blob("other/A-Q4_0-00002-of-00002.gguf", 2),
        blob("q4/A-Q4_0-00002-of-00003.gguf", 2),
        blob("q4/a-Q4_0-00002-of-00002.gguf", 2),
        blob("q4/A-Q4_0.gguf", 2),
        json!({"rfilename":second,"size":127}),
        json!({"rfilename":second,"size":0,"lfs":{"size":0,"sha256":"b".repeat(64)}}),
        json!({"rfilename":second,"size":127,"lfs":{"size":133,"sha256":"b".repeat(64)}}),
        json!({"rfilename":second,"size":127,"lfs":{"size":127,"sha256":"B".repeat(64)}}),
        json!({"rfilename":second,"size":127,"lfs":{"size":127,"sha256":"b".repeat(63)}}),
    ] {
        value["siblings"][1] = file;
        assert!(read(&value).files.is_empty());
    }
    let mut value = response(&["model-Q4_K_L.gguf", "model-Q4_K_M.gguf"]);
    value["siblings"][1] = blob("model-Q4_K_M.gguf", 1);
    assert!(read(&value).files.is_empty());
}

#[test]
fn saved_results_require_the_original_safe_order_and_valid_fields() {
    let original = read(&response(&[
        "a/M-Q8_0-00001-of-00002.gguf",
        "a/M-Q8_0-00002-of-00002.gguf",
    ]));
    let saved = serde_json::to_value(&original).unwrap();
    assert!(saved.get("conflictingSplits").is_none());
    assert!(saved.get("licenseName").is_none());
    assert!(saved.get("unmatchedSplits").is_none());
    assert!(saved.get("unmatchedQuants").is_none());
    serde_json::from_value::<HubFiles>(saved.clone())
        .unwrap()
        .validate()
        .unwrap();
    for (path, bad) in [
        ("/repo", json!("../Name")),
        ("/revision", json!("main")),
        ("/updated", json!("now")),
        ("/source", json!("../Name")),
        ("/architecture", json!("<img>")),
        ("/license", json!("go\nhere")),
        ("/files/0/quant", json!("Q4_K_M")),
        ("/files/0/files/0/name", json!("../model.gguf")),
        (
            "/files/0/files/1/source",
            json!("b/M-Q8_0-00002-of-00002.gguf"),
        ),
        ("/files/0/files/1/sha256", json!("wrong")),
        ("/files/0/files/1/bytes", json!(0)),
    ] {
        let mut tampered = saved.clone();
        *tampered.pointer_mut(path).unwrap() = bad;
        assert!(
            serde_json::from_value::<HubFiles>(tampered)
                .unwrap()
                .validate()
                .is_err(),
            "{path}"
        );
    }
    let mut tampered = original.clone();
    tampered.files[0].files.reverse();
    assert!(tampered.validate().is_err());
    tampered.files[0].files.pop();
    assert!(tampered.validate().is_err());
    let mut tampered = saved;
    tampered["files"][0]["download"] = json!("unexpected");
    assert!(serde_json::from_value::<HubFiles>(tampered).is_err());
}

#[test]
fn shard_and_snapshot_limits_are_inclusive() {
    let mut input = response(&[]);
    let mut shards = Vec::new();
    for quant in [
        "Q4_K_M", "Q4_0", "Q5_K_S", "Q5_0", "IQ3_S", "IQ4_NL", "F16", "Q8_0",
    ] {
        for i in 1..=128 {
            shards.push(blob(
                &format!("Model-{quant}-{i:05}-of-00128.gguf"),
                shards.len() as u32 + 1,
            ));
        }
    }
    input["siblings"] = Value::Array(shards);
    let mut parsed = read(&input);
    assert_eq!(parsed.files.len(), 8);
    assert!(parsed.files.iter().all(|f| f.files.len() == 128));
    input["siblings"]
        .as_array_mut()
        .unwrap()
        .push(blob("Other-Q2_K.gguf", 1025));
    assert!(parse(REPO, &input.to_string()).is_err());
    parsed
        .files
        .push(read(&response(&["Other-Q2_K.gguf"])).files.remove(0));
    parsed.files.last_mut().unwrap().files[0].sha256 = "b".repeat(64);
    assert!(parsed.validate().is_err());
}

#[test]
fn a_cached_file_name_and_size_must_identify_one_digest() {
    let listing = response(&["Q4_K_M/Name.gguf", "Q8_0/name.gguf"]);
    assert!(read(&listing).files.is_empty());
    let mut cached = read(&response(&["Q4_K_M/Name.gguf"]));
    let mut other = read(&response(&["Q8_0/name.gguf"]));
    other.files[0].files[0].sha256 = "c".repeat(64);
    cached.files.extend(other.files);
    assert!(cached.validate().is_err());
}

#[test]
fn a_plain_name_does_not_make_an_adapter_a_standalone_model() {
    let mut input = response(&["Name-Q4_K_M.gguf"]);
    let mut cached = read(&input);
    assert!(json!(cached).get("excluded").is_none());
    for tag in ["adapter", "lora", "peft", "base_model:adapter:studio/Name"] {
        input["tags"] = json!(["gguf", tag]);
        let excluded = read(&input);
        assert!(excluded.files.is_empty());
        assert_eq!(json!(excluded)["excluded"], "adapter");
        assert!(!cached.preserves_files(&excluded));
    }
    cached.excluded = Some(Exclusion::Adapter);
    assert!(cached.validate().is_err());
    cached.excluded = None;
    let repo = "studio/Name-LoRA-GGUF";
    input["tags"] = json!(["gguf"]);
    input["id"] = json!(repo);
    input["modelId"] = json!(repo);
    assert!(parse(repo, &input.to_string()).unwrap().files.is_empty());
    cached.repo = repo.into();
    assert!(cached.validate().is_err());
}

#[test]
fn an_unrecognized_repository_has_no_invented_exclusion() {
    let mut input = response(&["unknown.gguf"]);
    input["tags"] = json!(["gguf", "adapters", "lora-style", "peft-model"]);
    let mut listing = read(&input);
    assert!(listing.files.is_empty());
    assert!(json!(listing).get("excluded").is_none());
    listing.excluded = Some(Exclusion::Component);
    assert!(listing.validate().is_err());
    listing.excluded = Some(Exclusion::Adapter);
    listing.conflicting_splits = Some(1);
    assert!(listing.validate().is_err());
    listing.conflicting_splits = None;
    listing.unmatched_splits = Some(1);
    listing.unmatched_quants.push("Q2_0".into());
    assert!(listing.validate().is_err());
}

#[test]
fn one_precision_can_describe_several_independent_sets() {
    let mut input = response(&[
        "v2/Model-Q6_K.gguf",
        "v1/Model-Q6_K.gguf",
        "Other-Q6_K.gguf",
        "A-Q6_K-00002-of-00002.gguf",
        "B-Q6_K-00001-of-00002.gguf",
        "A-Q6_K-00001-of-00002.gguf",
        "B-Q6_K-00002-of-00002.gguf",
        "partial/Model-Q6_K-00001-of-00002.gguf",
        "different/Model-Q6_K-00002-of-00002.gguf",
        "broken-Q6_K.gguf",
    ]);
    input["siblings"][0]["size"] = json!(128);
    input["siblings"][0]["lfs"]["size"] = json!(128);
    input["siblings"][9]["lfs"] = Value::Null;
    let parsed = read(&input);
    assert!(parsed.files.iter().all(|group| group.quant == "Q6_K"));
    assert_eq!(parsed.unmatched_splits, Some(1));
    assert_eq!(parsed.unmatched_quants, ["Q6_K"]);
    let sets = parsed
        .files
        .iter()
        .map(|group| {
            group
                .files
                .iter()
                .map(|p| p.source.as_str())
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    assert_eq!(
        sets,
        [
            vec!["A-Q6_K-00001-of-00002.gguf", "A-Q6_K-00002-of-00002.gguf"],
            vec!["B-Q6_K-00001-of-00002.gguf", "B-Q6_K-00002-of-00002.gguf"],
            vec!["Other-Q6_K.gguf"],
            vec!["v1/Model-Q6_K.gguf"],
            vec!["v2/Model-Q6_K.gguf"],
        ]
    );
    input["siblings"].as_array_mut().unwrap().reverse();
    let saved = serde_json::to_value(&parsed).unwrap();
    assert_eq!(serde_json::to_value(read(&input)).unwrap(), saved);
    let mut cached: HubFiles = serde_json::from_value(saved).unwrap();
    cached.validate().unwrap();
    cached.files[4].files[0].bytes = 127;
    assert!(cached.validate().is_err());
}

#[test]
fn aliases_invalidate_only_the_conflicting_sets() {
    let mut input = response(&[
        "Model-Q4_K_M.gguf",
        "alias-Q4_K_M.gguf",
        "Other-Q4_K_M.gguf",
        "a/Name-Q4_K_M.gguf",
        "b/name-Q4_K_M.gguf",
    ]);
    input["siblings"][1] = blob("alias-Q4_K_M.gguf", 1);
    let parsed = read(&input);
    assert_eq!(parsed.files.len(), 1);
    assert_eq!(parsed.files[0].files[0].source, "Other-Q4_K_M.gguf");
}

#[test]
fn a_single_file_and_a_split_with_the_same_stem_are_ambiguous_even_in_cache() {
    let mut input = response(&[
        "M-Q4_0.gguf",
        "M-Q4_0-00001-of-00002.gguf",
        "M-Q4_0-00002-of-00002.gguf",
    ]);
    assert!(read(&input).files.is_empty());
    let single = input["siblings"].as_array_mut().unwrap().remove(0);
    let mut cached = read(&input);
    input["siblings"] = json!([single]);
    cached.files.extend(read(&input).files);
    assert_eq!(cached.files.len(), 2);
    assert!(cached.validate().is_err());
}

#[test]
fn complete_sets_can_share_an_identical_tail_but_not_a_head_or_an_inconsistent_part() {
    let mut input = response(&[
        "A-Q8_0-00001-of-00003.gguf",
        "A-Q8_0-00002-of-00003.gguf",
        "A-Q8_0-00003-of-00003.gguf",
        "B-Q8_0-00001-of-00003.gguf",
        "B-Q8_0-00002-of-00003.gguf",
        "B-Q8_0-00003-of-00003.gguf",
        "C-IQ3_S-00001-of-00003.gguf",
        "C-IQ3_S-00002-of-00003.gguf",
        "C-IQ3_S-00003-of-00003.gguf",
    ]);
    for index in [4, 5, 7, 8] {
        input["siblings"][index]["lfs"] = input["siblings"][index % 3]["lfs"].clone();
    }
    let parsed = read(&input);
    assert_eq!(parsed.files.len(), 3);
    parsed.validate().unwrap();
    let mut mismatched = parsed.clone();
    mismatched.files[2].files[1].bytes += 1;
    assert!(mismatched.validate().is_err());
    let mut repeated = parsed;
    repeated.files[2].files[1].sha256 = repeated.files[2].files[2].sha256.clone();
    assert!(repeated.validate().is_err());

    let mut fork = input.clone();
    fork["siblings"][8]["lfs"]["sha256"] = json!("a".repeat(64));
    assert!(read(&fork).files.is_empty());
    let mut duplicate = input.clone();
    duplicate["siblings"][6]["lfs"] = input["siblings"][0]["lfs"].clone();
    let remaining = read(&duplicate);
    assert_eq!(remaining.files.len(), 1);
    assert_eq!(
        remaining.files[0].files[0].source,
        "B-Q8_0-00001-of-00003.gguf"
    );

    input["siblings"][7]["size"] = json!(126);
    input["siblings"][7]["lfs"]["size"] = json!(126);
    assert!(read(&input).files.is_empty());
}

#[test]
fn an_identically_named_tail_in_two_directories_must_identify_one_digest() {
    let mut input = response(&[
        "old/M-Q8_0-00001-of-00002.gguf",
        "old/M-Q8_0-00002-of-00002.gguf",
        "new/M-Q8_0-00001-of-00002.gguf",
        "new/M-Q8_0-00002-of-00002.gguf",
    ]);
    input["siblings"][2]["size"] = json!(128);
    input["siblings"][2]["lfs"]["size"] = json!(128);
    assert!(read(&input).files.is_empty());
    input["siblings"][3]["lfs"] = input["siblings"][1]["lfs"].clone();
    let parsed = read(&input);
    assert_eq!(parsed.files.len(), 2);
    let mut cached = parsed;
    cached.files[1].files[1].sha256 = "d".repeat(64);
    assert!(cached.validate().is_err());
}

#[test]
fn same_precision_groups_still_count_towards_the_snapshot_limit() {
    let mut input = response(&[]);
    input["siblings"] = Value::Array(
        (1..=128)
            .map(|i| blob(&format!("Model{i}-Q4_K_M.gguf"), i))
            .collect(),
    );
    assert_eq!(read(&input).files.len(), 128);
    input["siblings"]
        .as_array_mut()
        .unwrap()
        .push(blob("Other-Q4_K_M.gguf", 129));
    assert!(parse(REPO, &input.to_string()).is_err());
}
