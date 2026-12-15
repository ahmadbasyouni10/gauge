//! One row per completed measurement. Imported rows retain their execution method.
use crate::{
    catalog::{Catalog, Variant},
    report::{Measurements, read_json},
};
use anyhow::{Context, Result, ensure};
use gauge_sensors::Machine;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub at: u64,
    pub identity: String,
    pub title: String,
    pub quant: String,
    pub method: String,
    pub build: String,
    pub cpu: String,
    pub gpu: String,
    pub backend: String,
    pub threads: u32,
    pub layers: i32,
    pub cpu_experts: Option<u32>,
    pub cache: String,
    pub context: Option<u32>,
    pub depth: u32,
    pub prompt: u32,
    pub output: u32,
    pub repeats: u32,
    pub prefill: f64,
    pub decode: f64,
    pub first_ms: Option<u64>,
    pub load_ms: Option<u64>,
    #[serde(default)]
    pub elapsed_ms: Option<u64>,
    pub temperature: Option<f64>,
    pub apps: Vec<String>,
    #[serde(default)]
    pub checks: Vec<Check>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub passed: bool,
    pub detail: String,
}

impl Run {
    pub fn on(&self, m: &Machine) -> bool {
        let norm = |s: &str| {
            s.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase()
        };
        !self.cpu.is_empty()
            && norm(&self.cpu) == norm(&m.cpu)
            && (self.backend == "cpu"
                || m.gpus
                    .iter()
                    .any(|d| !self.gpu.is_empty() && norm(&d.name) == norm(&self.gpu)))
    }

    pub fn for_variant(&self, v: &Variant) -> bool {
        self.identity == v.identity()
    }

    fn valid(&self) -> bool {
        self.at > 0
            && !self.id.is_empty()
            && self.id.len() <= 280
            && !self.identity.is_empty()
            && self.decode.is_finite()
            && self.decode > 0.0
            && self.prefill.is_finite()
            && self.prefill > 0.0
            && self.output > 0
            && self.prompt > 0
            && self.repeats > 0
    }
}

pub struct History(Connection);

#[derive(Serialize, Debug, Default)]
pub struct Imported {
    pub added: usize,
    pub skipped: usize,
    pub duplicates: usize,
}

impl History {
    pub fn open(root: &Path) -> Result<Self> {
        let db =
            Connection::open(root.join("gauge.sqlite3")).context("Cannot open saved tests.")?;
        db.busy_timeout(Duration::from_secs(3))?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
            PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS measurements (
                id TEXT PRIMARY KEY, recorded_at INTEGER NOT NULL, identity TEXT NOT NULL,
                payload TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS newest ON measurements(recorded_at DESC);
            CREATE TABLE IF NOT EXISTS links (folder TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )?;
        Ok(Self(db))
    }

    pub fn link(&self, folder: &Path) -> Result<()> {
        ensure!(
            folder.is_dir() && folder.is_absolute(),
            "Choose an existing, absolute model folder."
        );
        let text = folder
            .to_str()
            .context("Cannot read this directory name.")?;
        self.0
            .execute("INSERT OR IGNORE INTO links VALUES (?)", [text])?;
        Ok(())
    }

    pub fn links(&self) -> Result<Vec<PathBuf>> {
        let mut stmt = self
            .0
            .prepare("SELECT folder FROM links ORDER BY rowid DESC LIMIT 24")?;
        Ok(stmt
            .query_map([], |row| Ok(PathBuf::from(row.get::<_, String>(0)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn store(&self, run: &Run) -> Result<bool> {
        ensure!(run.valid(), "This test has no complete measurements.");
        let encoded = serde_json::to_string(run)?;
        Ok(self.0.execute(
            "INSERT OR IGNORE INTO measurements VALUES (?1,?2,?3,?4)",
            params![run.id, i64::try_from(run.at)?, run.identity, encoded],
        )? == 1)
    }

    pub fn list(&self) -> Result<Vec<Run>> {
        let mut stmt = self.0.prepare(
            "SELECT payload FROM measurements ORDER BY recorded_at DESC, id DESC LIMIT 500",
        )?;
        let items = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for data in items {
            if let Ok(r) = serde_json::from_str::<Run>(&data?)
                && r.valid()
            {
                out.push(r)
            }
        }
        Ok(out)
    }

    pub fn import(&mut self, folder: &Path, cat: &Catalog) -> Result<Imported> {
        let mut summary = Imported::default();
        let mut paths = vec![];
        if folder.is_file() {
            paths.push(folder.to_path_buf());
        } else {
            let root = if folder.join("runs").is_dir() {
                folder.join("runs")
            } else {
                folder.to_path_buf()
            };
            if root.join("result.json").is_file() {
                paths.push(root.join("result.json"))
            }
            for entry in root
                .read_dir()
                .context("Cannot read this results folder.")?
                .take(5000)
                .flatten()
            {
                if entry.file_type().is_ok_and(|t| t.is_dir()) {
                    let path = entry.path().join("result.json");
                    if path.symlink_metadata().is_ok_and(|m| m.is_file()) {
                        paths.push(path)
                    }
                }
            }
        }
        let mut records = Vec::new();
        for path in paths {
            match read_json(&path).and_then(|v| legacy(v, cat)) {
                Ok(runs) => records.extend(runs),
                Err(_) => summary.skipped += 1,
            }
        }
        let tx = self.0.transaction()?;
        for run in records {
            ensure!(run.valid(), "Invalid history record.");
            if tx.execute(
                "INSERT OR IGNORE INTO measurements VALUES (?1,?2,?3,?4)",
                params![
                    run.id,
                    i64::try_from(run.at)?,
                    run.identity,
                    serde_json::to_string(&run)?
                ],
            )? == 1
            {
                summary.added += 1;
            } else {
                summary.duplicates += 1
            }
        }
        tx.commit()?;
        Ok(summary)
    }
}

fn legacy(v: Value, cat: &Catalog) -> Result<Vec<Run>> {
    let m = &v["meta"];
    ensure!(m["schema"] == 1, "Unknown report schema.");
    let data = Measurements::parse(v["rows"].clone())?;
    let rows = v["rows"].as_array().context("Missing rows.")?;
    let mut hashes = Vec::new();
    if let Some(parts) = m["files"].as_array().filter(|f| !f.is_empty()) {
        for p in parts {
            hashes.push(
                p["sha256"]
                    .as_str()
                    .context("Missing part digest.")?
                    .to_ascii_lowercase(),
            )
        }
    } else if let Some(parts) = m["shardSha256"].as_array().filter(|f| !f.is_empty()) {
        for h in parts {
            hashes.push(h.as_str().context("Invalid hash.")?.to_ascii_lowercase())
        }
    } else {
        hashes.push(
            m["sha256"]
                .as_str()
                .context("Missing model digest.")?
                .to_ascii_lowercase(),
        );
    }
    let identity = hashes.join(".");
    let model = cat
        .models
        .iter()
        .find(|v| v.identity() == identity)
        .context("File set is unknown or incomplete.")?;
    let mut runs = vec![];
    for depth in data.depths {
        let row = |n| {
            rows.iter()
                .find(|r| r["n_depth"] == depth && r["n_gen"] == n)
                .context("Missing phase.")
        };
        let read = row(0u32)?;
        let write = row(128u32)?;
        let at = OffsetDateTime::parse(
            write["test_time"]
                .as_str()
                .context("Missing capture time.")?,
            &Rfc3339,
        )?;
        let at = u64::try_from(at.unix_timestamp_nanos() / 1_000_000)?;
        let text = |name: &str| write[name].as_str().unwrap_or("").trim().to_owned();
        let backend = if write["n_gpu_layers"] == 0 {
            "cpu".into()
        } else {
            text("backends").to_lowercase()
        };
        let config_hash = sha2::Sha256::digest(serde_json::to_vec(write)?);
        runs.push(Run {
            id: format!("bench-{config_hash:x}"),
            at,
            identity: identity.clone(),
            title: model.title.clone(),
            quant: model.quant.clone(),
            method: "llama-bench".into(),
            build: format!("b{}", write["build_number"]),
            cpu: text("cpu_info"),
            gpu: text("gpu_info"),
            backend,
            threads: write["n_threads"].as_u64().context("Missing threads.")? as u32,
            layers: write["n_gpu_layers"]
                .as_i64()
                .context("Missing GPU layer count.")? as i32,
            cpu_experts: write["n_cpu_moe"].as_u64().map(|n| n as u32),
            cache: if text("type_k") == text("type_v") {
                text("type_k")
            } else {
                format!("{} / {}", text("type_k"), text("type_v"))
            },
            context: None,
            depth,
            prompt: 512,
            output: 128,
            repeats: data.repeats as u32,
            prefill: read["avg_ts"]
                .as_f64()
                .context("Missing prompt measurement.")?,
            decode: write["avg_ts"]
                .as_f64()
                .context("Missing generation measurement.")?,
            first_ms: None,
            load_ms: None,
            elapsed_ms: None,
            temperature: None,
            apps: vec![],
            checks: vec![],
        })
    }
    Ok(runs)
}

use sha2::Digest;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn archive_import_is_explicit_atomic_and_repeatable() {
        let root = tempfile::tempdir().unwrap();
        let cat = Catalog::bundled().unwrap();
        let mut h = History::open(root.path()).unwrap();
        assert!(h.list().unwrap().is_empty());
        let folder = root.path().join("以前的测试/runs/desktop");
        fs::create_dir_all(&folder).unwrap();
        let json = include_str!("../../Baseline.json");
        fs::write(folder.join("result.json"), json).unwrap();
        let summary = h.import(folder.parent().unwrap(), &cat).unwrap();
        assert_eq!(summary.added, 4);
        assert_eq!(h.import(&folder, &cat).unwrap().duplicates, 4);
        let rows = h.list().unwrap();
        assert_eq!(rows.len(), 4);
        assert!(
            rows.iter()
                .all(|r| r.checks.is_empty() && r.method == "llama-bench")
        );
        assert!(rows.iter().any(|r| r.depth == 0 && r.decode > 0.0));
        let mut wrong: Value = serde_json::from_str(json).unwrap();
        wrong["meta"]["sha256"] = Value::String("f".repeat(64));
        assert!(legacy(wrong, &cat).is_err());
    }
}
