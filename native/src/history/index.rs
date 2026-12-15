use super::History;
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};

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

    pub(crate) fn write_index(&self, key: &str, data: &str) -> Result<()> {
        ensure!(
            data.len() <= 4 * 1024 * 1024,
            "Index exceeds local storage budget."
        );
        self.0.execute(
            "INSERT OR REPLACE INTO catalog_copies(name, sha256, payload) VALUES (?, ?, ?)",
            params![key, seal(data), data],
        )?;
        Ok(())
    }
}

#[test]
fn unreadable_or_non_text_index_does_not_block_home() {
    let dir = tempfile::tempdir().unwrap();
    let database = History::open(dir.path()).unwrap();
    database.write_index("explore-v1", "{}").unwrap();
    for sql in [
        "UPDATE catalog_copies SET payload = CAST(x'80' AS TEXT)",
        "UPDATE catalog_copies SET payload = x'00'",
    ] {
        database.0.execute(sql, []).unwrap();
        assert!(database.read_index("explore-v1").unwrap().is_none());
        assert!(database.catalog().unwrap().get("q35-9").is_ok());
    }
}
