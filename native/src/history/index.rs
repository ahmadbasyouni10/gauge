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
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        Ok(row.and_then(|(hash, data)| (seal(&data) == hash).then_some(data)))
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
