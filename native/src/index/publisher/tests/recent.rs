use super::*;

fn new_repo() -> Value {
    let mut row = hit();
    row["createdAt"] = json!("2026-12-13T15:23:00.221Z");
    row
}

#[test]
fn draft_only_repositories_stay_out_of_new_and_saved_project_lists() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = History::open(root.path())?;
    let mut draft = new_repo();
    draft["id"] = json!("studio/Name-DSpark2-GGUF");
    let body = json!([draft, new_repo()]);
    let search = Query::Search {
        text: "Name".into(),
    };
    assert_eq!(
        serde_json::to_value(trial(&search, &db, body.clone())?)?["data"]["value"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    for (query, key) in [
        (Query::Recent, "hub-recent-v1"),
        (Query::Trending, "publishers-v1"),
    ] {
        let saved = serde_json::to_value(trial(&query, &db, body.clone())?)?;
        assert_eq!(saved["data"]["value"].as_array().unwrap().len(), 1);
        let mut old: Value = serde_json::from_str(&db.read_index(key)?.unwrap())?;
        let record = if matches!(query, Query::Recent) {
            &mut old
        } else {
            &mut old["records"][0]
        };
        let projects = record["data"]["value"].as_array_mut().unwrap();
        let mut extra = projects[0].clone();
        extra["repo"] = json!("studio/Name-Draft3-GGUF");
        projects.push(extra);
        db.write_index(key, &old.to_string(), || Ok(()))?;
        assert_eq!(
            serde_json::to_value(lookup(root.path(), &query, None)?)?,
            saved
        );
    }
    Ok(())
}

#[test]
fn overlapping_feeds_keep_their_own_dates_commits_and_offline_copies() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let q: Query = serde_json::from_value(json!({"kind":"recent"}))?;
    assert!(matches!(q, Query::Recent));
    for kind in ["recent", "trending"] {
        assert!(serde_json::from_value::<Query>(json!({"kind":kind})).is_ok());
        assert!(serde_json::from_value::<Query>(json!({"kind":kind,"text":"private"})).is_err());
    }
    let trending = serde_json::to_value(trial(&Query::Trending, &db, json!([hit()]))?)?;
    let legacy = db.read_index("publishers-v1")?.unwrap();
    assert!(!legacy.contains("created"));
    assert!(lookup(dir.path(), &q, None)?.is_none());

    let mut row = new_repo();
    row["sha"] = json!("a".repeat(40));
    let mut duplicate = row.clone();
    duplicate["id"] = json!("GROUP/Model");
    let mut older = new_repo();
    older["id"] = json!("group/older");
    older["createdAt"] = json!("2026-12-13T15:23:00Z");
    older["lastModified"] = json!("2026-12-15T12:00:00Z");
    let when = date("2026-12-16T02:00:00Z")?;
    let list = check(
        &db,
        &q,
        &AtomicBool::default(),
        || when,
        |listing| {
            assert!(matches!(listing, Listing::HubRecent));
            Ok(json!([row, duplicate, older]).to_string())
        },
    )?;
    let recent = serde_json::to_value(list)?;
    assert_eq!(
        recent,
        json!({
            "checkedAt":when.unix_timestamp() * 1000,
            "data":{"kind":"projects","value":[
                {"repo":row["id"],"revision":row["sha"],"created":row["createdAt"],"updated":row["lastModified"]},
                {"repo":older["id"],"revision":older["sha"],"created":older["createdAt"],"updated":older["lastModified"]}
            ]}
        })
    );
    assert_eq!(db.read_index("publishers-v1")?.unwrap(), legacy);
    let search = Query::Search {
        text: "custom terms".into(),
    };
    let result = serde_json::to_value(trial(&search, &db, json!([new_repo()]))?)?;
    assert_eq!(result, trending);
    assert!(lookup(dir.path(), &search, None)?.is_none());
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &Query::Trending, None)?)?,
        trending
    );
    trial(&Query::Trending, &db, json!([older]))?;
    drop(db);
    assert_eq!(serde_json::to_value(lookup(dir.path(), &q, None)?)?, recent);
    Ok(())
}

#[test]
fn a_damaged_or_resorted_page_cannot_replace_the_last_recent_list() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let q = Query::Recent;
    let row = new_repo();
    let mut invalid = Vec::new();
    for (key, value) in [
        ("createdAt", Value::Null),
        ("createdAt", json!(123)),
        ("createdAt", json!("2026-02-30T10:00:00Z")),
        ("createdAt", json!("2026-12-15T01:00:00Z")),
        ("createdAt", json!("2026-12-13T01:00:00")),
        ("createdAt", json!("2026-12-13T01:00:00+01:00")),
        (
            "createdAt",
            json!(format!("2026-12-13T01:00:00.{}Z", "0".repeat(80))),
        ),
        ("lastModified", json!("future")),
        ("lastModified", json!("2027-01-01T00:00:00Z")),
        ("sha", json!("main")),
        ("private", json!(true)),
        ("disabled", json!(true)),
        ("gated", json!("manual")),
        ("pipeline_tag", json!("text-to-image")),
        ("tags", json!(["conversational"])),
    ] {
        let mut bad = row.clone();
        bad["id"] = json!(format!("group/invalid{}", invalid.len()));
        bad[key] = value;
        invalid.push(bad);
    }
    let mut mixed = invalid.clone();
    mixed.push(row.clone());
    let first = serde_json::to_value(trial(&q, &db, json!(mixed))?)?;
    assert_eq!(first["data"]["value"].as_array().unwrap().len(), 1);
    let attempt = |at, page: Value| {
        check(
            &db,
            &q,
            &AtomicBool::default(),
            || at,
            |_| Ok(page.to_string()),
        )
    };
    let earlier = date("2026-12-16T00:59:00Z")?;
    assert!(attempt(earlier, json!([row])).is_err());
    let mut out_of_order = row.clone();
    out_of_order["id"] = json!("group/other");
    out_of_order["createdAt"] = json!("2026-12-13T15:23:00.222Z");
    let mut conflict = row.clone();
    conflict["sha"] = json!("2".repeat(40));
    let later = date("2026-12-16T03:00:00Z")?;
    for bad in [
        json!([]),
        json!([hit()]),
        json!(invalid),
        json!({"results":[row]}),
        json!(vec![row.clone(); 49]),
        json!([row, out_of_order]),
        json!([row, conflict]),
    ] {
        assert!(attempt(later, bad).is_err());
    }
    let stop = AtomicBool::default();
    assert!(
        check(
            &db,
            &q,
            &stop,
            || later,
            |_| {
                stop.store(true, Ordering::Release);
                Ok(json!([row]).to_string())
            }
        )
        .is_err()
    );
    assert_eq!(serde_json::to_value(lookup(dir.path(), &q, None)?)?, first);
    assert!(lookup(dir.path(), &Query::Trending, None)?.is_none());
    Ok(())
}

#[test]
fn inconsistent_hub_identities_never_replace_either_saved_page() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let row = new_repo();
    let mut duplicate = row.clone();
    duplicate["id"] = json!("GROUP/Model");
    let mut changed = duplicate.clone();
    changed["sha"] = json!("2".repeat(40));
    let mut hidden = duplicate.clone();
    hidden["private"] = json!(true);
    let mut mistimed = duplicate.clone();
    mistimed["lastModified"] = json!("2026-12-14T03:21:07Z");
    let mut mixed = row.clone();
    mixed["modelId"] = json!("private-value");
    let mut other = row.clone();
    other["id"] = json!("group/another");
    let later = date("2026-12-16T02:00:00Z")?;
    for q in [Query::Trending, Query::Recent] {
        let first = json!(trial(&q, &db, json!([row, duplicate]))?);
        assert_eq!(first["data"]["value"].as_array().unwrap().len(), 1);
        let update = |page: Value| {
            check(
                &db,
                &q,
                &AtomicBool::default(),
                || later,
                |_| Ok(page.to_string()),
            )
        };
        for bad in [
            json!([row, other, changed]),
            json!([changed, other, row]),
            json!([row, hidden]),
            json!([hidden, row]),
            json!([row, mistimed]),
            json!([mixed, other]),
        ] {
            let error = update(bad).unwrap_err().to_string();
            assert_eq!(
                error,
                "Hugging Face returned conflicting details for one repository."
            );
            assert_eq!(json!(lookup(dir.path(), &q, None)?), first);
        }
        // Duplicates must agree within a page. Another request can see a
        // different ranking, membership, or a force-updated repository.
        let mut replaced = row.clone();
        replaced["sha"] = json!("2".repeat(40));
        replaced["lastModified"] = json!("2026-12-13T20:00:00Z");
        let next = json!(update(json!([other, replaced]))?);
        assert_eq!(next["data"]["value"][0]["repo"], other["id"]);
        assert_eq!(next["data"]["value"][1]["revision"], replaced["sha"]);
        assert_eq!(json!(lookup(dir.path(), &q, None)?), next);
    }
    Ok(())
}

#[test]
fn recent_shares_the_hub_cooldown_without_taking_a_trending_record() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let trending = serde_json::to_value(trial(&Query::Trending, &db, json!([hit()]))?)?;
    let recent = serde_json::to_value(trial(&Query::Recent, &db, json!([new_repo()]))?)?;
    let when = date("2026-12-16T01:01:00Z")?;
    let stop = AtomicBool::default();
    let limit = check(
        &db,
        &Query::Recent,
        &stop,
        || when,
        |_| Err(PublisherLimited { retry_seconds: 60 }.into()),
    );
    assert!(limit.is_err());
    drop(db);
    let db = History::open(dir.path())?;
    for (q, saved) in [(&Query::Trending, &trending), (&Query::Recent, &recent)] {
        let blocked = check(&db, q, &stop, || when, |_| panic!("too soon"));
        assert!(blocked.unwrap_err().to_string().contains("1 minute"));
        assert_eq!(&serde_json::to_value(lookup(dir.path(), q, None)?)?, saved);
    }
    let mut corrupt = recent;
    corrupt["data"]["value"][0]["created"] = json!("2026-12-15T00:00:00Z");
    for bad in [&trending, &corrupt] {
        db.write_index("hub-recent-v1", &bad.to_string(), || Ok(()))?;
        assert!(lookup(dir.path(), &Query::Recent, None)?.is_none());
    }
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &Query::Trending, None)?)?,
        trending
    );
    Ok(())
}
