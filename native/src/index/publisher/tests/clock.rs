use super::*;

#[test]
fn corrected_clock_recovers_each_feed_even_with_a_year_old_review() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let review = date(&db.catalog()?.as_of)?;
    let corrected = review + Duration::days(365);
    let fast = corrected + Duration::days(365);
    let mut item = hit();
    item["createdAt"] = json!("2026-12-13T12:00:00Z");
    for query in [&Query::Trending, &Query::Recent] {
        trial_at(query, &db, json!([item]), fast)?;
    }
    drop(db);

    let db = History::open(dir.path())?;
    item["id"] = json!("group/new");
    for query in [&Query::Trending, &Query::Recent] {
        let saved = lookup(dir.path(), query, None)?.unwrap();
        assert_eq!(saved.record.checked_at, millis(fast));
        assert!(trial_at(query, &db, json!([]), corrected).is_err());
        assert_eq!(json!(lookup(dir.path(), query, None)?), json!(saved));
        let fresh = trial_at(query, &db, json!([item]), corrected)?;
        assert_eq!(fresh.record.checked_at, millis(corrected));
        assert_eq!(json!(fresh)["data"]["value"][0]["repo"], "group/new");
        assert_eq!(json!(lookup(dir.path(), query, None)?), json!(fresh));
    }
    Ok(())
}

#[test]
fn corrected_clock_must_be_plausible_and_the_saved_time_outside_tolerance() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let review = date(&db.catalog()?.as_of)?;
    let fast = review + Duration::days(365);
    let update = |at| trial_at(&Query::Trending, &db, json!([hit()]), at);
    let saved = update(fast)?;
    for when in [
        review - Duration::DAY,
        review - Duration::milliseconds(600_001),
        fast - Duration::minutes(10),
    ] {
        assert!(update(when).unwrap_err().to_string().contains("clock"));
        assert_eq!(
            json!(lookup(dir.path(), &Query::Trending, None)?),
            json!(saved)
        );
    }
    let fresh = update(fast - Duration::milliseconds(600_001))?;
    assert_eq!(fresh.record.checked_at, saved.record.checked_at - 600_001);
    let boundary = review - Duration::minutes(10);
    assert_eq!(update(boundary)?.record.checked_at, millis(boundary));
    Ok(())
}

fn file_queries() -> (Query, Query, Value) {
    let (head, body) = example();
    let pin = Query::Revision {
        repo: body["id"].as_str().unwrap().into(),
        revision: body["sha"].as_str().unwrap().into(),
    };
    (head, pin, body)
}

#[test]
fn corrected_clock_prefers_a_plausible_check_for_the_selected_file() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let corrected = date(&db.catalog()?.as_of)? + Duration::DAY;
    let fast = corrected + Duration::days(365);
    let (head, pin, body) = file_queries();
    trial_at(&pin, &db, body.clone(), fast)?;
    let id = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";
    let chosen = db.selected_catalog(Some(id))?;
    remember(&db, chosen.get(id)?, &AtomicBool::default())?;
    trial_at(&head, &db, body, corrected)?;
    drop(db);

    let db = History::open(dir.path())?;
    let selected_at = |now| {
        let (mut catalog, bindings) = db.catalog_with_bindings()?;
        choices::include_at(&db, &mut catalog, &bindings, id, now)
    };
    assert_eq!(selected_at(corrected)?, millis(corrected));
    assert_eq!(selected_at(fast - Duration::minutes(10))?, millis(fast));
    let original = lookup(dir.path(), &pin, None)?.unwrap();
    assert_eq!(original.record.checked_at, millis(fast));
    assert_eq!(verified(&db, &db.catalog()?)?[0].0, millis(fast));
    Ok(())
}

#[test]
fn corrected_clock_preserves_source_order_file_identity_and_withdrawals() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let corrected = date(&db.catalog()?.as_of)? + Duration::DAY;
    let fast = corrected + Duration::days(365);
    let (head, pin, body) = file_queries();
    let original = trial_at(&head, &db, body.clone(), fast)?;
    trial_at(&pin, &db, body.clone(), fast)?;
    let id = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";
    let chosen = db.selected_catalog(Some(id))?;
    remember(&db, chosen.get(id)?, &AtomicBool::default())?;
    drop(db);

    let db = History::open(dir.path())?;
    let update = |q, reply| trial_at(q, &db, reply, corrected);
    let mut stale = body.clone();
    stale["lastModified"] = json!("2026-12-13T12:00:00Z");
    stale["sha"] = json!("b".repeat(40));
    let error = update(&head, stale).unwrap_err();
    assert!(error.to_string().contains("older revision"));
    let mut altered = body.clone();
    altered["siblings"][1]["lfs"]["sha256"] = json!("c".repeat(64));
    let error = update(&head, altered).unwrap_err();
    assert!(error.to_string().contains("same revision"));
    assert_eq!(json!(lookup(dir.path(), &head, None)?), json!(original));
    db.selected_catalog(Some(id))?;

    let mut ambiguous = body.clone();
    let mut other = body["siblings"][1].clone();
    other["rfilename"] = json!("Qwen3.5-0.8B.Q4_K_S.gguf");
    other["lfs"]["sha256"] = json!("c".repeat(64));
    ambiguous["siblings"].as_array_mut().unwrap().push(other);
    let fresh = update(&head, ambiguous.clone())?;
    let pinned = lookup(dir.path(), &pin, None)?.unwrap();
    assert_eq!(pinned.record.checked_at, original.record.checked_at);
    assert_eq!(json!(lookup(dir.path(), &head, None)?), json!(fresh));
    assert!(db.selected_catalog(Some(id)).is_err());
    assert!(retained::withdrawn(&db)?.contains(id));
    assert!(update(&pin, body).is_err());
    let repaired = update(&pin, ambiguous)?;
    assert_eq!(repaired.record.checked_at, fresh.record.checked_at);
    assert!(db.selected_catalog(Some(id)).is_err());
    Ok(())
}
