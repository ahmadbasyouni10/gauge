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
mod estimate;
pub use estimate::{MemoryRequest, estimate, review_candidate};
mod projects;
mod retained;
mod shape;
use cache::Cache;
use projects::{Project, Release};
pub(crate) use retained::{for_comparison, remember, verified};

const CLOCK_SKEW: Duration = Duration::minutes(10);

fn millis(at: OffsetDateTime) -> i64 {
    (at.unix_timestamp_nanos() / 1_000_000) as i64
}

// A fast PC can leave a successful check far in the future. Reject small
// backward steps and clocks still behind the review on disk. This exception
// applies only to the local check time, never to publisher dates.
fn check_clock(previous: i64, checked_at: i64, catalog: &Catalog) -> Result<()> {
    let until = checked_at + CLOCK_SKEW.whole_milliseconds() as i64;
    ensure!(
        previous <= checked_at || (previous > until && millis(date(&catalog.as_of)?) <= until),
        "The last check is in the future. Check this computer’s clock."
    );
    Ok(())
}

#[derive(Deserialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Query {
    #[serde(deserialize_with = "no_arguments")]
    Trending,
    #[serde(deserialize_with = "no_arguments")]
    Recent,
    Search {
        text: String,
    },
    Files {
        repo: String,
    },
    Revision {
        repo: String,
        revision: String,
    },
    Release {
        tool: String,
        repo: Option<String>,
    },
}

// Serde ignores extra fields on internally tagged unit variants by default.
// Neither public feed takes a search term, path or repository.
fn no_arguments<'de, D: serde::Deserializer<'de>>(input: D) -> Result<(), D::Error> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Empty {}
    Empty::deserialize(input).map(|_| ())
}

impl Query {
    fn target<'a>(&'a self, reviewed: &'a Reviewed) -> Result<&'a str> {
        // A case mismatch on the Hub often yields a redirect. Use a known
        // spelling only if the reviewed catalog identifies exactly one.
        let spelling = |project: &'a str| {
            let mut known = reviewed
                .catalog
                .models
                .iter()
                .map(|m| m.repo.as_str())
                .filter(|name| name.eq_ignore_ascii_case(project));
            match known.next() {
                Some(name) if known.all(|other| other == name) => name,
                _ => project,
            }
        };
        let target = match self {
            Self::Trending | Self::Recent => "",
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
                spelling(project)
            }
            Self::Revision { repo, revision } => {
                let repo = spelling(repo);
                ensure!(
                    reviewed
                        .catalog
                        .models
                        .iter()
                        .any(|m| m.repo == repo && &m.revision == revision),
                    "This revision is no longer in the reviewed index. Reopen Explore to see the current file."
                );
                repo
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

    fn listing<'a>(&'a self, target: &'a str) -> Listing<'a> {
        match self {
            Self::Trending => Listing::HubTrending,
            Self::Recent => Listing::HubRecent,
            Self::Search { .. } => Listing::HubSearch(target),
            Self::Files { .. } => Listing::HubFiles(target),
            Self::Revision { revision, .. } => Listing::HubRevision(target, revision),
            Self::Release { .. } => Listing::GitHubRelease(target),
        }
    }

    fn parse(
        &self,
        target: &str,
        body: &str,
        now: OffsetDateTime,
        catalog: &Catalog,
    ) -> Result<Record> {
        let until = now.saturating_add(CLOCK_SKEW);
        let mut confirmed = Vec::new();
        let mut aliased = false;
        let data = match self {
            Self::Trending | Self::Recent | Self::Search { .. } => {
                let recent = matches!(self, Self::Recent);
                let hits = projects::projects(body, until, recent)?;
                ensure!(
                    matches!(self, Self::Search { .. }) || !hits.is_empty(),
                    "No public text models could be verified on this list."
                );
                ensure!(
                    !recent || projects::creation_order(&hits),
                    "Hugging Face did not return repositories in creation order."
                );
                Data::Projects(hits)
            }
            Self::Files { .. } | Self::Revision { .. } => {
                let (listing, extra, identical) = hub::observe(target, body, &catalog.models)?;
                if let Self::Revision { revision, .. } = self {
                    ensure!(
                        listing.revision == *revision,
                        "Hugging Face returned a different revision."
                    );
                }
                confirmed = extra;
                aliased = identical;
                Data::Files(Box::new(listing))
            }
            Self::Release { .. } => Data::Release(projects::release(target, body, until)?),
        };
        let result = Record {
            memory: None,
            confirmed,
            aliased,
            pinned: matches!(self, Self::Revision { .. }),
            data,
            checked_at: millis(now),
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
    Files(Box<HubFiles>),
    Release(Release),
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    memory: Option<estimate::Memory>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    confirmed: Vec<String>,
    // Older confirmations prove the reviewed paths, but not why the
    // corresponding group was excluded. Keep those display-only.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    aliased: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pinned: bool,
    checked_at: i64,
    data: Data,
}

// Read each observation independently. A newer reader may have written an
// unsupported field into one row of a shared cache. Keep that row for it,
// without letting it supply a link, a fallback, a choice or a verification.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Saved {
    Current(Box<Record>),
    Opaque(serde_json::Value),
}

impl Saved {
    fn record(&self) -> Option<&Record> {
        match self {
            Self::Current(r) => Some(r),
            Self::Opaque(_) => None,
        }
    }

    fn into_record(self) -> Option<Record> {
        match self {
            Self::Current(r) => Some(*r),
            Self::Opaque(_) => None,
        }
    }

    fn keep(&mut self, usable: impl FnOnce(&mut Record) -> bool) -> bool {
        match self {
            Self::Current(r) => usable(r),
            // A repeated key can make a row fail strict decoding. Never
            // normalize it into an accepted record on the next write.
            Self::Opaque(v) => {
                v.is_object() && serde_json::from_value::<Record>(v.clone()).is_err()
            }
        }
    }
}

#[derive(Default)]
struct Withdrawals {
    groups: std::collections::HashSet<String>,
    split: bool,
}

impl Withdrawals {
    fn observe(&mut self, list: &HubFiles) {
        let ambiguous = list.ambiguous_quants();
        self.split |= list.conflicting_splits.is_some();
        self.groups.extend(list.conflicts.iter().cloned());
        for file in &list.files {
            if ambiguous.contains(file.quant.as_str()) {
                self.groups
                    .insert(hub::group_fingerprint(&file.quant, &file.files));
            }
        }
    }
}

impl Record {
    // Never copy fresh files or a new check time into a separate observation.
    // A newly ambiguous precision must still stop being offered everywhere.
    fn withdraw(&mut self, blocked: &Withdrawals) -> bool {
        if !blocked.split && blocked.groups.is_empty() {
            return false;
        }
        let Data::Files(old) = &mut self.data else {
            return false;
        };
        let already_ambiguous: std::collections::HashSet<_> = old
            .ambiguous_quants()
            .into_iter()
            .map(str::to_owned)
            .collect();
        let mut changed = false;
        for file in &mut old.files {
            if !already_ambiguous.contains(&file.quant)
                && blocked
                    .groups
                    .contains(&hub::group_fingerprint(&file.quant, &file.files))
            {
                file.ambiguous_quant = true;
                changed = true;
            }
        }
        if blocked.split && old.dimensions.is_some() {
            changed = true;
        }
        if changed {
            // The original-model estimate requires one unambiguous series.
            old.dimensions = None;
            self.memory = None;
        }
        changed
    }

    // Older parsers could keep a draft model alongside the actual weights.
    // Keep the other rows and the check time when reopening such a listing.
    fn usable(&mut self) -> bool {
        if self.memory.as_ref().is_some_and(|m| !m.valid(self)) {
            self.memory = None;
        }
        match &mut self.data {
            Data::Projects(items) => items.retain(|p| !hub::sidecar_repo(&p.repo)),
            Data::Files(list) => {
                if hub::sidecar_repo(&list.repo) {
                    list.files.clear();
                    list.conflicts.clear();
                    list.conflicting_splits = None;
                    list.unmatched_splits = None;
                    list.unmatched_quants.clear();
                    self.confirmed.clear();
                    self.aliased = false;
                } else {
                    list.files.retain(|f| !hub::draft_parts(&f.files));
                }
            }
            Data::Release(_) => {}
        }
        self.valid()
    }

    fn valid(&self) -> bool {
        if self.memory.as_ref().is_some_and(|m| !m.valid(self)) {
            return false;
        }
        let Ok(when) = OffsetDateTime::from_unix_timestamp(self.checked_at / 1000) else {
            return false;
        };
        if !(2000..=9998).contains(&when.year()) {
            return false;
        }
        let until = when + CLOCK_SKEW + Duration::SECOND;
        let no_file_flags = !self.pinned && !self.aliased && self.confirmed.is_empty();
        match &self.data {
            Data::Projects(s) => no_file_flags && s.len() <= 48 && s.iter().all(|p| p.valid(until)),
            Data::Files(list) => {
                list.validate().is_ok()
                    && (list.excluded.is_none() || self.confirmed.is_empty())
                    && !list.files.iter().any(|f| list.hides_group(f))
                    && date(&list.updated).is_ok_and(|d| d <= until)
                    && (!self.aliased || self.confirmed.len() == 1)
                    && list.files.len() + self.confirmed.len() <= 128
                    && self.confirmed.iter().all(|id| {
                        id.len() < 128 * 65 && id.split('.').all(|h| crate::catalog::digest(h, 64))
                    })
            }
            Data::Release(r) => no_file_flags && r.valid(until),
        }
    }

    fn matches(&self, query: &Query, target: &str) -> bool {
        match (&self.data, query) {
            (Data::Projects(v), Query::Trending) => {
                !v.is_empty() && v.iter().all(|p| p.created.is_none())
            }
            (Data::Projects(v), Query::Recent) => projects::creation_order(v),
            (Data::Files(v), Query::Files { .. }) => !self.pinned && v.repo == target,
            (Data::Files(v), Query::Revision { revision, .. }) => {
                self.pinned && v.repo == target && &v.revision == revision
            }
            (Data::Release(v), Query::Release { .. }) => v.repo == target,
            _ => false,
        }
    }

    fn follows(&self, old: &Self, catalog: &Catalog) -> Result<()> {
        check_clock(old.checked_at, self.checked_at, catalog)?;
        if let (Data::Files(new), Data::Files(prior)) = (&self.data, &old.data) {
            ensure!(
                date(&new.updated)? >= date(&prior.updated)?,
                "Hugging Face returned an older revision."
            );
            ensure!(
                !new.files.is_empty()
                    || !self.confirmed.is_empty()
                    || (new.revision == prior.revision && !new.conflicts.is_empty())
                    || (prior.files.is_empty() && old.confirmed.is_empty()),
                "The publisher no longer lists any complete files Gauge recognizes."
            );
            if new.revision == prior.revision {
                let retained = |proof: &String| {
                    catalog
                        .models
                        .iter()
                        .find(|m| m.repo == prior.repo && hub::confirmation(m) == *proof)
                        .is_none_or(|m| {
                            self.confirmed.contains(proof)
                                && (!old.aliased || self.aliased || m.revision != prior.revision)
                        })
                };
                ensure!(
                    new.preserves_files(prior) && old.confirmed.iter().all(retained),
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
        // GitHub can designate an older release as latest. For Qwen Code
        // we instead compare publication dates on a bounded page, where a
        // stale response must not replace a newer CLI observation.
        if let (Data::Release(new), Data::Release(prior)) = (&self.data, &old.data)
            && let (Some(a), Some(b)) = (new.cli_order(), prior.cli_order())
        {
            ensure!(a >= b, "GitHub returned an older Qwen Code CLI release.");
        }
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
    #[serde(skip_serializing_if = "Option::is_none")]
    settings_link: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cli_window: Option<usize>,
}

impl Report {
    fn available(db: &History, record: Record, catalog: &Catalog) -> Result<Self> {
        let mut report = Self::build(record, catalog);
        if let Data::Files(list) = &report.record.data
            && report
                .choices
                .iter()
                .any(|c| matches!(c, choices::Choice::Additional { .. }))
        {
            // Another publisher or a surviving sibling can still list
            // retired bytes. Only a new review can offer those bytes again.
            let withdrawn = retained::withdrawn(db)?;
            let (_, bindings) = db.catalog_with_bindings()?;
            for (choice, file) in report.choices.iter_mut().zip(&list.files) {
                if let choices::Choice::Additional { id } = choice
                    && (withdrawn.contains(id) || bindings.has_reviewed_part(&file.files))
                {
                    *choice = choices::Choice::Listed;
                }
            }
        }
        Ok(report)
    }

    fn build(mut record: Record, catalog: &Catalog) -> Self {
        record.memory = record.memory.map(estimate::Memory::for_report);
        if let Some(list) = choices::with_anchor(&record, catalog) {
            record.data = Data::Files(Box::new(list));
            record.confirmed.clear();
        }
        record.aliased = false;
        let choices = match &mut record.data {
            Data::Files(v) => {
                // Conflict fingerprints are cache evidence, not publisher files.
                v.conflicts.clear();
                let mut choices = choices::list(v, catalog);
                // Only show the reviewed pairing. Never let an alias teach
                // Gauge a new filename convention or an alternative layout.
                for proof in std::mem::take(&mut record.confirmed) {
                    if let Some(m) = catalog.models.iter().find(|m| {
                        m.repo == v.repo
                            && !hub::draft_parts(&m.files)
                            && hub::confirmation(m) == proof
                    }) {
                        v.files.push(hub::HubFile {
                            quant: m.quant.clone(),
                            files: m.files.clone(),
                            ambiguous_quant: false,
                        });
                        choices.push(choices::Choice::Indexed { id: m.id.clone() });
                    }
                }
                choices
            }
            _ => Vec::new(),
        };
        let link = link(&record.data);
        let settings_link = record.settings_link();
        let cli_window = match &record.data {
            Data::Release(row) => Listing::GitHubRelease(&row.repo).qwen_code_window(),
            _ => None,
        };
        Self {
            record,
            choices,
            link,
            settings_link,
            cli_window,
        }
    }
}

impl Record {
    fn settings_link(&self) -> Option<String> {
        let Data::Files(files) = &self.data else {
            return None;
        };
        let source = files.source.as_deref()?;
        let revision = self.memory.as_ref()?.revision();
        let url = format!("https://huggingface.co/{source}/blob/{revision}/config.json");
        super::source_link(&url).then_some(url)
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
    let mut record = query.parse(target, &result?, checked, &reviewed.catalog)?;
    ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
    if matches!(query, Query::Search { .. }) {
        return Ok(Report::build(record, &reviewed.catalog));
    }
    if let Some(previous) = cache.saved(db, query, target)? {
        record.follows(&previous, &reviewed.catalog)?;
        if let (Data::Files(old), Data::Files(new)) = (&previous.data, &record.data)
            && old.revision == new.revision
        {
            // The file list was rechecked. The original config was not.
            record.memory = previous.memory.filter(|m| m.valid(&record));
        }
    }
    let retained = cache.check_update(db, &record, &reviewed.catalog)?;
    let saved = cache.replace(db, query, target, record, cancel, retained)?;
    Report::available(db, saved, &reviewed.catalog)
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
    Cache::read(&db)?
        .saved(&db, query, target)?
        .map(|r| Report::available(&db, r, &reviewed.catalog))
        .transpose()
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
