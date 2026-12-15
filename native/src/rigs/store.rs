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

fn active(archive: &mut Archive, catalog: &Catalog) {
    archive.reports.retain(|r| {
        catalog
            .get(&r.report.model)
            .is_ok_and(|m| m.identity() == r.report.identity)
    });
}

// Each project report still in the index must occur exactly once in its
// original role. Uniqueness across *both* sources is checked by validate.
fn trusted(next: &Archive, bundled: &Archive, catalog: &Catalog) -> bool {
    let Ok(day) = next.validate(catalog) else {
        return false;
    };
    let project = |r: &&super::Row| r.source == Source::Project;
    next.as_of >= bundled.as_of
        && day <= OffsetDateTime::now_utc().date()
        && next.reports.iter().filter(project).count()
            == bundled.reports.iter().filter(project).count()
        && bundled.reports.iter().filter(project).all(|seed| {
            next.reports
                .iter()
                .any(|row| row.source == Source::Project && row.report == seed.report)
        })
}

fn seeds(catalog: &Catalog) -> Result<Archive> {
    let mut bundled = Archive::bundled()?;
    active(&mut bundled, catalog);
    Ok(bundled)
}

// Keep the review date even while a clock correction makes a copy too
// new to display. Retired files are hidden without erasing other reports.
fn stored(db: &History) -> Result<Option<Stored>> {
    Ok(db
        .read_index(CACHE)?
        .and_then(|payload| parse::<Stored>(&payload, LIMIT + 128).ok())
        .filter(|s| digest(&s.revision, 40) && super::utc_day(&s.archive.as_of).is_ok()))
}

pub(super) fn current(db: &History, catalog: &Catalog) -> Result<(Archive, Option<String>)> {
    let bundled = seeds(catalog)?;
    if let Some(mut saved) = stored(db)? {
        active(&mut saved.archive, catalog);
        if trusted(&saved.archive, &bundled, catalog) {
            return Ok((saved.archive, Some(saved.revision)));
        }
    }
    Ok((bundled, None))
}

pub(crate) fn browse(db: &History, catalog: &Catalog, machine: &Machine) -> Result<Results> {
    let (archive, revision) = current(db, catalog)?;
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
    let previous = stored(db)?;
    let bundled = seeds(catalog)?;
    if let Some(saved) = &previous
        && saved.revision == revision
        && trusted(&saved.archive, &bundled, catalog)
    {
        return Ok(None);
    }
    let Ok(input) = get("rigs", LIMIT as u64) else {
        return Ok(None);
    };
    let Ok(archive) = parse::<Archive>(&input, LIMIT) else {
        return Ok(None);
    };
    if previous.is_some_and(|s| s.archive.as_of > archive.as_of)
        || !trusted(&archive, &bundled, catalog)
    {
        return Ok(None);
    }
    Ok(Some(serde_json::to_string(&Stored {
        revision: revision.to_owned(),
        archive,
    })?))
}
