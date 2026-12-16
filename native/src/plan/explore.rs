//! One sensor sample, one library scan and the same file and evidence checks
//! as Home. Returning to Home always requests a new quote.
use super::{
    Catalog, Choices, History, Library, Machine, Run, Setup, candidates, evidence, prerequisites,
    quotes,
};
use crate::index::{self, Cache, Directory, Families, Trends};
use crate::verdict::Verdict;
use anyhow::Result;
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
    sync::{Arc, atomic::AtomicBool},
};

#[cfg(test)]
mod tests;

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
    /// A personal addition can have a different date from the reviewed index.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher_checked_at: Option<i64>,
    /// A measured answer applies only to this exact file and Auto settings.
    /// Setup.last may also record a speed sample under different settings.
    pub answer: Option<Run>,
    /// Full three-question result for the selected job, independent of
    /// single questions answered during the chat test.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focused: Option<Run>,
    pub ruled_out: bool,
    /// Only checks whose latest attempt differs from the chat decision.
    /// The ID points to setup.last or one of the additional summaries below.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub task_run_ids: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub task_runs: Vec<Arc<Run>>,
}

#[derive(Default)]
struct Attempts(BTreeMap<String, (bool, Arc<Run>)>);

impl Attempts {
    fn record(&mut self, r: &Run, verdict: Verdict) {
        // An early stop says nothing about the unasked questions. On a
        // clock tie a miss wins for that question, regardless of chat grade.
        let mut saved = None;
        for check in &r.checks {
            let failed = !check.passed;
            if self
                .0
                .get(&check.name)
                .is_none_or(|(miss, old)| (r.at, failed, &r.id) > (old.at, *miss, &old.id))
            {
                let trial = saved.get_or_insert_with(|| {
                    let mut proof = r.clone();
                    proof.verdict = Some(verdict);
                    Arc::new(proof)
                });
                self.0
                    .insert(check.name.clone(), (failed, Arc::clone(trial)));
            }
        }
    }

    fn attach(self, entry: &mut Entry) {
        for (name, (_, trial)) in self.0 {
            if entry.answer.as_ref().is_some_and(|a| a.id == trial.id) {
                continue;
            }
            entry.task_run_ids.insert(name, trial.id.clone());
            if let Some(last) = entry.setup.last.as_mut().filter(|r| r.id == trial.id) {
                last.verdict = trial.verdict;
            } else if !entry.task_runs.iter().any(|r| r.id == trial.id) {
                entry.task_runs.push(trial);
            }
        }
    }
}

fn entries(
    source: impl evidence::Source,
    machine: &Machine,
    catalog: &Catalog,
    choices: &Choices,
    plans: Vec<Setup>,
) -> Result<Vec<Entry>> {
    let mut attempts = HashMap::<String, Attempts>::new();
    let evidence::Snapshot {
        page,
        older_speed,
        mut selected,
        mut chat,
    } = evidence::read(
        source,
        machine,
        &plans,
        choices.evidence_level(),
        None,
        |id, run, verdict| {
            attempts.entry(id.into()).or_default().record(run, verdict);
        },
    )?;
    let archive = evidence::Archive::new(&page, &older_speed, machine);
    let mut ranked =
        candidates(machine, catalog, choices, plans, &archive, &selected).collect::<Vec<_>>();
    ranked.sort_by(|a, b| b.compare(a, &choices.priority));
    Ok(ranked
        .into_iter()
        .map(|c| {
            let id = &c.setup.model.id;
            let decision = selected.remove(id);
            let (answer, focused) = if choices.level.is_chat() {
                (decision, None)
            } else {
                (chat.remove(id), decision)
            };
            let mut entry = Entry {
                publisher_checked_at: None,
                ruled_out: c.ruled_out(),
                answer,
                focused,
                setup: c.setup,
                task_run_ids: BTreeMap::new(),
                task_runs: Vec::new(),
            };
            if let Some(checks) = attempts.remove(&entry.setup.model.id) {
                checks.attach(&mut entry);
            }
            entry
        })
        .collect())
}

pub fn explore(
    root: &Path,
    mut choices: Choices,
    clients: bool,
    refresh: Option<&AtomicBool>,
) -> Result<Explore> {
    choices.layers = None;
    choices.selected = None;
    choices.repair_engine = false;
    choices.validate_context()?;
    crate::library::recover(root, None);
    let db = History::open(root)?;
    let source = match refresh {
        Some(cancel) => index::refresh(root, cancel)?,
        None => index::current(&db)?,
    };
    let mut catalog = source.reviewed.catalog.clone();
    let mut additions = index::publisher::for_comparison(&db, &mut catalog)?;
    let library = Library::scan(root, &db.links()?, &catalog);
    let machine = gauge_sensors::preflight(root);
    let plans = quotes(
        &machine,
        &catalog,
        &library,
        &choices,
        &prerequisites::Windows::inspect(&machine),
        prerequisites::linux(&machine),
    );
    let mut rows = entries(&db, &machine, &catalog, &choices, plans)?;
    for entry in &mut rows {
        entry.publisher_checked_at = additions.remove(&entry.setup.model.id);
    }
    let coding = crate::compare::latest(root, &machine, &library, clients)?;
    Ok(Explore {
        rigs: crate::rigs::browse(&db, &source.reviewed.catalog, &machine)?,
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
