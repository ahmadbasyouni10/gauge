//! From native/, run cargo test --test publisher_revisions -- --ignored --nocapture
use anyhow::{Context, Result, bail, ensure};
use gauge_local::{
    catalog::Catalog,
    history::History,
    index::publisher::{Query, lookup},
};
use serde_json::to_value;
use std::{collections::BTreeSet, path::Path, sync::atomic::AtomicBool};

#[test]
#[ignore = "requests public Hugging Face metadata for each bundled revision"]
fn discover_reviewed_revisions() -> Result<()> {
    let catalog = Catalog::bundled()?;
    let pins = catalog
        .models
        .iter()
        .map(|m| (&m.repo, &m.revision))
        .collect::<BTreeSet<_>>();
    ensure!(pins.len() <= 32, "Exceeded the 32-request budget.");

    let profile = tempfile::tempdir()?;
    let mut additional = 0;
    // One bounded metadata request at a time. A refusal stops the run.
    for (repo, revision) in &pins {
        additional += check_pin(profile.path(), &catalog, repo, revision)
            .with_context(|| format!("Check the reviewed pin {repo}@{revision}"))?;
    }
    println!(
        "Catalog {} · {} revisions · {} reviewed · {additional} additional",
        catalog.as_of,
        pins.len(),
        catalog.models.len()
    );
    Ok(())
}

fn check_pin(root: &Path, catalog: &Catalog, repo: &str, revision: &str) -> Result<usize> {
    let query = Query::Revision {
        repo: repo.into(),
        revision: revision.into(),
    };
    let online = to_value(lookup(root, &query, Some(&AtomicBool::default()))?)?;
    let listing = &online["data"]["value"];
    ensure!(
        online["pinned"] == true && listing["repo"] == repo && listing["revision"] == revision,
        "Discovery returned the wrong revision."
    );
    ensure!(
        to_value(lookup(root, &query, None)?)? == online,
        "The saved report changed offline."
    );
    let files = listing["files"].as_array().context("Missing file list.")?;
    let choices = online["choices"].as_array().context("Missing choices.")?;
    ensure!(files.len() == choices.len(), "Missing file choices.");

    let db = History::open(root)?;
    let mut missing = catalog
        .models
        .iter()
        .filter(|m| m.repo == repo && m.revision == revision)
        .map(|m| m.id.as_str())
        .collect::<BTreeSet<_>>();
    let mut additional = 0;
    for (group, choice) in files.iter().zip(choices) {
        if choice["kind"] == "listed" {
            continue;
        }
        let id = choice["id"].as_str().context("Missing choice ID.")?;
        let selected;
        let model = match choice["kind"].as_str() {
            Some("indexed") => {
                ensure!(missing.remove(id), "Unexpected reviewed choice {id}.");
                catalog.get(id)?
            }
            Some("additional") => {
                ensure!(catalog.get(id).is_err(), "Duplicate choice {id}.");
                selected = db
                    .selected_catalog(Some(id))
                    .with_context(|| format!("Select {id}"))?;
                ensure!(
                    selected.models.len() == catalog.models.len() + 1,
                    "Only {id} should be added."
                );
                additional += 1;
                selected.get(id)?
            }
            _ => bail!("Unrecognized choice for {id}."),
        };
        // Compare the ordered hashes, sizes and both names, including aliased shards.
        ensure!(
            model.repo == repo
                && model.revision == revision
                && group["quant"] == model.quant
                && group["files"] == to_value(&model.files)?,
            "Check the precision and ordered files for {id}."
        );
    }
    ensure!(missing.is_empty(), "Missing reviewed choices {missing:?}.");
    ensure!(
        to_value(db.selected_catalog(None)?)? == to_value(catalog)?,
        "Publisher choices changed Auto."
    );
    Ok(additional)
}
