use super::*;

const CACHE: &str = "publishers-v1";
const EXTRA: &str = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";

fn read(db: &History, name: &str) -> Result<Value> {
    Ok(serde_json::from_str(&db.read_index(name)?.unwrap())?)
}

fn write(db: &History, name: &str, value: &Value) -> Result<()> {
    db.write_index(name, &value.to_string(), || Ok(()))
}

#[test]
fn a_different_feed_cannot_displace_a_saved_trending_page() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let page = trial(&Query::Trending, &db, json!([hit()]))?;
    let mut saved = read(&db, CACHE)?;
    let original = saved["records"][0].clone();
    let mut other = original.clone();
    other["checkedAt"] = json!(page.record.checked_at + 1);
    other["data"]["value"][0]["created"] = json!("2026-12-12T00:00:00Z");
    let mut empty = other.clone();
    empty["data"]["value"] = json!([]);
    saved["records"] = json!([other, empty, original]);
    write(&db, CACHE, &saved)?;
    assert_eq!(
        json!(lookup(root.path(), &Query::Trending, None)?),
        json!(page)
    );
    assert!(lookup(root.path(), &Query::Recent, None)?.is_none());
    Ok(())
}

#[test]
fn a_duplicate_head_never_lends_its_date_to_another_revision_or_hides_a_pin() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (head, body) = example();
    let pin = Query::Revision {
        repo: body["id"].as_str().unwrap().into(),
        revision: body["sha"].as_str().unwrap().into(),
    };
    let pinned = trial(&pin, &db, body.clone())?;
    let earlier = trial(&head, &db, body)?;
    let mut saved = read(&db, CACHE)?;
    let old = saved["records"][0].clone();
    let fixed = saved["records"][1].clone();
    let mut newer = old.clone();
    newer["data"]["value"]["revision"] = json!("c".repeat(40));
    newer["checkedAt"] = json!(earlier.record.checked_at + 1);
    let mut unknown = newer.clone();
    unknown["future"] = json!(3);
    for copies in [
        json!([old, unknown, fixed, newer]),
        json!([newer, old, old, unknown, fixed]),
    ] {
        saved["records"] = copies;
        write(&db, CACHE, &saved)?;
        let actual = lookup(root.path(), &head, None)?.unwrap();
        assert_eq!(actual.record.checked_at, earlier.record.checked_at + 1);
        assert_ne!(actual.link, earlier.link);
        assert_eq!(json!(lookup(root.path(), &pin, None)?), json!(pinned));
        trial(&Query::Trending, &db, json!([hit()]))?;
        let rows = read(&db, CACHE)?;
        let rows = rows["records"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        assert!(rows.contains(&fixed) && rows.contains(&unknown) && rows.contains(&newer));
    }
    Ok(())
}

#[test]
fn incompatible_duplicates_cannot_supply_links_or_downloads_in_either_order() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (head, body) = example();
    let listing = trial(&head, &db, body.clone())?;
    let url = listing.link.unwrap();
    assert!(db.selected_catalog(Some(EXTRA)).is_ok());
    let mut saved = read(&db, CACHE)?;
    let known = saved["records"][0].clone();
    let mut changed = known.clone();
    changed["data"]["value"]["files"][1]["files"][0]["sha256"] = json!("e".repeat(64));
    for copies in [json!([known, changed]), json!([changed, known, known])] {
        saved["records"] = copies;
        write(&db, CACHE, &saved)?;
        assert!(lookup(root.path(), &head, None)?.is_none());
        assert!(!contains_link(&db, &url)?);
        assert!(db.selected_catalog(Some(EXTRA)).is_err());
        trial(&head, &db, body.clone())?;
        assert!(db.selected_catalog(Some(EXTRA)).is_ok());
        assert_eq!(read(&db, CACHE)?["records"], json!([known]));
    }
    Ok(())
}

#[test]
fn a_newer_listing_is_inert_but_survives_an_unrelated_refresh() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (head, body) = example();
    let pin = Query::Revision {
        repo: body["id"].as_str().unwrap().into(),
        revision: body["sha"].as_str().unwrap().into(),
    };
    let trending = json!(trial(&Query::Trending, &db, json!([hit()]))?);
    let exact = json!(trial(&pin, &db, body.clone())?);
    trial(&head, &db, body)?;
    let mut saved = read(&db, CACHE)?;
    saved["records"][0]["data"]["value"]["futureLayout"] = json!({"schema":2});
    saved["records"][0]["data"]["value"]["files"][1]["files"][0]["sha256"] = json!("c".repeat(64));
    saved["hub_after"] = json!(100);
    let opaque = saved["records"][0].clone();
    write(&db, CACHE, &saved)?;
    drop(db);
    let db = History::open(root.path())?;
    for round in 0..2 {
        assert!(lookup(root.path(), &head, None)?.is_none());
        assert_eq!(json!(lookup(root.path(), &pin, None)?), exact);
        assert_eq!(
            json!(lookup(root.path(), &Query::Trending, None)?),
            trending
        );
        assert!(db.selected_catalog(Some(EXTRA)).is_ok());
        assert!(
            db.selected_catalog(Some("hub-cccccccccccccccccccccccc"))
                .is_err()
        );
        if round == 0 {
            trial(
                &Query::Release {
                    tool: "opencode".into(),
                    repo: None,
                },
                &db,
                release(),
            )?;
        }
    }
    let kept = read(&db, CACHE)?;
    assert!(kept["records"].as_array().unwrap().contains(&opaque));
    assert_eq!(kept["hub_after"], 100);
    Ok(())
}

#[test]
fn opaque_rows_cannot_authorize_links_or_be_reissued_as_valid_after_normalization() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let query = Query::Release {
        tool: "opencode".into(),
        repo: None,
    };
    let link = trial(&query, &db, release())?.link.unwrap();
    let mut cache = read(&db, CACHE)?;
    let row = cache["records"][0].to_string();
    cache["records"][0]["futureScope"] = json!({"type":"mobile"});
    write(&db, CACHE, &cache)?;
    assert!(!contains_link(&db, &link)?);
    assert!(lookup(root.path(), &query, None)?.is_none());
    // A repeated field is malformed. Normalizing the object into a map
    // would otherwise silently promote this release after the next save.
    let duplicate = row.replacen('{', "{\"checkedAt\":0,", 1);
    let text = format!("{{\"records\":[{duplicate}],\"hub_after\":0,\"github_after\":0}}");
    db.write_index(CACHE, &text, || Ok(()))?;
    assert!(!contains_link(&db, &link)?);
    trial(&Query::Trending, &db, json!([hit()]))?;
    assert!(lookup(root.path(), &query, None)?.is_none());
    assert!(!contains_link(&db, &link)?);
    Ok(())
}

#[test]
fn saving_approved_files_preserves_unrecognized_proofs_without_offering_them() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let (head, mut body) = example();
    body["siblings"].as_array_mut().unwrap().push(json!({
        "rfilename":"Qwen3.5-0.8B-Q5_K_S.gguf", "size":700000000,
        "lfs":{"size":700000000,"sha256":"b".repeat(64)}
    }));
    trial(&head, &db, body)?;
    let save = |id| {
        let selected = db.selected_catalog(Some(id))?;
        remember(&db, selected.get(id)?, &AtomicBool::default())
    };
    save(EXTRA)?;
    let mut saved = read(&db, retained::KEY)?;
    let mut opaque = saved[0].clone();
    opaque["futureEligibility"] = json!({"kind":"unsupported"});
    opaque["data"]["value"]["files"][1]["files"][0]["sha256"] = json!("c".repeat(64));
    saved.as_array_mut().unwrap().insert(0, opaque.clone());
    write(&db, retained::KEY, &saved)?;
    assert_eq!(verified(&db, &db.catalog()?)?.len(), 1);
    save("hub-bbbbbbbbbbbbbbbbbbbbbbbb")?;
    assert_eq!(read(&db, retained::KEY)?[0], opaque);
    db.write_index(CACHE, &serde_json::to_string(&Cache::default())?, || Ok(()))?;
    drop(db);
    let db = History::open(root.path())?;
    assert_eq!(verified(&db, &db.catalog()?)?.len(), 2);
    assert!(db.selected_catalog(Some(EXTRA)).is_ok());
    assert!(
        db.selected_catalog(Some("hub-bbbbbbbbbbbbbbbbbbbbbbbb"))
            .is_ok()
    );
    assert!(
        db.selected_catalog(Some("hub-cccccccccccccccccccccccc"))
            .is_err()
    );
    Ok(())
}
