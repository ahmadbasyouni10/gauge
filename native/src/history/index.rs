use super::History;
use anyhow::{Context, Result, ensure};
use rusqlite::{ErrorCode, OptionalExtension, Transaction, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

const SAVE_ERROR: &str = "Could not save the update. Your previous copy is unchanged.";

fn seal(data: &str) -> String {
    format!("{:x}", Sha256::digest(data.as_bytes()))
}

impl History {
    // Read a bounded payload before parsing it. The checksum catches damaged
    // local copies. It does not authenticate GitHub or the publisher.
    pub(crate) fn read_index(&self, key: &str) -> Result<Option<String>> {
        let row = self
            .0
            .query_row(
                "SELECT sha256, payload FROM catalog_copies
             WHERE name = ? AND octet_length(payload) <= 4194304 AND octet_length(sha256) = 64",
                [key],
                |row| {
                    let hash = row.get_ref(0)?.as_str().ok();
                    let data = row.get_ref(1)?.as_str().ok();
                    Ok(hash
                        .zip(data)
                        .and_then(|(h, d)| (seal(d) == h).then(|| d.to_owned())))
                },
            )
            .optional()?;
        Ok(row.flatten())
    }

    pub(crate) fn write_index(
        &self,
        key: &str,
        data: &str,
        check: impl Fn() -> Result<()>,
    ) -> Result<()> {
        self.write_indexes(&[(key, data)], check)
    }

    // Keep the catalog and any accompanying reviewed data on one side of
    // the last cancellation point. Existing profiles use the same keys.
    pub(crate) fn write_indexes(
        &self,
        parts: &[(&str, &str)],
        check: impl Fn() -> Result<()>,
    ) -> Result<()> {
        ensure!(
            parts.iter().all(|(_, data)| data.len() <= 4 * 1024 * 1024),
            "Index exceeds local storage budget."
        );
        let hashes: Vec<_> = parts.iter().map(|(_, data)| seal(data)).collect();
        // Preserve the profile's total writer wait, but check for cancellation
        // between short waits. BEGIN IMMEDIATE reserves the writer before INSERT.
        let millis: u32 = self
            .0
            .pragma_query_value(None, "busy_timeout", |row| row.get(0))?;
        let timeout = Duration::from_millis(millis.into());
        self.0
            .busy_timeout(timeout.min(Duration::from_millis(40)))?;
        let start = Instant::now();
        let pending = loop {
            if let Err(err) = check() {
                break Err(err);
            }
            let result = Transaction::new_unchecked(&self.0, TransactionBehavior::Immediate);
            if matches!(&result, Err(err) if err.sqlite_error_code() == Some(ErrorCode::DatabaseBusy))
                && start.elapsed() < timeout
            {
                continue;
            }
            break result.context(SAVE_ERROR);
        };
        self.0.busy_timeout(timeout)?;
        check()?;
        let tx = pending?;
        for ((key, data), hash) in parts.iter().zip(hashes) {
            tx.execute(
                "INSERT OR REPLACE INTO catalog_copies(name, sha256, payload) VALUES (?, ?, ?)",
                params![key, hash, data],
            )
            .context(SAVE_ERROR)?;
        }
        // Last cancellation point. A dropped transaction rolls back the row.
        // Once commit starts, report SQLite's durable outcome even if stopped.
        check()?;
        tx.commit().context(SAVE_ERROR)
    }
}

#[test]
fn cancellation_after_the_insert_rolls_back_the_new_copy() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = History::open(dir.path())?;
    db.write_index("explore-v1", "first", || Ok(()))?;
    let before = db.0.total_changes();
    let result = db.write_index("explore-v1", "second", || {
        ensure!(db.0.total_changes() == before, "Stopped before commit.");
        Ok(())
    });
    assert_eq!(result.unwrap_err().to_string(), "Stopped before commit.");
    assert_eq!(db.read_index("explore-v1")?.as_deref(), Some("first"));
    Ok(())
}

#[test]
fn unreadable_or_non_text_index_does_not_block_home() {
    let dir = tempfile::tempdir().unwrap();
    let database = History::open(dir.path()).unwrap();
    database.write_index("explore-v1", "{}", || Ok(())).unwrap();
    for sql in [
        "UPDATE catalog_copies SET payload = CAST(x'80' AS TEXT)",
        "UPDATE catalog_copies SET payload = x'00'",
    ] {
        database.0.execute(sql, []).unwrap();
        assert!(database.read_index("explore-v1").unwrap().is_none());
        assert!(database.catalog().unwrap().get("q35-9").is_ok());
    }
}
