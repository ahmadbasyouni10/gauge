use super::{Reviewed, Trends, activity::Activity};
use crate::{
    catalog::{Bindings, Catalog, digest},
    history::History,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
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
    bindings: Bindings,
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
            // A newer bundled review can supersede the displayed index without
            // freeing retired IDs, file names or URLs for different bytes.
            let consistent = saved.reviewed.validate().is_ok()
                && saved.bindings.record(&bundled.catalog).is_ok()
                && saved.bindings.record(&saved.reviewed.catalog).is_ok();
            if !consistent || saved.reviewed.follows(&bundled).is_err() {
                saved.reviewed = bundled;
                saved.cache = Cache::default();
                if !consistent {
                    saved.bindings = Bindings::default();
                }
            }
            return Ok(saved);
        }
        Ok(Self {
            cache: Cache::default(),
            reviewed: bundled,
            activity: None,
            bindings: Bindings::default(),
        })
    }

    fn snapshot(mut self, now: OffsetDateTime) -> Snapshot {
        let trends = self
            .activity
            .and_then(|x| x.trends(now).ok())
            .unwrap_or_default();
        // The activity job runs once per UTC day. Yesterday can still be
        // the latest ordinary observation before today's job runs.
        let today = now.date();
        self.cache.activity_current &= trends.through.as_ref().is_some_and(|day| {
            today.to_string() == *day || today.previous_day().is_some_and(|d| d.to_string() == *day)
        });
        Snapshot {
            cache: self.cache,
            reviewed: self.reviewed,
            trends,
        }
    }
}

impl History {
    pub(super) fn catalog_with_bindings(&self) -> Result<(Catalog, Bindings)> {
        let stored = Stored::load(self)?;
        Ok((stored.reviewed.catalog, stored.bindings))
    }

    pub fn catalog(&self) -> Result<Catalog> {
        Ok(self.catalog_with_bindings()?.0)
    }

    pub fn selected_catalog(&self, selected: Option<&str>) -> Result<Catalog> {
        Ok(self.selection(selected)?.0)
    }

    pub(crate) fn selection(&self, selected: Option<&str>) -> Result<(Catalog, Option<i64>)> {
        let (mut catalog, bindings) = self.catalog_with_bindings()?;
        let checked = super::publisher::include(self, &mut catalog, &bindings, selected)?;
        Ok((catalog, checked))
    }
}

pub fn current(db: &History) -> Result<Snapshot> {
    Ok(Stored::load(db)?.snapshot(OffsetDateTime::now_utc()))
}

fn store_update(
    db: &History,
    cancel: &AtomicBool,
    get: impl Fn(&str, u64) -> Result<String>,
) -> Result<Stored> {
    let get = super::publisher::index_requests(db, cancel, get)?;
    let check = || -> Result<()> {
        ensure!(!cancel.load(Ordering::Acquire), "Update cancelled.");
        Ok(())
    };
    let fetch = |url: &str, limit| -> Result<String> {
        check()?;
        let response = get(url, limit);
        // A socket interrupted by shutdown can look like a network failure.
        check()?;
        let body = response?;
        ensure!(
            body.len() as u64 <= limit,
            "The published index exceeded its size limit."
        );
        Ok(body)
    };
    let old = Stored::load(db)?;
    let mut bindings = old.bindings;
    bindings.record(&old.reviewed.catalog)?;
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
        bindings.record(&candidate.catalog)?;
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
    // A local clock adjustment can hide a valid snapshot temporarily.
    // It must not discard the saved history or permit an older replacement.
    let previous = old.activity.filter(|a| a.validate().is_ok());
    let activity = fetch(&format!("{RAW}/gauge-activity/activity.json"), 768 * KIB)
        .ok()
        .and_then(|body| serde_json::from_str::<Activity>(&body).ok())
        .filter(|a| a.trends(OffsetDateTime::now_utc()).is_ok())
        .filter(|a| previous.as_ref().is_none_or(|prior| a.extends(prior)));
    let reports = crate::rigs::update(db, &reviewed.catalog, &rev, read)?;
    let next = Stored {
        bindings,
        cache: Cache {
            revision: Some(rev),
            checked_at: Some((OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64),
            activity_current: activity.is_some(),
        },
        reviewed,
        activity: activity.or(previous),
    };
    let payload = serde_json::to_string(&next)?;
    check()?;
    if let Some(reports) = reports {
        db.write_indexes(&[(CACHE, &payload), (crate::rigs::CACHE, &reports)], check)?;
    } else {
        db.write_index(CACHE, &payload, check)?;
    }
    Ok(next)
}

pub fn refresh(root: &Path, cancel: &AtomicBool) -> Result<Snapshot> {
    let _lease = crate::session::lease(root)?;
    space_for_update(gauge_sensors::disk(root))?;
    let db = History::open(root)?;
    let stored = gauge_acquire::repository_data(cancel, |get| store_update(&db, cancel, get))?;
    Ok(stored.snapshot(OffsetDateTime::now_utc()))
}

pub(super) fn space_for_update(bytes: Option<u64>) -> Result<()> {
    let free = bytes.context("Could not check disk space. The saved index is still available.")?;
    ensure!(
        free >= 16 * 1024 * 1024,
        "Free 16 MiB for the index and its database journal."
    );
    Ok(())
}

#[cfg(test)]
#[path = "refresh_tests.rs"]
pub(super) mod tests;
