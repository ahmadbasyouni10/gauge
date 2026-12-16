use super::{CLOCK_SKEW, Cache, Data, HubFiles, Record, millis};
use crate::{
    catalog::{Bindings, Catalog, Part, Variant},
    history::History,
    index::hub::{self, HubFile},
};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use time::OffsetDateTime;

#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum Choice {
    Indexed { id: String },
    Additional { id: String },
    Listed,
}

pub(super) fn same(file: &HubFile, model: &Variant) -> bool {
    model.quant == file.quant
        && file.files.len() == model.files.len()
        && file.files.iter().zip(&model.files).all(|(part, pin)| {
            part.sha256 == pin.sha256 && part.bytes == pin.bytes && part.source == pin.source
        })
}

// Preserve the exact path for downloading. Only the precision label can
// vary in case, and only the last separator can switch between '-' and '.'.
fn stem<'a>(part: &'a Part, quant: &str) -> Option<&'a str> {
    if part.source != part.name || crate::model::file_type(quant).is_none() {
        return None;
    }
    let (stem, label) = part.source.strip_suffix(".gguf")?.rsplit_once(['-', '.'])?;
    label.eq_ignore_ascii_case(quant).then_some(stem)
}

// Rebuild a working copy at both display and selection time. The raw
// observation stays unchanged for future comparisons of the same revision.
pub(super) fn with_anchor(record: &Record, catalog: &Catalog) -> Option<HubFiles> {
    let (true, Data::Files(list), [proof]) = (record.aliased, &record.data, &record.confirmed[..])
    else {
        return None;
    };
    let model = catalog.models.iter().find(|m| {
        m.repo == list.repo
            && m.revision == list.revision
            && m.files.len() == 1
            && stem(&m.files[0], &m.quant).is_some()
            && hub::confirmation(m) == *proof
    })?;
    if list.files.iter().any(|f| f.quant == model.quant) {
        return None;
    }
    let mut list = list.as_ref().clone();
    list.files.push(HubFile {
        quant: model.quant.clone(),
        files: model.files.clone(),
        ambiguous_quant: false,
    });
    list.validate().ok()?;
    Some(list)
}

fn same_layout(a: &Variant, b: &Variant) -> bool {
    a.source == b.source
        && a.architecture == b.architecture
        && a.layers == b.layers
        && a.kv_bytes == b.kv_bytes
        && a.experts == b.experts
        && a.license == b.license
        && a.family == b.family
}

pub(super) fn same_choice(a: &Variant, b: &Variant) -> bool {
    let ([x], [y]) = (&a.files[..], &b.files[..]) else {
        return false;
    };
    a.id == b.id
        && a.repo == b.repo
        && a.revision == b.revision
        && a.quant == b.quant
        && same_layout(a, b)
        && x.name == y.name
        && x.source == y.source
        && x.bytes == y.bytes
        && x.sha256 == y.sha256
}

// Only the precision and its bytes may change. A new project, layout or
// revision can be browsed without granting it the reviewed file's settings.
fn additional(list: &HubFiles, file: &HubFile, base: &Variant) -> Option<Variant> {
    let [pin] = &base.files[..] else {
        return None;
    };
    let [part] = &file.files[..] else {
        return None;
    };
    if list.repo != base.repo
        || list.revision != base.revision
        || list.source.as_ref()? != &base.source
        || list.architecture.as_ref()? != &base.architecture
        // The shared "other" marker cannot identify a custom license.
        || base.license.eq_ignore_ascii_case("other")
        || list.license.as_ref()? != &base.license
        || stem(pin, &base.quant)? != stem(part, &file.quant)?
    {
        return None;
    }
    Some(Variant {
        id: id(part),
        updated: list.updated.clone(),
        quant: file.quant.clone(),
        files: file.files.clone(),
        ..base.clone()
    })
}

pub(super) fn id(part: &Part) -> String {
    format!("hub-{:.24}", part.sha256)
}

pub(super) fn anchor<'a>(list: &HubFiles, catalog: &'a Catalog) -> Option<&'a Variant> {
    let mut matches = catalog
        .models
        .iter()
        .filter(|m| m.repo == list.repo && m.revision == list.revision && m.files.len() == 1);
    // A partial listing can omit one of the reviewed precisions. Never let
    // catalog order decide which conflicting layout another file inherits.
    let first = matches.next()?;
    let name = stem(&first.files[0], &first.quant)?;
    let mut anchor = list.files.iter().any(|f| same(f, first)).then_some(first);
    for m in matches {
        if !same_layout(m, first) || stem(&m.files[0], &m.quant)? != name {
            return None;
        }
        if anchor.is_none() && list.files.iter().any(|f| same(f, m)) {
            anchor = Some(m);
        }
    }
    anchor
}

pub(super) fn candidates<'a>(
    list: &'a HubFiles,
    catalog: &'a Catalog,
) -> impl Iterator<Item = Option<Variant>> + 'a {
    let anchor = anchor(list, catalog);
    let ambiguous = list.ambiguous_quants();
    let known = catalog
        .models
        .iter()
        .flat_map(|m| &m.files)
        .map(|p| &p.sha256)
        .collect::<HashSet<_>>();
    list.files.iter().map(move |f| {
        if ambiguous.contains(f.quant.as_str()) {
            return None;
        }
        let m = additional(list, f, anchor?)?;
        let part = &m.files[0];
        if known.contains(&part.sha256)
            || catalog.models.iter().any(|other| {
                other.id == m.id
                    || (other.source == m.source && other.quant == m.quant)
                    || other
                        .files
                        .iter()
                        .any(|p| p.name.eq_ignore_ascii_case(&part.name))
            })
        {
            return None;
        }
        Some(m)
    })
}

pub(super) fn list(files: &HubFiles, catalog: &Catalog) -> Vec<Choice> {
    let by_first_hash = catalog
        .models
        .iter()
        .filter(|m| m.repo == files.repo)
        .map(|m| (&m.files[0].sha256, m))
        .collect::<HashMap<_, _>>();
    files
        .files
        .iter()
        .zip(candidates(files, catalog))
        .map(|(file, candidate)| {
            if let Some(model) = by_first_hash.get(&file.files[0].sha256)
                && same(file, model)
            {
                return Choice::Indexed {
                    id: model.id.clone(),
                };
            }
            match candidate {
                Some(m) => Choice::Additional { id: m.id },
                None => Choice::Listed,
            }
        })
        .collect()
}

pub(super) fn check_additional(bindings: &Bindings, model: &Variant) -> Result<()> {
    ensure!(
        !bindings.has_reviewed_part(&model.files),
        "The review for this file changed. Choose a file in Explore again."
    );
    Ok(())
}

pub(in crate::index) fn include(
    db: &History,
    catalog: &mut Catalog,
    bindings: &Bindings,
    selected: Option<&str>,
) -> Result<Option<i64>> {
    let Some(id) = selected.filter(|id| id.starts_with("hub-")) else {
        return Ok(None);
    };
    include_at(db, catalog, bindings, id, OffsetDateTime::now_utc()).map(Some)
}

pub(super) fn include_at(
    db: &History,
    catalog: &mut Catalog,
    bindings: &Bindings,
    id: &str,
    now: OffsetDateTime,
) -> Result<i64> {
    ensure!(
        catalog.get(id).is_err(),
        "The file ID is ambiguous. Choose the file again."
    );
    let listings = Cache::read(db)?.files(catalog);
    let proof = super::retained::proofs(db, catalog)?;
    ensure!(
        !proof.withdrawn.contains(id),
        "The publisher lists more than one file at this precision. Choose another file."
    );
    let (checked, candidate) = {
        // The same artifact can appear in a pinned response, the latest
        // listing and the user's verified copy. Accept exact agreement only.
        let mut matching = listings
            .iter()
            .flat_map(|(at, files)| candidates(files, catalog).flatten().map(move |m| (*at, m)))
            .chain(proof.models)
            .filter(|(_, m)| m.id == id);
        let (mut checked, first) = matching.next().context(
            "Check this file on Hugging Face again. Its listing or reviewed revision changed.",
        )?;
        let until = millis(now.saturating_add(CLOCK_SKEW));
        for (when, other) in matching {
            ensure!(
                same_choice(&first, &other),
                "Conflicting listings for this file. Choose another precision."
            );
            // An agreeing pin or receipt can still carry the old PC clock.
            // Prefer the latest plausible check without redating any proof.
            checked = std::cmp::max_by_key(checked, when, |&at| (at <= until, at));
        }
        (checked, first)
    };
    check_additional(bindings, &candidate)?;
    catalog.models.push(candidate);
    catalog.validate()?;
    Ok(checked)
}
