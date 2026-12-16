//! Read-only input for a maintainer. Nothing here enters the app's index,
//! listing cache, or set of files authorized for a launch.
use super::{Data, Listing, OffsetDateTime, Query, Result, UNSUPPORTED, publisher_data, settings};
use crate::catalog::Catalog;
use anyhow::{Context, ensure};
use serde_json::{Value, json};
use std::sync::atomic::AtomicBool;

/// Read one pinned public listing and the settings of its stated original.
/// Only the maintainer example calls this. The desktop can look up pinned
/// revisions only for projects that are already in its reviewed index.
pub fn review_candidate(repo: &str, revision: &str, quant: &str) -> Result<Value> {
    let cancel = AtomicBool::default();
    inspect(repo, revision, quant, OffsetDateTime::now_utc(), |item| {
        publisher_data(&cancel, item)
    })
}

pub(super) fn inspect(
    repo: &str,
    revision: &str,
    quant: &str,
    now: OffsetDateTime,
    mut get: impl FnMut(Listing<'_>) -> Result<String>,
) -> Result<Value> {
    let request = Listing::HubRevision(repo, revision);
    request.validate()?;
    ensure!(
        crate::model::file_type(quant).is_some(),
        "Unsupported GGUF precision."
    );
    let query = Query::Revision {
        repo: repo.into(),
        revision: revision.into(),
    };
    let catalog = Catalog::bundled()?;
    let record = query.parse(repo, &get(request)?, now, &catalog)?;
    let Data::Files(list) = record.data else {
        anyhow::bail!("Expected a public file listing.")
    };
    let size = list.dimensions.context(UNSUPPORTED)?;
    ensure!(
        !record.aliased && record.confirmed.is_empty() && !list.ambiguous_quants().contains(quant),
        "Ambiguous files at this revision. Review the listing manually."
    );
    let file = list
        .files
        .iter()
        .find(|f| f.quant == quant)
        .context("No complete file at that precision.")?;
    let source = list.source.as_deref().context(UNSUPPORTED)?;
    let arch = list.architecture.as_deref().context(UNSUPPORTED)?;
    let config = settings(source, arch, size, get)?;
    // A base commit dates the configuration we checked. The publisher may
    // have converted a different version of those weights.
    Ok(json!({
        "purpose":"Metadata for review only. Check the license, GGUF directory, template and engine support.",
        "startedAt":record.checked_at,
        "listing":{
            "repo":repo, "revision":revision, "updated":list.updated, "source":list.source,
            "license":list.license, "licenseName":list.license_name,
            "quant":file.quant, "files":file.files,
            "architecture":list.architecture, "parameters":size.parameters
        },
        "settings":{
            "checkedRevision":config.revision, "layers":config.layers,
            "cacheBytesPerTokenF16":config.bytes, "contextLimit":size.context_limit,
            "sharedTableDifference":config.tied_embedding_parameters
        }
    }))
}
