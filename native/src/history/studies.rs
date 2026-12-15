//! A typed local receipt never comes from a file importer. The report itself
//! can contain source code and diagnostics. Store only the parsed summary.
use super::History;
use crate::{
    catalog::Catalog,
    coding::{self, Study},
    compare::Block,
};
use anyhow::{Context, Result, ensure};
use gauge_sensors::Machine;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs::File, io::Read, path::Path};

const STORED_LIMIT: usize = 1024 * 1024;

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Receipt {
    pub schema: String,
    pub sha256: String,
    pub machine: Machine,
    pub backend: String,
    pub gpu: Option<String>,
    pub build: String,
    pub device: String,
    pub threads: u32,
    #[serde(rename = "workingSetMiB")]
    pub working_set_mib: Option<u32>,
    pub protocol: String,
    pub blocks: Vec<Block>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    pub study: Study,
    pub local: Option<Receipt>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    id: String,
    at: i64,
    local: bool,
    tasks: u32,
    attempts: u32,
}

pub(crate) fn read(path: &Path, catalog: &Catalog) -> Result<(Study, String)> {
    let mut data = Vec::new();
    let file = File::open(path).context("Cannot open the coding report.")?;
    ensure!(
        file.metadata()?.is_file(),
        "Choose a regular coding report file."
    );
    file.take(coding::LIMIT as u64 + 1).read_to_end(&mut data)?;
    let study = coding::parse(&data, catalog)?;
    Ok((study, format!("{:x}", Sha256::digest(data))))
}

impl History {
    pub fn import_study(&self, path: &Path, catalog: &Catalog) -> Result<Report> {
        let (study, _) = read(path, catalog)?;
        self.save_study(&study, None)?;
        self.study(&study.id)?
            .context("Could not read back the study.")
    }

    pub(crate) fn save_study(&self, study: &Study, local: Option<&Receipt>) -> Result<()> {
        let payload = serde_json::to_string(&serde_json::json!({"study":study, "local":local}))?;
        ensure!(
            payload.len() <= STORED_LIMIT,
            "The compact study is too large."
        );
        let checksum = format!("{:x}", Sha256::digest(payload.as_bytes()));
        let count = study.rows.iter().map(|r| r.attempts).sum::<u32>();
        // A full native run can confirm a previous import. Reimporting its
        // JSON can never overwrite the native conditions or promote a file.
        self.0.execute(
            "INSERT INTO studies(id,recorded_at,local,tasks,attempts,checksum,payload)
             VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(id) DO UPDATE SET local=1,checksum=excluded.checksum,payload=excluded.payload
             WHERE studies.local=0 AND excluded.local=1",
            params![study.id, i64::try_from(study.at)?,local.is_some(),i64::try_from(study.tasks.len())?,count,checksum,payload]
        )?;
        Ok(())
    }

    pub(crate) fn recent_studies(&self) -> Result<Vec<String>> {
        let mut stmt = self.0.prepare(
            "SELECT id FROM studies WHERE local=1 ORDER BY recorded_at DESC, id DESC LIMIT 20",
        )?;
        Ok(stmt
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn studies(&self) -> Result<Vec<Summary>> {
        let mut stmt = self.0.prepare(
            "SELECT id,recorded_at,local,tasks,attempts FROM studies
            ORDER BY recorded_at DESC, id DESC LIMIT 100",
        )?;
        Ok(stmt
            .query_map([], |r| {
                Ok(Summary {
                    id: r.get(0)?,
                    at: r.get(1)?,
                    local: r.get(2)?,
                    tasks: r.get(3)?,
                    attempts: r.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn study(&self, id: &str) -> Result<Option<Report>> {
        ensure!(
            id.len() == 71
                && id.starts_with("coding-")
                && id[7..].bytes().all(|c| c.is_ascii_hexdigit()),
            "Use a coding study ID from the list."
        );
        let data: Option<(String,String,bool,i64)> = self.0.query_row(
            "SELECT payload,checksum,local,recorded_at FROM studies WHERE id=?1 AND octet_length(payload)<=?2",
            params![id,STORED_LIMIT as i64],
            |row|Ok((row.get(0)?, row.get(1)?,row.get(2)?, row.get(3)?))
        ).optional()?;
        let Some((payload, checksum, local, at)) = data else {
            return Ok(None);
        };
        ensure!(
            checksum == format!("{:x}", Sha256::digest(payload.as_bytes())),
            "The saved study is damaged."
        );
        let r: Report = serde_json::from_str(&payload).context("Cannot read this saved study.")?;
        ensure!(
            r.study.id == id && r.local.is_some() == local && at == i64::try_from(r.study.at)?,
            "Inconsistent study record."
        );
        Ok(Some(r))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_import_cannot_claim_the_current_host() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("coding.json");
        let original = include_str!("../../../web/coding-sample.mjs")
            .strip_prefix("export default ")
            .unwrap();
        std::fs::write(&path, original).unwrap();
        let database = History::open(dir.path()).unwrap();
        let catalog = Catalog::bundled().unwrap();
        let report = database.import_study(&path, &catalog).unwrap();
        assert!(report.local.is_none());
        assert!(
            database
                .import_study(&path, &catalog)
                .unwrap()
                .local
                .is_none()
        );
        let index = database.studies().unwrap();
        assert_eq!(index.len(), 1);
        assert!(!index[0].local);
        assert_eq!((index[0].attempts, index[0].tasks), (40, 5));
        let payload: String = database
            .0
            .query_row("SELECT payload FROM studies", [], |r| r.get(0))
            .unwrap();
        for key in ["\"edits\"", "\"prompt\"", "\"before\"", "\"error\""] {
            assert!(!payload.contains(key));
        }
        database
            .0
            .execute("UPDATE studies SET local = 1", [])
            .unwrap();
        assert!(database.study(&index[0].id).is_err());
        database
            .0
            .execute("UPDATE studies SET local=0, payload=payload || ' '", [])
            .unwrap();
        assert!(database.study(&index[0].id).is_err());
        assert!(database.study("hello").is_err());
    }
}
