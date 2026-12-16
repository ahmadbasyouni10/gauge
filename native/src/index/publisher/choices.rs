use super::{Cache, HubFiles};
use crate::{
    catalog::{Catalog, Variant},
    history::History,
    index::hub::HubFile,
};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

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

// Only the precision and its bytes may change. A new project, layout or
// revision can be browsed without granting it the reviewed file's settings.
fn additional(list: &HubFiles, file: &HubFile, base: &Variant) -> Option<Variant> {
    let [pin] = &base.files[..] else {
        return None;
    };
    let [part] = &file.files[..] else {
        return None;
    };
    let stem = pin
        .source
        .strip_suffix(".gguf")?
        .strip_suffix(&base.quant)?
        .strip_suffix('-')?;
    if list.repo != base.repo
        || list.revision != base.revision
        || list.source.as_ref()? != &base.source
        || list.architecture.as_ref()? != &base.architecture
        || list.license.as_ref()? != &base.license
        || pin.name != pin.source
        || part.name != part.source
        || part.source != format!("{stem}-{}.gguf", file.quant)
        || crate::model::file_type(&file.quant).is_none()
    {
        return None;
    }
    Some(Variant {
        id: format!("hub-{}", part.sha256.get(..24)?),
        updated: list.updated.clone(),
        quant: file.quant.clone(),
        files: file.files.clone(),
        ..base.clone()
    })
}

pub(super) fn anchor<'a>(list: &HubFiles, catalog: &'a Catalog) -> Option<&'a Variant> {
    let mut matches = catalog
        .models
        .iter()
        .filter(|m| m.repo == list.repo && m.revision == list.revision && m.files.len() == 1);
    // A partial listing can omit one of the reviewed precisions. Never let
    // catalog order decide which conflicting layout another file inherits.
    let first = matches.next()?;
    let mut anchor = list.files.iter().any(|f| same(f, first)).then_some(first);
    for m in matches {
        if m.source != first.source
            || m.architecture != first.architecture
            || m.layers != first.layers
            || m.kv_bytes != first.kv_bytes
            || m.experts != first.experts
            || m.license != first.license
            || m.family != first.family
        {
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
    let mut counts = HashMap::new();
    for file in &list.files {
        *counts.entry(&file.quant).or_insert(0) += 1;
    }
    let known = catalog
        .models
        .iter()
        .flat_map(|m| &m.files)
        .map(|p| &p.sha256)
        .collect::<HashSet<_>>();
    list.files.iter().map(move |f| {
        if counts[&f.quant] != 1 {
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

pub(in crate::index) fn include(
    db: &History,
    catalog: &mut Catalog,
    selected: Option<&str>,
) -> Result<Option<i64>> {
    let Some(id) = selected.filter(|id| id.starts_with("hub-")) else {
        return Ok(None);
    };
    ensure!(
        catalog.get(id).is_err(),
        "The file ID is ambiguous. Choose the file again."
    );
    let cache = Cache::read(db)?;
    let (checked, candidate) = {
        // The same artifact can appear in a pinned response, the latest
        // listing and the user's verified copy. Accept exact agreement only.
        let mut matching = cache
            .files()
            .flat_map(|(at, files)| candidates(files, catalog).flatten().map(move |m| (at, m)))
            .chain(super::verified(db, catalog)?)
            .filter(|(_, m)| m.id == id);
        let (mut checked, first) = matching.next().context(
            "Check this file on Hugging Face again. Its listing or reviewed revision changed.",
        )?;
        for (when, other) in matching {
            ensure!(
                first.identity() == other.identity()
                    && first.quant == other.quant
                    && first.repo == other.repo
                    && first.revision == other.revision
                    && first.files[0].source == other.files[0].source
                    && first.bytes() == other.bytes(),
                "Conflicting listings for this file. Choose another precision."
            );
            checked = checked.max(when);
        }
        (checked, first)
    };
    catalog.models.push(candidate);
    catalog.validate()?;
    Ok(Some(checked))
}
