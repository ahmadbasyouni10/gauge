use super::*;
use crate::{catalog::Catalog, history::tests::recorded};
use rusqlite::StatementStatus;
use serde_json::json;

fn tied(db: &History, count: usize) -> Result<()> {
    let mut run = recorded();
    run.trace = None;
    // Insert in descending ID order so a reverse rowid scan would be wrong.
    db.0.execute(
        "WITH RECURSIVE copies(i) AS (VALUES(?1) UNION ALL SELECT i-1 FROM copies WHERE i>1)
         INSERT INTO measurements
         SELECT printf('run-%05d',i), ?2, ?3, json_set(?4,'$.id',printf('run-%05d',i))
         FROM copies",
        params![
            count as i64,
            run.at as i64,
            run.identity,
            serde_json::to_string(&run)?
        ],
    )?;
    Ok(())
}

#[test]
fn control_characters_cannot_alias_another_record_in_the_window() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let mut r = recorded();
    r.trace = None;
    for id in ["a\rb", "a\nb", "a\0b", "ab"] {
        r.id = id.into();
        db.0.execute(
            "INSERT INTO measurements VALUES (?1,?2,?3,?4)",
            params![id, r.at as i64, r.identity, serde_json::to_string(&r)?],
        )?;
    }
    let page = db.page(None)?;
    assert_eq!((page.runs.len(), page.skipped), (1, 3));
    assert_eq!(page.runs[0].id, "ab");
    assert_eq!(db.list()?.len(), 1);
    Ok(())
}

#[test]
fn walk_beyond_home_keeps_ties_and_excludes_overlapping_imports() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    assert_eq!(
        json!(db.page(None)?),
        json!({"runs":[],"next":null,"skipped":0,"reviewable":{}})
    );
    tied(&db, 520)?;
    let first = db.page(None)?;
    let recent = db.list()?;
    assert_eq!(recent.len(), 500);
    assert_eq!(json!(first.runs), json!(recent[..PAGE]));
    let other = History::open(dir.path())?;
    let mut run = recorded();
    run.trace = None;
    for (id, delta) in [("z", 1), ("a", 0), ("old import", -1)] {
        run.id = id.into();
        run.at = recent[0].at.checked_add_signed(delta).unwrap();
        assert!(other.store(&run)?);
    }
    assert_eq!(db.page(None)?.runs[0].id, "z");
    drop(db);
    let mut page = first;
    let mut seen = Vec::new();
    loop {
        assert_eq!(
            (page.runs.len(), page.skipped, page.reviewable.len()),
            (PAGE, 0, PAGE)
        );
        seen.extend(page.runs.into_iter().map(|r| r.id));
        assert!(seen.len() <= 520);
        let Some(token) = page.next else { break };
        assert!(token.bytes().all(|b| b.is_ascii_alphanumeric()));
        page = other.page(Some(&token))?;
    }
    let expected = (1..=520)
        .rev()
        .map(|i| format!("run-{i:05}"))
        .collect::<Vec<_>>();
    assert_eq!(seen, expected);
    Ok(())
}

#[test]
fn a_deep_seek_skips_the_tie_without_a_scan_or_sort() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    db.0.execute_batch(
        "DROP INDEX history_order;
         DROP INDEX broken_keys;
         WITH RECURSIVE copies(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM copies WHERE i<10000)
         INSERT INTO measurements SELECT printf('r-%05d',i),100,'x','{' FROM copies;",
    )?;
    drop(db);
    let db = History::open(dir.path())?;
    let mut stmt = db.0.prepare(&ordered(true))?;
    let keys = stmt
        .query_map(params![10000, LOOKAHEAD, 100, "r-00050"], |r| {
            r.get::<_, i64>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(keys, (9..=49).rev().collect::<Vec<_>>());
    assert_eq!(stmt.get_status(StatementStatus::FullscanStep), 0);
    assert_eq!(stmt.get_status(StatementStatus::Sort), 0);
    let steps = stmt.get_status(StatementStatus::VmStep);
    assert!(
        steps < 1500,
        "expected a two-column index seek, got {steps} VM steps"
    );
    Ok(())
}

#[test]
fn damage_counts_only_consumed_rows_and_cannot_stall_the_cursor() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    tied(&db, 81)?;
    db.0.execute_batch(
        "UPDATE measurements SET payload='{' WHERE id > 'run-00042';
         UPDATE measurements SET id=id || CAST(x'80' AS TEXT) WHERE id='run-00042';
         UPDATE measurements SET payload=json_set(payload, '$.id', 'other') WHERE id='run-00041';
         UPDATE measurements SET payload=json_set(payload, '$.at', 1) WHERE id='run-00040';
         UPDATE measurements SET identity='wrong' WHERE id='run-00039';
         UPDATE measurements SET payload=json_set(payload, '$.decode', 0) WHERE id='run-00038';
         UPDATE measurements SET payload=zeroblob(2000001) WHERE id='run-00037';
         UPDATE measurements SET payload=CAST(x'80' AS TEXT) WHERE id='run-00036';
         WITH RECURSIVE bad(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM bad WHERE i<2)
         INSERT INTO measurements SELECT NULL,i,'unknown','{}' FROM bad;
         INSERT INTO measurements VALUES (zeroblob(2000001), 1, 'unknown', '{}');
         INSERT INTO measurements VALUES ('bad time', 'yesterday', 'unknown', '{}');
         WITH RECURSIVE bad(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM bad WHERE i<37)
         INSERT INTO measurements SELECT NULL,i,'unknown','{}' FROM bad;",
    )?;
    let first = db.page(None)?;
    assert_eq!((first.runs.len(), first.skipped), (0, 40));
    let second = db.page(Some(&first.next.unwrap()))?;
    assert_eq!((second.runs.len(), second.skipped), (34, 6));
    assert_eq!(second.runs[0].id, "run-00035");
    let third = db.page(Some(&second.next.unwrap()))?;
    assert_eq!((third.runs.len(), third.skipped), (1, 39));
    assert_eq!(third.runs[0].id, "run-00001");
    let tail = db.page(Some(&third.next.unwrap()))?;
    assert_eq!((tail.runs.len(), tail.skipped, tail.next), (0, 2, None));
    Ok(())
}

#[test]
fn malformed_stale_and_foreign_cursors_do_not_restart_or_echo_input() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    tied(&db, 41)?;
    let token = db.page(None)?.next.unwrap();
    let mut changed = token.clone();
    changed.replace_range(35..36, if &token[35..36] == "f" { "a" } else { "f" });
    for bad in [
        "",
        "0",
        "' OR 1=1 --",
        &changed,
        &"é".repeat(25),
        &"9".repeat(20000),
    ] {
        assert_eq!(db.page(Some(bad)).unwrap_err().to_string(), INVALID);
    }
    assert_eq!(db.page(Some(&token))?.runs[0].id, "run-00001");
    let other_dir = tempfile::tempdir()?;
    let other = History::open(other_dir.path())?;
    tied(&other, 42)?;
    assert!(other.page(Some(&token)).is_err());
    db.0.execute("DELETE FROM measurements WHERE id='run-00002'", [])?;
    assert!(db.page(Some(&token)).is_err());
    Ok(())
}

#[test]
fn conversion_to_utf8_cannot_make_the_first_row_exceed_the_page_budget() -> Result<()> {
    let dir = tempfile::tempdir()?;
    rusqlite::Connection::open(dir.path().join("gauge.sqlite3"))?.execute_batch(
        "PRAGMA encoding='UTF-16le'; CREATE TABLE preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )?;
    let db = History::open(dir.path())?;
    db.0.execute(
        "INSERT INTO measurements VALUES ('oversized', 1, 'unknown', ?1)",
        ["大".repeat(700_000)],
    )?;
    let page = db.page(None)?;
    assert_eq!((page.runs.len(), page.skipped, page.next), (0, 1, None));
    Ok(())
}

#[test]
fn a_large_valid_summary_is_deferred_instead_of_skipped() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    let mut run = recorded();
    run.trace = None;
    run.title = "A".repeat(MAX_SUMMARY_BYTES / 2);
    for id in ["first", "second"] {
        run.id = id.into();
        assert!(db.store(&run)?);
    }
    let first = db.page(None)?;
    assert_eq!((first.runs.len(), first.skipped), (1, 0));
    assert_eq!(first.runs[0].id, "second");
    let last = db.page(Some(&first.next.unwrap()))?;
    assert_eq!((last.runs.len(), last.skipped, last.next), (1, 0, None));
    assert_eq!(last.runs[0].id, "first");
    Ok(())
}

#[test]
fn older_reviews_require_every_ordered_hash_and_precision_but_read_without_a_catalog() -> Result<()>
{
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    tied(&db, PAGE)?;
    let catalog = Catalog::bundled()?;
    let model = catalog.get("q4-35")?;
    let mut hashes: Vec<_> = model.files.iter().map(|f| f.sha256.clone()).collect();
    assert!(hashes.len() > 1);
    let mut run = recorded();
    run.at -= 1;
    run.trace = None;
    run.identity = model.identity();
    run.quant = model.quant.clone();
    run.id = "exact".into();
    assert!(db.store(&run)?);
    run.id = "other-precision".into();
    run.quant = "Q8_0".into();
    assert!(db.store(&run)?);
    run.quant = model.quant.clone();
    run.id = "changed-shard".into();
    *hashes.last_mut().unwrap() = "0".repeat(64);
    run.identity = hashes.join(".");
    assert!(db.store(&run)?);
    run.id = "reordered".into();
    run.identity = model
        .identity()
        .split('.')
        .rev()
        .collect::<Vec<_>>()
        .join(".");
    assert!(db.store(&run)?);
    let next = db.page(None)?.next.unwrap();
    let page = db.page(Some(&next))?;
    assert_eq!((page.runs.len(), page.skipped, page.next), (4, 0, None));
    assert_eq!(json!(page.reviewable), json!({"exact":"q4-35"}));
    db.0.execute("DROP TABLE catalog_copies", [])?;
    let unavailable = db.page(Some(&next))?;
    assert_eq!(json!(unavailable.runs), json!(page.runs));
    assert!(unavailable.reviewable.is_empty());
    Ok(())
}
