//! A processor estimate can inform a decision without authorizing a file.
//! Hold the displayed listing fixed and check only its stated original.
use super::{Cache, Data, Query, Record, Report, current, shape, space_for_update};
use crate::{catalog::digest, history::History, plan::PROCESSOR_WORKSPACE};
use anyhow::{Context, Result, ensure};
use gauge_acquire::{Listing, publisher_data};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use time::OffsetDateTime;

const CHANGED: &str = "The file listing changed. Check the latest files again.";
const UNSUPPORTED: &str = "The published settings don’t confirm a memory estimate for these files. You can still compare download sizes.";

#[derive(Deserialize, PartialEq, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MemoryRequest {
    revision: String,
    source: String,
    checked_at: i64,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Memory {
    base_revision: String,
    checked_at: i64,
    cache_bytes_per_token: u64,
    workspace_bytes: u64,
}

impl Memory {
    pub(super) fn revision(&self) -> &str {
        &self.base_revision
    }

    pub(super) fn valid(&self, record: &Record) -> bool {
        record.memory_request().is_some()
            && digest(&self.base_revision, 40)
            && (4..=8_388_608).contains(&self.cache_bytes_per_token)
            && self.cache_bytes_per_token.is_multiple_of(4)
            && self.workspace_bytes == PROCESSOR_WORKSPACE
            && OffsetDateTime::from_unix_timestamp(self.checked_at / 1000)
                .is_ok_and(|at| (2000..=9998).contains(&at.year()))
    }
}

impl Record {
    fn memory_request(&self) -> Option<MemoryRequest> {
        let Data::Files(list) = &self.data else {
            return None;
        };
        list.dimensions?;
        if self.pinned || self.aliased || !self.confirmed.is_empty() {
            return None;
        }
        Some(MemoryRequest {
            revision: list.revision.clone(),
            source: list.source.clone()?,
            checked_at: self.checked_at,
        })
    }
}

impl Report {
    pub fn memory_request(&self) -> Result<MemoryRequest> {
        self.record.memory_request().context(UNSUPPORTED)
    }
}

#[derive(Deserialize)]
struct Original {
    id: String,
    sha: String,
    private: bool,
    disabled: bool,
    gated: bool,
    pipeline_tag: String,
    safetensors: Weights,
}

#[derive(Deserialize)]
struct Weights {
    total: u64,
    // Require a named total. Without flatten, Serde also accepts [total].
    #[serde(flatten)]
    _rest: std::collections::BTreeMap<String, serde::de::IgnoredAny>,
}

pub fn estimate(
    root: &Path,
    query: &Query,
    expected: &MemoryRequest,
    cancel: &AtomicBool,
) -> Result<Report> {
    let _lease = crate::session::lease(root)?;
    space_for_update(gauge_sensors::disk(root))?;
    check(
        &History::open(root)?,
        query,
        expected,
        cancel,
        OffsetDateTime::now_utc,
        |item| publisher_data(cancel, item),
    )
}

fn check(
    db: &History,
    query: &Query,
    expected: &MemoryRequest,
    cancel: &AtomicBool,
    now: impl Fn() -> OffsetDateTime,
    mut get: impl FnMut(Listing<'_>) -> Result<String>,
) -> Result<Report> {
    ensure!(matches!(query, Query::Files { .. }), CHANGED);
    let reviewed = current(db)?.reviewed;
    let target = query.target(&reviewed)?;
    let mut cache = Cache::read(db)?;
    let saved = cache.revisit(query, target).context(CHANGED)?;
    ensure!(saved.memory_request().as_ref() == Some(expected), CHANGED);
    let Data::Files(files) = &saved.data else {
        anyhow::bail!(CHANGED)
    };
    let size = files.dimensions.context(UNSUPPORTED)?;
    let arch = files.architecture.clone().context(UNSUPPORTED)?;
    let source = &expected.source;
    // A rate limit can commit the cache while either request is in flight.
    // Never remove the file listing or its earlier estimate before success.
    let active = || -> Result<()> {
        ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
        Ok(())
    };
    let mut request = |item: Listing<'_>| -> Result<String> {
        active()?;
        let body = cache.request(db, cancel, false, &now, || get(item));
        active()?;
        let body = body?;
        ensure!(
            body.len() <= 64 * 1024 && body.trim_start().starts_with('{'),
            UNSUPPORTED
        );
        Ok(body)
    };
    let metadata = request(Listing::HubBase(source))?;
    let original: Original = serde_json::from_str(&metadata).ok().context(UNSUPPORTED)?;
    ensure!(
        original.id == *source
            && digest(&original.sha, 40)
            && !original.private
            && !original.disabled
            && !original.gated
            && original.pipeline_tag == "text-generation"
            && original.safetensors.total == size.parameters,
        UNSUPPORTED
    );
    let config = request(Listing::HubConfig(source, &original.sha))?;
    let bytes = shape::cache_bytes(&config, &arch, size.parameters, size.context_limit)
        .context(UNSUPPORTED)?;
    let checked_at = (now().unix_timestamp_nanos() / 1_000_000) as i64;
    let mut record = cache.take(query, target).context(CHANGED)?;
    ensure!(
        checked_at >= record.checked_at
            && record
                .memory
                .as_ref()
                .is_none_or(|m| m.checked_at <= checked_at),
        "The last check is in the future. Check this computer’s clock."
    );
    ensure!(
        record
            .memory
            .as_ref()
            .is_none_or(|m| m.base_revision != original.sha || m.cache_bytes_per_token == bytes),
        "The original model changed at the same revision. The saved estimate is unchanged."
    );
    record.memory = Some(Memory {
        base_revision: original.sha,
        cache_bytes_per_token: bytes,
        workspace_bytes: PROCESSOR_WORKSPACE,
        checked_at,
    });
    ensure!(record.valid(), UNSUPPORTED);
    active()?;
    let record = cache.replace(db, query, target, record, cancel, None)?;
    Report::available(db, record, &reviewed.catalog)
}

#[cfg(test)]
mod tests;
