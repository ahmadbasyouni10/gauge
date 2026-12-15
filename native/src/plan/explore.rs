//! One sensor sample, one library scan and the same file and evidence checks
//! as Home. Returning to Home always requests a new quote.
use super::{
    Choices, History, Library, Machine, Run, Setup, candidates, evidence, prerequisites, proposals,
};
use crate::index::{self, Cache, Directory, Families, Trends};
use anyhow::Result;
use serde::Serialize;
use std::{path::Path, sync::atomic::AtomicBool};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Explore {
    pub machine: Machine,
    pub choices: Choices,
    pub cache: Cache,
    pub catalog_date: String,
    pub families: Families,
    pub directory: Directory,
    pub trends: Trends,
    pub rigs: crate::rigs::Results,
    pub rows: Vec<Entry>,
    pub coding: Option<crate::compare::Comparison>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub setup: Setup,
    /// A measured answer applies only to this exact file and Auto settings.
    /// Setup.last may also record a speed sample under different settings.
    pub answer: Option<Run>,
    pub ruled_out: bool,
}

pub fn explore(
    root: &Path,
    mut choices: Choices,
    clients: bool,
    refresh: Option<&AtomicBool>,
) -> Result<Explore> {
    choices.layers = None;
    choices.selected = None;
    choices.validate_context()?;
    crate::library::recover(root, None);
    let db = History::open(root)?;
    let source = match refresh {
        Some(cancel) => index::refresh(root, cancel)?,
        None => index::current(&db)?,
    };
    let catalog = source.reviewed.catalog;
    let library = Library::scan(root, &db.links()?, &catalog);
    let machine = gauge_sensors::preflight(root);
    let plans = proposals(
        &machine,
        &catalog,
        &library,
        &choices,
        &prerequisites::Windows::inspect(&machine),
        prerequisites::linux(&machine),
    );
    let (recent, mut answers) = evidence::read(&db, &machine, &plans, choices.required_checks())?;
    let archive = evidence::Archive::new(&recent, &machine);
    let mut ranked =
        candidates(&machine, &catalog, &choices, plans, &archive, &answers).collect::<Vec<_>>();
    ranked.sort_by(|a, b| b.compare(a, &choices.priority));
    let rows = ranked
        .into_iter()
        .map(|c| Entry {
            ruled_out: c.ruled_out(),
            answer: answers.remove(&c.setup.model.id),
            setup: c.setup,
        })
        .collect();
    let coding = crate::compare::latest(root, &machine, &library, clients)?;
    Ok(Explore {
        rigs: crate::rigs::browse(&db, &catalog, &machine)?,
        machine,
        choices,
        cache: source.cache,
        catalog_date: catalog.as_of,
        families: source.reviewed.families,
        directory: source.reviewed.directory,
        trends: source.trends,
        rows,
        coding,
    })
}
