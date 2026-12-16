use super::*;

const REPO: &str = "QwenLM/qwen-code";

fn cli() -> Query {
    Query::Release {
        tool: "qwen-code".into(),
        repo: Some(REPO.into()),
    }
}

fn published(id: u64, tag: &str, day: u8) -> Value {
    json!({
        "id":id, "url":format!("https://api.github.com/repos/{REPO}/releases/{id}"),
        "tag_name":tag, "published_at":format!("2026-12-{day:02}T12:34:56Z"),
        "draft":false, "prerelease":false, "assets":[{"url":"https://unlisted.example"}]
    })
}

#[test]
fn corrected_clock_cannot_hide_a_newer_cli_release() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let corrected = date(&db.catalog()?.as_of)? + Duration::DAY;
    let fast = corrected + Duration::days(365);
    let page = |id, day| json!([published(id, "v0.20.0", day)]);
    let saved = trial_at(&cli(), &db, page(4, 14), fast)?;
    drop(db);
    let db = History::open(dir.path())?;
    for old in [page(5, 13), page(3, 14)] {
        let error = trial_at(&cli(), &db, old, corrected).unwrap_err();
        assert!(error.to_string().contains("older Qwen Code"));
        assert_eq!(json!(lookup(dir.path(), &cli(), None)?), json!(saved));
    }
    let latest = trial_at(&cli(), &db, page(5, 15), corrected)?;
    assert_eq!(json!(latest)["data"]["value"]["number"], 5);
    assert_eq!(json!(lookup(dir.path(), &cli(), None)?), json!(latest));
    Ok(())
}

#[test]
fn a_mixed_release_page_selects_the_latest_cli_publication_only() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let mut draft = published(1, "v2.0.0", 15);
    draft["draft"] = json!(true);
    draft["published_at"] = Value::Null;
    let mut preview = published(2, "v1.0.1", 15);
    preview["prerelease"] = json!(true);
    let mut page = vec![
        published(9, "v0.20.0", 12),
        published(8, "sdk-typescript-v1.2.3", 15),
        published(7, "v0.19.3", 14),
        published(6, "desktop-v0.21.0", 15),
        published(5, "v0.21.0-preview.1", 15),
        published(4, "v0.21.0-nightly.20261215", 15),
        published(3, "v0.19.2", 13),
        preview,
        draft,
    ];
    let first = serde_json::to_value(trial(&cli(), &db, json!(page))?)?;
    assert_eq!(first["cliWindow"], 12);
    assert_eq!(
        first["data"]["value"],
        json!({
            "repo":REPO,"tag":"v0.19.3","published":"2026-12-14T12:34:56Z","number":7
        })
    );
    assert_eq!(
        first["link"],
        "https://github.com/QwenLM/qwen-code/releases"
    );
    page.reverse();
    assert_eq!(
        serde_json::to_value(trial(&cli(), &db, json!(page))?)?,
        first
    );
    let saved = db.read_index("publishers-v1")?.unwrap();
    assert!(!saved.contains("assets") && !saved.contains("sdk-typescript"));
    drop(db);
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &cli(), None)?)?,
        first
    );
    Ok(())
}

#[test]
fn a_recent_check_of_an_older_cli_cannot_hide_a_later_release() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let release = trial(&cli(), &db, json!([published(2, "v0.20.1", 13)]))?;
    let key = "publishers-v1";
    let mut cached: Value = serde_json::from_str(&db.read_index(key)?.unwrap())?;
    let good = cached["records"][0].clone();
    let mut obsolete = good.clone();
    obsolete["checkedAt"] = json!(release.record.checked_at + 1);
    obsolete["data"]["value"]["tag"] = json!("v0.19.9");
    obsolete["data"]["value"]["number"] = json!(1);
    for day in [10, 13] {
        obsolete["data"]["value"]["published"] = json!(format!("2026-12-{day}T12:34:56Z"));
        for rows in [json!([good, obsolete]), json!([obsolete, good])] {
            cached["records"] = rows;
            db.write_index(key, &cached.to_string(), || Ok(()))?;
            assert_eq!(json!(lookup(dir.path(), &cli(), None)?), json!(release));
        }
    }
    Ok(())
}

#[test]
fn an_unusable_or_old_page_preserves_the_last_cli_release_and_check_time() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let good = published(2, "v0.20.1", 13);
    let first = serde_json::to_value(trial(&cli(), &db, json!([good]))?)?;
    let mut bad = vec![
        json!([]),
        good.clone(),
        json!([good, good]),
        json!([published(1, "v0.20.0", 12)]),
        json!([published(1, "v0.20.0", 13)]),
        json!(
            (1..=13)
                .map(|id| published(id, "v0.20.3", 14))
                .collect::<Vec<_>>()
        ),
    ];
    for tag in [
        "v1.0",
        "v1.02.3",
        "1.2.3",
        "v1.2.3.4",
        "v1.2.3-beta",
        "v1.2.3+foo",
        "sdk-typescript-v1.2.3",
        "desktop-v1.2.3",
        "v1.2.3\n",
    ] {
        bad.push(json!([published(3, tag, 14)]));
    }
    for (key, value) in [
        (
            "url",
            json!("https://api.github.com/repos/other/qwen-code/releases/3"),
        ),
        (
            "url",
            json!("https://api.github.com/repos/QwenLM/qwen-code/releases/5"),
        ),
        ("published_at", Value::Null),
        ("published_at", json!("2026-02-30T01:42:00Z")),
        ("published_at", json!("2026-12-14T01:42:00+01:00")),
        ("published_at", json!("2027-01-01T01:42:00Z")),
        ("draft", Value::Null),
    ] {
        let mut invalid = published(3, "v0.20.2", 14);
        invalid[key] = value;
        bad.push(json!([good, invalid]));
    }
    let later = date("2026-12-16T02:00:00Z")?;
    for page in bad {
        let result = check(
            &db,
            &cli(),
            &AtomicBool::default(),
            || later,
            |_| Ok(page.to_string()),
        );
        assert!(result.is_err(), "accepted {page}");
        assert_eq!(
            serde_json::to_value(lookup(dir.path(), &cli(), None)?)?,
            first
        );
    }
    // Publication time takes precedence over version strings and release IDs.
    let rollback = published(1, "v0.19.9", 14);
    let new = trial(&cli(), &db, json!([good, rollback]))?;
    assert_eq!(json!(new)["data"]["value"]["tag"], "v0.19.9");
    assert_eq!(json!(lookup(dir.path(), &cli(), None)?), json!(new));
    Ok(())
}

#[test]
fn github_can_designate_an_older_release_as_latest_on_a_single_product_page() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let query = Query::Release {
        tool: "opencode".into(),
        repo: None,
    };
    trial(&query, &db, release())?;
    let mut older = release();
    older["id"] = json!(41);
    older["url"] = json!("https://api.github.com/repos/anomalyco/opencode/releases/41");
    older["tag_name"] = json!("v1.2.2");
    older["published_at"] = json!("2026-12-12T12:00:00Z");
    let latest = trial(&query, &db, older)?;
    assert_eq!(json!(latest)["data"]["value"]["number"], 41);
    assert_eq!(json!(lookup(dir.path(), &query, None)?), json!(latest));
    Ok(())
}

#[test]
fn old_sdk_cache_cannot_supply_a_cli_or_discard_an_unrelated_release() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let other = Query::Release {
        tool: "opencode".into(),
        repo: None,
    };
    let original = serde_json::to_value(trial(&other, &db, release())?)?;
    trial(&cli(), &db, json!([published(1, "v0.20.0", 12)]))?;
    let mut cache: Value = serde_json::from_str(&db.read_index("publishers-v1")?.unwrap())?;
    let record = &mut cache["records"][0]["data"]["value"];
    assert_eq!(record["repo"], REPO);
    record["tag"] = json!("sdk-typescript-v0.1.53");
    db.write_index("publishers-v1", &cache.to_string(), || Ok(()))?;
    drop(db);
    assert!(lookup(dir.path(), &cli(), None)?.is_none());
    assert_eq!(
        serde_json::to_value(lookup(dir.path(), &other, None)?)?,
        original
    );
    let db = History::open(dir.path())?;
    trial(&cli(), &db, json!([published(2, "v0.21.0", 14)]))?;
    assert!(
        !db.read_index("publishers-v1")?
            .unwrap()
            .contains("sdk-typescript")
    );
    Ok(())
}
