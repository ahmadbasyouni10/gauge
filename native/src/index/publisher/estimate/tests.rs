use super::*;
use crate::index::publisher::{self, date, shape::tests::qwen2};
use gauge_acquire::PublisherLimited;
use serde_json::{Value, json};
use tempfile::TempDir;
use time::Duration;

mod review;
mod tied;

const REPO: &str = "fixture/Qwen2.5-1.5B-Instruct-GGUF";
const SOURCE: &str = "Qwen/Qwen2.5-1.5B-Instruct";
const BASE: &str = "989aa7980e4cf806f80c7fef2b1adb7bc71aa306";
const PARAMETERS: u64 = 1_543_714_304;

fn at(seconds: i64) -> OffsetDateTime {
    date("2026-12-16T01:00:00Z").unwrap() + Duration::seconds(seconds)
}

fn query() -> Query {
    Query::Files { repo: REPO.into() }
}

fn listing(revision: &str) -> Value {
    json!({
        "id": REPO, "sha": revision.repeat(40), "lastModified": "2026-12-15T00:00:00Z",
        "private": false, "gated": false, "disabled": false, "pipeline_tag": "text-generation",
        "tags": ["gguf"], "cardData": {"base_model": SOURCE},
        "gguf": {"architecture": "qwen2", "context_length": 32768, "total": PARAMETERS},
        "siblings": [{"rfilename": "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf",
            "size": 1_000_000_000, "lfs": {"size": 1_000_000_000, "sha256": "a".repeat(64)}}]
    })
}

fn list(db: &History, seconds: i64, revision: &str) -> Result<Report> {
    let body = listing(revision);
    fetch(db, &query(), seconds, &body)
}

fn fetch(db: &History, query: &Query, seconds: i64, body: &Value) -> Result<Report> {
    publisher::check(
        db,
        query,
        &AtomicBool::default(),
        || at(seconds),
        |item| {
            assert!(matches!(item, Listing::HubFiles(repo) if body["id"] == repo));
            Ok(body.to_string())
        },
    )
}

fn base() -> Value {
    json!({
        "id": SOURCE, "sha": BASE, "private": false, "disabled": false, "gated": false,
        "pipeline_tag": "text-generation", "safetensors": {"total": PARAMETERS}
    })
}

// Exactly the same parameter count as qwen2(), but a smaller KV cache.
fn altered_layout() -> Value {
    let mut altered = qwen2();
    altered["num_hidden_layers"] = json!(25);
    altered["vocab_size"] = json!(243_338);
    altered
}

fn respond(item: Listing<'_>) -> Result<String> {
    match item {
        Listing::HubBase(SOURCE) => Ok(base().to_string()),
        Listing::HubConfig(SOURCE, BASE) => Ok(qwen2().to_string()),
        _ => panic!("unexpected publisher request"),
    }
}

struct Fixture {
    db: History,
    root: TempDir,
    query: Query,
    request: MemoryRequest,
}

impl Fixture {
    fn open() -> Result<Self> {
        Self::with_files(&listing("b"))
    }

    fn with_files(body: &Value) -> Result<Self> {
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let query = Query::Files {
            repo: body["id"].as_str().unwrap().into(),
        };
        let request = fetch(&db, &query, 0, body)?.memory_request()?;
        Ok(Self {
            db,
            root,
            query,
            request,
        })
    }

    fn run(&self, seconds: i64, get: impl FnMut(Listing<'_>) -> Result<String>) -> Result<Report> {
        check(
            &self.db,
            &self.query,
            &self.request,
            &AtomicBool::default(),
            || at(seconds),
            get,
        )
    }

    fn clock_correction(&self) -> Result<(i64, i64)> {
        let corrected = (date(&self.db.catalog()?.as_of)? + Duration::DAY - at(0)).whole_seconds();
        let fast = corrected + Duration::days(365).whole_seconds();
        Ok((fast, corrected))
    }

    fn saved(&self) -> Result<Value> {
        let report = publisher::lookup(self.root.path(), &self.query, None)?.unwrap();
        let id = "hub-aaaaaaaaaaaaaaaaaaaaaaaa";
        assert!(self.db.selected_catalog(Some(id)).is_err());
        assert_eq!(json!(report.choices), json!([{"kind": "listed"}]));
        Ok(serde_json::to_value(report)?)
    }
}

#[test]
fn an_older_app_cannot_restore_a_withdrawn_estimate_or_its_settings_link() -> Result<()> {
    let f = Fixture::open()?;
    let estimate = f.run(10, respond)?;
    let url = estimate.settings_link.unwrap();
    let key = "publishers-v1";
    let mut data: Value = serde_json::from_str(&f.db.read_index(key)?.unwrap())?;
    let priced = data["records"][0].clone();
    let mut conflict = priced.clone();
    conflict.as_object_mut().unwrap().remove("memory");
    conflict["checkedAt"] = json!(f.request.checked_at - 1000);
    let files = conflict["data"]["value"].as_object_mut().unwrap();
    files.remove("dimensions");
    files.insert("conflictingSplits".into(), json!(2));
    for copies in [json!([priced, conflict]), json!([conflict, priced, priced])] {
        data["records"] = copies;
        f.db.write_index(key, &data.to_string(), || Ok(()))?;
        for attempt in 0..2 {
            let read = f.saved()?;
            assert_eq!(read["data"]["value"]["conflictingSplits"], 2);
            assert_eq!(read["checkedAt"], conflict["checkedAt"]);
            assert!(read.get("settingsLink").is_none() && read.get("memory").is_none());
            assert!(!publisher::contains_link(&f.db, &url)?);
            assert!(
                f.run(20, |_| panic!("no settings request from an older estimate"))
                    .is_err()
            );
            if attempt == 0 {
                cache_another_listing(&f.db)?;
            }
        }
    }
    Ok(())
}

fn cache_another_listing(db: &History) -> Result<()> {
    let mut other = listing("f");
    other["id"] = json!("fixture/Other-GGUF");
    let query = Query::Files {
        repo: "fixture/Other-GGUF".into(),
    };
    fetch(db, &query, 15, &other)?;
    Ok(())
}

#[test]
fn corrected_clock_recovers_settings_and_files_independently() -> Result<()> {
    for files_first in [false, true] {
        let mut f = Fixture::open()?;
        let (fast, corrected) = f.clock_correction()?;
        f.request = list(&f.db, fast, "b")?.memory_request()?;
        let original = json!(f.run(fast + 1, respond)?);
        drop(f.db);
        f.db = History::open(f.root.path())?;

        if files_first {
            let files = list(&f.db, corrected, "b")?;
            assert_eq!(json!(files)["memory"], original["memory"]);
            let stale = f.run(corrected, |_| panic!("stale selection"));
            assert_eq!(stale.unwrap_err().to_string(), CHANGED);
            f.request = files.memory_request()?;
        }
        let saved = f.saved()?;
        let conflict = f.run(corrected + 1, |item| match item {
            Listing::HubConfig(SOURCE, BASE) => Ok(altered_layout().to_string()),
            _ => respond(item),
        });
        assert!(conflict.unwrap_err().to_string().contains("same revision"));
        assert_eq!(f.saved()?, saved);
        let fresh = json!(f.run(corrected + 1, respond)?);
        assert_eq!(fresh["checkedAt"], saved["checkedAt"]);
        assert_eq!(fresh["memory"]["checkedAt"], millis(at(corrected + 1)));
        assert_eq!(fresh["settingsLink"], original["settingsLink"]);
        assert_eq!(f.saved()?, fresh);
        if !files_first {
            let files = list(&f.db, corrected + 2, "b")?;
            assert_eq!(json!(files)["memory"], fresh["memory"]);
            assert_eq!(f.saved()?, json!(files));
        }
    }
    Ok(())
}

#[test]
fn corrected_clock_still_checks_the_publishers_file_date() -> Result<()> {
    use time::format_description::well_known::Rfc3339;

    let mut f = Fixture::open()?;
    let (fast, corrected) = f.clock_correction()?;
    let mut body = listing("c");
    body["lastModified"] = json!(at(corrected + 601).format(&Rfc3339)?);
    f.request = fetch(&f.db, &f.query, fast, &body)?.memory_request()?;
    let saved = json!(f.run(fast, respond)?);
    let error = f.run(corrected, respond).unwrap_err();
    assert!(error.to_string().contains("clock"));
    assert_eq!(f.saved()?, saved);
    let fresh = json!(f.run(corrected + 1, respond)?);
    assert_eq!(fresh["memory"]["checkedAt"], millis(at(corrected + 1)));
    assert_eq!(f.saved()?, fresh);
    Ok(())
}

#[test]
fn only_a_matching_listing_keeps_the_separately_dated_estimate() -> Result<()> {
    let f = Fixture::open()?;
    let mut expected = f.saved()?;
    assert!(expected.get("memory").is_none());
    let settings = format!("https://huggingface.co/{SOURCE}/blob/{BASE}/config.json");
    assert!(expected.get("settingsLink").is_none());
    assert!(!publisher::contains_link(&f.db, &settings)?);
    let report = f.run(10, respond)?;
    expected["settingsLink"] = json!(settings);
    assert!(publisher::contains_link(&f.db, &settings)?);
    for other in [
        settings.replace("/blob/", "/resolve/"),
        settings.replace(SOURCE, REPO),
        settings.replace(BASE, "main"),
        settings.replace("config.json", "tokenizer.json"),
    ] {
        assert!(!publisher::contains_link(&f.db, &other)?);
    }
    expected["memory"] = json!({
        "checkedAt": f.request.checked_at + 10_000, "baseRevision": BASE,
        "cacheBytesPerToken": 28_672, "workspaceBytes": PROCESSOR_WORKSPACE
    });
    assert_eq!(json!(report), expected);
    let earlier = f.run(9, respond).unwrap_err();
    assert!(earlier.to_string().contains("clock"));
    assert_eq!(f.saved()?, expected);

    let same = list(&f.db, 20, "b")?;
    expected["checkedAt"] = json!(f.request.checked_at + 20_000);
    assert_eq!(json!(same), expected);
    assert_eq!(f.saved()?, expected);
    let stale = f.run(21, |_| panic!("the displayed listing expired"));
    assert_eq!(stale.unwrap_err().to_string(), CHANGED);

    let next = list(&f.db, 30, "c")?;
    assert!(next.record.memory.is_none());
    assert!(!publisher::contains_link(&f.db, &settings)?);
    assert_eq!(f.saved()?, json!(next));
    Ok(())
}

#[test]
fn another_complete_file_can_keep_an_unchanged_original_estimate() -> Result<()> {
    let f = Fixture::open()?;
    let saved = json!(f.run(1, respond)?);
    let mut full = listing("b");
    full["siblings"].as_array_mut().unwrap().push(json!({
        "rfilename": "Qwen2.5-1.5B-Instruct-Q3_K_S.gguf", "size": 820_000_000,
        "lfs": {"size":820_000_000, "sha256":"b".repeat(64)}
    }));
    let update = |body: &Value| {
        publisher::check(
            &f.db,
            &query(),
            &AtomicBool::default(),
            || at(20),
            |_| Ok(body.to_string()),
        )
    };
    let repaired = json!(update(&full)?);
    assert_eq!(repaired["memory"], saved["memory"]);
    assert_eq!(repaired["checkedAt"], f.request.checked_at + 20_000);
    assert_eq!(
        repaired["choices"],
        json!([{"kind":"listed"}, {"kind":"listed"}])
    );
    full["gguf"]["context_length"] = json!(4096);
    assert!(update(&full).is_err());
    assert_eq!(
        json!(publisher::lookup(f.root.path(), &query(), None)?),
        repaired
    );
    Ok(())
}

#[test]
fn a_new_alias_can_retire_the_last_file_but_not_change_its_evidence() -> Result<()> {
    let f = Fixture::open()?;
    let initial = json!(f.run(1, respond)?);
    let key = "publishers-v1";
    let old: Value = serde_json::from_str(&f.db.read_index(key)?.unwrap())?;
    let settings = initial["settingsLink"].as_str().unwrap();
    let mut reply = listing("b");
    let mut alias = reply["siblings"][0].clone();
    alias["rfilename"] = json!("Qwen2.5-1.5B-Instruct-Q2_0.gguf");
    reply["siblings"].as_array_mut().unwrap().push(alias);
    for (key, value) in [("context_length", 8192), ("total", PARAMETERS + 1)] {
        let mut changed = reply.clone();
        changed["gguf"][key] = json!(value);
        assert!(fetch(&f.db, &f.query, 2, &changed).is_err());
        assert_eq!(f.saved()?, initial);
    }
    let refreshed = fetch(&f.db, &f.query, 3, &reply)?;
    assert!(refreshed.choices.is_empty());
    assert!(refreshed.memory_request().is_err());
    assert!(refreshed.record.memory.is_none());
    assert!(!publisher::contains_link(&f.db, settings)?);
    assert!(list(&f.db, 4, "b").is_err());
    assert_eq!(
        json!(publisher::lookup(f.root.path(), &f.query, None)?),
        json!(refreshed)
    );
    // An old reader can check the same revision again without noticing
    // the second name. Its later date must not revive the calculation.
    let mut saved: Value = serde_json::from_str(&f.db.read_index(key)?.unwrap())?;
    let mut stale = old["records"][0].clone();
    stale["checkedAt"] = json!(refreshed.record.checked_at + 1);
    saved["records"].as_array_mut().unwrap().insert(0, stale);
    f.db.write_index(key, &saved.to_string(), || Ok(()))?;
    let restored = publisher::lookup(f.root.path(), &f.query, None)?.unwrap();
    assert!(restored.choices.is_empty());
    assert!(
        f.db.selected_catalog(Some("hub-aaaaaaaaaaaaaaaaaaaaaaaa"))
            .is_err()
    );
    assert_eq!(json!(restored), json!(refreshed));
    assert!(!publisher::contains_link(&f.db, settings)?);
    // Another commit can remove an alias. A memory check is separate.
    assert!(list(&f.db, 5, "c")?.memory_request().is_ok());
    assert!(!publisher::contains_link(&f.db, settings)?);
    Ok(())
}

#[test]
fn a_changed_layout_requires_a_new_original_revision() -> Result<()> {
    let f = Fixture::open()?;
    let first = json!(f.run(1, respond)?);
    let altered = altered_layout();
    let retry = |revision: &str| {
        let mut metadata = base();
        metadata["sha"] = json!(revision);
        f.run(2, |item| match item {
            Listing::HubBase(SOURCE) => Ok(metadata.to_string()),
            Listing::HubConfig(SOURCE, sha) if sha == revision => Ok(altered.to_string()),
            _ => panic!("expected the exact original revision"),
        })
    };
    let conflict = retry(BASE).unwrap_err();
    assert!(conflict.to_string().contains("same revision"));
    assert_eq!(f.saved()?, first);
    let changed = json!(retry(&"c".repeat(40))?);
    assert_eq!(changed["memory"]["cacheBytesPerToken"], 25_600);
    assert_eq!(f.saved()?, changed);
    Ok(())
}

#[test]
fn an_invalid_saved_estimate_does_not_hide_or_duplicate_the_listing() -> Result<()> {
    let f = Fixture::open()?;
    let listing = f.saved()?;
    f.run(1, respond)?;
    f.run(2, respond)?;
    let cache: Value = serde_json::from_str(&f.db.read_index("publishers-v1")?.unwrap())?;
    assert_eq!(cache["records"].as_array().unwrap().len(), 1);
    for (key, value) in [
        ("baseRevision", json!("main")),
        ("checkedAt", json!(0)),
        ("cacheBytesPerToken", json!(28_673)),
        ("workspaceBytes", json!(0)),
    ] {
        let mut damaged = cache.clone();
        damaged["records"][0]["memory"][key] = value;
        f.db.write_index("publishers-v1", &damaged.to_string(), || Ok(()))?;
        assert_eq!(f.saved()?, listing, "{key}");
    }
    Ok(())
}

#[test]
fn changed_source_or_revision_cannot_redirect_the_request() -> Result<()> {
    let mut f = Fixture::open()?;
    for (source, revision) in [("other/project", "b"), (SOURCE, "c")] {
        f.request.source = source.into();
        f.request.revision = revision.repeat(40);
        let result = f.run(1, |_| panic!("unconfirmed request"));
        assert_eq!(result.unwrap_err().to_string(), CHANGED);
    }
    Ok(())
}

#[test]
fn reject_inconsistent_original_before_requesting_config() -> Result<()> {
    let f = Fixture::open()?;
    let before = f.saved()?;
    for (key, value) in [
        ("id", json!("other/project")),
        ("modelId", json!("other/project")),
        ("sha", json!("main")),
        ("private", json!(true)),
        ("disabled", json!(true)),
        ("gated", json!(true)),
        ("pipeline_tag", json!("image-text-to-text")),
        ("safetensors", json!({"total": PARAMETERS - 1})),
        ("safetensors", json!({"total": PARAMETERS + 151_936 * 1536})),
        ("safetensors", json!([PARAMETERS])),
    ] {
        let mut bad = base();
        bad[key] = value;
        let result = f.run(1, |item| {
            assert!(
                matches!(item, Listing::HubBase(SOURCE)),
                "followed {key} = {}",
                bad[key]
            );
            Ok(bad.to_string())
        });
        assert_eq!(result.unwrap_err().to_string(), UNSUPPORTED, "{key}");
    }
    assert_eq!(f.saved()?, before);
    Ok(())
}

#[test]
fn a_quota_delay_on_config_preserves_the_last_success_and_blocks_retries() -> Result<()> {
    let f = Fixture::open()?;
    let saved = json!(f.run(1, respond)?);
    let result = f.run(2, |item| match item {
        Listing::HubConfig(SOURCE, BASE) => Err(PublisherLimited { retry_seconds: 60 }.into()),
        _ => respond(item),
    });
    let limit = result.unwrap_err().downcast::<PublisherLimited>()?;
    assert_eq!(limit.retry_seconds, 60);
    assert_eq!(f.saved()?, saved);
    let retry = f.run(61, |_| panic!("still rate limited"));
    assert!(retry.unwrap_err().to_string().contains("1 second"));
    let fresh = f.run(62, respond)?;
    assert_eq!(f.saved()?, json!(fresh));
    Ok(())
}

#[test]
fn cancellation_at_either_hop_and_failed_config_leave_the_listing_untouched() -> Result<()> {
    let f = Fixture::open()?;
    let before = f.saved()?;
    for stop_after in 0..=2 {
        let stop = AtomicBool::new(stop_after == 0);
        let mut count = 0;
        let result = check(
            &f.db,
            &query(),
            &f.request,
            &stop,
            || at(1),
            |item| {
                count += 1;
                stop.store(count == stop_after, Ordering::Release);
                respond(item)
            },
        );
        assert_eq!(count, stop_after);
        assert!(result.unwrap_err().to_string().contains("cancelled"));
        assert_eq!(f.saved()?, before);
    }
    let bad = f.run(1, |item| match item {
        Listing::HubConfig(SOURCE, BASE) => Ok("{}".into()),
        _ => respond(item),
    });
    assert_eq!(bad.unwrap_err().to_string(), UNSUPPORTED);
    assert_eq!(f.saved()?, before);
    Ok(())
}
