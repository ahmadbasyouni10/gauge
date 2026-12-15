//! Reviewable reports, never part of the local evidence or preference tables.
pub mod hardware;
mod report;
mod store;

use crate::{catalog::Catalog, history::History};
use anyhow::{Context, Result, ensure};
use gauge_sensors::Machine;
use report::{MAX_REPORT, utc_day};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{collections::HashSet, path::Path};
use time::{Date, OffsetDateTime};

pub use report::Report;
pub(crate) use store::{CACHE, browse, update};

const LIMIT: usize = 192 * 1024;
const MAX_ROWS: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Project,
    Community,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    source: Source,
    report: Report,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Archive {
    schema: u8,
    as_of: String,
    reports: Vec<Row>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Flag {
    UnusualRate,
    UnusualDelay,
    OutsidePeers,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Results {
    pub as_of: String,
    pub revision: Option<String>,
    pub check_names: Vec<&'static str>,
    pub task_names: std::collections::BTreeMap<crate::checks::Level, Vec<&'static str>>,
    pub reports: Vec<Observation>,
}

#[derive(Serialize)]
pub struct Observation {
    pub source: Source,
    pub report: Report,
    pub similarity: hardware::Match,
    pub flag: Option<Flag>,
}

#[derive(Serialize)]
pub struct Review {
    pub report: Report,
    pub duplicate: bool,
    pub flag: Option<Flag>,
}

#[derive(Serialize)]
pub struct Preview {
    pub payload: String,
    pub duplicate: bool,
    pub flag: Option<Flag>,
}

// Require the named JSON objects. Serde also accepts a positional array for
// a struct. Parsing the typed value first rejects duplicate field names.
fn parse<T: DeserializeOwned + Serialize>(input: &str, limit: usize) -> Result<T> {
    ensure!(input.len() <= limit, "Report size limit exceeded.");
    let value: T = serde_json::from_str(input)
        .map_err(|_| anyhow::anyhow!("Expected the exact Gauge report fields."))?;
    ensure!(
        serde_json::to_value(&value)? == serde_json::from_str::<serde_json::Value>(input)?,
        "Unexpected report structure."
    );
    Ok(value)
}

impl Archive {
    fn validate(&self, catalog: &Catalog) -> Result<Date> {
        let through = utc_day(&self.as_of)?;
        ensure!(
            self.schema == 1 && self.reports.len() <= MAX_ROWS,
            "Unsupported report collection."
        );
        let mut distinct = HashSet::new();
        for row in &self.reports {
            row.report.validate(catalog, through)?;
            let bytes = serde_json::to_vec(&row.report)?;
            ensure!(
                bytes.len() <= MAX_REPORT && distinct.insert(bytes),
                "Repeated or oversized report."
            );
        }
        Ok(through)
    }

    fn bundled() -> Result<Self> {
        let archive: Self = parse(include_str!("../data/rigs.json"), LIMIT)?;
        archive.validate(&Catalog::bundled()?)?;
        Ok(archive)
    }

    fn flag(&self, report: &Report) -> Option<Flag> {
        // Review hints, not speed limits. A small peer set is not enough for
        // a distribution. Leave the candidate out of its own baseline.
        if !(100..=3_000_000).contains(&report.decode_milli) {
            return Some(Flag::UnusualRate);
        }
        if report.first_ms.is_some_and(|ms| ms > 300_000) {
            return Some(Flag::UnusualDelay);
        }
        if report.hardware.memory_gib.is_none()
            || matches!(report.hardware.family.as_str(), "CPU" | "GPU")
        {
            return None;
        }
        let mut rates: Vec<_> = self
            .reports
            .iter()
            .map(|r| &r.report)
            .filter(|&r| r != report && r.same_setup(report))
            .map(|r| u64::from(r.decode_milli))
            .collect();
        if rates.len() < 5 {
            return None;
        }
        rates.sort_unstable();
        let n = rates.len();
        let twice_median = rates[n / 2] + rates[(n - 1) / 2];
        let twice_speed = 2 * u64::from(report.decode_milli);
        (twice_speed > twice_median * 4 || twice_speed * 4 < twice_median)
            .then_some(Flag::OutsidePeers)
    }

    fn compare(&self, machine: &Machine, revision: Option<String>) -> Results {
        use crate::checks::{Level, names};
        Results {
            as_of: self.as_of.clone(),
            revision,
            check_names: names(Level::Deep).collect(),
            task_names: [Level::Json, Level::Tools, Level::Math, Level::Recall]
                .into_iter()
                .map(|level| (level, names(level).collect()))
                .collect(),
            reports: self
                .reports
                .iter()
                .map(|row| Observation {
                    source: row.source,
                    report: row.report.clone(),
                    similarity: hardware::similarity(&row.report.hardware, machine),
                    flag: self.flag(&row.report),
                })
                .collect(),
        }
    }

    fn review(&self, report: Report) -> Review {
        Review {
            duplicate: self.reports.iter().any(|r| r.report == report),
            flag: self.flag(&report),
            report,
        }
    }
}

/// A maintainer checks one proposed report against this checkout's reviewed
/// files. Never execute or fetch anything named by the submitted content.
pub fn check_submission(input: &str) -> Result<Review> {
    let report: Report = parse(input, MAX_REPORT)?;
    report.validate(&Catalog::bundled()?, OffsetDateTime::now_utc().date())?;
    Ok(Archive::bundled()?.review(report))
}

pub fn check_file(path: &Path) -> Result<Review> {
    use std::io::Read;
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_file() && meta.len() <= MAX_REPORT as u64,
        "Choose a small, regular JSON file."
    );
    let mut input = String::new();
    std::fs::File::open(path)?
        .take((MAX_REPORT + 1) as u64)
        .read_to_string(&mut input)?;
    check_submission(&input)
}

/// The renderer sends a local key. It cannot supply a path, a score, or the
/// bytes that will be saved. Only this string belongs in a submission.
pub fn preview(root: &Path, id: &str) -> Result<Preview> {
    ensure!(
        id.starts_with("local-") && id.len() <= 64,
        "Choose a completed local test with answer checks."
    );
    let db = History::open(root)?;
    let catalog = db.catalog()?;
    let run = db.by_id(id)?.context("Could not read this saved test.")?;
    let trace = db
        .trace(id)?
        .context("The saved test has no machine recording.")?;
    let report = Report::from_run(&run, &trace, &catalog)?;
    let (archive, _) = store::current(&db, &catalog)?;
    let review = archive.review(report);
    // The CLI emits a JSON Value. Use the same field order in the desktop preview.
    let payload = serde_json::to_string_pretty(&serde_json::to_value(&review.report)?)? + "\n";
    ensure!(payload.len() <= MAX_REPORT, "Report size limit exceeded.");
    Ok(Preview {
        payload,
        duplicate: review.duplicate,
        flag: review.flag,
    })
}

#[cfg(test)]
mod tests;
