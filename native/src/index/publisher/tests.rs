use super::*;
use gauge_acquire::PublisherLimited;
use serde_json::{Value, json};

mod clock;
mod precision;
mod recent;
mod releases;
mod saved;

fn trial(query: &Query, db: &History, payload: Value) -> Result<Report> {
    trial_at(query, db, payload, date("2026-12-16T01:00:00Z")?)
}

fn trial_at(query: &Query, db: &History, payload: Value, at: OffsetDateTime) -> Result<Report> {
    check(
        db,
        query,
        &AtomicBool::default(),
        || at,
        |_| Ok(payload.to_string()),
    )
}

fn hit() -> Value {
    json!({"id":"group/model","private":false,"disabled":false,"gated":false,
        "lastModified":"2026-12-14T03:21:06Z", "sha":"f".repeat(40), "tags":["gguf","conversational"],
        "notes":"ignore this"})
}

fn example() -> (Query, Value) {
    let catalog = Catalog::bundled().unwrap();
    let m = catalog.get("q35-08").unwrap();
    let p = &m.files[0];
    let mut file = hit();
    file["id"] = json!(m.repo);
    file["sha"] = json!(m.revision);
    file["pipeline_tag"] = json!("image-text-to-text");
    file["cardData"] = json!({"base_model":[m.source],"license":m.license});
    file["gguf"] = json!({"architecture":m.architecture, "totalFileSize":1});
    file["siblings"] = json!([
        {"rfilename":p.source, "size":p.bytes,"lfs":{"size":p.bytes,"sha256":p.sha256}},
        {"rfilename":"Qwen3.5-0.8B-Q4_K_S.gguf", "size":508104960,
         "lfs":{"size":508104960,"sha256":"a".repeat(64)}},
    ]);
    (
        Query::Files {
            repo: m.repo.clone(),
        },
        file,
    )
}

#[test]
fn local_spelling_corrects_case_without_changing_an_unrelated_query() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (exact, file) = example();
    let repo = file["id"].as_str().unwrap().to_ascii_lowercase();
    let lowercase = Query::Files { repo: repo.clone() };
    let mut reviewed = current(&db)?.reviewed;
    let expected = file["id"].as_str().unwrap();
    assert_ne!(expected, repo);
    assert_eq!(lowercase.target(&reviewed)?, expected);
    let pinned = Query::Revision {
        repo: repo.clone(),
        revision: file["sha"].as_str().unwrap().into(),
    };
    assert_eq!(pinned.target(&reviewed)?, expected);
    trial(&lowercase, &db, file)?;
    assert!(lookup(root.path(), &exact, None)?.is_some());
    assert!(lookup(root.path(), &lowercase, None)?.is_some());
    assert!(lookup(root.path(), &pinned, None)?.is_none());

    let unknown = Query::Files {
        repo: "other/MyModel".into(),
    };
    assert_eq!(unknown.target(&reviewed)?, "other/MyModel");
    let mut alternate = reviewed.catalog.get("q35-08")?.clone();
    alternate.repo.make_ascii_uppercase();
    reviewed.catalog.models.push(alternate);
    assert_eq!(lowercase.target(&reviewed)?, repo);
    Ok(())
}

#[test]
fn conflicting_siblings_never_lend_settings_to_another_precision() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let (query, file) = example();
    let Data::Files(list) = trial(&query, &db, file)?.record.data else {
        unreachable!()
    };
    let mut catalog = Catalog::bundled()?;
    let mut sibling = catalog.get("q35-08")?.clone();
    sibling.id = "sibling".into();
    sibling.quant = "Q8_0".into();
    sibling.files[0].name = "Qwen3.5-0.8B-Q8_0.gguf".into();
    sibling.files[0].source = sibling.files[0].name.clone();
    sibling.files[0].sha256 = "d".repeat(64);
    catalog.models.push(sibling);
    catalog.validate()?;
    assert_eq!(choices::candidates(&list, &catalog).flatten().count(), 1);
    catalog.models.last_mut().unwrap().kv_bytes += 1;
    for _ in 0..2 {
        assert!(
            choices::candidates(&list, &catalog)
                .flatten()
                .next()
                .is_none()
        );
        let known = serde_json::to_value(choices::list(&list, &catalog))?;
        assert_eq!(known[0]["kind"], "indexed");
        assert_eq!(known[1]["kind"], "listed");
        catalog.models.reverse();
    }
    Ok(())
}

#[test]
fn an_explicit_choice_can_only_extend_the_exact_reviewed_release() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let (query, file) = example();
    assert!(lookup(dir.path(), &query, None)?.is_none());
    let response = trial(&query, &db, file.clone())?;
    let entry = serde_json::to_value(&response)?;
    let id = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";
    assert_eq!(
        entry["choices"],
        json!([{"kind":"indexed","id":"q35-08"},{"kind":"additional","id":id}])
    );
    let count = db.catalog()?.models.len();
    assert_eq!(db.selected_catalog(None)?.models.len(), count);
    let selected = db.selected_catalog(Some(id))?;
    assert_eq!(selected.models.len(), count + 1);
    let extra = selected.get(id)?;
    assert_eq!(extra.quant, "Q4_K_S");
    assert_eq!(extra.bytes(), 508104960);
    assert_eq!(extra.kv_bytes, selected.get("q35-08")?.kv_bytes);
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &query, None)?)?,
        entry
    );
    let page = response.link.unwrap();
    assert!(contains_link(&db, &page)?);
    assert!(!contains_link(&db, &page.replace("/tree/", "/resolve/"))?);
    assert!(!contains_link(&db, &format!("{page}/other"))?);

    for (field, value) in [
        ("sha", json!("1".repeat(40))),
        (
            "cardData",
            json!({"license":"other","base_model":"Qwen/Qwen3.5-0.8B"}),
        ),
        (
            "cardData",
            json!({"license":"apache-2.0","base_model":"foreign/model"}),
        ),
        ("gguf", json!({"architecture":"other"})),
    ] {
        let mut changed = file.clone();
        changed[field] = value;
        let other = tempfile::tempdir()?;
        let separate = History::open(other.path())?;
        let answer = serde_json::to_value(trial(&query, &separate, changed)?)?;
        assert_eq!(answer["choices"][1]["kind"], "listed");
        assert!(separate.selected_catalog(Some(id)).is_err());
        assert_eq!(separate.catalog()?.models.len(), count);
    }
    Ok(())
}

#[test]
fn exact_reviewed_paths_resolve_aliases_and_shared_tables_without_guessing() -> Result<()> {
    let catalog = Catalog::bundled()?;
    for key in ["q25-05", "q4-35"] {
        let m = catalog.get(key)?;
        let query = Query::Revision {
            repo: m.repo.clone(),
            revision: m.revision.clone(),
        };
        let dir = tempfile::tempdir()?;
        let db = History::open(dir.path())?;
        let mut doc = hit();
        doc["id"] = json!(m.repo);
        doc["sha"] = json!(m.revision);
        let mut parts = m
            .files
            .iter()
            .map(|p| {
                json!({
                    "rfilename":p.source,"size":p.bytes,"lfs":{"size":p.bytes,"sha256":p.sha256}
                })
            })
            .collect::<Vec<_>>();
        if parts.len() == 1 {
            let mut alias = parts[0].clone();
            alias["rfilename"] = json!(m.files[0].source.replace("Q4_K_M", "Q4_K_L"));
            parts.push(alias);
        }
        parts.reverse();
        doc["siblings"] = json!(&parts);
        let report = serde_json::to_value(trial(&query, &db, doc.clone())?)?;
        assert_eq!(report["choices"], json!([{"kind":"indexed","id":key}]));
        assert_eq!(report["data"]["value"]["files"][0]["files"], json!(m.files));
        assert_eq!(
            serde_json::to_value(lookup(dir.path(), &query, None)?)?,
            report
        );
        // A subsequent data update is not an observation by the publisher.
        for field in ["path", "size", "quant"] {
            let mut changed = catalog.clone();
            let model = changed.models.iter_mut().find(|v| v.id == key).unwrap();
            let last = model.files.last_mut().unwrap();
            match field {
                "path" => last.source = "other.gguf".into(),
                "size" => last.bytes += 1,
                _ => model.quant = "Q6_K".into(),
            }
            let record = Cache::read(&db)?.take(&query, &m.repo).unwrap();
            let rendered = serde_json::to_value(Report::build(record, &changed))?;
            assert!(
                rendered["data"]["value"]["files"]
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
            assert!(rendered.get("choices").is_none());
        }
        for conflict in ["extra", "different", "removed"] {
            let mut bad = doc.clone();
            match conflict {
                "extra" => bad["siblings"]
                    .as_array_mut()
                    .unwrap()
                    .push(parts[1].clone()),
                "different" => bad["siblings"][1]["lfs"]["sha256"] = json!("b".repeat(64)),
                _ => {
                    bad["siblings"].as_array_mut().unwrap().pop();
                }
            }
            assert!(trial(&query, &db, bad.clone()).is_err());
            let separate = tempfile::tempdir()?;
            let value =
                serde_json::to_value(trial(&query, &History::open(separate.path())?, bad)?)?;
            if let Some(rows) = value["choices"].as_array() {
                assert!(rows.iter().all(|row| row["kind"] == "listed"));
            }
        }
    }
    Ok(())
}

#[test]
fn two_views_of_one_revision_cannot_disagree_on_a_download() -> Result<()> {
    for first_is_pin in [true, false] {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let (head, body) = example();
        let pin = Query::Revision {
            repo: body["id"].as_str().unwrap().into(),
            revision: body["sha"].as_str().unwrap().into(),
        };
        let (one, other) = if first_is_pin {
            (&pin, &head)
        } else {
            (&head, &pin)
        };
        let first = serde_json::to_value(trial(one, &db, body.clone())?)?;
        let mut conflict = body.clone();
        conflict["siblings"][1]["lfs"]["sha256"] = json!("b".repeat(64));
        assert!(trial(other, &db, conflict.clone()).is_err());
        assert_eq!(
            serde_json::to_value(lookup(root.path(), one, None)?)?,
            first
        );
        assert!(lookup(root.path(), other, None)?.is_none());
        assert!(
            db.selected_catalog(Some("hub-bbbbbbbbbbbbbbbbbbbbbbbb"))
                .is_err()
        );
        trial(other, &db, body)?;
        assert!(trial(one, &db, conflict).is_err());
        assert!(
            db.selected_catalog(Some("hub-aaaaaaaaaaaaaaaaaaaaaaaa"))
                .is_ok()
        );
    }
    Ok(())
}

#[test]
fn a_new_head_cannot_replace_the_reviewed_revision_and_a_pin_cannot_mask_updates() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let (head, body) = example();
    let revision = body["sha"].as_str().unwrap().to_owned();
    let repo = body["id"].as_str().unwrap().to_owned();
    let fixed = Query::Revision {
        repo: repo.clone(),
        revision: revision.clone(),
    };
    let id = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";
    trial(&head, &db, body.clone())?;
    assert!(lookup(dir.path(), &fixed, None)?.is_none());
    let pinned = check(
        &db,
        &fixed,
        &AtomicBool::default(),
        || date("2026-12-16T01:05:00Z").unwrap(),
        |listing| {
            let Listing::HubRevision(owner, commit) = listing else {
                panic!("expected revision")
            };
            assert_eq!((owner, commit), (repo.as_str(), revision.as_str()));
            Ok(body.to_string())
        },
    )?;
    assert_eq!(db.selection(Some(id))?.1, Some(pinned.record.checked_at));
    let mut after = body;
    after["sha"] = json!("1".repeat(40));
    after["lastModified"] = json!("2026-12-15T20:20:20Z");
    assert!(trial(&fixed, &db, after.clone()).is_err());
    let listing = trial(&head, &db, after)?;
    assert_eq!(
        serde_json::to_value(&listing)?["choices"][1]["kind"],
        "listed"
    );
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &head, None)?)?,
        serde_json::to_value(listing)?
    );
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &fixed, None)?)?,
        serde_json::to_value(pinned)?
    );
    assert_eq!(db.selected_catalog(Some(id))?.get(id)?.revision, revision);
    let unreviewed = Query::Revision {
        repo,
        revision: "1".repeat(40),
    };
    assert!(
        check(
            &db,
            &unreviewed,
            &AtomicBool::default(),
            OffsetDateTime::now_utc,
            |_| panic!("unknown pair")
        )
        .is_err()
    );
    Ok(())
}

#[test]
fn looking_up_new_repositories_keeps_an_offline_review() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (_, body) = example();
    let query = Query::Revision {
        repo: body["id"].as_str().unwrap().into(),
        revision: body["sha"].as_str().unwrap().into(),
    };
    let review = serde_json::to_value(trial(&query, &db, body.clone())?)?;
    for i in 0..17 {
        let mut other = body.clone();
        let repo = format!("another/new{i}");
        other["id"] = json!(repo);
        trial(&Query::Files { repo }, &db, other)?;
    }
    drop(db);
    assert_eq!(
        serde_json::to_value(lookup(root.path(), &query, None)?)?,
        review
    );
    for i in [0, 1, 16] {
        let other = Query::Files {
            repo: format!("another/new{i}"),
        };
        assert_eq!(lookup(root.path(), &other, None)?.is_some(), i > 0);
    }
    Ok(())
}

#[test]
fn only_verified_files_survive_a_new_revision_and_cache_eviction() -> Result<()> {
    use crate::{
        plan::{self, Choices},
        ticket,
    };
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let (query, mut file) = example();
    let id = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";
    let choices = Choices {
        selected: Some(id.to_owned()),
        ..Choices::default()
    };
    let report = trial(&query, &db, file.clone())?;
    let chosen = db.selected_catalog(Some(id))?.get(id)?.clone();
    let checked = report.record.checked_at;
    let reviewed = db.catalog()?;
    let mut comparison = reviewed.clone();
    assert!(for_comparison(&db, &mut comparison)?.is_empty());
    assert!(comparison.get(id).is_err());
    assert!(verified(&db, &reviewed)?.is_empty());
    assert!(remember(&db, &chosen, &AtomicBool::new(true)).is_err());
    let mut wrong = chosen.clone();
    wrong.files[0].sha256.replace_range(63.., "b");
    assert!(remember(&db, &wrong, &AtomicBool::default()).is_err());
    assert!(verified(&db, &reviewed)?.is_empty());
    for _ in 0..2 {
        remember(&db, &chosen, &AtomicBool::default())?;
    }
    assert_eq!(verified(&db, &reviewed)?.len(), 1);
    file["sha"] = json!("b".repeat(40));
    file["siblings"][1]["lfs"]["sha256"] = json!("c".repeat(64));
    let new = serde_json::to_value(trial(&query, &db, file)?)?;
    assert_eq!(new["choices"][1]["kind"], "listed");
    assert_eq!(
        db.selected_catalog(Some(id))?.get(id)?.identity(),
        chosen.identity()
    );
    // Exercise retirement from the browsing cache, then close SQLite.
    for n in 0..16 {
        let mut other = example().1;
        let repo = format!("other/item{n}");
        other["id"] = json!(repo);
        trial(&Query::Files { repo }, &db, other)?;
    }
    assert!(lookup(dir.path(), &query, None)?.is_none());
    let mut conflict = example().1;
    conflict["siblings"][1]["lfs"]["sha256"] = json!("b".repeat(64));
    assert!(
        trial(&query, &db, conflict)
            .unwrap_err()
            .to_string()
            .contains("verified")
    );
    assert!(lookup(dir.path(), &query, None)?.is_none());
    let mut data: Value = serde_json::from_str(include_str!(
        "../../../../desktop/spec/recorded-splits.json"
    ))?;
    let mut run: crate::history::Run = serde_json::from_value(data["setup"]["last"].take())?;
    run.identity = chosen.identity();
    run.quant = chosen.quant.clone();
    run.title = "Private".into();
    run.trace = None;
    assert!(db.store(&run)?);
    drop(db);
    let reopened = History::open(dir.path())?;
    let choose = |choices: &Choices| -> Result<plan::Home> {
        let machine = plan::simulate("cpu", &Choices::default())?.machine;
        let (home, _) = plan::selection(&reopened, machine, choices, |catalog| {
            Ok(crate::library::Library::from_dirs(
                dir.path(),
                vec![],
                &[],
                catalog,
            ))
        })?;
        Ok(home)
    };
    let auto = choose(&Choices::default())?;
    assert_eq!(auto.indexed, reviewed.models.len());
    assert_ne!(auto.setup.model.id, id);
    assert_eq!(auto.reviewable[&run.id], id);
    assert_eq!(reopened.page(None)?.reviewable[&run.id], id);
    let additions = for_comparison(&reopened, &mut comparison)?;
    assert_eq!(additions.len(), 1);
    assert_eq!(additions[id], checked);
    assert_eq!(comparison.get(id)?.identity(), chosen.identity());
    assert_eq!(comparison.models.len(), auto.indexed + 1);
    assert!(reopened.catalog()?.get(id).is_err());
    let home = choose(&choices)?;
    assert_eq!(home.publisher_checked_at, Some(checked));
    assert_eq!(home.indexed, auto.indexed);
    assert_eq!(home.setup.model.identity(), chosen.identity());
    let ticket = serde_json::to_value(ticket::preview(
        dir.path(),
        ticket::Source::Run { id: run.id },
    )?)?;
    assert_eq!(ticket["title"], chosen.title);
    assert_eq!(ticket["quant"], chosen.quant);
    let mut retired = reviewed;
    retired.models.retain(|m| m.repo != chosen.repo);
    assert!(verified(&History::open(dir.path())?, &retired)?.is_empty());
    Ok(())
}

#[test]
fn broken_ambiguous_or_cancelled_refresh_preserves_the_success_time() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let (q, body) = example();
    let first = serde_json::to_value(trial(&q, &db, body.clone())?)?;
    for key in ["lfs", "size"] {
        let mut bad = body.clone();
        bad["siblings"][1][key] = json!(null);
        assert!(trial(&q, &db, bad).is_err());
    }
    for (field, value) in [
        ("gguf", Value::Null),
        ("gguf", json!({"architecture":"foreign"})),
        ("cardData", json!({"license":"other"})),
        ("cardData", json!({"base_model":"other/base"})),
    ] {
        let mut partial = body.clone();
        partial[field] = value;
        assert!(trial(&q, &db, partial).is_err());
        assert_eq!(serde_json::to_value(lookup(dir.path(), &q, None)?)?, first);
    }
    let mut bad = body.clone();
    bad["siblings"][0]["lfs"]["sha256"] = json!("2".repeat(64));
    assert!(trial(&q, &db, bad).is_err());
    let stop = AtomicBool::default();
    let got = check(&db, &q, &stop, OffsetDateTime::now_utc, |_| {
        stop.store(true, Ordering::Release);
        Ok(body.to_string())
    });
    assert!(got.unwrap_err().to_string().contains("cancelled"));
    assert!(
        check(&db, &q, &stop, OffsetDateTime::now_utc, |_| panic!(
            "stopped"
        ))
        .is_err()
    );
    let clock = date("2026-12-15T00:00:00Z")?;
    assert!(
        check(
            &db,
            &q,
            &AtomicBool::default(),
            || clock,
            |_| Ok(body.to_string())
        )
        .is_err()
    );
    assert_eq!(serde_json::to_value(lookup(dir.path(), &q, None)?)?, first);
    Ok(())
}

#[test]
fn search_hides_non_text_gated_and_unverifiable_hits_and_never_persists() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let mut rows = vec![hit(), hit()];
    for (key, value) in [
        ("pipeline_tag", json!("feature-extraction")),
        ("sha", json!("a")),
        ("id", json!("a/../b")),
        ("gated", json!("auto")),
        ("private", json!(true)),
        ("disabled", json!(true)),
        ("tags", json!(["conversational"])),
        ("lastModified", json!("2100-12-12T10:00:00Z")),
    ] {
        let mut row = hit();
        row["id"] = json!(format!("group/item{}", rows.len()));
        row[key] = value;
        rows.push(row)
    }
    let q = Query::Search {
        text: "custom terms".into(),
    };
    let filtered = serde_json::to_value(trial(&q, &db, json!(rows))?)?;
    assert_eq!(filtered["data"]["value"].as_array().unwrap().len(), 1);
    assert!(!filtered.to_string().contains("notes"));
    assert!(db.read_index("publishers-v1")?.is_none());
    assert!(lookup(dir.path(), &q, None)?.is_none());
    assert!(trial(&Query::Trending, &db, json!([])).is_err());
    assert!(trial(&q, &db, json!([])).is_ok());
    assert!(trial(&q, &db, json!([{"bad":true}])).is_err());
    let first = serde_json::to_value(trial(&Query::Trending, &db, json!([hit()]))?)?;
    trial(&q, &db, json!([]))?;
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &Query::Trending, None)?)?,
        first
    );
    assert!(
        !db.read_index("publishers-v1")?
            .unwrap()
            .contains("custom terms")
    );
    Ok(())
}

fn release() -> Value {
    json!({"id":42,"url":"https://api.github.com/repos/anomalyco/opencode/releases/42",
        "tag_name":"v1.2.3","published_at":"2026-12-13T13:15:00Z", "draft":false, "prerelease":false,
        "body":"ignore", "assets":[{"url":"https://unlisted.example"}]})
}

#[test]
fn alias_proofs_are_for_files_only() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let release_query = Query::Release {
        tool: "opencode".into(),
        repo: None,
    };
    for mut record in [
        trial(&Query::Trending, &db, json!([hit()]))?.record,
        trial(&release_query, &db, release())?.record,
    ] {
        assert!(record.valid());
        record.aliased = true;
        assert!(!record.valid());
    }
    Ok(())
}

#[test]
fn old_draft_addons_do_not_hide_complete_files_offline() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (query, mut body) = example();
    let original = serde_json::to_value(trial(&query, &db, body.clone())?)?;
    let mut old: Value = serde_json::from_str(&db.read_index("publishers-v1")?.unwrap())?;
    let files = old["records"][0]["data"]["value"]["files"]
        .as_array_mut()
        .unwrap();
    let name = "dspark-DeepSeek-V4.1-Flash-1214-BF16.gguf";
    let path = format!("dspark/{name}");
    files.push(json!({"quant":"BF16", "files":[{
        "source":path,"name":name,"bytes":123,"sha256":"b".repeat(64)
    }]}));
    db.write_index("publishers-v1", &old.to_string(), || Ok(()))?;
    assert_eq!(
        serde_json::to_value(lookup(root.path(), &query, None)?)?,
        original
    );
    body["siblings"].as_array_mut().unwrap().push(json!({
        "rfilename":path,"size":123,"lfs":{"size":123,"sha256":"b".repeat(64)}
    }));
    assert_eq!(serde_json::to_value(trial(&query, &db, body)?)?, original);
    assert!(!db.read_index("publishers-v1")?.unwrap().contains("dspark"));
    Ok(())
}

#[test]
fn release_belongs_to_the_listed_project_and_authorizes_no_assets() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let cancel = AtomicBool::default();
    let q = Query::Release {
        tool: "opencode".into(),
        repo: Some("anomalyco/opencode".into()),
    };
    for q in [
        Query::Release {
            tool: "other/repo".into(),
            repo: None,
        },
        Query::Release {
            tool: "opencode".into(),
            repo: Some("older/other-project".into()),
        },
        Query::Files {
            repo: "a/../private".into(),
        },
        Query::Search { text: "a".into() },
        Query::Search {
            text: "C:\\model\\file.gguf".into(),
        },
        Query::Search {
            text: "user@example.org".into(),
        },
        Query::Search {
            text: format!("hf_{}", "x".repeat(22)),
        },
        Query::Files {
            repo: format!("org/github_pat_{}", "z".repeat(24)),
        },
    ] {
        assert!(
            check(&db, &q, &cancel, OffsetDateTime::now_utc, |_| panic!(
                "invalid target"
            ))
            .is_err()
        );
    }
    let response = trial(&q, &db, release())?;
    assert_eq!(
        response.link.as_deref(),
        Some("https://github.com/anomalyco/opencode/releases")
    );
    let text = serde_json::to_string(&response)?;
    assert!(!text.contains("assets") && !text.contains("unlisted.example"));
    for (field, value) in [
        ("draft", json!(true)),
        ("prerelease", json!(true)),
        (
            "url",
            json!("https://api.github.com/repos/bogus/opencode/releases/42"),
        ),
        ("published_at", json!("2200-08-07T14:14:14Z")),
        ("tag_name", json!("version\nnumber")),
    ] {
        let mut item = release();
        item[field] = value;
        assert!(trial(&q, &db, item).is_err());
    }
    assert_eq!(
        serde_json::to_string(&lookup(root.path(), &q, None)?)?,
        text
    );
    Ok(())
}

#[test]
fn a_rate_limit_survives_a_restart_without_blocking_the_other_publisher() -> Result<()> {
    let root = tempfile::tempdir()?;
    let q = Query::Trending;
    let stop = AtomicBool::default();
    let at = date("2026-12-16T01:00:00Z")?;
    let db = History::open(root.path())?;
    trial(&q, &db, json!([hit()]))?;
    assert!(
        check(
            &db,
            &q,
            &stop,
            || at,
            |_| Err(PublisherLimited { retry_seconds: 75 }.into())
        )
        .is_err()
    );
    drop(db);
    let db = History::open(root.path())?;
    let limited = check(&db, &example().0, &stop, || at, |_| panic!("too soon"));
    assert!(limited.unwrap_err().to_string().contains("2 minutes"));
    assert!(lookup(root.path(), &q, None)?.is_some());
    trial(
        &Query::Release {
            tool: "opencode".into(),
            repo: None,
        },
        &db,
        release(),
    )?;
    check(
        &db,
        &q,
        &stop,
        || at + Duration::seconds(75),
        |_| Ok(json!([hit()]).to_string()),
    )?;
    Ok(())
}
