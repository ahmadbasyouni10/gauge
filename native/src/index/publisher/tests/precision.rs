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
fn a_retired_precision_cannot_return_as_a_personal_file() -> Result<()> {
    use crate::index::refresh::tests::publish_catalog;

    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (pin, mut body) = listing("q25-05", OTHER)?;
    let head = Query::Files {
        repo: body["id"].as_str().unwrap().into(),
    };
    let sibling = "hub-bbbbbbbbbbbbbbbbbbbbbbbb";
    body["siblings"].as_array_mut().unwrap().push(json!({
        "rfilename":OTHER.replace("Q4_K_S","Q5_K_S"), "size":1010,
        "lfs":{"size":1010,"sha256":"b".repeat(64)}
    }));
    let initial = json!(trial(&head, &db, body.clone())?);
    trial(&pin, &db, body.clone())?;
    let original = db.catalog()?;
    let personal = db.selected_catalog(Some(EXTRA))?.get(EXTRA)?.clone();
    let stop = AtomicBool::default();
    remember(&db, &personal, &stop)?;
    let neighbor = db.selected_catalog(Some(sibling))?;
    remember(&db, neighbor.get(sibling)?, &stop)?;
    let proof = db.read_index(retained::KEY)?.unwrap();
    let mut reviewed = original.clone();
    let mut entry = personal.clone();
    entry.id = "new-review".into();
    reviewed.models.push(entry);
    publish_catalog(&db, 1, &reviewed)?;
    let indexed = json!({"kind":"indexed", "id":"new-review"});
    let saved = |query| -> Result<Value> { Ok(json!(lookup(root.path(), query, None)?)) };
    assert_eq!(saved(&head)?["choices"][1], indexed);
    assert!(db.selected_catalog(Some(EXTRA)).is_err());

    // The original anchor still describes both personal precisions.
    publish_catalog(&db, 2, &original)?;
    drop(db);
    let db = History::open(root.path())?;
    for query in [&head, &pin] {
        let response = saved(query)?;
        assert_eq!(response["checkedAt"], initial["checkedAt"]);
        assert_eq!(response["choices"][1], json!({"kind":"listed"}));
        assert_eq!(response["choices"][2], initial["choices"][2]);
        assert_eq!(json!(trial(query, &db, body.clone())?), response);
    }
    assert!(db.selected_catalog(Some(EXTRA)).is_err());
    assert!(remember(&db, &personal, &stop).is_err());
    assert!(db.selected_catalog(Some(sibling))?.get(sibling).is_ok());
    let additions = verified(&db, &db.catalog()?)?;
    assert_eq!(additions.len(), 1);
    assert_eq!(additions[0].1.id, sibling);
    assert_eq!(db.read_index(retained::KEY)?, Some(proof));

    publish_catalog(&db, 3, &reviewed)?;
    assert_eq!(saved(&head)?["choices"][1], indexed);
    let restored = db.selected_catalog(Some("new-review"))?;
    assert_eq!(restored.get("new-review")?.identity(), personal.identity());
    assert!(db.selected_catalog(Some(EXTRA)).is_err());
    Ok(())
}

#[test]
fn a_complete_response_repairs_a_partial_pin_without_refreshing_the_other_scope() -> Result<()> {
    let (pin, full) = listing("q25-05", OTHER)?;
    let head = Query::Files {
        repo: full["id"].as_str().unwrap().into(),
    };
    let mut partial = full.clone();
    partial["siblings"][1]["lfs"] = Value::Null;
    for (refresh, other) in [(&head, &pin), (&pin, &head)] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let earlier = json!(trial(other, &db, partial.clone())?);
        trial(refresh, &db, partial.clone())?;
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        let later = date("2026-12-16T02:00:00Z")?;
        let update = |query, input: &Value| {
            check(
                &db,
                query,
                &AtomicBool::default(),
                || later,
                |_| Ok(input.to_string()),
            )
        };
        let repaired = json!(update(refresh, &full)?);
        assert!(repaired["checkedAt"].as_i64() > earlier["checkedAt"].as_i64());
        assert_eq!(
            repaired["choices"][1],
            json!({"kind":"additional", "id":EXTRA})
        );
        assert_eq!(json!(lookup(root.path(), other, None)?), earlier);
        let selected = db.selected_catalog(Some(EXTRA))?;
        assert_eq!(selected.get(EXTRA)?.files[0].source, OTHER);
        assert!(db.selected_catalog(None)?.get(EXTRA).is_err());
        // A matching digest at a renamed path isn't proof of the old URL.
        for query in [refresh, other] {
            for field in ["path", "size", "hash", "metadata"] {
                let mut bad = full.clone();
                let part = &mut bad["siblings"][1];
                match field {
                    "path" => part["rfilename"] = json!(OTHER.replace("-Q4", ".Q4")),
                    "size" => {
                        part["size"] = json!(1024);
                        part["lfs"]["size"] = json!(1024);
                    }
                    "hash" => part["lfs"]["sha256"] = json!("b".repeat(64)),
                    _ => bad["cardData"]["base_model"] = json!("other/name"),
                }
                assert!(update(query, &bad).is_err(), "{field}");
            }
            assert!(update(query, &partial).is_err());
        }
        assert_eq!(json!(lookup(root.path(), refresh, None)?), repaired);
        assert_eq!(json!(lookup(root.path(), other, None)?), earlier);
        assert_eq!(json!(update(other, &full)?)["choices"], repaired["choices"]);
    }
    Ok(())
}

#[test]
fn newly_visible_duplicates_withdraw_only_their_own_precision_across_scopes() -> Result<()> {
    let (pin, mut partial) = listing("q25-05", OTHER)?;
    let head = Query::Files {
        repo: partial["id"].as_str().unwrap().into(),
    };
    let sibling = |name: String, hash: &str| {
        json!({
            "rfilename": name, "size": 2000, "lfs":{"size":2000, "sha256":hash.repeat(64)}
        })
    };
    partial["siblings"]
        .as_array_mut()
        .unwrap()
        .push(sibling(OTHER.replace("Q4", "Q5"), "b"));
    let mut full = partial.clone();
    full["siblings"].as_array_mut().unwrap().extend([
        sibling(OTHER.replace("Q4", "Q3"), "c"),
        sibling(OTHER.replace("-Q4", ".Q4"), "d"),
    ]);
    for (refresh, other) in [(&head, &pin), (&pin, &head)] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        trial(other, &db, partial.clone())?;
        trial(refresh, &db, partial.clone())?;
        let chosen = db.selected_catalog(Some(EXTRA))?.get(EXTRA)?.clone();
        remember(&db, &chosen, &AtomicBool::default())?;
        let report = json!(trial(refresh, &db, full.clone())?);
        assert_eq!(report["choices"][0]["kind"], "additional");
        assert_eq!(report["choices"][2]["kind"], "listed");
        assert_eq!(report["choices"][3]["kind"], "listed");
        assert_eq!(report["choices"][4]["kind"], "additional");
        let prior = json!(lookup(root.path(), other, None)?);
        assert_eq!(prior["choices"].as_array().unwrap().len(), 3);
        assert_eq!(prior["choices"][1]["kind"], "listed");
        assert_eq!(prior["choices"][2]["kind"], "additional");
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        assert!(
            db.selected_catalog(Some("hub-bbbbbbbbbbbbbbbbbbbbbbbb"))
                .is_ok()
        );
        assert!(trial(other, &db, partial.clone()).is_err());
        assert_eq!(
            json!(trial(other, &db, full.clone())?)["choices"],
            report["choices"]
        );
    }
    Ok(())
}

#[test]
fn switching_versions_cannot_restore_an_alias_via_a_pin_or_verified_file() -> Result<()> {
    let (pin, earlier) = listing("q25-05", OTHER)?;
    let head = Query::Files {
        repo: earlier["id"].as_str().unwrap().into(),
    };
    let mut full = earlier.clone();
    let mut alias = full["siblings"][1].clone();
    alias["rfilename"] = json!(OTHER.replace("Q4_K_S", "Q2_0"));
    full["siblings"].as_array_mut().unwrap().push(alias);
    let key = "publishers-v1";
    for (fresh, stale) in [(&pin, &head), (&head, &pin)] {
        // A newer app sees the alias. A previous release cannot parse this
        // row and saves its own observation, then opens the original file.
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        trial(fresh, &db, full.clone())?;
        let saved: Value = serde_json::from_str(&db.read_index(key)?.unwrap())?;
        let mut opaque = saved["records"][0].clone();
        opaque["future"] = json!(true);
        let mut records = saved.clone();
        records["records"][0] = opaque;
        db.write_index(key, &records.to_string(), || Ok(()))?;
        trial(stale, &db, earlier.clone())?;
        let catalog = db.selected_catalog(Some(EXTRA))?;
        remember(&db, catalog.get(EXTRA)?, &AtomicBool::default())?;
        assert_eq!(verified(&db, &db.catalog()?)?.len(), 1);
        let mut records: Value = serde_json::from_str(&db.read_index(key)?.unwrap())?;
        records["records"][1] = saved["records"][0].clone();
        db.write_index(key, &records.to_string(), || Ok(()))?;
        let raw = db.read_index(retained::KEY)?;
        let report = lookup(root.path(), stale, None)?.unwrap();
        assert!(matches!(report.choices[1], choices::Choice::Listed));
        assert!(verified(&db, &db.catalog()?)?.is_empty());
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        assert_eq!(db.read_index(retained::KEY)?, raw);
        // A read is side-effect free. The next successful save must retire
        // the proof atomically, even if the browsing records later expire.
        trial(&Query::Trending, &db, json!([hit()]))?;
        assert_ne!(db.read_index(retained::KEY)?, raw);
        db.write_index(key, &serde_json::to_string(&Cache::default())?, || Ok(()))?;
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        assert!(trial(stale, &db, earlier.clone()).is_err());
    }
    Ok(())
}

#[test]
fn a_newly_recognized_alias_retires_the_exact_previous_offer() -> Result<()> {
    // The previous Hub reader skipped Q2_0. With both names recognized,
    // neither spelling of these bytes may remain an additional precision.
    let (pin, mut earlier) = listing("q25-05", OTHER)?;
    let head = Query::Files {
        repo: earlier["id"].as_str().unwrap().into(),
    };
    let mut separate = earlier["siblings"][1].clone();
    separate["rfilename"] = json!(OTHER.replace("Q4_K_S", "Q5_K_S"));
    separate["lfs"]["sha256"] = json!("b".repeat(64));
    earlier["siblings"].as_array_mut().unwrap().push(separate);
    let mut full = earlier.clone();
    let mut alias = full["siblings"][1].clone();
    alias["rfilename"] = json!(OTHER.replace("Q4_K_S", "Q2_0"));
    full["siblings"].as_array_mut().unwrap().push(alias);
    for (refresh, other) in [(&pin, &head), (&head, &pin)] {
        for verified_before in [false, true] {
            let root = tempfile::tempdir()?;
            let db = History::open(root.path())?;
            let original = trial(refresh, &db, earlier.clone())?;
            let chosen = db.selected_catalog(Some(EXTRA))?;
            if verified_before {
                trial(other, &db, earlier.clone())?;
                remember(&db, chosen.get(EXTRA)?, &AtomicBool::default())?;
            }
            for change in ["path", "size", "hash"] {
                let mut changed = full.clone();
                for i in [1, 3] {
                    let file = &mut changed["siblings"][i];
                    match change {
                        "path" => {
                            file["rfilename"] =
                                json!(file["rfilename"].as_str().unwrap().replace("-Q", ".Q"));
                        }
                        "size" => {
                            file["size"] = json!(1100);
                            file["lfs"]["size"] = json!(1100);
                        }
                        _ => file["lfs"]["sha256"] = json!("c".repeat(64)),
                    }
                }
                assert!(trial(refresh, &db, changed).is_err(), "{change}");
                assert_eq!(json!(lookup(root.path(), refresh, None)?), json!(original));
                db.selected_catalog(Some(EXTRA))?;
            }
            let current = json!(trial(refresh, &db, full.clone())?);
            assert_eq!(current["choices"].as_array().unwrap().len(), 2);
            assert!(current["data"]["value"].get("conflicts").is_none());
            assert!(db.selected_catalog(Some(EXTRA)).is_err());
            db.selected_catalog(Some("hub-bbbbbbbbbbbbbbbbbbbbbbbb"))?;
            drop(db);
            let db = History::open(root.path())?;
            assert_eq!(json!(lookup(root.path(), refresh, None)?), current);
            if verified_before {
                let prior = lookup(root.path(), other, None)?.unwrap();
                assert!(matches!(prior.choices[1], choices::Choice::Listed));
                assert!(verified(&db, &db.catalog()?)?.is_empty());
                db.write_index(
                    "publishers-v1",
                    &serde_json::to_string(&Cache::default())?,
                    || Ok(()),
                )?;
            }
            // Even without the other scope, a later partial response must
            // never silently turn the same alias back into an offer.
            for query in [refresh, other] {
                assert!(trial(query, &db, earlier.clone()).is_err());
                assert!(db.selected_catalog(Some(EXTRA)).is_err());
                assert_eq!(
                    json!(trial(query, &db, full.clone())?)["choices"],
                    current["choices"]
                );
            }
        }
    }
    Ok(())
}

#[test]
fn a_verified_legacy_alias_is_withdrawn_atomically_and_stays_retired_after_eviction() -> Result<()>
{
    let (pin, mut body) = aliased()?;
    let head = Query::Files {
        repo: body["id"].as_str().unwrap().into(),
    };
    let clean = body.clone();
    body["siblings"][2]["rfilename"] = json!(OTHER.replace("-Q4_K_S", ".Q4_K_S"));
    for (refresh, other) in [(&head, &pin), (&pin, &head)] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let before = trial(other, &db, body.clone())?.record.checked_at;
        trial(refresh, &db, body.clone())?;
        let mut legacy: Value = serde_json::from_str(&db.read_index("publishers-v1")?.unwrap())?;
        for record in legacy["records"].as_array_mut().unwrap() {
            record["data"]["value"]["files"][0]
                .as_object_mut()
                .unwrap()
                .remove("ambiguousQuant");
        }
        db.write_index("publishers-v1", &legacy.to_string(), || Ok(()))?;
        let selected = db.selected_catalog(Some(EXTRA))?;
        remember(&db, selected.get(EXTRA)?, &AtomicBool::default())?;
        let retained = db.read_index(retained::KEY)?;
        let later = date("2026-12-16T02:00:00Z")?;
        let update = || {
            check(
                &db,
                refresh,
                &AtomicBool::default(),
                || later,
                |_| Ok(body.to_string()),
            )
        };
        let writer = rusqlite::Connection::open(root.path().join("gauge.sqlite3"))?;
        writer.execute_batch(
            "CREATE TRIGGER refuse_proof BEFORE INSERT ON catalog_copies
            WHEN NEW.name='hub-verified-v1' BEGIN SELECT RAISE(ABORT, 'write failed'); END;",
        )?;
        assert!(update().is_err());
        assert_eq!(db.read_index("publishers-v1")?, Some(legacy.to_string()));
        assert_eq!(db.read_index(retained::KEY)?, retained);
        writer.execute_batch("DROP TRIGGER refuse_proof;")?;
        let fresh = update()?;
        assert!(matches!(fresh.choices[0], choices::Choice::Listed));
        let prior = lookup(root.path(), other, None)?.unwrap();
        assert_eq!(prior.record.checked_at, before);
        assert!(matches!(prior.choices[0], choices::Choice::Listed));
        let saved: Value = serde_json::from_str(&db.read_index(retained::KEY)?.unwrap())?;
        assert_eq!(saved[0]["checkedAt"], before);
        assert_eq!(
            saved[0]["data"]["value"]["files"][0]["ambiguousQuant"],
            true
        );
        assert!(verified(&db, &db.catalog()?)?.is_empty());
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        db.write_index(
            "publishers-v1",
            &serde_json::to_string(&Cache::default())?,
            || Ok(()),
        )?;
        drop(db);
        let db = History::open(root.path())?;
        assert!(trial(other, &db, clean.clone()).is_err());
        let mut changed = body.clone();
        changed["siblings"][1]["lfs"]["sha256"] = json!("b".repeat(64));
        assert!(trial(other, &db, changed).is_err());
        assert!(trial(other, &db, body.clone()).is_ok());
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        let (second, mut different) = example();
        different["siblings"][1]["lfs"]["sha256"] = json!("a".repeat(24) + &"c".repeat(40));
        let second_report = trial(&second, &db, different)?;
        assert!(matches!(second_report.choices[1], choices::Choice::Listed));
        assert!(matches!(
            lookup(root.path(), &second, None)?.unwrap().choices[1],
            choices::Choice::Listed
        ));
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
    }
    Ok(())
}

#[test]
fn a_new_alias_withdraws_an_offer_even_when_it_also_invalidates_an_estimate() -> Result<()> {
    let (pin, mut body) = listing("q25-05", OTHER)?;
    let head = Query::Files {
        repo: body["id"].as_str().unwrap().into(),
    };
    body["gguf"]["total"] = json!(490_000_000);
    body["gguf"]["context_length"] = json!(32768);
    body["siblings"][1]["size"] = json!(370_000_000);
    body["siblings"][1]["lfs"]["size"] = json!(370_000_000);
    let mut conflict = body.clone();
    let sibling = |name: String, hash: &str| {
        json!({
            "rfilename":name, "size":380_000_000,
            "lfs":{"size":380_000_000,"sha256":hash.repeat(64)}
        })
    };
    for label in [".Q4_K_S", ".Q4_K_L"] {
        conflict["siblings"]
            .as_array_mut()
            .unwrap()
            .push(sibling(OTHER.replace("-Q4_K_S", label), "d"));
    }
    for refresh in [&head, &pin] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        trial(&pin, &db, body.clone())?;
        let initial = trial(&head, &db, body.clone())?;
        initial.memory_request()?;
        // The original settings may have been checked before the project
        // reviewed this repository and enabled the extra precision.
        let mut old: Value = serde_json::from_str(&db.read_index("publishers-v1")?.unwrap())?;
        old["records"][0]["memory"] = json!({
            "baseRevision":"b".repeat(40), "checkedAt":initial.record.checked_at,
            "cacheBytesPerToken":12288, "workspaceBytes":crate::plan::PROCESSOR_WORKSPACE
        });
        db.write_index("publishers-v1", &old.to_string(), || Ok(()))?;
        assert!(
            lookup(root.path(), &head, None)?
                .unwrap()
                .record
                .memory
                .is_some()
        );
        let chosen = db.selected_catalog(Some(EXTRA))?;
        remember(&db, chosen.get(EXTRA)?, &AtomicBool::default())?;
        for change in ["missing", "context", "parameters", "task", "digest", "stem"] {
            let mut altered = conflict.clone();
            match change {
                "missing" => altered["gguf"]["total"] = Value::Null,
                "context" => altered["gguf"]["context_length"] = json!(4096),
                "parameters" => altered["gguf"]["total"] = json!(490_000_001),
                "task" => altered["pipeline_tag"] = json!("image-text-to-text"),
                "digest" => altered["siblings"][1]["lfs"]["sha256"] = json!("c".repeat(64)),
                _ => altered["siblings"]
                    .as_array_mut()
                    .unwrap()
                    .push(sibling("Foreign-Q3_K_S.gguf".into(), "e")),
            }
            assert!(trial(refresh, &db, altered).is_err(), "{change}");
            assert_eq!(db.read_index("publishers-v1")?, Some(old.to_string()));
        }
        let fresh = json!(trial(refresh, &db, conflict.clone())?);
        assert!(fresh["data"]["value"].get("dimensions").is_none());
        assert!(!fresh.to_string().contains("ambiguousDimensions"));
        for scope in [&head, &pin] {
            let saved = lookup(root.path(), scope, None)?.unwrap();
            assert!(matches!(saved.choices[1], choices::Choice::Listed));
            assert!(json!(saved)["data"]["value"].get("dimensions").is_none());
            assert!(saved.record.memory.is_none());
            assert!(saved.memory_request().is_err());
            assert!(trial(scope, &db, body.clone()).is_err());
        }
        assert!(verified(&db, &db.catalog()?)?.is_empty());
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
    }
    Ok(())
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
        "Phi-4-mini-instruct.Q2_0.gguf",
        "Phi-4-mini-instruct.ud-q2_0.gguf",
        "Phi-4-mini-instruct.F8_E4M3.gguf",
        "Phi-4-mini-instruct.MXFP4_MOE.gguf",
        "Phi-4-mini-instruct.PTQ1_0.gguf",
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
fn other_is_not_a_license_match_for_an_additional_file() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let (query, mut body) = listing("q25-05", OTHER)?;
    body["cardData"]["license"] = json!("other");
    body["cardData"]["license_name"] = json!("apache-2.0");
    let report = trial(&query, &db, body)?;
    let Data::Files(mut files) = report.record.data else {
        unreachable!()
    };
    let mut catalog = Catalog::bundled()?;
    assert!(
        choices::candidates(&files, &catalog)
            .flatten()
            .next()
            .is_none()
    );
    for m in &mut catalog.models {
        if m.repo == files.repo {
            m.license = "other".into();
        }
    }
    assert!(choices::anchor(&files, &catalog).is_some());
    for name in [Some("custom-1.0"), None] {
        files.license_name = name.map(str::to_owned);
        assert!(
            choices::candidates(&files, &catalog)
                .flatten()
                .next()
                .is_none()
        );
    }
    Ok(())
}

#[test]
fn an_adapter_tag_explains_a_mixed_listing_without_confirming_a_reviewed_file() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let (query, mut body) = listing("q25-05", OTHER)?;
    body["tags"].as_array_mut().unwrap().push(json!("lora"));
    body["siblings"].as_array_mut().unwrap().push(json!({
        "rfilename":"Name-LoRA-F16.gguf", "size":1500,
        "lfs":{"size":1500,"sha256":"b".repeat(64)}
    }));
    let mut report = trial(&query, &db, body.clone())?;
    assert!(report.choices.is_empty() && report.memory_request().is_err());
    assert_eq!(json!(report)["data"]["value"]["excluded"], "adapter");
    assert_eq!(json!(lookup(dir.path(), &query, None)?), json!(report));
    body["tags"].as_array_mut().unwrap().pop();
    assert!(trial(&query, &db, body).is_err());
    assert!(db.selected_catalog(Some(EXTRA)).is_err());
    report
        .record
        .confirmed
        .push(hub::confirmation(db.catalog()?.get("q25-05")?));
    assert!(!report.record.valid());
    Ok(())
}

#[test]
fn an_old_listing_can_gain_but_never_lose_named_license_and_split_evidence() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let full: Value = serde_json::from_str(include_str!("../../hub/tests/flash-next.json"))?;
    let query = Query::Files {
        repo: full["id"].as_str().unwrap().into(),
    };
    let mut partial = full.clone();
    partial["siblings"].as_array_mut().unwrap().retain(|row| {
        let dir = row["rfilename"]
            .as_str()
            .unwrap()
            .split('/')
            .next()
            .unwrap();
        !matches!(dir, "UD-Q5_K_XL" | "UD-Q6_K_XL" | "Q8_0")
    });
    let mut earlier = partial.clone();
    earlier["siblings"]
        .as_array_mut()
        .unwrap()
        .retain(|row| !row["rfilename"].as_str().unwrap().starts_with("UD-Q2_0/"));
    earlier["cardData"]
        .as_object_mut()
        .unwrap()
        .remove("license_name");
    let old = trial(&query, &db, earlier)?;
    assert_eq!(old.choices.len(), 9);
    let new = trial(&query, &db, full.clone())?;
    assert_eq!(new.choices.len(), 10);
    assert!(
        new.choices
            .iter()
            .all(|c| matches!(c, choices::Choice::Listed))
    );
    assert!(new.memory_request().is_err());
    let saved = json!(new);
    assert_eq!(saved["data"]["value"]["conflictingSplits"], 3);
    assert_eq!(saved["data"]["value"]["licenseName"], "qwen-community-1.0");
    for name in [Value::Null, json!("other-terms")] {
        let mut changed = full.clone();
        changed["cardData"]["license_name"] = name;
        assert!(trial(&query, &db, changed).is_err());
    }
    assert!(trial(&query, &db, partial).is_err());
    let mut fewer = full;
    fewer["siblings"].as_array_mut().unwrap().retain(|row| {
        !row["rfilename"]
            .as_str()
            .unwrap()
            .starts_with("UD-Q6_K_XL/")
    });
    assert!(trial(&query, &db, fewer).is_err());
    assert_eq!(json!(lookup(dir.path(), &query, None)?), saved);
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
        let retained = cache.check_update(&db, &item, &catalog)?;
        cache.replace(&db, &pin, &repo, item, &cancel, retained)?;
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
