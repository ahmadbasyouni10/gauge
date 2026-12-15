use super::{Archive, Catalog, History, LIMIT, Machine, Results, Source, parse};
use crate::catalog::digest;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

// Independent data in the same transaction. An older Gauge can keep reading
// the file index without needing a decoder for public reports.
pub(crate) const CACHE: &str = "rigs-v1";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    revision: String,
    archive: Archive,
}

fn trusted(next: &Archive, prior: &Archive, bundled: &Archive, catalog: &Catalog) -> bool {
    let Ok(day) = next.validate(catalog) else {
        return false;
    };
    next.as_of >= prior.as_of
        && day <= OffsetDateTime::now_utc().date()
        && next
            .reports
            .iter()
            .filter(|r| r.source == Source::Project)
            .all(|candidate| {
                bundled
                    .reports
                    .iter()
                    .any(|seed| seed.source == Source::Project && seed.report == candidate.report)
            })
}

pub(super) fn current(db: &History, catalog: &Catalog) -> Result<(Archive, Option<String>)> {
    let bundled = Archive::bundled()?;
    if let Some(payload) = db.read_index(CACHE)?
        && let Ok(saved) = parse::<Stored>(&payload, LIMIT + 128)
        && digest(&saved.revision, 40)
        && trusted(&saved.archive, &bundled, &bundled, catalog)
    {
        return Ok((saved.archive, Some(saved.revision)));
    }
    Ok((bundled, None))
}

pub(crate) fn browse(db: &History, catalog: &Catalog, machine: &Machine) -> Result<Results> {
    let (mut archive, revision) = current(db, catalog)?;
    // A newer reviewed index can retire a file in our bundled copy.
    archive.reports.retain(|r| {
        catalog
            .get(&r.report.model)
            .is_ok_and(|m| m.identity() == r.report.identity)
    });
    Ok(archive.compare(machine, revision))
}

// An unavailable optional file cannot discard the previous set or veto a
// valid model index. Retry it on the next explicit check, even at the same SHA.
pub(crate) fn update(
    db: &History,
    catalog: &Catalog,
    revision: &str,
    get: impl FnOnce(&str, u64) -> Result<String>,
) -> Result<Option<String>> {
    let (previous, old_revision) = current(db, catalog)?;
    if old_revision.as_deref() == Some(revision) {
        return Ok(None);
    }
    let Ok(input) = get("rigs", LIMIT as u64) else {
        return Ok(None);
    };
    let Ok(archive) = parse::<Archive>(&input, LIMIT) else {
        return Ok(None);
    };
    if !trusted(&archive, &previous, &Archive::bundled()?, catalog) {
        return Ok(None);
    }
    Ok(Some(serde_json::to_string(&Stored {
        revision: revision.to_owned(),
        archive,
    })?))
}
