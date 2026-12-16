use super::*;

const EXTRA: &str = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER: &str = "Qwen2.5-0.5B-Instruct-Q4_K_S.gguf";

fn listing(id: &str, filename: &str) -> Result<(Query, Value)> {
    let catalog = Catalog::bundled()?;
    let model = catalog.get(id)?;
    let pin = &model.files[0];
    let mut body = hit();
    body["id"] = json!(model.repo);
    body["sha"] = json!(model.revision);
    body["cardData"] = json!({"base_model":model.source, "license":model.license});
    body["gguf"] = json!({"architecture":model.architecture});
    body["siblings"] = json!([
        {"rfilename":pin.source, "size":pin.bytes, "lfs":{"size":pin.bytes, "sha256":pin.sha256}},
        {"rfilename":filename, "size":1000, "lfs":{"size":1000, "sha256":"a".repeat(64)}},
    ]);
    Ok((
        Query::Revision {
            repo: model.repo.clone(),
            revision: model.revision.clone(),
        },
        body,
    ))
}

fn aliased() -> Result<(Query, Value)> {
    let (query, mut body) = listing("q25-05", OTHER)?;
    let mut alias = body["siblings"][0].clone();
    alias["rfilename"] = json!("Qwen2.5-0.5B-Instruct-Q4_K_L.gguf");
    body["siblings"].as_array_mut().unwrap().push(alias);
    Ok((query, body))
}

#[test]
fn publisher_spelling_is_preserved_through_an_explicit_selection() -> Result<()> {
    for (id, name, quant) in [
        ("phi4-mini", "Phi-4-mini-instruct.BF16.gguf", "BF16"),
        ("phi4-mini", "Phi-4-mini-instruct.Q8_0.gguf", "Q8_0"),
        ("granite4-350m", "granite-4.0-350m-bf16.gguf", "BF16"),
        ("q25-coder", "Qwen2.5-Coder-7B-Instruct-f16.gguf", "F16"),
    ] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let (query, body) = listing(id, name)?;
        let report = serde_json::to_value(trial(&query, &db, body)?)?;
        assert!(
            report["choices"]
                .as_array()
                .unwrap()
                .contains(&json!({"kind":"additional","id":EXTRA}))
        );
        assert_eq!(
            serde_json::to_value(lookup(root.path(), &query, None)?)?,
            report
        );
        let selected = db.selected_catalog(Some(EXTRA))?;
        let extra = selected.get(EXTRA)?;
        let part = &extra.files[0];
        assert_eq!(extra.quant, quant);
        assert_eq!(part.name, name);
        assert_eq!(part.source, name);
        assert_eq!(extra.revision, selected.get(id)?.revision);
        assert!(extra.url(part).ends_with(&format!("/{name}")));
        assert!(db.selected_catalog(None)?.get(EXTRA).is_err());
    }
    Ok(())
}

#[test]
fn different_stems_paths_unsupported_types_and_duplicate_precisions_stay_listed() -> Result<()> {
    for name in [
        "phi-4-mini-instruct.BF16.gguf",
        "Phi-4-mini-instruct.finetune.BF16.gguf",
        "Phi-4-mini-instruct_BF16.gguf",
        "subdir/Phi-4-mini-instruct.BF16.gguf",
        "Phi-4-mini-instruct.BF16-00001-of-00001.gguf",
        "Phi-4-mini-instruct.IQ3_M.gguf",
        "Phi-4-mini-instruct.UD-Q4_K_S.gguf",
        "Phi-4-mini-instruct.BF16.gguf",
    ] {
        let (query, mut body) = listing("phi4-mini", name)?;
        if name == "Phi-4-mini-instruct.BF16.gguf" {
            body["siblings"].as_array_mut().unwrap().push(json!({
                "rfilename":"Phi-4-mini-instruct-bf16.gguf", "size":2000,
                "lfs":{"size":2000, "sha256":"b".repeat(64)}
            }));
        }
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let report = trial(&query, &db, body)?;
        assert!(
            report
                .choices
                .iter()
                .any(|c| matches!(c, choices::Choice::Listed)),
            "{name}"
        );
        assert!(
            !report
                .choices
                .iter()
                .any(|c| matches!(c, choices::Choice::Additional { .. })),
            "{name}"
        );
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
    }
    Ok(())
}

#[test]
fn only_the_reviewed_path_can_anchor_another_file_after_eviction() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (query, body) = aliased()?;
    let report = serde_json::to_value(trial(&query, &db, body.clone())?)?;
    assert_eq!(
        report["choices"],
        json!([
            {"kind":"additional","id":EXTRA}, {"kind":"indexed","id":"q25-05"}
        ])
    );
    assert_eq!(
        report["data"]["value"]["files"][1]["files"],
        json!(db.catalog()?.get("q25-05")?.files)
    );
    assert!(report.get("aliased").is_none());
    assert!(!report.to_string().contains("Q4_K_L"));
    assert_eq!(
        serde_json::to_value(lookup(root.path(), &query, None)?)?,
        report
    );
    let (catalog, checked) = db.selection(Some(EXTRA))?;
    let chosen = catalog.get(EXTRA)?;
    assert_eq!(chosen.files[0].source, OTHER);
    let cancel = AtomicBool::default();
    for change in ["revision", "name", "path", "size", "layout"] {
        let mut wrong = chosen.clone();
        match change {
            "revision" => wrong.revision = "d".repeat(40),
            "name" => wrong.files[0].name = "renamed.gguf".into(),
            "path" => wrong.files[0].source = "renamed.gguf".into(),
            "size" => wrong.files[0].bytes += 1,
            _ => wrong.kv_bytes += 1,
        }
        assert!(remember(&db, &wrong, &cancel).is_err(), "{change}");
    }
    assert!(verified(&db, &db.catalog()?)?.is_empty());
    remember(&db, chosen, &cancel)?;
    let saved = db.read_index("hub-verified-v1")?.unwrap();
    assert!(!saved.contains("Q4_K_L") && !saved.contains("aliased"));
    let raw: Value = serde_json::from_str(&saved)?;
    assert_eq!(
        raw[0]["data"]["value"]["files"],
        report["data"]["value"]["files"]
    );
    for n in 0..16 {
        let mut other = body.clone();
        let repo = format!("group/other{n}");
        other["id"] = json!(repo);
        trial(&Query::Files { repo }, &db, other)?;
    }
    assert_eq!(
        serde_json::to_value(lookup(root.path(), &query, None)?)?,
        report
    );
    // Browsing uses its own slots. Fill the review slots with earlier
    // catalog revisions and prove the verified file outlives the listing.
    let when = date("2026-12-16T01:01:00Z")?;
    for n in 0..32 {
        let repo = chosen.repo.clone();
        let revision = format!("{n:040x}");
        let mut older = body.clone();
        older["sha"] = json!(revision);
        let pin = Query::Revision {
            repo: repo.clone(),
            revision,
        };
        let item = pin.parse(&repo, &older.to_string(), when, &catalog)?;
        let mut cache = Cache::read(&db)?;
        cache.check_update(&db, &item, &catalog)?;
        cache.replace(&db, &pin, &repo, item, &cancel)?;
    }
    drop(db);
    assert!(lookup(root.path(), &query, None)?.is_none());
    let db = History::open(root.path())?;
    let (reopened, at) = db.selection(Some(EXTRA))?;
    assert_eq!(checked, at);
    assert!(choices::same_choice(chosen, reopened.get(EXTRA)?));
    // A new lookup cannot silently lose the proof once the original list
    // was evicted, even if the verified file itself is still listed.
    let mut missing = body.clone();
    missing["siblings"].as_array_mut().unwrap().remove(0);
    assert!(trial(&query, &db, missing).is_err());
    assert!(lookup(root.path(), &query, None)?.is_none());
    assert_eq!(serde_json::to_value(trial(&query, &db, body)?)?, report);
    let mut reviewed = db.catalog()?;
    assert!(reviewed.get(EXTRA).is_err());
    reviewed
        .models
        .iter_mut()
        .find(|m| m.id == "q25-05")
        .unwrap()
        .revision = "d".repeat(40);
    assert!(verified(&db, &reviewed)?.is_empty());
    Ok(())
}

#[test]
fn alias_evidence_must_be_unique_complete_and_at_the_exact_reviewed_revision() -> Result<()> {
    for change in [
        "no pin",
        "duplicate",
        "different size",
        "case",
        "mixed shards",
        "revision",
        "source",
        "no license",
        "architecture",
    ] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let (_, mut body) = aliased()?;
        let query = Query::Files {
            repo: body["id"].as_str().unwrap().into(),
        };
        let mut pin = body["siblings"][0].clone();
        let parts = body["siblings"].as_array_mut().unwrap();
        match change {
            "no pin" => {
                parts.remove(0);
            }
            "duplicate" => parts.push(pin),
            "different size" => {
                parts[2]["size"] = json!(123);
                parts[2]["lfs"]["size"] = json!(123);
            }
            "case" => {
                pin["rfilename"] = json!("qwen2.5-0.5B-Instruct-Q4_K_M.gguf");
                parts.push(pin);
            }
            "mixed shards" => {
                pin["rfilename"] = json!("Qwen2.5-0.5B-Instruct-Q4_K_M-00001-of-00002.gguf");
                parts.push(pin);
            }
            "revision" => body["sha"] = json!("c".repeat(40)),
            "source" => body["cardData"]["base_model"] = json!("other/model"),
            "no license" => body["cardData"]["license"] = Value::Null,
            _ => body["gguf"]["architecture"] = json!("wrong"),
        }
        let report = trial(&query, &db, body)?;
        assert!(
            !report
                .choices
                .iter()
                .any(|c| matches!(c, choices::Choice::Additional { .. })),
            "{change}"
        );
        assert!(db.selected_catalog(Some(EXTRA)).is_err(), "{change}");
    }
    Ok(())
}

#[test]
fn older_confirmations_require_a_fresh_alias_check() -> Result<()> {
    for legacy in [false, true] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let (query, body) = aliased()?;
        trial(&query, &db, body.clone())?;
        let mut old: Value = serde_json::from_str(&db.read_index("publishers-v1")?.unwrap())?;
        let row = &mut old["records"][0];
        assert_eq!(
            row.as_object_mut().unwrap().remove("aliased"),
            Some(json!(true))
        );
        if legacy {
            row["confirmed"] = json!([db.catalog()?.get("q25-05")?.identity()]);
        }
        db.write_index("publishers-v1", &old.to_string(), || Ok(()))?;
        let report = lookup(root.path(), &query, None)?.unwrap();
        assert!(matches!(report.choices[0], choices::Choice::Listed));
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        trial(&query, &db, body)?;
        assert!(db.selected_catalog(Some(EXTRA)).is_ok());
    }
    Ok(())
}

#[test]
fn reviewing_another_file_does_not_change_the_observed_alias() -> Result<()> {
    let (query, body) = aliased()?;
    let mut catalog = Catalog::bundled()?;
    let repo = body["id"].as_str().unwrap();
    let now = date("2026-12-16T01:00:00Z")?;
    let read = |catalog: &Catalog| query.parse(repo, &body.to_string(), now, catalog);
    let old = read(&catalog)?;
    assert!(old.aliased);
    let Data::Files(files) = &old.data else {
        unreachable!()
    };
    let mut next = catalog.get("q25-05")?.clone();
    next.files = files.files[0].files.clone();
    next.quant = files.files[0].quant.clone();
    next.id = "q25-05-q4ks".into();
    catalog.models.push(next);
    catalog.validate()?;
    let fresh = read(&catalog)?;
    fresh.follows(&old, &catalog)?;
    assert!(fresh.aliased);
    let report = Report::build(fresh, &catalog);
    assert_eq!(report.choices.len(), 2);
    assert!(
        report
            .choices
            .iter()
            .all(|c| matches!(c, choices::Choice::Indexed { .. }))
    );

    // A different reviewed commit can confirm the same bytes but can no
    // longer supply a layout at the prior revision.
    catalog.models.retain(|m| m.id != "q25-05-q4ks");
    catalog
        .models
        .iter_mut()
        .find(|m| m.id == "q25-05")
        .unwrap()
        .revision = "e".repeat(40);
    let moved = read(&catalog)?;
    moved.follows(&old, &catalog)?;
    assert!(!moved.aliased);
    assert!(matches!(
        Report::build(moved, &catalog).choices[0],
        choices::Choice::Listed
    ));
    Ok(())
}

#[test]
fn excluded_alias_does_not_make_a_second_spelling_unique() -> Result<()> {
    for id in ["q25-05", "q35-9"] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let catalog = db.catalog()?;
        let model = catalog.get(id)?;
        let name = model.files[0].source.replace("-Q4_K_M", "-Q4_K_S");
        let (pin, mut body) = listing(id, &name)?;
        let mut alias = body["siblings"][0].clone();
        alias["rfilename"] = json!(name.replace("-Q4_K_S", ".q4_k_s"));
        let parts = body["siblings"].as_array_mut().unwrap();
        parts.push(alias);
        if id == "q35-9" {
            let p = &catalog.get("q35-9-q5_k_m")?.files[0];
            parts.push(json!({
                "rfilename":p.source, "size":p.bytes, "lfs":{"size":p.bytes, "sha256":p.sha256}
            }));
        }
        let first = serde_json::to_value(trial(&pin, &db, body)?)?;
        assert_eq!(first["choices"][0]["kind"], "listed");
        assert_eq!(
            first["data"]["value"]["files"][0]["files"][0]["source"],
            name
        );
        assert_eq!(
            serde_json::to_value(lookup(root.path(), &pin, None)?)?,
            first
        );
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
    }
    Ok(())
}

#[test]
fn a_newly_detected_collision_retires_both_legacy_offers() -> Result<()> {
    let (pin, mut body) = aliased()?;
    let head = Query::Files {
        repo: body["id"].as_str().unwrap().into(),
    };
    let clean = body.clone();
    body["siblings"][2]["rfilename"] = json!(OTHER.replace("-Q4_K_S", ".Q4_K_S"));
    for (refresh, other) in [(&head, &pin), (&pin, &head)] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let checked = trial(other, &db, body.clone())?.record.checked_at;
        trial(refresh, &db, body.clone())?;
        let mut prior: Value = serde_json::from_str(&db.read_index("publishers-v1")?.unwrap())?;
        for record in prior["records"].as_array_mut().unwrap() {
            let file = &mut record["data"]["value"]["files"][0];
            assert_eq!(
                file.as_object_mut().unwrap().remove("ambiguousQuant"),
                Some(json!(true))
            );
        }
        db.write_index("publishers-v1", &prior.to_string(), || Ok(()))?;
        let later = date("2026-12-16T02:00:00Z")?;
        check(
            &db,
            refresh,
            &AtomicBool::default(),
            || later,
            |_| Ok(body.to_string()),
        )?;
        let cached = lookup(root.path(), other, None)?.unwrap();
        assert_eq!(cached.record.checked_at, checked);
        assert!(matches!(cached.choices[0], choices::Choice::Listed));
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        let changed = check(
            &db,
            other,
            &AtomicBool::default(),
            || later,
            |_| Ok(clean.to_string()),
        );
        assert!(changed.is_err());
    }
    Ok(())
}

#[test]
fn a_pin_can_gain_a_split_summary_but_cannot_lose_or_relabel_it() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (pin, mut body) = aliased()?;
    let head = Query::Files {
        repo: body["id"].as_str().unwrap().into(),
    };
    let without = body.clone();
    trial(&pin, &db, without.clone())?;
    body["siblings"].as_array_mut().unwrap().push(json!({
        "rfilename":"Other-Q3_K_S-00001-of-00002.gguf", "size":250,
        "lfs":{"size":250,"sha256":"f".repeat(64)}
    }));
    let saved = serde_json::to_value(trial(&pin, &db, body.clone())?)?;
    assert_eq!(saved["data"]["value"]["unmatchedSplits"], 1);
    body["siblings"][3]["rfilename"] = json!("Other-Q5_K_S-00001-of-00002.gguf");
    for query in [&pin, &head] {
        assert!(trial(query, &db, without.clone()).is_err());
        assert!(trial(query, &db, body.clone()).is_err());
    }
    assert_eq!(
        serde_json::to_value(lookup(root.path(), &pin, None)?)?,
        saved
    );
    body["sha"] = json!("b".repeat(40));
    trial(&head, &db, body)?;
    Ok(())
}
