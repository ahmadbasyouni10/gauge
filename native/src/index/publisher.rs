//! Public listings remain useful without a Gauge release, an active bot or
//! community submissions. The cache never replaces the reviewed catalog.
use super::{
    Reviewed, current, date,
    hub::{self, HubFiles},
    refresh::space_for_update,
    repo,
};
use crate::{
    catalog::{Catalog, display_text},
    history::History,
};
use anyhow::{Context, Result, ensure};
use gauge_acquire::{Listing, publisher_data};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use time::{Duration, OffsetDateTime};

mod cache;
mod choices;
pub(super) use choices::include;
mod projects;
mod retained;
use cache::Cache;
use projects::{Project, Release};
pub(crate) use retained::{remember, verified};

#[derive(Deserialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Query {
    Trending,
    Search { text: String },
    Files { repo: String },
    Release { tool: String, repo: Option<String> },
}

impl Query {
    fn target<'a>(&'a self, reviewed: &'a Reviewed) -> Result<&'a str> {
        let target = match self {
            Self::Trending => "",
            Self::Search { text } => {
                ensure!(
                    display_text(text, 80) && text.chars().count() >= 2,
                    "Enter a public model name between 2 and 80 characters."
                );
                text.as_str()
            }
            Self::Files { repo: project } => {
                ensure!(
                    repo(project),
                    "Enter a Hugging Face publisher and repository."
                );
                project.as_str()
            }
            Self::Release { tool, repo } => {
                let current = reviewed
                    .directory
                    .tools
                    .iter()
                    .find(|t| t.id == *tool)
                    .and_then(|t| t.repo.as_deref())
                    .context("This tool has no listed GitHub project.")?;
                ensure!(
                    repo.as_deref().is_none_or(|shown| shown == current),
                    "The GitHub project changed. Reopen Explore to check the new source."
                );
                current
            }
        };
        self.listing(target).validate()?;
        Ok(target)
    }

    fn listing<'a>(&self, target: &'a str) -> Listing<'a> {
        match self {
            Self::Trending => Listing::HubTrending,
            Self::Search { .. } => Listing::HubSearch(target),
            Self::Files { .. } => Listing::HubFiles(target),
            Self::Release { .. } => Listing::GitHubRelease(target),
        }
    }

    fn parse(&self, target: &str, body: &str, now: OffsetDateTime) -> Result<Record> {
        let until = now + Duration::minutes(10);
        let data = match self {
            Self::Trending | Self::Search { .. } => {
                let hits = projects::projects(body, until)?;
                ensure!(
                    !matches!(self, Self::Trending) || !hits.is_empty(),
                    "No public text models could be verified on this list."
                );
                Data::Projects(hits)
            }
            Self::Files { .. } => Data::Files(hub::parse(target, body)?),
            Self::Release { .. } => Data::Release(projects::release(target, body, until)?),
        };
        let result = Record {
            data,
            checked_at: (now.unix_timestamp_nanos() / 1_000_000) as i64,
        };
        ensure!(
            result.valid(),
            "Unexpected publisher data. Check the date on this computer."
        );
        Ok(result)
    }
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "camelCase",
    deny_unknown_fields
)]
enum Data {
    Projects(Vec<Project>),
    Files(HubFiles),
    Release(Release),
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    checked_at: i64,
    data: Data,
}

impl Record {
    fn valid(&self) -> bool {
        let Ok(when) = OffsetDateTime::from_unix_timestamp(self.checked_at / 1000) else {
            return false;
        };
        if !(2000..=9998).contains(&when.year()) {
            return false;
        }
        let until = when + Duration::minutes(10) + Duration::SECOND;
        match &self.data {
            Data::Projects(s) => s.len() <= 48 && s.iter().all(|p| p.valid(until)),
            Data::Files(list) => {
                list.validate().is_ok() && date(&list.updated).is_ok_and(|d| d <= until)
            }
            Data::Release(r) => r.valid(until),
        }
    }

    fn matches(&self, query: &Query, target: &str) -> bool {
        match (&self.data, query) {
            (Data::Projects(_), Query::Trending) => true,
            (Data::Files(v), Query::Files { .. }) => v.repo == target,
            (Data::Release(v), Query::Release { .. }) => v.repo == target,
            _ => false,
        }
    }

    fn follows(&self, old: &Self) -> Result<()> {
        ensure!(
            self.checked_at >= old.checked_at,
            "The last check is in the future. Check this computer’s clock."
        );
        if let (Data::Files(new), Data::Files(prior)) = (&self.data, &old.data) {
            ensure!(
                date(&new.updated)? >= date(&prior.updated)?,
                "Hugging Face returned an older revision."
            );
            ensure!(
                !new.files.is_empty() || prior.files.is_empty(),
                "The publisher no longer lists any complete files Gauge recognizes."
            );
            if new.revision == prior.revision {
                ensure!(
                    serde_json::to_value(&new.files)? == serde_json::to_value(&prior.files)?,
                    "The file list changed at the same revision. Check the publisher’s page."
                );
                for (old, current) in [
                    (&prior.architecture, &new.architecture),
                    (&prior.source, &new.source),
                    (&prior.license, &new.license),
                ] {
                    ensure!(
                        old.is_none() || current == old,
                        "The publisher no longer confirms the same model details. The previous listing is unchanged."
                    );
                }
            }
        }
        // GitHub can designate a different release as latest even when it
        // was published earlier. Keep its actual publication time.
        Ok(())
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    #[serde(flatten)]
    record: Record,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    choices: Vec<choices::Choice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<String>,
}

impl Report {
    fn build(record: Record, catalog: &Catalog) -> Self {
        let choices = match &record.data {
            Data::Files(v) => choices::list(v, catalog),
            _ => Vec::new(),
        };
        let link = link(&record.data);
        Self {
            record,
            choices,
            link,
        }
    }
}

fn link(data: &Data) -> Option<String> {
    let url = match data {
        Data::Files(v) => format!("https://huggingface.co/{}/tree/{}", v.repo, v.revision),
        Data::Release(v) => format!("https://github.com/{}/releases", v.repo),
        Data::Projects(_) => return None,
    };
    super::source_link(&url).then_some(url)
}

pub fn contains_link(db: &History, url: &str) -> Result<bool> {
    Ok(Cache::read(db)?.contains_link(url))
}

fn check(
    db: &History,
    query: &Query,
    cancel: &AtomicBool,
    now: impl Fn() -> OffsetDateTime,
    get: impl FnOnce(Listing<'_>) -> Result<String>,
) -> Result<Report> {
    let reviewed = current(db)?.reviewed;
    let target = query.target(&reviewed)?;
    let mut cache = Cache::read(db)?;
    ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
    let result = cache.request(
        db,
        cancel,
        matches!(query, Query::Release { .. }),
        &now,
        || get(query.listing(target)),
    );
    ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
    let checked = now();
    let record = query.parse(target, &result?, checked)?;
    ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
    if matches!(query, Query::Search { .. }) {
        return Ok(Report::build(record, &reviewed.catalog));
    }
    if let Some(previous) = cache.take(query, target) {
        record.follows(&previous)?;
    }
    cache.insert(record);
    cache.save(db, cancel)?;
    let saved = cache
        .take(query, target)
        .context("Couldn’t read the new listing.")?;
    Ok(Report::build(saved, &reviewed.catalog))
}

/// A nonempty cancellation token is the caller’s explicit request to go online.
/// A local read never starts HTTP, even when there is no cached answer.
pub fn lookup(root: &Path, query: &Query, online: Option<&AtomicBool>) -> Result<Option<Report>> {
    if let Some(cancel) = online {
        let _lease = crate::session::lease(root)?;
        space_for_update(gauge_sensors::disk(root))?;
        let db = History::open(root)?;
        return check(&db, query, cancel, OffsetDateTime::now_utc, |listing| {
            publisher_data(cancel, listing)
        })
        .map(Some);
    }
    let db = History::open(root)?;
    let reviewed = current(&db)?.reviewed;
    let target = query.target(&reviewed)?;
    Ok(Cache::read(&db)?
        .take(query, target)
        .map(|r| Report::build(r, &reviewed.catalog)))
}

// Index refresh also reads GitHub. One refusal stops later optional fetches
// in that refresh and a release lookup reuses the same deadline after restart.
pub(super) fn index_requests<'a>(
    db: &'a History,
    cancel: &'a AtomicBool,
    get: impl Fn(&str, u64) -> Result<String> + 'a,
) -> Result<impl Fn(&str, u64) -> Result<String> + 'a> {
    let cache = std::cell::RefCell::new(Cache::read(db)?);
    Ok(move |url: &str, limit: u64| {
        cache
            .borrow_mut()
            .request(db, cancel, true, OffsetDateTime::now_utc, || {
                get(url, limit)
            })
    })
}

#[cfg(test)]
mod tests;
