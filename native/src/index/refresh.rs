use super::{Reviewed, Trends, activity::Activity};
use crate::{
    catalog::{Catalog, digest},
    history::History,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use time::{Duration, OffsetDateTime};

const CACHE: &str = "explore-v1";
const MAIN: &str = "https://api.github.com/repos/ahmadbasyouni10/gauge/git/ref/heads/main";
const RAW: &str = "https://raw.githubusercontent.com/ahmadbasyouni10/gauge";
const KIB: u64 = 1024;

#[derive(Deserialize)]
struct Head {
    #[serde(rename = "ref")]
    reference: String,
    object: Target,
}

#[derive(Deserialize)]
struct Target {
    sha: String,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Cache {
    pub revision: Option<String>,
    pub checked_at: Option<i64>,
    pub activity_current: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    cache: Cache,
    reviewed: Reviewed,
    activity: Option<Activity>,
}

pub struct Snapshot {
    pub cache: Cache,
    pub reviewed: Reviewed,
    pub trends: Trends,
}

impl Reviewed {
    fn follows(&self, previous: &Self) -> Result<()> {
        let incoming = self.dates()?;
        let old = previous.dates()?;
        ensure!(
            incoming.iter().zip(old).all(|(&new, prior)| new >= prior),
            "An older index cannot replace your current copy."
        );
        // Retire an obsolete file or give new bytes a new ID. A saved
        // selection must never silently refer to a different file.
        let by_id: HashMap<_, _> = previous
            .catalog
            .models
            .iter()
            .map(|m| (m.id.to_ascii_lowercase(), m))
            .collect();
        for m in &self.catalog.models {
            if let Some(old) = by_id.get(&m.id.to_ascii_lowercase()) {
                ensure!(
                    m.id == old.id
                        && m.identity() == old.identity()
                        && m.source == old.source
                        && m.quant == old.quant
                        && m.bytes() == old.bytes(),
                    "A saved file changed identity."
                );
            }
        }
        Ok(())
    }
}

impl Stored {
    fn load(db: &History) -> Result<Self> {
        let bundled = Reviewed::bundled()?;
        if let Some(text) = db.read_index(CACHE)?
            && let Ok(mut saved) = serde_json::from_str::<Self>(&text)
            && saved
                .cache
                .revision
                .as_deref()
                .is_some_and(|id| digest(id, 40))
            && saved.cache.checked_at.is_some_and(|v| v > 0)
        {
            if saved.reviewed.validate().is_err() || saved.reviewed.follows(&bundled).is_err() {
                saved.reviewed = bundled;
                saved.cache = Cache::default();
            }
            return Ok(saved);
        }
        Ok(Self {
            cache: Cache::default(),
            reviewed: bundled,
            activity: None,
        })
    }

    fn snapshot(self) -> Snapshot {
        let trends = self
            .activity
            .and_then(|x| x.trends(OffsetDateTime::now_utc()).ok())
            .unwrap_or_default();
        Snapshot {
            cache: self.cache,
            reviewed: self.reviewed,
            trends,
        }
    }
}

impl History {
    pub fn catalog(&self) -> Result<Catalog> {
        Ok(Stored::load(self)?.reviewed.catalog)
    }
}

pub fn current(db: &History) -> Result<Snapshot> {
    Ok(Stored::load(db)?.snapshot())
}

fn update(
    db: &History,
    cancel: &AtomicBool,
    get: impl Fn(&str, u64) -> Result<String>,
) -> Result<Snapshot> {
    let check = || -> Result<()> {
        ensure!(!cancel.load(Ordering::Acquire), "Update cancelled.");
        Ok(())
    };
    let fetch = |url: &str, limit| -> Result<String> {
        check()?;
        let body = get(url, limit)?;
        ensure!(
            body.len() as u64 <= limit,
            "The published index exceeded its size limit."
        );
        Ok(body)
    };
    let old = Stored::load(db)?;
    let head: Head = serde_json::from_str(&fetch(MAIN, 8 * KIB)?)
        .context("Could not verify the catalog revision.")?;
    let rev = head.object.sha;
    ensure!(
        head.reference == "refs/heads/main" && head.object.kind == "commit" && digest(&rev, 40),
        "Unexpected catalog revision."
    );
    let read = |name: &str, limit| fetch(&format!("{RAW}/{rev}/native/data/{name}.json"), limit);
    let reviewed = if old.cache.revision.as_deref() == Some(&rev) {
        old.reviewed
    } else {
        let candidate = Reviewed {
            catalog: serde_json::from_str(&read("models", 2048 * KIB)?)
                .context("Unrecognized model index.")?,
            families: serde_json::from_str(&read("families", 512 * KIB)?)
                .context("Unrecognized model sources.")?,
            directory: serde_json::from_str(&read("directory", 512 * KIB)?)
                .context("Unrecognized tools index.")?,
        };
        candidate
            .validate()
            .context("Inconsistent index data. Your current copy is unchanged.")?;
        candidate.follows(&old.reviewed)?;
        ensure!(
            candidate
                .dates()?
                .iter()
                .all(|t| *t <= OffsetDateTime::now_utc() + Duration::minutes(10)),
            "The index is dated in the future. Check your clock."
        );
        candidate
    };

    // Independent, optional observations. Missing popularity must not block
    // a reviewed model update, nor erase an older usable comparison.
    let activity = fetch(&format!("{RAW}/gauge-activity/activity.json"), 768 * KIB)
        .ok()
        .and_then(|body| serde_json::from_str::<Activity>(&body).ok())
        .filter(|a| a.trends(OffsetDateTime::now_utc()).is_ok())
        .filter(|a| a.timestamp().ok() >= old.activity.as_ref().and_then(|s| s.timestamp().ok()));
    let next = Stored {
        cache: Cache {
            revision: Some(rev),
            checked_at: Some((OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64),
            activity_current: activity.is_some(),
        },
        reviewed,
        activity: activity.or(old.activity),
    };
    let payload = serde_json::to_string(&next)?;
    check()?;
    db.write_index(CACHE, &payload)
        .context("Could not save the update. Your previous copy is unchanged.")?;
    Ok(next.snapshot())
}

pub fn refresh(root: &Path, cancel: &AtomicBool) -> Result<Snapshot> {
    let _lease = crate::session::lease(root)?;
    update(
        &History::open(root)?,
        cancel,
        gauge_acquire::repository_data,
    )
}

#[cfg(test)]
#[path = "refresh_tests.rs"]
mod tests;
