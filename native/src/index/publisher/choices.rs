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

fn same(file: &HubFile, model: &Variant) -> bool {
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
        || !matches!(
            file.quant.as_str(),
            "Q4_0"
                | "Q4_1"
                | "Q5_0"
                | "Q5_1"
                | "Q8_0"
                | "Q2_K"
                | "Q3_K_S"
                | "Q3_K_M"
                | "Q3_K_L"
                | "Q4_K_S"
                | "Q4_K_M"
                | "Q5_K_S"
                | "Q5_K_M"
                | "Q6_K"
                | "F16"
                | "BF16"
        )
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

fn candidates<'a>(
    list: &'a HubFiles,
    catalog: &'a Catalog,
) -> impl Iterator<Item = Option<Variant>> + 'a {
    let anchor = catalog.models.iter().find(|m| {
        m.repo == list.repo
            && m.revision == list.revision
            && m.files.len() == 1
            && list.files.iter().any(|f| same(f, m))
    });
    let known = catalog
        .models
        .iter()
        .flat_map(|m| &m.files)
        .map(|p| &p.sha256)
        .collect::<HashSet<_>>();
    list.files.iter().map(move |f| {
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
) -> Result<()> {
    let Some(id) = selected.filter(|id| id.starts_with("hub-")) else {
        return Ok(());
    };
    ensure!(
        catalog.get(id).is_err(),
        "The file ID is ambiguous. Choose the file again."
    );
    let cache = Cache::read(db)?;
    let candidate = {
        let mut matching = cache
            .files()
            .flat_map(|files| candidates(files, catalog).flatten())
            .filter(|m| m.id == id);
        let item = matching.next().context(
            "Check this file on Hugging Face again. Its listing or reviewed revision changed.",
        )?;
        ensure!(
            matching.next().is_none(),
            "Two listings match this file. Choose another precision."
        );
        item
    };
    catalog.models.push(candidate);
    catalog.validate()
}
