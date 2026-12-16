//! A processor estimate can inform a decision without authorizing a file.
//! Hold the displayed listing fixed and check only its stated original.
use super::{
    CLOCK_SKEW, Cache, Data, Query, Record, Report, check_clock, current, date, millis, shape,
    space_for_update,
};
use crate::index::hub::Dimensions;
use crate::{catalog::digest, history::History, plan::PROCESSOR_WORKSPACE};
use anyhow::{Context, Result, ensure};
use gauge_acquire::{Listing, publisher_data};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use time::OffsetDateTime;

mod review;
pub use review::review_candidate;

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tied_embedding_parameters: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tied_listing: Option<String>,
}

// This is only a preflight. A shared vocabulary needs at least two tokens
// and cannot account for all of a model's parameters.
fn possible_embedding(arch: &str, parameters: u64, extra: u64) -> bool {
    arch == "qwen3" && (2..parameters).contains(&extra)
}

impl Memory {
    pub(super) fn revision(&self) -> &str {
        &self.base_revision
    }

    // Detect a damaged or misplaced exception on disk. A listing can regain
    // missing files at the same revision and keep the original check date.
    fn binding(&self, record: &Record) -> Result<Option<String>> {
        let Some(extra) = self.tied_embedding_parameters else {
            return Ok(None);
        };
        let Data::Files(files) = &record.data else {
            anyhow::bail!(UNSUPPORTED)
        };
        let size = files.dimensions.context(UNSUPPORTED)?;
        let arch = files.architecture.as_deref().context(UNSUPPORTED)?;
        ensure!(
            possible_embedding(arch, size.parameters, extra),
            UNSUPPORTED
        );
        let value = serde_json::to_vec(&(
            &files.repo,
            &files.revision,
            &files.source,
            arch,
            size.parameters,
            size.context_limit,
            &self.base_revision,
            self.checked_at,
            self.cache_bytes_per_token,
            extra,
        ))?;
        Ok(Some(format!("{:x}", Sha256::digest(value))))
    }

    pub(super) fn for_report(mut self) -> Self {
        self.tied_listing = None;
        self
    }

    pub(super) fn valid(&self, record: &Record) -> bool {
        record.memory_request().is_some()
            && digest(&self.base_revision, 40)
            && (4..=8_388_608).contains(&self.cache_bytes_per_token)
            && self.cache_bytes_per_token.is_multiple_of(4)
            && self.workspace_bytes == PROCESSOR_WORKSPACE
            && self
                .binding(record)
                .is_ok_and(|key| key == self.tied_listing)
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
    #[serde(rename = "modelId")]
    model_id: Option<String>,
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
    #[serde(default, deserialize_with = "shape::present")]
    parameters: Option<FloatCounts>,
    // Require a named total. Without flatten, Serde also accepts [total].
    #[serde(flatten)]
    _rest: std::collections::BTreeMap<String, serde::de::IgnoredAny>,
}

// When the Hub also breaks down the total by dtype, check every count
// without losing duplicate keys to a map.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "UPPERCASE")]
struct FloatCounts {
    bf16: u64,
    f16: u64,
    f32: u64,
    #[serde(flatten)]
    other: std::collections::BTreeMap<String, serde::de::IgnoredAny>,
}

impl Weights {
    fn tied_embedding(&self, arch: &str, parameters: u64) -> Result<Option<u64>> {
        let extra = self.total.checked_sub(parameters).context(UNSUPPORTED)?;
        if let Some(counts) = &self.parameters {
            let sum = u128::from(counts.bf16) + u128::from(counts.f16) + u128::from(counts.f32);
            ensure!(
                counts.other.is_empty() && sum == u128::from(self.total),
                UNSUPPORTED
            );
        }
        if extra == 0 {
            return Ok(None);
        }
        ensure!(possible_embedding(arch, parameters, extra), UNSUPPORTED);
        Ok(Some(extra))
    }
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
    let updated = date(&files.updated)?;
    // A rate limit can commit the cache while either request is in flight.
    // Never remove the file listing or its earlier estimate before success.
    let active = || -> Result<()> {
        ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
        Ok(())
    };
    let Settings {
        revision,
        bytes,
        tied_embedding_parameters,
        ..
    } = settings(&expected.source, &arch, size, |item| {
        active()?;
        let body = cache.request(db, cancel, false, &now, || get(item));
        active()?;
        body
    })?;
    let checked = now();
    let checked_at = millis(checked);
    let mut record = cache.take(query, target).context(CHANGED)?;
    ensure!(
        updated <= checked.saturating_add(CLOCK_SKEW),
        "The file listing is dated in the future. Check this computer’s clock."
    );
    check_clock(record.checked_at, checked_at, &reviewed.catalog)?;
    if let Some(prior) = &record.memory {
        check_clock(prior.checked_at, checked_at, &reviewed.catalog)?;
        ensure!(
            prior.revision() != revision
                || (prior.cache_bytes_per_token == bytes
                    && prior.tied_embedding_parameters == tied_embedding_parameters),
            "The original model changed at the same revision. The saved estimate is unchanged."
        );
    }
    let mut memory = Memory {
        base_revision: revision,
        cache_bytes_per_token: bytes,
        workspace_bytes: PROCESSOR_WORKSPACE,
        tied_embedding_parameters,
        tied_listing: None,
        checked_at,
    };
    memory.tied_listing = memory.binding(&record)?;
    record.memory = Some(memory);
    ensure!(record.valid(), UNSUPPORTED);
    active()?;
    let record = cache.replace(db, query, target, record, cancel, None)?;
    Report::available(db, record, &reviewed.catalog)
}

struct Settings {
    revision: String,
    layers: u16,
    bytes: u64,
    tied_embedding_parameters: Option<u64>,
}

fn settings(
    source: &str,
    arch: &str,
    size: Dimensions,
    mut get: impl FnMut(Listing<'_>) -> Result<String>,
) -> Result<Settings> {
    let mut request = |item: Listing<'_>| -> Result<String> {
        let body = get(item)?;
        ensure!(
            body.len() <= 64 * 1024 && body.trim_start().starts_with('{'),
            UNSUPPORTED
        );
        Ok(body)
    };
    let metadata = request(Listing::HubBase(source))?;
    let original: Original = serde_json::from_str(&metadata).ok().context(UNSUPPORTED)?;
    ensure!(
        original.id == source
            && original.model_id.as_deref().is_none_or(|id| id == source)
            && digest(&original.sha, 40)
            && !original.private
            && !original.disabled
            && !original.gated
            && original.pipeline_tag == "text-generation",
        UNSUPPORTED
    );
    let tied_embedding_parameters = original.safetensors.tied_embedding(arch, size.parameters)?;
    let config = request(Listing::HubConfig(source, &original.sha))?;
    let (layers, bytes) = shape::cache_layout(
        &config,
        arch,
        size.parameters,
        size.context_limit,
        tied_embedding_parameters,
    )
    .context(UNSUPPORTED)?;
    Ok(Settings {
        revision: original.sha,
        layers,
        bytes,
        tied_embedding_parameters,
    })
}

#[cfg(test)]
mod tests;
