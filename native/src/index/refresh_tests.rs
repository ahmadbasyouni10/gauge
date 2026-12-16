use super::*;
use serde_json::{Value, json};
use std::cell::Cell;

// Compare the sample with the day it was captured, even on future CI runs.
fn update(
    db: &History,
    cancel: &AtomicBool,
    get: impl Fn(&str, u64) -> Result<String>,
) -> Result<Snapshot> {
    Ok(store_update(db, cancel, get)?.snapshot(super::super::date("2026-12-15T23:30:00Z")?))
}

#[test]
fn a_new_check_cannot_make_a_dormant_feed_current() -> Result<()> {
    let (_dir, db) = profile();
    let token = AtomicBool::new(false);
    for (when, fresh) in [
        ("2026-12-15T23:59:59Z", true),
        ("2026-12-16T23:59:59Z", true),
        ("2026-12-17T00:00:00Z", false),
        ("2027-06-01T11:25:00Z", false),
    ] {
        let checked = store_update(&db, &token, |url, _| file(url))?;
        let now = super::super::date(when)?;
        for state in [checked.snapshot(now), Stored::load(&db)?.snapshot(now)] {
            assert_eq!(state.cache.activity_current, fresh);
            assert_eq!(state.trends.through.as_deref(), Some("2026-12-15"));
            assert_eq!(state.trends.likes["A/one"].to, 7);
        }
    }
    Ok(())
}

fn head(n: u32) -> String {
    json!({"ref":"refs/heads/main","object":{"type":"commit","sha":format!("{n:040x}")}})
        .to_string()
}

fn samples() -> Value {
    json!({"schema":1, "asOf":"2026-12-15T07:00:00Z", "days":[
        {"day":"2026-12-08", "likes":{"A/one":4,"C/past":1}, "stars":{"T/tool":52}},
        {"day":"2026-12-09", "likes":{"A/one":6}, "stars":{}},
        {"day":"2026-12-15", "likes":{"A/one":7,"B/new":3}, "stars":{"T/tool":49}}
    ]})
}

fn file(url: &str) -> Result<String> {
    Ok(match url.rsplit('/').next().unwrap() {
        "models.json" => include_str!("../../data/models.json").to_owned(),
        "families.json" => include_str!("../../data/families.json").to_owned(),
        "directory.json" => include_str!("../../data/directory.json").to_owned(),
        "rigs.json" => include_str!("../../data/rigs.json").to_owned(),
        "activity.json" => samples().to_string(),
        "main" => head(1),
        _ => anyhow::bail!("Unexpected request"),
    })
}

fn profile() -> (tempfile::TempDir, History) {
    let dir = tempfile::tempdir().unwrap();
    let db = History::open(dir.path()).unwrap();
    (dir, db)
}

pub(in crate::index) fn publish_catalog(
    db: &History,
    version: u32,
    catalog: &Catalog,
) -> Result<Snapshot> {
    update(db, &AtomicBool::default(), |url, _| {
        if url == MAIN {
            return Ok(head(version));
        }
        if url.ends_with("models.json") {
            return Ok(serde_json::to_string(catalog)?);
        }
        file(url)
    })
}

#[test]
fn a_limited_optional_feed_stops_fetches_including_separate_release_checks() -> Result<()> {
    use gauge_acquire::PublisherLimited;
    let (dir, db) = profile();
    let stop = AtomicBool::default();
    let result = update(&db, &stop, |url, _| {
        if url.ends_with("activity.json") {
            return Err(PublisherLimited { retry_seconds: 600 }.into());
        }
        assert!(!url.ends_with("rigs.json"));
        file(url)
    })?;
    assert!(result.cache.revision.is_some());
    assert!(!result.cache.activity_current);
    drop(db);
    let db = History::open(dir.path())?;
    let again = update(&db, &stop, |_, _| panic!("respect cooldown"));
    assert!(again.err().unwrap().to_string().contains("GitHub limited"));
    let get = super::super::publisher::index_requests(&db, &stop, |_, _| panic!("no requests"))?;
    assert!(
        get(MAIN, 1)
            .unwrap_err()
            .to_string()
            .contains("GitHub limited")
    );
    Ok(())
}

#[test]
fn cancelling_a_failed_read_reports_a_stop_and_skips_the_remaining_requests() {
    let (_dir, db) = profile();
    let stop = AtomicBool::new(false);
    let result = update(&db, &stop, |url, _| {
        assert_eq!(url, MAIN);
        stop.store(true, Ordering::Release);
        anyhow::bail!("Socket closed.")
    });
    assert_eq!(result.err().unwrap().to_string(), "Update cancelled.");
    assert!(db.read_index(CACHE).unwrap().is_none());
}

#[test]
fn cancelling_while_another_writer_holds_sqlite_preserves_the_previous_copy() -> Result<()> {
    use std::{sync::mpsc, thread, time::Duration};

    let (dir, db) = profile();
    let stop = AtomicBool::new(false);
    update(&db, &stop, |url, _| file(url))?;
    let saved = db.read_index(CACHE)?.unwrap();
    let rigs = db.read_index(crate::rigs::CACHE)?.unwrap();
    let writer = rusqlite::Connection::open(dir.path().join("gauge.sqlite3"))?;
    writer.execute_batch("BEGIN IMMEDIATE")?;
    thread::scope(|scope| -> Result<()> {
        let (last_get, fetched) = mpsc::channel();
        let (done, stopped) = mpsc::channel();
        let token = &stop;
        let worker = scope.spawn(move || {
            let result = update(&db, token, |url, _| {
                if url == MAIN {
                    return Ok(head(2));
                }
                if url.ends_with("rigs.json") {
                    last_get.send(())?;
                }
                file(url)
            });
            let _ = done.send(result.err().map(|err| err.to_string()));
        });
        fetched.recv_timeout(Duration::from_secs(3))?;
        thread::sleep(Duration::from_millis(120));
        stop.store(true, Ordering::Release);
        // The update must exit while the writer still owns the lock.
        let result = stopped.recv_timeout(Duration::from_secs(1));
        writer.execute_batch("COMMIT")?;
        worker.join().unwrap();
        assert_eq!(result?.as_deref(), Some("Update cancelled."));
        Ok(())
    })?;
    assert_eq!(History::open(dir.path())?.read_index(CACHE)?, Some(saved));
    assert_eq!(
        History::open(dir.path())?.read_index(crate::rigs::CACHE)?,
        Some(rigs)
    );
    Ok(())
}

#[test]
fn follow_the_commit_not_the_branch_and_reuse_checked_files() {
    let (dir, db) = profile();
    let token = AtomicBool::new(false);
    let count = Cell::new(0);
    let saved = update(&db, &token, |url, _| {
        count.set(count.get() + 1);
        assert!(
            url == MAIN
                || url.starts_with(&format!("{RAW}/{:040x}/native/data/", 1))
                || url == format!("{RAW}/gauge-activity/activity.json")
        );
        file(url)
    })
    .unwrap();
    assert_eq!(count.get(), 6);
    assert!(db.read_index(crate::rigs::CACHE).unwrap().is_some());
    assert!(saved.cache.activity_current);
    let second = History::open(dir.path()).unwrap();
    let local = current(&second).unwrap();
    assert_eq!(local.cache.revision, saved.cache.revision);
    let updated = update(&second, &token, |url, _| {
        if url == MAIN {
            return Ok(head(1));
        }
        assert!(url.ends_with("/activity.json"));
        anyhow::bail!("rate limited")
    })
    .unwrap();
    assert!(!updated.cache.activity_current);
    assert_eq!(updated.trends.captures, 3);
    assert_eq!(updated.trends.likes["A/one"].from, 4);
    assert_eq!(updated.trends.likes["A/one"].to, 7);
    assert_eq!(updated.trends.likes.len(), 1);
    assert_eq!(updated.trends.stars["T/tool"].to, 49);
}

#[test]
fn seven_days_means_calendar_days_with_both_counts_present() {
    let now = OffsetDateTime::now_utc();
    let mut raw = samples();
    raw["days"][0]["day"] = json!("2026-12-07");
    let a: Activity = serde_json::from_value(raw.clone()).unwrap();
    let t = a.trends(now).unwrap();
    assert!(t.likes.is_empty() && t.since.is_none());
    raw["days"][0]["day"] = json!("2026-12-09");
    let a: Activity = serde_json::from_value(raw).unwrap();
    assert!(a.trends(now).is_err());
    let mut raw = samples();
    raw["days"][1]["likes"]["A/one"] = json!(-7);
    assert!(serde_json::from_value::<Activity>(raw).is_err());
}

#[test]
fn truncated_or_rewritten_activity_cannot_replace_a_valid_comparison() -> Result<()> {
    let (_dir, db) = profile();
    let token = AtomicBool::new(false);
    let publish = |data: &Value| {
        update(&db, &token, |url, _| {
            if url.ends_with("activity.json") {
                return Ok(data.to_string());
            }
            file(url)
        })
    };
    publish(&samples())?;
    for case in 0..4 {
        let mut data = samples();
        data["asOf"] = json!("2026-12-15T08:00:00Z");
        match case {
            0 => data["days"] = json!([data["days"][2]]),
            1 => data["days"][0]["likes"]["A/one"] = json!(999),
            2 => data["days"][2]["stars"] = json!({}),
            _ => data["days"][2]["likes"] = json!({"B/new":3}),
        }
        let result = publish(&data)?;
        assert!(!result.cache.activity_current, "case {case}");
        let saved = current(&db)?;
        assert_eq!(saved.trends.likes["A/one"].from, 4);
        assert_eq!(saved.trends.likes["A/one"].to, 7);
        assert_eq!(saved.trends.stars["T/tool"].to, 49);
    }
    let mut retry = samples();
    retry["asOf"] = json!("2026-12-15T08:15:00Z");
    retry["days"][2]["likes"]["A/one"] = json!(6);
    retry["days"][2]["likes"]["C/past"] = json!(9);
    let result = publish(&retry)?;
    assert!(result.cache.activity_current);
    assert_eq!(result.trends.likes["A/one"].to, 6);
    assert_eq!(result.trends.likes["C/past"].to, 9);
    Ok(())
}

#[test]
fn only_new_observations_can_evict_days_from_the_rolling_window() {
    let window = |first, last| {
        let days: Vec<_> = (first..=last)
            .map(|n| {
                let day = time::Date::from_ordinal_date(2025, n).unwrap().to_string();
                json!({"day":day,"likes":{"A/one":n},"stars":{}})
            })
            .collect();
        let date = days.last().unwrap()["day"].as_str().unwrap();
        let activity: Activity = serde_json::from_value(
            json!({"schema":1, "asOf":format!("{date}T07:00:00Z"), "days": days}),
        )
        .unwrap();
        activity.trends(OffsetDateTime::now_utc()).unwrap();
        activity
    };
    let old = window(1, 35);
    assert!(window(1, 35).extends(&old));
    assert!(window(2, 36).extends(&old));
    assert!(window(36, 70).extends(&old));
    assert!(!window(3, 36).extends(&old));

    // An offline reader can miss both a retry and the next day's append.
    let mut merged = serde_json::to_value(window(2, 36)).unwrap();
    merged["days"][33]["likes"]["A/one"] = json!(0);
    merged["days"][33]["stars"]["T/tool"] = json!(3);
    let merged: Activity = serde_json::from_value(merged).unwrap();
    assert!(merged.extends(&old));
    assert!(old.trends(time::OffsetDateTime::UNIX_EPOCH).is_err());
    assert!(old.validate().is_ok());
}

#[test]
fn a_mismatched_activity_date_cannot_claim_freshness_or_block_recovery() -> Result<()> {
    let (_dir, db) = profile();
    let token = AtomicBool::new(false);
    update(&db, &token, |url, _| file(url))?;
    let mut saved: Value = serde_json::from_str(&db.read_index(CACHE)?.unwrap())?;
    saved["activity"]["days"][2]["day"] = json!("2026-12-14");
    db.write_index(CACHE, &saved.to_string(), || Ok(()))?;
    let snapshot = current(&db)?;
    assert!(!snapshot.cache.activity_current);
    assert_eq!(snapshot.trends.captures, 0);
    let fixed = update(&db, &token, |url, _| file(url))?;
    assert!(fixed.cache.activity_current);
    assert_eq!(fixed.trends.likes["A/one"].from, 4);
    Ok(())
}

#[test]
fn no_unexpected_host_scheme_command_or_invisible_label() {
    let reviewed = Reviewed::bundled().unwrap();
    assert!(reviewed.contains_link("https://huggingface.co/Qwen/Qwen3.5-9B"));
    for input in [
        "http://github.com/a/b",
        "file:///foo",
        "https://github.com.evil/hi",
        "https://github.com/a/b?query",
        "https://github.com@localhost/hi",
        "https://github.com//open",
        "https://github.com/a/../b",
        "https://github.com/a;cmd",
        "https://github.com/a%2F..",
        "https://github.com/x\\redirect",
    ] {
        assert!(!super::super::source_link(input));
    }
    assert!(!reviewed.contains_link("https://github.com/unreviewed/example"));
    let mut invalid = reviewed.clone();
    invalid.directory.tools[0].name.push('\u{202e}');
    assert!(invalid.validate().is_err());
    let mut invalid = reviewed;
    invalid.families.families[0].license = "other".into();
    assert!(invalid.validate().is_err());
}

#[test]
fn source_cards_cannot_turn_documentation_links_into_downloads() {
    let mut reviewed = Reviewed::bundled().unwrap();
    let model = reviewed.catalog.get("q4-35").unwrap();
    let weights = model.url(&model.files[1]);
    assert!(reviewed.contains_link(&super::super::file_link(model)));
    for url in [
        weights.as_str(),
        "https://huggingface.co/a/b/resolve/main/file",
        "https://github.com/a/b/RAW/main/archive",
        "https://github.com/a/b/releases/download/v1/asset",
        "https://github.com/a/b/releases//download/v1/asset",
        "https://github.com/a/b/releases/latest/download/asset",
        "https://github.com/a/b/archive/refs/heads/main.zip",
        "https://github.com/user-attachments/files/1234/binary",
        "https://huggingface.co/a/b/model.GGUF#source",
    ] {
        reviewed.directory.tools[0].links[0].url = url.into();
        assert!(!reviewed.contains_link(url), "{url}");
        assert!(reviewed.validate().is_err(), "{url}");
    }
}

#[test]
fn supported_tool_ids_stay_bound_to_their_clients_and_engine() {
    let reviewed = Reviewed::bundled().unwrap();
    for id in ["aider", "opencode", "llama-cpp"] {
        for field in ["name", "repo"] {
            let mut invalid = reviewed.clone();
            let tool = invalid
                .directory
                .tools
                .iter_mut()
                .find(|t| t.id == id)
                .unwrap();
            if field == "name" {
                tool.name = "Different project".into();
            } else {
                tool.repo = Some("other/project".into());
            }
            assert!(invalid.validate().is_err(), "{id} {field}");
        }
    }
}

#[test]
fn partial_corrupt_relabelled_older_or_interrupted_updates_leave_the_prior_copy_intact() {
    let (_dir, db) = profile();
    let stop = AtomicBool::new(false);
    update(&db, &stop, |url, _| file(url)).unwrap();
    let saved = db.read_index(CACHE).unwrap().unwrap();
    for case in 0..=11 {
        stop.store(false, Ordering::Relaxed);
        let result = update(&db, &stop, |url, max| {
            if url == MAIN {
                if case == 0 {
                    return Ok(head(2).replace("refs/heads/main", "refs/heads/test"));
                }
                if case == 1 {
                    return Ok(head(2).replace("commit", "tree"));
                }
                if case == 2 {
                    return Ok("x".repeat((max + 1) as usize));
                }
                return Ok(head(2));
            }
            if url.ends_with("models.json") {
                let mut data: Value = serde_json::from_str(&file(url)?).unwrap();
                match case {
                    3 => data["models"][0]["files"][0]["sha256"] = json!("1".repeat(64)),
                    4 => data["models"][0]["id"] = json!("cOn.any"),
                    5 => data["models"][0]["files"][0]["name"] = json!("aux.gguf"),
                    6 => data["asOf"] = json!("2020-01-01T00:00:00Z"),
                    7 => data["models"][0]["title"] = json!("a\nb"),
                    _ => {}
                }
                return Ok(data.to_string());
            }
            if url.ends_with("directory.json") {
                match case {
                    8 => anyhow::bail!("429"),
                    9 => return Ok("{".into()),
                    10 => stop.store(true, Ordering::Release),
                    _ => {}
                }
            }
            if case == 11 && url.ends_with("activity.json") {
                stop.store(true, Ordering::Release);
            }
            file(url)
        });
        assert!(result.is_err(), "case {case}");
        assert_eq!(
            db.read_index(CACHE).unwrap().as_deref(),
            Some(saved.as_str())
        );
    }
}

#[test]
fn a_saved_listing_gains_and_loses_a_review_without_a_new_hub_request() -> Result<()> {
    use crate::index::publisher::{Query, lookup};
    let (dir, db) = profile();
    let mut models = db.catalog()?;
    let mut entry = models.get("q25-05")?.clone();
    entry.id = "new-review".into();
    entry.repo = "example/Conversion-GGUF".into();
    entry.files[0].name = "Conversion-Q4_K_M.gguf".into();
    entry.files[0].source = entry.files[0].name.clone();
    entry.files[0].sha256 = "a".repeat(64);
    let query = Query::Files {
        repo: entry.repo.clone(),
    };
    let list = json!({
        "repo":entry.repo, "source":entry.source, "architecture":entry.architecture,
        "revision":entry.revision, "license":entry.license, "updated":entry.updated,
        "files":[{"quant":entry.quant,"files":entry.files}]
    });
    let seen = json!({"checkedAt":1797405348169_i64,"data":{"kind":"files","value":list}});
    let saved = json!({"records":[seen],"hub_after":0,"github_after":0}).to_string();
    db.write_index("publishers-v1", &saved, || Ok(()))?;
    let check = |choice: Value| -> Result<()> {
        let reply = serde_json::to_value(lookup(dir.path(), &query, None)?.unwrap())?;
        assert_eq!(reply["checkedAt"], seen["checkedAt"]);
        assert_eq!(reply["choices"], json!([choice]));
        assert_eq!(db.read_index("publishers-v1")?.as_ref(), Some(&saved));
        Ok(())
    };
    check(json!({"kind":"listed"}))?;
    models.models.push(entry);
    publish_catalog(&db, 1, &models)?;
    check(json!({"kind":"indexed","id":"new-review"}))?;
    models.models.pop();
    publish_catalog(&db, 2, &models)?;
    check(json!({"kind":"listed"}))
}

#[test]
fn a_valid_new_file_is_selectable_offline_and_an_invalid_snapshot_reverts_to_embedded_data() {
    let (dir, db) = profile();
    let original = db.catalog().unwrap();
    let stop = AtomicBool::new(false);
    update(&db, &stop, |url, _| {
        if url.ends_with("models.json") {
            let mut next = original.clone();
            let mut file = next.models[0].clone();
            file.id = "fixture-new".into();
            file.files[0].name = "new.gguf".into();
            file.files[0].source = "new.gguf".into();
            file.files[0].sha256 = "a".repeat(64);
            next.models.push(file);
            return Ok(serde_json::to_string(&next)?);
        }
        file(url)
    })
    .unwrap();
    let db = History::open(dir.path()).unwrap();
    assert_eq!(
        db.catalog().unwrap().models.len(),
        original.models.len() + 1
    );
    db.write_index(CACHE, "{}", || Ok(())).unwrap();
    assert_eq!(db.catalog().unwrap().models.len(), original.models.len());
    assert!(db.catalog().unwrap().get("fixture-new").is_err());
}

#[test]
fn cannot_revive_a_retired_id_for_different_bytes() {
    let (dir, db) = profile();
    let valid = db.catalog().unwrap();
    let token = AtomicBool::new(false);
    let mut next = valid.clone();
    let selected = next.models.iter_mut().find(|m| m.id == "q35-9").unwrap();
    selected.id = "replacement".into();
    selected.files[0].sha256 = "3".repeat(64);
    selected.files[0].name = "second.gguf".into();
    selected.files[0].source = "second.gguf".into();
    let publish = |version, data: &Catalog| {
        update(&db, &token, |url, _| {
            if url == MAIN {
                return Ok(head(version));
            }
            if url.ends_with("models.json") {
                return Ok(serde_json::to_string(data)?);
            }
            file(url)
        })
    };
    publish(2, &next).unwrap();
    let mut bad = next.clone();
    bad.models
        .iter_mut()
        .find(|m| m.id == "replacement")
        .unwrap()
        .id = "q35-9".into();
    assert!(publish(3, &bad).is_err());
    let reopened = History::open(dir.path()).unwrap();
    assert!(reopened.catalog().unwrap().get("replacement").is_ok());
    assert!(reopened.catalog().unwrap().get("q35-9").is_err());
    publish(4, &valid).unwrap();
    next.models
        .iter_mut()
        .find(|m| m.id == "replacement")
        .unwrap()
        .files[0]
        .sha256 = "5".repeat(64);
    assert!(publish(5, &next).is_err());
}

#[test]
fn a_newer_bundled_directory_keeps_retired_ids_and_saved_activity() -> Result<()> {
    let (dir, db) = profile();
    let bundled = db.catalog()?;
    let publish = |db: &History, version, catalog: &Catalog| {
        update(db, &AtomicBool::default(), |url, _| {
            if url == MAIN {
                return Ok(head(version));
            }
            if url.ends_with("models.json") {
                return Ok(serde_json::to_string(catalog)?);
            }
            if version > 2 && url.ends_with("activity.json") {
                anyhow::bail!("No new observations.");
            }
            file(url)
        })
    };
    // Add and retire a file that was never part of the bundled catalog.
    let mut original = bundled.clone();
    let mut model = original.models[0].clone();
    model.id = "retired".into();
    model.files[0].name = "original.gguf".into();
    model.files[0].source = "original.gguf".into();
    model.files[0].sha256 = "a".repeat(64);
    original.models.push(model);
    publish(&db, 1, &original)?;
    publish(&db, 2, &bundled)?;

    // The app shipped a newer tool review without changing the file list.
    let mut saved: Stored = serde_json::from_str(&db.read_index(CACHE)?.unwrap())?;
    saved.reviewed.directory.as_of = "2026-12-15T12:05:49Z".into();
    saved.reviewed.validate()?;
    // A pre-upgrade profile has no per-loader or per-shard position keys.
    let mut legacy = serde_json::to_value(&saved)?;
    legacy["bindings"]
        .as_object_mut()
        .unwrap()
        .retain(|key, _| !key.starts_with("loader/") && !key.starts_with("slot/"));
    let payload = serde_json::to_string(&legacy)?;
    db.write_index(CACHE, &payload, || Ok(()))?;
    drop(db);

    let db = History::open(dir.path())?;
    let local = current(&db)?;
    assert!(local.cache.revision.is_none() && local.cache.checked_at.is_none());
    assert_eq!(local.trends.captures, 3);
    assert!(local.reviewed.catalog.get("retired").is_err());
    // A new name and URL leave only the retired ID in common.
    let mut changed = original.clone();
    let part = &mut changed.models.last_mut().unwrap().files[0];
    part.name = "replacement.gguf".into();
    part.source = "replacement.gguf".into();
    part.sha256 = "b".repeat(64);
    assert!(publish(&db, 3, &changed).is_err());
    assert_eq!(db.read_index(CACHE)?, Some(payload));
    let refreshed = publish(&db, 4, &bundled)?;
    assert!(!refreshed.cache.activity_current);
    assert_eq!(refreshed.trends.captures, 3);
    drop(db);

    let reopened = History::open(dir.path())?;
    assert!(publish(&reopened, 5, &changed).is_err());
    publish(&reopened, 6, &original)?;
    assert!(reopened.catalog()?.get("retired").is_ok());
    Ok(())
}

#[test]
fn conflicting_bindings_in_an_older_copy_cannot_block_a_fresh_review() -> Result<()> {
    let (_dir, db) = profile();
    let publish = || update(&db, &AtomicBool::default(), |url, _| file(url));
    publish()?;
    let mut saved: Value = serde_json::from_str(&db.read_index(CACHE)?.unwrap())?;
    saved["reviewed"]["directory"]["asOf"] = json!("2026-12-15T12:05:49Z");
    saved["bindings"]["id/q35-9"] = json!("conflict");
    db.write_index(CACHE, &saved.to_string(), || Ok(()))?;
    let local = current(&db)?;
    assert!(local.cache.revision.is_none());
    assert_eq!(local.trends.captures, 3);
    assert!(publish()?.cache.revision.is_some());
    Ok(())
}

#[test]
fn a_changed_origin_cannot_reorder_shards_or_replace_a_managed_path() -> Result<()> {
    let (_dir, db) = profile();
    let token = AtomicBool::default();
    update(&db, &token, |url, _| file(url))?;
    let before = db.read_index(CACHE)?.unwrap();
    for change in ["renamed", "reversed", "different attachment"] {
        let mut next = db.catalog()?;
        let m = next.models.iter_mut().find(|m| m.id == "q4-35").unwrap();
        match change {
            "renamed" => {
                for (i, part) in m.files.iter_mut().enumerate() {
                    part.name = format!("new-{:05}-of-00002.gguf", i + 1);
                }
            }
            "reversed" => {
                m.id = "new-variant".into();
                let names: Vec<_> = m.files.iter().map(|p| p.name.clone()).collect();
                m.files.reverse();
                for (f, name) in m.files.iter_mut().zip(names) {
                    f.name = name;
                }
            }
            _ => {
                m.id = "new-attachment".into();
                m.revision = "b".repeat(40);
                m.files[1].sha256 = "a".repeat(64);
            }
        }
        let result = update(&db, &token, |url, _| {
            if url == MAIN {
                return Ok(head(9));
            }
            if url.ends_with("models.json") {
                return Ok(serde_json::to_string(&next)?);
            }
            file(url)
        });
        assert!(result.is_err(), "{change}");
        assert_eq!(db.read_index(CACHE)?.as_deref(), Some(before.as_str()));
    }
    Ok(())
}

#[test]
fn malformed_split_and_ambiguous_discovery_cannot_reach_the_launcher() {
    let original = Catalog::bundled().unwrap();
    for case in 0..=8 {
        let mut c = original.clone();
        let split = c.models.iter_mut().find(|m| m.id == "q4-35").unwrap();
        match case {
            0 => split.files[1].name = "other.gguf".into(),
            1 => split.files.reverse(),
            2 => split.files.truncate(1),
            6 => split.layers = 999,
            7 => split.id = "my.model".into(),
            8 => {
                split.id = "other-id".into();
                let mut known = Bindings::default();
                known.record(&original).unwrap();
                assert!(known.record(&c).is_err());
                continue;
            }
            3 => {
                split.files[0].bytes += 1;
                split.files[1].bytes -= 1;
                let mut seen = Bindings::default();
                seen.record(&original).unwrap();
                assert!(seen.record(&c).is_err());
                continue;
            }
            _ => {
                let mut m = c.models[0].clone();
                m.id = "duplicate".into();
                m.files[0].sha256 = "a".repeat(64);
                if case == 4 {
                    m.files[0].name = "different.gguf".into()
                }
                if case == 5 {
                    m.files[0].source = "different.gguf".into()
                }
                c.models.push(m);
            }
        }
        assert!(c.validate().is_err(), "case {case}");
    }
}

#[test]
fn low_space_and_an_empty_or_regressing_observation_are_not_updates() {
    assert!(space_for_update(None).is_err());
    assert!(space_for_update(Some(15 * 1024 * 1024)).is_err());
    assert!(space_for_update(Some(16 * 1024 * 1024)).is_ok());
    let (_dir, db) = profile();
    let token = AtomicBool::new(false);
    update(&db, &token, |url, _| file(url)).unwrap();
    for n in [0, 2] {
        let result = update(&db, &token, |url, _| {
            if url.ends_with("activity.json") {
                let mut data = samples();
                data["days"].as_array_mut().unwrap().truncate(n);
                data["asOf"] = json!("2026-12-15T08:00:00Z");
                return Ok(data.to_string());
            }
            file(url)
        })
        .unwrap();
        assert!(!result.cache.activity_current);
        assert_eq!(result.trends.likes["A/one"].from, 4);
    }
}
