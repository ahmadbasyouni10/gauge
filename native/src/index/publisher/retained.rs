//! A list has a short life. Keep proof of the file a person actually opened
//! separately, so looking at other repositories cannot invalidate a test.
use super::{Cache, Data, HubFiles, Record, Saved, Withdrawals, choices};
use crate::{
    catalog::{Catalog, Variant},
    history::History,
};
use anyhow::{Context, Result, ensure};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) const KEY: &str = "hub-verified-v1";

fn read(db: &History) -> Result<Vec<Saved>> {
    let mut records = stored(db)?;
    if !records.is_empty() {
        Cache::restore(db, &mut records)?;
    }
    Ok(records)
}

pub(super) fn stored(db: &History) -> Result<Vec<Saved>> {
    let Some(text) = db.read_index(KEY)? else {
        return Ok(Vec::new());
    };
    let mut records = serde_json::from_str::<Vec<Saved>>(&text).unwrap_or_default();
    records.retain_mut(|row| {
        row.keep(|r| matches!(&r.data, Data::Files(v) if v.files.len()==2) && r.valid())
    });
    Ok(records)
}

// A retained observation is also the last proof of a retired choice after
// both browsing lists have been evicted. Do not accept a later contradiction
// just because this precision no longer appears among the candidates.
pub(super) fn check_update(
    db: &History,
    new: &HubFiles,
    catalog: &Catalog,
    blocked: &Withdrawals,
) -> Result<Option<String>> {
    let mut records = read(db)?;
    let mut changed = false;
    for slot in &mut records {
        let Saved::Current(record) = slot else {
            continue;
        };
        let Data::Files(old) = &record.data else {
            continue;
        };
        if old.repo != new.repo || old.revision != new.revision {
            continue;
        }
        let chosen = choices::candidates(old, catalog).flatten().next();
        if chosen.is_none() && !old.files.iter().any(|f| f.ambiguous_quant) {
            // An unrelated change of reviewed layout can retire this proof.
            continue;
        }
        ensure!(
            new.source == old.source
                && new.architecture == old.architecture
                && new.license == old.license
                && new.preserves_groups(old)
                && chosen.is_none_or(|m| {
                    new.ambiguous_quants().contains(m.quant.as_str())
                        || old
                            .files
                            .iter()
                            .any(|f| choices::same(f, &m) && new.hides_group(f))
                        || choices::candidates(new, catalog)
                            .flatten()
                            .any(|v| choices::same_choice(&v, &m))
                }),
            "This listing conflicts with a file you verified at the same revision. The saved copy is unchanged."
        );
        changed |= record.withdraw(blocked);
    }
    if changed {
        return Ok(Some(serde_json::to_string(&records)?));
    }
    Ok(None)
}

#[derive(Default)]
pub(super) struct Proofs {
    pub models: Vec<(i64, Variant)>,
    pub withdrawn: HashSet<String>,
}

fn withdrawn_ids(records: &[Saved]) -> HashSet<String> {
    let mut ids = HashSet::new();
    for item in records.iter().filter_map(Saved::record) {
        if let Data::Files(files) = &item.data {
            for file in files.files.iter().filter(|f| f.ambiguous_quant) {
                ids.insert(choices::id(&file.files[0]));
            }
        }
    }
    ids
}

pub(super) fn withdrawn(db: &History) -> Result<HashSet<String>> {
    Ok(withdrawn_ids(&read(db)?))
}

/// Re-derive every choice from the current reviewed layout. Revoking support
/// for that layout also retires the offer, but leaves the measurement readable.
pub(crate) fn verified(db: &History, catalog: &Catalog) -> Result<Vec<(i64, Variant)>> {
    let mut models = proofs(db, catalog)?.models;
    if !models.is_empty() {
        let (_, bindings) = db.catalog_with_bindings()?;
        models.retain(|(_, m)| !bindings.has_reviewed_part(&m.files));
    }
    Ok(models)
}

pub(super) fn proofs(db: &History, catalog: &Catalog) -> Result<Proofs> {
    let records = read(db)?;
    let mut proof = Proofs {
        withdrawn: withdrawn_ids(&records),
        models: Vec::new(),
    };
    for item in records.into_iter().filter_map(Saved::into_record) {
        if let Data::Files(files) = item.data {
            for m in choices::candidates(&files, catalog).flatten() {
                proof.models.push((item.checked_at, m));
            }
        }
    }
    proof
        .models
        .retain(|(_, m)| !proof.withdrawn.contains(&m.id));
    Ok(proof)
}

/// Include the exact files this person has verified in their own comparison.
/// The reviewed index used for automatic choices and public reports is unchanged.
pub(crate) fn for_comparison(db: &History, catalog: &mut Catalog) -> Result<HashMap<String, i64>> {
    let saved = verified(db, catalog)?;
    let mut dates = HashMap::new();
    if saved.is_empty() {
        return Ok(dates);
    }
    let mut ids = HashMap::new();
    for (at, model) in saved {
        ids.entry(model.id.clone())
            .and_modify(|v| *v = None)
            .or_insert(Some((at, model)));
    }
    let mut files = ids.into_values().flatten().collect::<Vec<_>>();
    files.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    for (at, model) in files {
        let id = model.id.clone();
        catalog.models.push(model);
        if catalog.validate().is_err() {
            catalog.models.pop();
            continue;
        }
        dates.insert(id, at);
    }
    Ok(dates)
}

/// Called under the session lease after both the bytes and the GGUF layout
/// passed verification. No inferred setting or path is stored.
pub(crate) fn remember(db: &History, model: &Variant, cancel: &AtomicBool) -> Result<()> {
    let (catalog, bindings) = db.catalog_with_bindings()?;
    choices::check_additional(&bindings, model)?;
    let proof = proofs(db, &catalog)?;
    ensure!(
        !proof.withdrawn.contains(&model.id),
        "This file’s precision is no longer unambiguous."
    );
    if proof
        .models
        .iter()
        .any(|(_, v)| choices::same_choice(v, model))
    {
        return Ok(());
    }
    let cache = Cache::read(db)?;
    let (checked_at, mut files) = cache
        .files(&catalog)
        .into_iter()
        .find(|(_, files)| {
            choices::candidates(files, &catalog)
                .flatten()
                .any(|m| choices::same_choice(&m, model))
        })
        .context("The file listing changed. Check this file on Hugging Face again.")?;
    let anchor = choices::anchor(&files, &catalog).context("The reviewed layout changed.")?;
    // Retain proof of the two selected paths only. Any later collision on
    // either path is checked against the complete group in this receipt.
    files.conflicts.clear();
    files
        .files
        .retain(|f| choices::same(f, anchor) || choices::same(f, model));
    let item = Record {
        memory: None,
        confirmed: Vec::new(),
        aliased: false,
        pinned: true,
        checked_at,
        data: Data::Files(Box::new(files)),
    };
    ensure!(
        item.valid(),
        "Could not keep this file’s publisher details."
    );
    let mut records = read(db)?;
    records.push(Saved::Current(Box::new(item)));
    db.write_index(KEY, &serde_json::to_string(&records)?, || {
        ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
        Ok(())
    })
}
