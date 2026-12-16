//! A list has a short life. Keep proof of the file a person actually opened
//! separately, so looking at other repositories cannot invalidate a test.
use super::{Cache, Data, Record, choices};
use crate::{
    catalog::{Catalog, Variant},
    history::History,
};
use anyhow::{Context, Result, ensure};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

const KEY: &str = "hub-verified-v1";

fn read(db: &History) -> Result<Vec<Record>> {
    let Some(text) = db.read_index(KEY)? else {
        return Ok(Vec::new());
    };
    let mut records = serde_json::from_str::<Vec<Record>>(&text).unwrap_or_default();
    records.retain(|r| matches!(&r.data, Data::Files(v) if v.files.len()==2) && r.valid());
    Ok(records)
}

/// Re-derive every choice from the current reviewed layout. Revoking support
/// for that layout also retires the offer, but leaves the measurement readable.
pub(crate) fn verified(db: &History, catalog: &Catalog) -> Result<Vec<(i64, Variant)>> {
    let mut models = Vec::new();
    for item in read(db)? {
        if let Data::Files(files) = item.data {
            for m in choices::candidates(&files, catalog).flatten() {
                models.push((item.checked_at, m));
            }
        }
    }
    Ok(models)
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
    let catalog = db.catalog()?;
    if verified(db, &catalog)?
        .iter()
        .any(|(_, v)| v.id == model.id && v.identity() == model.identity())
    {
        return Ok(());
    }
    let cache = Cache::read(db)?;
    let (checked_at, mut files) = cache
        .files()
        .find_map(|(at, files)| {
            let candidate = choices::candidates(files, &catalog)
                .flatten()
                .find(|m| m.id == model.id)?;
            (candidate.identity() == model.identity() && candidate.quant == model.quant)
                .then(|| (at, files.clone()))
        })
        .context("The file listing changed. Check this file on Hugging Face again.")?;
    let anchor = choices::anchor(&files, &catalog).context("The reviewed layout changed.")?;
    files
        .files
        .retain(|f| choices::same(f, anchor) || choices::same(f, model));
    let item = Record {
        confirmed: Vec::new(),
        pinned: true,
        checked_at,
        data: Data::Files(files),
    };
    ensure!(
        item.valid(),
        "Could not keep this file’s publisher details."
    );
    let mut records = read(db)?;
    records.push(item);
    db.write_index(KEY, &serde_json::to_string(&records)?, || {
        ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
        Ok(())
    })
}
