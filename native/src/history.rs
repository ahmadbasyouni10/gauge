//! One row per completed measurement. Imported rows retain their execution method.
use crate::{
    catalog::{Catalog, Variant},
    report::{LIMIT as MAX_SUMMARY_BYTES, Measurements, read_json},
    trace::{MemoryChange, Trace},
};
use anyhow::{Context, Result, ensure};
use gauge_sensors::Machine;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::Duration,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const MAX_TRACE_BYTES: usize = 1024 * 1024;
const LEGACY_REPLAY_LIMIT: usize = 8;
const RECENT: usize = 500;

// Older profiles need two different repairs. Missing summaries can hide a
// placement mismatch, so peak-only repairs cannot consume their allowance.
struct ReplayBudget {
    missing: usize,
    peaks: usize,
}

impl ReplayBudget {
    fn new(limit: usize) -> Self {
        Self {
            missing: limit,
            peaks: limit,
        }
    }
}

// The partial index also covers profiles from before answer checks. Guard
// JSON access so opening a profile with a damaged row never needs a repair.
fn has_checks() -> String {
    format!(
        "CASE WHEN octet_length(payload) > {MAX_SUMMARY_BYTES} THEN 0
              WHEN json_valid(payload) THEN json_array_length(payload, '$.checks') > 0
              ELSE 0 END"
    )
}

// A legacy report can contain many later context depths. Seek its baseline
// directly, including on profiles created before Gauge recorded answers.
fn baseline() -> String {
    format!(
        "CASE WHEN octet_length(payload) > {MAX_SUMMARY_BYTES} THEN 0
              WHEN json_valid(payload) THEN
                json_extract(payload, '$.depth') = 0
                AND json_extract(payload, '$.method') IN ('{}', 'llama-bench')
                AND json_extract(payload, '$.id') = id
                AND json_extract(payload, '$.identity') = identity
                AND json_extract(payload, '$.at') = recorded_at
              ELSE 0 END",
        crate::verdict::WRITING
    )
}

// Preserve word boundaries in padded hardware names. SQLite folds ASCII
// only, so Run::on remains the final check of the two original labels.
fn baseline_fields() -> String {
    let label = |field: &str| {
        let mut text = format!("json_extract(payload, '$.{field}')");
        for c in 9..=13 {
            text = format!("replace({text}, char({c}), ' ')");
        }
        // Each pass halves repeated spaces. Legacy labels are at most 512 bytes.
        for _ in 0..9 {
            text = format!("replace({text}, '  ', ' ')");
        }
        format!("lower(trim({text}))")
    };
    format!(
        "identity, json_extract(payload, '$.quant'), {},
         CASE WHEN json_extract(payload, '$.backend') = 'cpu' THEN '' ELSE {} END",
        label("cpu"),
        label("gpu")
    )
}

fn latest_baselines() -> String {
    // Read a bounded spare if the newest JSON has a damaged summary shape.
    format!(
        "WHERE rowid IN (
            SELECT candidate.value
            FROM json_each(?2, '$.devices') device CROSS JOIN json_each(?2, '$.files') file
            CROSS JOIN json_each((
                SELECT json_group_array(sample) FROM (
                    SELECT rowid AS sample FROM measurements INDEXED BY file_baselines
                    WHERE ({}) = (file.key, file.value, json_extract(?2, '$.cpu'), device.value)
                      AND {}
                    ORDER BY recorded_at DESC, id DESC LIMIT 2
                )
            )) candidate
         ) ORDER BY recorded_at DESC, id DESC",
        baseline_fields(),
        baseline()
    )
}

fn baseline_request(machine: &Machine, files: &HashMap<&str, &str>) -> String {
    let key = |s: &str| words(s).to_ascii_lowercase();
    let devices = std::iter::once(String::new())
        .chain(machine.gpus.iter().map(|g| key(&g.name)))
        .collect::<Vec<_>>();
    serde_json::json!({"cpu": key(&machine.cpu), "devices": devices, "files": files}).to_string()
}

// Keep a sparse index so listing history never opens every recording to
// look for a failed poll. Normalize whitespace only while indexing valid JSON.
fn interrupted_trace() -> String {
    format!(
        "CASE WHEN octet_length(payload) > {MAX_TRACE_BYTES} THEN 0
              WHEN json_valid(payload) THEN instr(json(payload), '\"unavailable\":true')
              ELSE 0 END"
    )
}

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<crate::conditions::Environment>,
    /// The local test the person selected when reviewing a repeat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_of: Option<String>,
    #[serde(default)]
    pub checks: Vec<Check>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_level: Option<crate::checks::Level>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_ms: Option<u64>,
    /// Derived from this row on read. Stored grades are not evidence.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub verdict: Option<crate::verdict::Verdict>,
    #[serde(default)]
    pub has_trace: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_change: Option<MemoryChange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reported_layers: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace: Option<Trace>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub passed: bool,
    pub detail: String,
}

fn words(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Run {
    pub fn on(&self, m: &Machine) -> bool {
        let norm = |s: &str| words(s).to_lowercase();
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

    pub(crate) fn baseline_on(&self, machine: &Machine) -> bool {
        matches!(
            self.method.as_str(),
            crate::verdict::WRITING | "llama-bench"
        ) && self.depth == 0
            && self.decode.is_finite()
            && self.decode > 0.0
            && self.on(machine)
    }

    pub(crate) fn grade(&mut self) {
        self.verdict = (self.check_level.is_some() || !self.checks.is_empty())
            .then(|| crate::verdict::assess(self));
    }

    /// Both local comparisons and public previews rely on the same writing trial.
    pub(crate) fn validate_recording(&self, trace: &Trace) -> Result<u32> {
        use crate::verdict::{self, Grade};
        ensure!(
            self.identity
                .split('.')
                .all(|part| crate::catalog::digest(part, 64))
                && self.id == format!("local-{}-{}", self.at, &self.identity[..12])
                && verdict::complete_sample(self)
                && verdict::assess(self).grade != Grade::Ungraded
                && trace.valid_for(self.output),
            "Choose a complete, locally recorded test with answer checks."
        );
        let layers = u32::try_from(self.layers)?;
        // The two monotonic offsets are floored separately. Allow a single
        // millisecond for that, and ten seconds for wall-clock sampling.
        let first = trace.delta_ms[0] - trace.prompt_ms;
        ensure!(
            self.first_ms.is_none_or(|n| n.abs_diff(first) <= 1)
                && trace
                    .started_at
                    .checked_add(trace.done_ms)
                    .is_some_and(|at| at.abs_diff(self.at) <= 10_000),
            "The saved measurements and playback times disagree."
        );
        ensure!(
            self.reported_layers.is_none_or(|n| n == layers)
                && trace.reported_layers().is_none_or(|n| n == layers)
                && (layers == 0
                    || self
                        .reported_layers
                        .or_else(|| trace.reported_layers())
                        .is_some()),
            "The loader could not confirm the selected placement."
        );
        Ok(layers)
    }

    fn valid(&self) -> bool {
        self.at > 0
            && !self.id.is_empty()
            && self.id.len() <= 280
            && !self.id.chars().any(char::is_control)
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

#[derive(Default)]
pub(crate) struct Page {
    pub recent: Vec<Run>,
    /// Display only. A single baseline cannot establish comparable conditions.
    pub fallback: HashMap<String, Run>,
}

mod index;
mod page;
pub use page::HistoryPage;
pub mod studies;

/// The same active folders, in two independent orders.
#[derive(Debug, Default)]
pub struct LinkedFolders {
    pub models: Vec<PathBuf>,
    pub runtimes: Vec<PathBuf>,
}

fn same_folder(saved: &Path, selected: &Path) -> bool {
    if saved == selected {
        return true;
    }
    // Windows directories can be case-sensitive. Compare the resolved names
    // only for a deliberate selection, and never store a symlink's target.
    if !cfg!(windows) {
        return false;
    }
    let saved: PathBuf = saved.components().collect();
    saved.to_string_lossy().to_lowercase() == selected.to_string_lossy().to_lowercase()
        && matches!((saved.canonicalize(), selected.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

#[derive(Serialize, Debug, Default)]
pub struct Imported {
    pub added: usize,
    pub skipped: usize,
    pub duplicates: usize,
}

impl History {
    pub fn open(root: &Path) -> Result<Self> {
        // SQLite can open a damaged file and fail on the first schema read.
        Self::initialize(root).context("Cannot open saved tests.")
    }

    fn initialize(root: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open(root.join("gauge.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(3))?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
            PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS measurements (
                id TEXT PRIMARY KEY, recorded_at INTEGER NOT NULL, identity TEXT NOT NULL,
                payload TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS newest ON measurements(recorded_at DESC);
            CREATE TABLE IF NOT EXISTS traces (
                measurement_id TEXT PRIMARY KEY REFERENCES measurements(id) ON DELETE CASCADE,
                payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS links (folder TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS model_choices (folder TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS catalog_copies (
                name TEXT PRIMARY KEY, sha256 TEXT NOT NULL, payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS studies (
                id TEXT PRIMARY KEY, recorded_at INTEGER NOT NULL,
                local INTEGER NOT NULL CHECK(local IN (0,1)), tasks INTEGER NOT NULL,
                attempts INTEGER NOT NULL, checksum TEXT NOT NULL, payload TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS studies_newest ON studies(recorded_at DESC);",
        )?;
        db.execute_batch(&format!(
            "CREATE INDEX IF NOT EXISTS history_order ON measurements(recorded_at DESC, id DESC)
             WHERE {sortable}=1;
             CREATE INDEX IF NOT EXISTS broken_keys ON measurements({sortable}) WHERE {sortable}=0;
             CREATE INDEX IF NOT EXISTS answer_checks ON measurements(recorded_at DESC, id DESC)
             WHERE {};
             CREATE INDEX IF NOT EXISTS file_baselines ON measurements({}, recorded_at DESC, id DESC)
             WHERE {};
             CREATE INDEX IF NOT EXISTS interrupted_traces ON traces(measurement_id)
             WHERE {}",
            has_checks(),
            baseline_fields(),
            baseline(),
            interrupted_trace(),
            sortable = page::SORTABLE,
        ))?;
        Ok(Self(db))
    }

    pub fn link(&self, folder: &Path) -> Result<()> {
        ensure!(
            folder.is_dir() && folder.is_absolute(),
            "Choose an existing, absolute model folder."
        );
        let tx = Transaction::new_unchecked(&self.0, TransactionBehavior::Immediate)?;
        let folder: PathBuf = folder.components().collect();
        let active = self.links()?;
        let text = active
            .models
            .iter()
            .find(|saved| same_folder(saved, &folder))
            .unwrap_or(&folder)
            .to_str()
            .context("Cannot read this directory name.")?;
        // Keep the original registration row even when choosing a folder again.
        tx.execute("INSERT OR IGNORE INTO links (folder) VALUES (?)", [text])?;
        tx.execute(
            "INSERT OR REPLACE INTO model_choices (folder) VALUES (?)",
            [text],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn links(&self) -> Result<LinkedFolders> {
        // Old profiles have only links. Fold trailing separators before the
        // limit, keeping the first registration and most recent choice.
        let mut stmt = self.0.prepare(
            "WITH folders AS (
                SELECT MIN(l.rowid) AS registered, MAX(c.rowid) AS chosen, MAX(l.rowid) AS added
                FROM links l LEFT JOIN model_choices c USING (folder)
                GROUP BY rtrim(l.folder, ?1)
             )
             SELECT folder, registered FROM folders JOIN links ON links.rowid = registered
             ORDER BY chosen DESC, added DESC LIMIT 24",
        )?;
        let separators = if cfg!(windows) { "/\\" } else { "/" };
        let mut active = stmt
            .query_map([separators], |row| {
                Ok((
                    row.get::<_, i64>(1)?,
                    PathBuf::from(row.get::<_, String>(0)?),
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let models = active.iter().map(|(_, path)| path.clone()).collect();
        active.sort_by_key(|(registered, _)| *registered);
        // A trailing slash on a legacy path can dereference a directory
        // symlink before the runtime gets to check it.
        let runtimes = active
            .into_iter()
            .map(|(_, path)| path.components().collect())
            .collect();
        Ok(LinkedFolders { models, runtimes })
    }

    pub fn store(&self, run: &Run) -> Result<bool> {
        self.store_observed(run, None)
    }

    /// Only a live server may supply placement independently of a replay.
    pub(crate) fn store_observed(&self, run: &Run, loader: Option<u32>) -> Result<bool> {
        ensure!(run.valid(), "This test has no complete measurements.");
        let mut summary = run.clone();
        let mut trace = summary.trace.take();
        if let Some(t) = &mut trace {
            t.clear_missing();
            ensure!(t.valid_for(run.output), "Invalid replay measurements.");
        }
        summary.has_trace = trace.is_some();
        // An empty object in storage means the sensors were checked. Only
        // older recordings omit this key and need a replay lookup on list.
        summary.memory_change = trace.as_ref().map(Trace::memory_change);
        summary.reported_layers =
            loader.or_else(|| trace.as_ref().and_then(Trace::reported_layers));
        summary.verdict = None;
        let encoded = serde_json::to_string(&summary)?;
        ensure!(
            encoded.len() <= MAX_SUMMARY_BYTES,
            "Test summary exceeds the size limit."
        );
        let tx = self.0.unchecked_transaction()?;
        let added = tx.execute(
            "INSERT INTO measurements VALUES (?1,?2,?3,?4) ON CONFLICT(id) DO NOTHING",
            params![run.id, i64::try_from(run.at)?, run.identity, encoded],
        )? == 1;
        if added && let Some(trace) = trace {
            let payload = serde_json::to_string(&trace)?;
            ensure!(
                payload.len() <= MAX_TRACE_BYTES,
                "Replay exceeds the size limit."
            );
            tx.execute(
                "INSERT INTO traces VALUES (?1,?2)",
                params![run.id, payload],
            )?;
        }
        tx.commit()?;
        Ok(added)
    }

    pub fn trace(&self, id: &str) -> Result<Option<Trace>> {
        ensure!(!id.is_empty() && id.len() <= 280, "Invalid test ID.");
        let payload: Option<(String, u32)> = self
            .0
            .query_row(
                "SELECT t.payload, json_extract(m.payload, '$.output')
                 FROM traces t JOIN measurements m ON m.id = t.measurement_id
                 WHERE t.measurement_id=?1 AND octet_length(t.payload) <= ?2
                   AND octet_length(m.payload) <= ?3",
                params![id, MAX_TRACE_BYTES as i64, MAX_SUMMARY_BYTES as i64],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        payload
            .map(|(data, output)| {
                let mut trace: Trace = serde_json::from_str(&data)
                    .map_err(|_| anyhow::anyhow!("Cannot read this replay."))?;
                trace.clear_missing();
                ensure!(trace.valid_for(output), "Invalid replay measurements.");
                Ok(trace)
            })
            .transpose()
    }

    pub fn list(&self) -> Result<Vec<Run>> {
        self.recent(&mut ReplayBudget::new(LEGACY_REPLAY_LIMIT))
    }

    /// A decisive older trial can still appear on Home after it leaves the
    /// newest page. Apply the same checks to a single row by primary key.
    pub(crate) fn by_id(&self, id: &str) -> Result<Option<Run>> {
        let mut result = None;
        let mut remaining = ReplayBudget::new(1);
        self.summaries("WHERE id=?2", Some(id), &mut remaining, |run| {
            result = Some(run)
        })?;
        Ok(result)
    }

    fn recent(&self, remaining: &mut ReplayBudget) -> Result<Vec<Run>> {
        let mut out = Vec::new();
        self.summaries(
            &format!("ORDER BY recorded_at DESC, id DESC LIMIT {RECENT}"),
            None,
            remaining,
            |run| out.push(run),
        )?;
        Ok(out)
    }

    /// Hold one SQLite snapshot for summaries and their recordings.
    pub(crate) fn with_recording<T>(
        &self,
        id: &str,
        f: impl FnOnce(&Run) -> Result<T>,
    ) -> Result<T> {
        let tx = self.0.unchecked_transaction()?;
        let anchor = self
            .by_id(id)?
            .context("This test is no longer in history.")?;
        let result = f(&anchor)?;
        tx.commit()?;
        Ok(result)
    }

    /// Stream in distance order. The 500-row page limit would let unrelated
    /// settings hide a nearby test. Only the selected result stays in memory.
    pub(crate) fn nearest<T>(
        &self,
        anchor: &Run,
        span: u64,
        now: u64,
        mut choose: impl FnMut(&Run) -> Option<T>,
    ) -> Result<Option<T>> {
        let at = anchor.at;
        let low = at.saturating_sub(span);
        let high = now.min(at.saturating_add(span));
        let mut result = None;
        self.visit(
            &format!(
                "WHERE identity=?2 AND recorded_at BETWEEN {low} AND {high} AND recorded_at != {at}
                 ORDER BY abs(recorded_at - {at}), recorded_at DESC, id DESC"
            ),
            Some(&anchor.identity),
            &mut ReplayBudget::new(0),
            |r| {
                result = choose(&r);
                result.is_none()
            },
        )?;
        Ok(result)
    }

    /// Visit the newest page before streaming older rows in the same snapshot.
    /// This lets Home follow just the latest tested settings for each file.
    /// Only older samples need a separate owner beyond the visible page.
    /// Use the database boundary even if a damaged summary was skipped.
    pub(crate) fn for_plan<'a>(
        &self,
        machine: &Machine,
        files: impl IntoIterator<Item = (&'a str, &'a str)>,
        mut inspect: impl FnMut(&Run),
        mut older: impl FnMut(Run),
    ) -> Result<Page> {
        let tx = self.0.unchecked_transaction()?;
        let mut remaining = ReplayBudget::new(LEGACY_REPLAY_LIMIT);
        let recent = self.recent(&mut remaining)?;
        recent.iter().for_each(&mut inspect);
        // Give the time index a lower bound, too. Profiles can have many
        // imported benchmarks predating their first local answer check.
        self.summaries(
            &format!(
                "JOIN (
                    SELECT identity, min(recorded_at) AS first_check
                    FROM measurements WHERE {checked} GROUP BY identity
                 ) USING (identity)
                 WHERE recorded_at >= first_check
                   AND recorded_at >= (SELECT min(recorded_at) FROM measurements WHERE {checked})
                   AND (recorded_at, id) < (
                    SELECT recorded_at, id FROM measurements
                    ORDER BY recorded_at DESC, id DESC LIMIT 1 OFFSET {})
                 ORDER BY recorded_at DESC, id DESC",
                RECENT - 1,
                checked = has_checks(),
            ),
            None,
            &mut remaining,
            |r| {
                inspect(&r);
                older(r);
            },
        )?;
        let fallback = self.baselines(machine, files, &recent, &mut remaining)?;
        tx.commit()?;
        Ok(Page { recent, fallback })
    }

    /// Probe just the requested files missing from the visible page. Keep
    /// the newest baseline across the CPU and this machine's adapters.
    fn baselines<'a>(
        &self,
        machine: &Machine,
        files: impl IntoIterator<Item = (&'a str, &'a str)>,
        recent: &[Run],
        remaining: &mut ReplayBudget,
    ) -> Result<HashMap<String, Run>> {
        let mut fallback = HashMap::new();
        let more = self.0.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM measurements LIMIT 1 OFFSET {RECENT})"),
            [],
            |row| row.get::<_, bool>(0),
        )?;
        if !more {
            return Ok(fallback);
        }
        let mut missing: HashMap<_, _> = files.into_iter().collect();
        for r in recent {
            if missing.get(r.identity.as_str()) == Some(&r.quant.as_str()) && r.baseline_on(machine)
            {
                missing.remove(r.identity.as_str());
            }
        }
        if !missing.is_empty() {
            let request = baseline_request(machine, &missing);
            self.summaries(&latest_baselines(), Some(&request), remaining, |r| {
                if missing.get(r.identity.as_str()) == Some(&r.quant.as_str())
                    && r.baseline_on(machine)
                {
                    fallback.entry(r.identity.clone()).or_insert(r);
                }
            })?;
        }
        Ok(fallback)
    }

    fn summaries(
        &self,
        scope: &str,
        id: Option<&str>,
        remaining: &mut ReplayBudget,
        mut accept: impl FnMut(Run),
    ) -> Result<()> {
        self.visit(scope, id, remaining, |run| {
            accept(run);
            true
        })
    }

    fn summary_query(&self, scope: &str) -> rusqlite::Result<rusqlite::Statement<'_>> {
        // Probe the partial index by id. Expanding each trace with json_each
        // would bypass the replay budget on every visit to Home.
        self.0.prepare(&format!(
            "SELECT CASE WHEN octet_length(payload) <= ?1 THEN payload END, id,
                    recorded_at, identity,
                    EXISTS(SELECT 1 FROM traces WHERE measurement_id=measurements.id),
                    EXISTS(SELECT 1 FROM traces AS t INDEXED BY interrupted_traces
                           WHERE t.measurement_id=measurements.id AND {})
             FROM measurements {scope}",
            interrupted_trace()
        ))
    }

    fn visit(
        &self,
        scope: &str,
        id: Option<&str>,
        remaining: &mut ReplayBudget,
        mut keep_reading: impl FnMut(Run) -> bool,
    ) -> Result<()> {
        let mut stmt = self.summary_query(scope)?;
        let mut items = match id {
            Some(id) => stmt.query(params![MAX_SUMMARY_BYTES as i64, id])?,
            None => stmt.query([MAX_SUMMARY_BYTES as i64])?,
        };
        while let Some(row) = items.next()? {
            if let Some(run) = self.decode_summary(row, remaining)?
                && !keep_reading(run)
            {
                break;
            }
        }
        Ok(())
    }

    fn decode_summary(
        &self,
        row: &rusqlite::Row<'_>,
        remaining: &mut ReplayBudget,
    ) -> Result<Option<Run>> {
        let Ok(data) = row.get_ref(0)?.as_str() else {
            return Ok(None);
        };
        let Ok(mut r) = serde_json::from_str::<Run>(data) else {
            return Ok(None);
        };
        if !r.valid()
            || row.get_ref(1)?.as_str().ok() != Some(r.id.as_str())
            || !row
                .get_ref(2)?
                .as_i64()
                .is_ok_and(|at| u64::try_from(at) == Ok(r.at))
            || row.get_ref(3)?.as_str().ok() != Some(r.identity.as_str())
        {
            return Ok(None);
        }
        r.trace = None;
        r.has_trace = row.get(4)?;
        let budget = if r.memory_change.is_none() {
            &mut remaining.missing
        } else {
            &mut remaining.peaks
        };
        if !r.has_trace
            || row.get::<_, bool>(5)? && r.memory_change.as_ref().is_some_and(|m| !m.gaps_excluded)
        {
            r.memory_change = None;
        }
        if r.has_trace && r.memory_change.is_none() && *budget > 0 {
            // Best effort, newest first. A damaged replay must never
            // hide the original measurement or rewrite an old row.
            *budget -= 1;
            if let Ok(Some(trace)) = self.trace(&r.id) {
                r.memory_change = Some(trace.memory_change());
                r.reported_layers = r.reported_layers.or_else(|| trace.reported_layers());
            }
        }
        r.memory_change = r.memory_change.and_then(MemoryChange::measured);
        r.grade();
        Ok(Some(r))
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

fn legacy_model<'a>(meta: &Value, cat: &'a Catalog) -> Result<&'a Variant> {
    fn hash(value: &Value) -> Result<String> {
        let s = value
            .as_str()
            .context("Missing file digest.")?
            .to_ascii_lowercase();
        ensure!(crate::catalog::digest(&s, 64), "Invalid file digest.");
        Ok(s)
    }

    // An omitted list is fine. A damaged or empty one must not fall back
    // to the first file, or be masked by another writer's fields.
    let shards = meta.get("shardSha256");
    let manifest = meta["source"].get("files");
    let mut hashes = Vec::new();
    for (list, plain) in [
        (meta.get("files"), false),
        (shards, true),
        (manifest, false),
    ] {
        let Some(list) = list else { continue };
        let parts = list
            .as_array()
            .filter(|a| (1..=128).contains(&a.len()))
            .context("Invalid file list.")?
            .iter()
            .map(|p| hash(if plain { p } else { &p["sha256"] }))
            .collect::<Result<Vec<_>>>()?;
        ensure!(hashes.is_empty() || hashes == parts, "File lists disagree.");
        hashes = parts;
    }
    if let Some(value) = meta.get("sha256") {
        let primary = hash(value)?;
        if hashes.is_empty() {
            hashes.push(primary);
        } else if primary != hashes[0] {
            // Native and PowerShell identify the first part. Node hashes the
            // concatenated bytes, which can't be recovered from part hashes.
            // That aggregate must not identify a different catalog file.
            ensure!(
                shards.is_none()
                    && manifest.is_none()
                    && hashes.len() > 1
                    && !cat
                        .models
                        .iter()
                        .flat_map(|v| &v.files)
                        .any(|p| p.sha256 == primary),
                "Primary digest conflicts with the file list."
            );
        }
    }
    cat.models
        .iter()
        .find(|v| v.files.iter().map(|p| &p.sha256).eq(&hashes))
        .context("File set is unknown or incomplete.")
}

fn legacy(v: Value, cat: &Catalog) -> Result<Vec<Run>> {
    let m = &v["meta"];
    ensure!(m["schema"] == 1, "Unknown report schema.");
    let model = legacy_model(m, cat)?;
    let identity = model.identity();
    let data = Measurements::parse(v["rows"].clone())?;
    let rows = v["rows"].as_array().context("Missing rows.")?;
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
            environment: None,
            repeat_of: None,
            checks: vec![],
            check_level: None,
            check_ms: None,
            verdict: None,
            has_trace: false,
            memory_change: None,
            reported_layers: None,
            trace: None,
        })
    }
    Ok(runs)
}

use sha2::Digest;

#[cfg(test)]
mod legacy_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn damaged_history_explains_what_failed_and_preserves_the_file() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("gauge.sqlite3");
        let original = b"Unrecognized history format";
        fs::write(&path, original)?;
        let failure = History::open(root.path()).err().expect("invalid database");
        assert_eq!(failure.to_string(), "Cannot open saved tests.");
        assert_eq!(fs::read(&path)?, original);
        Ok(())
    }

    #[test]
    fn a_returning_folder_reclaims_priority_without_duplicating_a_link() {
        let root = tempfile::tempdir().unwrap();
        let first = root.path().join("my models Ω");
        let second = root.path().join("mirror");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        {
            let history = History::open(root.path()).unwrap();
            history.link(&first).unwrap();
            history.link(&second).unwrap();
            let linked = history.links().unwrap();
            assert_eq!(linked.models, [second.clone(), first.clone()]);
            assert_eq!(linked.runtimes, [first.clone(), second.clone()]);
            history.link(&first).unwrap();
            assert!(history.link(&root.path().join("missing")).is_err());
        }
        let reopened = History::open(root.path()).unwrap();
        let linked = reopened.links().unwrap();
        assert_eq!(linked.models, [first.clone(), second.clone()]);
        assert_eq!(linked.runtimes, [first, second]);
    }

    #[test]
    fn old_links_keep_registration_order_and_only_24_distinct_folders_are_active() -> Result<()> {
        let root = tempfile::tempdir()?;
        let folders: Vec<_> = (0..25).map(|i| root.path().join(i.to_string())).collect();
        let old = Connection::open(root.path().join("gauge.sqlite3"))?;
        old.execute("CREATE TABLE links (folder TEXT PRIMARY KEY)", [])?;
        for dir in &folders {
            fs::create_dir(dir)?;
            old.execute("INSERT INTO links VALUES (?)", [dir.to_str().unwrap()])?;
        }
        let alias = folders[1].join("");
        old.execute("INSERT INTO links VALUES (?)", [alias.to_str().unwrap()])?;
        drop(old);

        let db = History::open(root.path())?;
        let active = db.links()?;
        assert_eq!(active.models.len(), 24);
        assert_eq!(active.models[0], folders[1]);
        assert_eq!(active.runtimes, folders[1..]);
        db.link(&folders[0].join(""))?;
        db.link(&folders[0])?;
        let active = db.links()?;
        assert_eq!(active.models.len(), 24);
        assert_eq!(active.models[..2], folders[..2]);
        assert_eq!(active.runtimes[..2], folders[..2]);
        assert!(!active.runtimes.contains(&folders[2]));
        let kept: i64 =
            db.0.query_row("SELECT count(*) FROM links", [], |row| row.get(0))?;
        assert_eq!(kept, 26);
        Ok(())
    }

    #[test]
    fn a_case_variant_needs_the_same_directory_to_share_a_link() -> Result<()> {
        let root = tempfile::tempdir()?;
        let first = root.path().join("Models");
        let variant = root.path().join("models");
        fs::create_dir(&first)?;
        let same = variant.is_dir();
        if !same {
            fs::create_dir(&variant)?;
        }
        let db = History::open(root.path())?;
        db.link(&first)?;
        db.link(&variant)?;
        let links = db.links()?;
        assert_eq!(links.runtimes.first(), Some(&first));
        if !same {
            assert_eq!(links.runtimes, [first, variant]);
        } else if cfg!(windows) {
            assert_eq!(links.runtimes, [first]);
        }
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn a_saved_separator_cannot_hide_a_runtime_symlink() -> Result<()> {
        let root = tempfile::tempdir()?;
        let alias = root.path().join("alias");
        std::os::unix::fs::symlink(root.path(), &alias)?;
        let db = History::open(root.path())?;
        db.0.execute(
            "INSERT INTO links VALUES (?)",
            [alias.join("").to_str().unwrap()],
        )?;
        db.link(&alias)?;
        let active = db.links()?;
        assert_eq!(active.runtimes, [alias]);
        assert!(active.runtimes[0].symlink_metadata()?.is_symlink());
        Ok(())
    }

    #[test]
    fn a_full_profile_cannot_save_half_a_folder_choice() -> Result<()> {
        let root = tempfile::tempdir()?;
        let first = root.path().join("existing");
        let second = root.path().join("new");
        fs::create_dir(&first)?;
        fs::create_dir(&second)?;
        let db = History::open(root.path())?;
        db.link(&first)?;
        // Force SQLITE_FULL during the second write without filling the drive.
        db.0.execute_batch(
            "PRAGMA max_page_count=1;
             CREATE TEMP TRIGGER exhaust_space BEFORE INSERT ON model_choices
             BEGIN INSERT INTO preferences VALUES ('fill',zeroblob(131072)); END;",
        )?;
        let error = db
            .link(&second)
            .unwrap_err()
            .downcast::<rusqlite::Error>()?;
        assert_eq!(
            error.sqlite_error_code(),
            Some(rusqlite::ErrorCode::DiskFull)
        );
        drop(db);
        let active = History::open(root.path())?.links()?;
        assert_eq!(active.models.as_slice(), std::slice::from_ref(&first));
        assert_eq!(active.runtimes, [first]);
        Ok(())
    }

    pub(super) fn recorded() -> Run {
        let mut data: Value =
            serde_json::from_str(include_str!("../../desktop/spec/recorded-splits.json")).unwrap();
        serde_json::from_value(data["setup"]["last"].take()).unwrap()
    }

    fn recorded_machine() -> Machine {
        let mut data: Value =
            serde_json::from_str(include_str!("../../desktop/spec/recorded-splits.json")).unwrap();
        serde_json::from_value(data["machine"].take()).unwrap()
    }

    #[test]
    fn archived_speed_only_lookup_seeks_only_requested_files() -> Result<()> {
        use rusqlite::StatementStatus;

        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let mut r = recorded();
        r.trace = None;
        r.check_level = None;
        r.checks.clear();
        r.id = "original".into();
        r.at = 1;
        db.store(&r)?;
        // An old profile with many samples of one file and many unrelated
        // files. Reopen to exercise index creation over damaged rows too.
        db.0.execute_batch(
            "DROP INDEX file_baselines;
             INSERT INTO measurements VALUES ('bad', 1, 'bad', '{');
             WITH RECURSIVE times(t) AS (VALUES(2) UNION ALL SELECT t+1 FROM times WHERE t<2000)
             INSERT INTO measurements
             SELECT 'test-'||t, t, identity, json_set(payload, '$.id','test-'||t,'$.at',t)
             FROM times, measurements WHERE id='original';
             WITH RECURSIVE times(t) AS (VALUES(2001) UNION ALL SELECT t+1 FROM times WHERE t<3000)
             INSERT INTO measurements
             SELECT 'test-'||t, t, 'other-'||t, json_set(payload, '$.id','test-'||t,
                 '$.at',t,'$.identity','other-'||t)
             FROM times, measurements WHERE id='original';",
        )?;
        drop(db);
        let db = History::open(root.path())?;
        let m = recorded_machine();
        let files = [(r.identity.as_str(), r.quant.as_str()), ("absent", "Q4")];
        let request = baseline_request(&m, &HashMap::from(files));
        let mut stmt = db.summary_query(&latest_baselines())?;
        let ids = stmt
            .query_map(params![MAX_SUMMARY_BYTES as i64, request], |row| {
                row.get::<_, String>(1)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(ids, ["test-2000", "test-1999"]);
        assert_eq!(stmt.get_status(StatementStatus::FullscanStep), 0);
        let steps = stmt.get_status(StatementStatus::VmStep);
        assert!(steps < 1000, "expected index seeks, got {steps} VM steps");
        let page = db.for_plan(&m, files, |_| {}, |_| unreachable!())?;
        assert_eq!(page.recent.len(), RECENT);
        assert_eq!(page.fallback.len(), 1);
        assert_eq!(page.fallback[&r.identity].id, "test-2000");

        // Tab padding is common in older hardware labels. Removing word
        // boundaries entirely would let the newer, different CPU win the seek.
        let mut padded = r.clone();
        padded.at = 2001;
        padded.id = "padded".into();
        padded.cpu = r.cpu.to_uppercase().replace(' ', "  \t ");
        padded.gpu = r.gpu.to_lowercase().replace(' ', "\t");
        assert!(padded.on(&m));
        db.store(&padded)?;
        let mut different = r.clone();
        different.at = 2002;
        different.id = "different".into();
        different.cpu = r.cpu.replace(' ', "");
        assert!(!different.on(&m));
        db.store(&different)?;
        db.0.execute_batch(
            "INSERT INTO measurements VALUES ('broken', 2003, 'broken', '{');
             INSERT INTO measurements SELECT 'wrong-shape', 2004, identity,
                 json_set(payload,'$.id','wrong-shape','$.at',2004,'$.apps','unexpected')
             FROM measurements WHERE id='original';",
        )?;
        let page = db.for_plan(&m, files, |_| {}, |_| unreachable!())?;
        assert_eq!(page.fallback[&r.identity].id, padded.id);
        Ok(())
    }

    #[test]
    fn opening_an_old_profile_skips_damaged_checks_even_at_a_tied_page_boundary() {
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let mut run = recorded();
        run.id = "a".into();
        run.trace = None;
        run.checks.push(Check {
            name: "Chat follow-up".into(),
            detail: String::new(),
            passed: false,
        });
        db.store(&run).unwrap();
        db.0.execute_batch(
            "DROP INDEX answer_checks;
             INSERT INTO measurements VALUES ('broken', 1, 'damaged', '{');
             INSERT INTO measurements SELECT 'wrong-id', recorded_at, identity, payload
                 FROM measurements WHERE id='a';
             INSERT INTO measurements SELECT 'wrong-file', recorded_at, 'another',
                 json_set(payload, '$.id', 'wrong-file') FROM measurements WHERE id='a';
             INSERT INTO measurements SELECT 'wrong-date', recorded_at-1, identity,
                 json_set(payload, '$.id', 'wrong-date') FROM measurements WHERE id='a';
             WITH RECURSIVE copies(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM copies WHERE i<500)
             INSERT INTO measurements
             SELECT 'z-'||i, recorded_at, identity, json_set(payload, '$.id', 'z-'||i)
             FROM copies, measurements WHERE id='a';
             UPDATE measurements SET payload='{' WHERE id='z-1';",
        )
        .unwrap();
        db.0.execute(
            "INSERT INTO measurements SELECT 'oversize', recorded_at, identity,
                 json_set(payload, '$.id', 'oversize') || ?1 FROM measurements WHERE id='a'",
            [" ".repeat(MAX_SUMMARY_BYTES)],
        )
        .unwrap();
        drop(db);
        let db = History::open(root.path()).unwrap();
        let mut visited = Vec::new();
        let mut older = Vec::new();
        let recent = db
            .for_plan(
                &recorded_machine(),
                [],
                |r| visited.push(r.id.clone()),
                |r| older.push(r.id),
            )
            .unwrap()
            .recent;
        assert_eq!(recent.len(), RECENT - 1);
        assert_eq!(older, ["a"]);
        assert!(
            visited
                .iter()
                .eq(recent.iter().map(|r| &r.id).chain(&older))
        );
        assert_eq!(db.list().unwrap().len(), recent.len());
        assert!(!db.store(&run).unwrap());
    }

    #[test]
    fn reload_regrades_answers_and_ignores_any_saved_grade() {
        use crate::{
            checks::{self, Level},
            verdict::Grade,
        };
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let mut run = recorded();
        run.check_level = Some(Level::Quick);
        run.check_ms = Some(300);
        run.checks = checks::names(Level::Quick)
            .map(|name| Check {
                name: name.into(),
                passed: true,
                detail: "Fixture".into(),
            })
            .collect();
        run.grade();
        assert_eq!(run.verdict.unwrap().grade, Grade::Cooking);
        run.checks[1].passed = false;
        assert!(db.store(&run).unwrap());
        db.0.execute(
            "UPDATE measurements SET payload=json_set(payload,'$.verdict',json(?1))",
            [serde_json::to_string(&run.verdict).unwrap()],
        )
        .unwrap();
        let listed = db.list().unwrap().pop().unwrap();
        assert_eq!(listed.verdict.unwrap().grade, Grade::Cooked);
        assert_eq!(listed.verdict.unwrap().passed, 2);
        assert_eq!(listed.check_ms, Some(300));
        assert_eq!(listed.check_level, Some(Level::Quick));
    }

    #[test]
    fn losing_an_optional_recording_cannot_upgrade_a_conflicting_split() {
        use crate::{
            checks::{self, Level},
            verdict::Reason,
        };
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let mut run = recorded();
        run.layers = 32;
        run.check_level = Some(Level::Quick);
        run.checks = checks::names(Level::Quick)
            .map(|name| Check {
                name: name.into(),
                passed: true,
                detail: "Fixture".into(),
            })
            .collect();
        assert!(db.store_observed(&run, Some(33)).unwrap());
        db.0.execute("DELETE FROM traces WHERE measurement_id=?1", [&run.id])
            .unwrap();
        run.id.push_str("-arrivals-missing");
        run.trace = None;
        assert!(db.store_observed(&run, Some(33)).unwrap());
        let saved = db.list().unwrap();
        assert_eq!(saved.len(), 2);
        for item in saved {
            assert!(!item.has_trace);
            assert_eq!(item.reported_layers, Some(33));
            assert_eq!(item.verdict.unwrap().reason, Reason::Placement);
        }
    }

    #[test]
    fn recorded_peaks_and_actual_placement_survive_without_loading_the_trace() {
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let mut run = recorded();
        let expected = json!({"ramBytes":5_853_208_576_u64, "vramBytes":5_520_715_776_u64});
        assert!(db.store(&run).unwrap());
        let saved: String =
            db.0.query_row("SELECT payload FROM measurements", [], |r| r.get(0))
                .unwrap();
        let summary: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(summary["memoryChange"], expected);
        assert_eq!(summary["reportedLayers"], 33);
        assert!(summary.get("trace").is_none());

        // Re-saving a summary without its recording cannot invent evidence.
        run = db.list().unwrap().remove(0);
        run.id.push_str("-no-trace");
        run.at += 1;
        assert!(db.store(&run).unwrap());
        let item = serde_json::to_value(&db.list().unwrap()[0]).unwrap();
        assert!(item.get("memoryChange").is_none() && item.get("reportedLayers").is_none());

        db.0.execute(
            "UPDATE measurements SET payload=payload || ?1 WHERE id=?2",
            params![" ".repeat(MAX_SUMMARY_BYTES), run.id],
        )
        .unwrap();
        assert_eq!(db.list().unwrap().len(), 1);
    }

    #[test]
    fn failed_legacy_polls_cannot_supply_cached_memory_peaks() {
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let run = recorded();
        assert!(db.store(&run).unwrap());
        // Older summaries already cached both peaks from these two failed polls.
        db.0.execute_batch("DROP INDEX interrupted_traces").unwrap();
        db.0.execute(
            "UPDATE traces SET payload=json_set(payload,
                '$.samples[7].unavailable',json('true'),
                '$.samples[4].unavailable',json('true'))",
            [],
        )
        .unwrap();
        drop(db);
        let db = History::open(root.path()).unwrap();
        let saved = || {
            db.0.query_row("SELECT payload FROM measurements", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap()
        };
        let before = saved();
        let actual = db.trace(&run.id).unwrap().unwrap().memory_change();
        assert_eq!(actual.ram_bytes, Some(5_852_770_304));
        assert_eq!(actual.vram_bytes, Some(5_482_180_608));
        for item in [
            db.list().unwrap().remove(0),
            db.by_id(&run.id).unwrap().unwrap(),
        ] {
            let peaks = item.memory_change.unwrap();
            assert_eq!(peaks.ram_bytes, actual.ram_bytes);
            assert_eq!(peaks.vram_bytes, actual.vram_bytes);
            assert_eq!(item.reported_layers, Some(33));
        }
        assert_eq!(saved(), before);

        // A new recording with the same gap is already sanitized on write.
        // It must not use the sole available replay lookup ahead of the old one.
        let mut newer = run;
        newer.at += 1;
        newer.id.push_str("-fresh");
        let samples = &mut newer.trace.as_mut().unwrap().samples;
        samples[7].unavailable = true;
        samples[4].unavailable = true;
        assert!(db.store(&newer).unwrap());
        let rows = db.recent(&mut ReplayBudget::new(1)).unwrap();
        assert_eq!(rows.len(), 2);
        for item in rows {
            let peaks = item.memory_change.unwrap();
            assert_eq!(peaks.ram_bytes, actual.ram_bytes);
            assert_eq!(peaks.vram_bytes, actual.vram_bytes);
        }
        let rows = db.recent(&mut ReplayBudget::new(0)).unwrap();
        assert!(rows[0].memory_change.is_some());
        assert!(rows[1].memory_change.is_none());
    }

    #[test]
    fn stale_peaks_never_hide_a_misplaced_gpu_setup() {
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let mut run = recorded();
        run.id = "wrong-split".into();
        run.layers = 32;
        db.store(&run).unwrap();
        db.0.execute(
            "UPDATE measurements SET payload=json_remove(payload,'$.memoryChange','$.reportedLayers')",
            [],
        ).unwrap();
        // More recent tests have a peak to fix but already record placement.
        run.layers = 33;
        for i in 0..=LEGACY_REPLAY_LIMIT {
            run.id = format!("stale-{i}");
            run.at += 1;
            db.store(&run).unwrap();
        }
        db.0.execute(
            "UPDATE traces SET payload=json_set(payload,'$.samples[7].unavailable',json('true'))
             WHERE measurement_id LIKE 'stale-%'",
            [],
        )
        .unwrap();
        for mut rows in [
            db.list().unwrap(),
            db.for_plan(&recorded_machine(), [], |_| {}, |_| unreachable!())
                .unwrap()
                .recent,
        ] {
            let old = rows.pop().unwrap();
            assert_eq!(old.id, "wrong-split");
            assert_eq!(old.reported_layers, Some(33));
            assert!(!crate::verdict::placement_matches(&old));
            assert!(rows.last().unwrap().memory_change.is_none());
            assert!(rows[0].memory_change.is_some());
        }
    }

    #[test]
    fn old_replay_lookups_are_bounded_and_never_rewrite_history() {
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let mut run = recorded();
        run.layers = 32;
        for i in 0..=LEGACY_REPLAY_LIMIT {
            run.at += 1;
            run.id = format!("old-{i}");
            db.store(&run).unwrap();
        }
        db.0.execute(
            "UPDATE measurements SET payload=json_remove(payload,'$.memoryChange','$.reportedLayers')",
            [],
        ).unwrap();
        // New rows without readings must not use up the old replay budget.
        run.id = "new".into();
        run.at += 1;
        for s in &mut run.trace.as_mut().unwrap().samples {
            s.ram_available = None;
            s.vram_used = None;
        }
        db.store(&run).unwrap();
        let rows = db.list().unwrap();
        assert_eq!(rows.len(), LEGACY_REPLAY_LIMIT + 2);
        let page = db.page(None).unwrap();
        assert!(page.next.is_none() && page.skipped == 0);
        assert_eq!(json!(page.runs), json!(rows));
        assert!(rows[0].memory_change.is_none());
        for old in &rows[1..=LEGACY_REPLAY_LIMIT] {
            assert_eq!(
                old.memory_change.as_ref().unwrap().ram_bytes,
                Some(5_853_208_576)
            );
            assert_eq!((old.layers, old.reported_layers), (32, Some(33)));
            assert!(old.trace.is_none());
        }
        let oldest = rows.last().unwrap();
        assert!(oldest.memory_change.is_none() && oldest.reported_layers.is_none());
        assert!(!crate::verdict::placement_matches(oldest));
        let saved: String =
            db.0.query_row(
                "SELECT payload FROM measurements WHERE id=?1",
                [&rows[1].id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!saved.contains("memoryChange") && !saved.contains("reportedLayers"));

        db.0.execute(
            "UPDATE traces SET payload=payload || ?1 WHERE measurement_id=?2",
            params![" ".repeat(MAX_TRACE_BYTES), rows[1].id],
        )
        .unwrap();
        db.0.execute(
            "UPDATE traces SET payload='{}' WHERE measurement_id=?1",
            [&rows[2].id],
        )
        .unwrap();
        let rows = db.list().unwrap();
        assert_eq!(rows.len(), LEGACY_REPLAY_LIMIT + 2);
        assert!(
            rows[1..=2]
                .iter()
                .all(|r| r.memory_change.is_none() && r.reported_layers.is_none())
        );
        assert!(rows.last().unwrap().memory_change.is_none());
    }

    #[test]
    fn token_count_must_match_the_run_when_saving_and_replaying() {
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let mut run = recorded();
        run.output -= 1;
        assert!(db.store(&run).is_err());
        assert!(db.list().unwrap().is_empty());
        run.output += 1;
        assert!(db.store(&run).unwrap());
        assert!(db.trace(&run.id).unwrap().is_some());
        db.0.execute(
            "UPDATE traces SET payload=json_remove(payload,'$.tokenMs[0]')",
            [],
        )
        .unwrap();
        assert!(db.trace(&run.id).is_err());
        assert_eq!(db.list().unwrap().len(), 1);
    }

    #[test]
    fn replay_is_atomic_private_and_loaded_only_on_demand() {
        let root = tempfile::tempdir().unwrap();
        let db = History::open(root.path()).unwrap();
        let report = serde_json::from_str(include_str!("../../Baseline.json")).unwrap();
        let mut run = legacy(report, &Catalog::bundled().unwrap())
            .unwrap()
            .remove(0);
        assert!(!run.has_trace && run.trace.is_none());
        let sample = |ms| json!({"ms":ms,"busy":false});
        let trace: Trace = serde_json::from_value(json!({
            "startedAt":1,"promptMs":25,"doneMs":30,"unified":false,"load":[],
            "samples":[sample(0),sample(20),sample(30)],"deltaMs":[26,29],
        }))
        .unwrap();
        run.trace = Some(trace.clone());
        assert!(db.store(&run).unwrap());
        run.trace = None;
        assert!(!db.store(&run).unwrap());
        drop(db);

        let db = History::open(root.path()).unwrap();
        let listed = db.list().unwrap().remove(0);
        assert!(listed.has_trace && listed.trace.is_none());
        let packed = serde_json::to_value(&listed).unwrap();
        assert_eq!(packed["hasTrace"], true);
        assert!(packed.get("trace").is_none());
        let summary: String =
            db.0.query_row("SELECT payload FROM measurements", [], |r| r.get(0))
                .unwrap();
        assert!(!summary.contains("deltaMs"));
        assert_eq!(db.trace(&run.id).unwrap().unwrap().delta_ms, [26, 29]);
        assert!(db.trace("missing").unwrap().is_none());

        run.id.push_str("-invalid");
        run.trace = Some(Trace {
            delta_ms: vec![29, 26],
            ..trace
        });
        assert!(db.store(&run).is_err());
        assert_eq!(db.list().unwrap().len(), 1);
        assert!(db.trace(&run.id).unwrap().is_none());

        db.0.execute("UPDATE traces SET payload='{}'", []).unwrap();
        assert!(db.trace(&listed.id).is_err());
        assert_eq!(db.list().unwrap().len(), 1);
        db.0.execute("DELETE FROM measurements", []).unwrap();
        assert!(db.trace(&listed.id).unwrap().is_none());
    }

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
        assert!(rows.iter().all(|r| r.checks.is_empty()
            && !r.has_trace
            && r.trace.is_none()
            && r.method == "llama-bench"));
        assert!(rows.iter().any(|r| r.depth == 0 && r.decode > 0.0));
        let mut wrong: Value = serde_json::from_str(json).unwrap();
        wrong["meta"]["sha256"] = Value::String("f".repeat(64));
        assert!(legacy(wrong, &cat).is_err());
    }
}
