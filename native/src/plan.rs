//! An offer is a bounded commitment. Rebuild it immediately before spending any bytes.
use crate::{
    catalog::{Catalog, Variant},
    history::{History, Run},
    library::Library,
};
use anyhow::{Result, ensure};
#[cfg(test)]
use gauge_acquire::runtime_plan;
use gauge_acquire::{planned_file_bytes, resolve_engine};
use gauge_sensors::{Gpu, Machine};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

pub(crate) mod bundled;
mod cache;
pub use cache::CacheBytes;
mod evidence;
pub(crate) use evidence::same_setup;
mod explore;
mod layout;
pub use explore::{Explore, explore};
pub use layout::LayoutNote;
mod prerequisites;
mod projection;
mod simulation;
pub use bundled::check_cpu_package_if_requested;
pub use prerequisites::linux_package;
pub use projection::Projection;
pub use simulation::simulate;
#[cfg(test)]
mod retry;
#[cfg(test)]
mod tests;

pub const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;
pub(crate) const PROCESSOR_WORKSPACE: u64 = 512 * MIB;

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum Priority {
    #[default]
    Balanced,
    Speed,
    Quality,
    Quiet,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Choices {
    pub priority: Priority,
    pub level: crate::checks::Level,
    pub reserve: bool,
    pub context: u32,
    pub selected: Option<String>,
    pub layers: Option<u32>,
    pub repair_engine: bool,
}

impl Default for Choices {
    fn default() -> Self {
        Self {
            priority: Priority::Balanced,
            level: crate::checks::Level::Quick,
            reserve: false,
            context: 4096,
            selected: None,
            layers: None,
            repair_engine: false,
        }
    }
}

impl Choices {
    /// Quality can use a deeper passing chat test without changing the
    /// questions or costs on the proposal the person chose to run.
    fn evidence_level(&self) -> crate::checks::Level {
        if self.priority == Priority::Quality && self.level.is_chat() {
            crate::checks::Level::Deep
        } else {
            self.level
        }
    }

    fn required_checks(&self) -> u32 {
        crate::checks::expected(self.evidence_level()) as u32
    }

    pub(crate) fn validate_context(&self) -> Result<()> {
        ensure!(
            [2048, 4096, 8192, 16384, 32768].contains(&self.context),
            "Use a supported context length."
        );
        Ok(())
    }

    fn validate(&self, cat: &Catalog) -> Result<()> {
        self.validate_context()?;
        if let Some(id) = &self.selected {
            let selected = cat.get(id)?;
            ensure!(
                self.layers.is_none_or(|n| n <= selected.layers + 1),
                "The requested layer count is out of range."
            );
        } else {
            ensure!(
                !self.repair_engine,
                "Choose a model before reviewing a separate engine."
            );
            ensure!(
                self.layers.is_none(),
                "Choose the model before setting layers."
            );
        }
        Ok(())
    }
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub model: Variant,
    pub backend: String,
    pub gpu: Option<String>,
    pub layers: u32,
    pub cpu_experts: u32,
    pub threads: u32,
    pub context: u32,
    pub cache: String,
    pub installed: bool,
    pub model_bytes: u64,
    /// Full or partial managed file bytes already on disk, pending verification.
    pub resumable_bytes: u64,
    /// Temporary local staging for noncanonical split files. Never network bytes.
    pub local_copy_bytes: u64,
    pub runtime_bytes: u64,
    pub runtime_id: String,
    pub bundled_cpu: bool,
    pub alternate_engine: bool,
    pub disk_needed: u64,
    pub gpu_needed: u64,
    pub ram_needed: u64,
    pub context_memory: CacheBytes,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_profile_date: Option<&'static str>,
    /// Present when a reviewed tensor list informed the dedicated GPU split.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<LayoutNote>,
    /// File-backed pages can remain in host memory while a separate GPU loads.
    /// This is a planning scenario, not a required permanent allocation.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loading_ram: Option<u64>,
    pub reserve_gpu: u64,
    pub reserve_ram: u64,
    pub blocked: Option<String>,
    /// Why Auto cannot use a graphics card, including while inspecting
    /// a manual placement. This does not block a CPU engine.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub graphics_issue: Option<&'static str>,
    pub last: Option<Run>,
    /// Present only when `last` supplied a comparable writing sample.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timing: Option<crate::verdict::Timing>,
    pub failed_checks: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check_run_id: Option<String>,
    #[serde(skip)]
    pub local_runtime: Option<PathBuf>,
    // The CPU endpoint of the slider can use a different executable
    // from both the GPU offer and a previously downloaded CPU build.
    #[serde(skip)]
    package: Option<CpuPackage>,
}

#[derive(Debug, Clone)]
struct CpuPackage {
    id: Option<String>,
    processor_only: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Alternative {
    pub checks: String,
    pub writing: String,
}

/// A file to request a fresh quote for. This carries no launch settings or costs.
#[derive(Serialize, Debug)]
pub struct Smaller {
    pub id: String,
    pub title: String,
    pub quant: String,
    pub identity: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Home {
    pub machine: Machine,
    pub choices: Choices,
    pub setup: Setup,
    /// Two saved test IDs for the next file when writing speed decided a tie.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alternative: Option<Alternative>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub smaller: Option<Smaller>,
    pub indexed: usize,
    pub fits: usize,
    /// Auto found fits, but every one failed an answer or was measured too slow.
    pub no_good_chat: bool,
    pub ruled_out_chat: usize,
    /// A failed chat test is still relevant when choosing a narrower job.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat_failure_id: Option<String>,
    /// Same file and job under other settings. Historical context only,
    /// never a source of answers or speed for this offer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub other_setup_id: Option<String>,
    /// A failed test of an installed setup to review before another download.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_review_id: Option<String>,
    /// Saved result ID to catalog ID. A title alone never identifies a file.
    pub reviewable: HashMap<String, String>,
    /// Indexed files with a saved measurement, including imported speed tests.
    pub measured: usize,
    /// Subset of measured files represented only by an imported speed test.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imported: Option<usize>,
    pub catalog_date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher_checked_at: Option<i64>,
    pub history: Vec<Run>,
    pub projection: Projection,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coding: Option<crate::compare::Comparison>,
}

pub(crate) fn reading<'a>(machine: &'a Machine, name: &str, backend: &str) -> Option<&'a Gpu> {
    if machine.unavailable || name.trim().is_empty() {
        return None;
    }
    let mut matches = machine
        .gpus
        .iter()
        .filter(|g| g.backend == backend && g.name.trim().eq_ignore_ascii_case(name.trim()));
    let gpu = matches.next()?;
    matches.next().is_none().then_some(gpu)
}

/// The offer owns these fields. A recorder can compare them by reference
/// without copying driver strings on every sample. Name and backend are
/// already bound by the setup and must resolve uniquely through reading().
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct AdapterDetails<S = String> {
    index: u32,
    vendor: S,
    driver: Option<S>,
    total: Option<u64>,
}

impl<'a, S: From<&'a str>> From<&'a Gpu> for AdapterDetails<S> {
    fn from(gpu: &'a Gpu) -> Self {
        Self {
            index: gpu.index,
            vendor: gpu.vendor.as_str().into(),
            driver: gpu.driver.as_deref().map(Into::into),
            total: gpu.total,
        }
    }
}

/// Require a unique match to the visible device details from preflight.
/// Cards identical in every reported field remain indistinguishable.
pub(crate) fn same_device<'a>(machine: &'a Machine, origin: &Gpu) -> Option<&'a Gpu> {
    reading(machine, &origin.name, &origin.backend)
        .filter(|next| AdapterDetails::<&str>::from(*next) == AdapterDetails::from(origin))
}

pub fn adapter(machine: &Machine) -> Option<&Gpu> {
    machine
        .gpus
        .iter()
        .filter(|g| {
            if reading(machine, &g.name, &g.backend).is_none() {
                // The runtime identifies an adapter by name, not by sensor index.
                return false;
            }
            if machine.unified {
                return g.backend == "metal" && machine.arch == "aarch64";
            }
            matches!(g.backend.as_str(), "cuda" | "vulkan")
                && g.total
                    .zip(g.free)
                    .is_some_and(|(total, free)| total >= GIB && free <= total)
        })
        .max_by_key(|g| g.free.unwrap_or(0))
}

struct Runtime {
    id: String,
    alternate: bool,
    transfer: u64,
    space: u64,
    local: Option<PathBuf>,
}

impl Runtime {
    fn resolve(lib: &Library, backend: &str, fresh: bool) -> Result<Self> {
        let (spec, local, alternate) = resolve_engine(&lib.root, backend, &lib.locations, fresh)?;
        Ok(Self {
            id: spec.id,
            alternate,
            transfer: if spec.installed { 0 } else { spec.bytes },
            space: spec.storage_bytes,
            local,
        })
    }
}

pub fn build(root: &Path, choices: &Choices) -> Result<(Home, Library)> {
    build_with_lease(root, choices, None)
}

pub(crate) fn build_with_lease(
    root: &Path,
    choices: &Choices,
    lease: Option<&std::fs::File>,
) -> Result<(Home, Library)> {
    // Reclaim interrupted local copies before measuring the space available
    // to a fresh quote. A low-space refusal would otherwise block cleanup.
    crate::library::recover(root, lease);
    let machine = gauge_sensors::preflight(root);
    let db = History::open(root)?;
    selection(&db, machine, choices, |catalog| {
        Ok(Library::scan(root, &db.links()?, catalog))
    })
}

pub(crate) fn selection(
    db: &History,
    machine: Machine,
    choices: &Choices,
    scan: impl FnOnce(&Catalog) -> Result<Library>,
) -> Result<(Home, Library)> {
    let (catalog, checked) = db.selection(choices.selected.as_deref())?;
    let lib = scan(&catalog)?;
    let mut home = choose(machine, &catalog, &lib, db, choices)?;
    home.publisher_checked_at = checked;
    if home.reviewable.len() < home.history.len() {
        let extra = crate::index::publisher::verified(db, &catalog)?;
        for r in &home.history {
            if let Some((_, m)) = extra
                .iter()
                .find(|(_, m)| m.quant == r.quant && m.files[0].sha256 == r.identity)
            {
                home.reviewable
                    .entry(r.id.clone())
                    .or_insert_with(|| m.id.clone());
            }
        }
    }
    Ok((home, lib))
}

/// Only a user-facing recommendation reads coding studies. Internal
/// preflight and slider queries need no reports or secondary file lookups.
pub fn recommend(root: &Path, choices: &Choices, clients: bool) -> Result<Home> {
    let (mut h, lib) = build(root, choices)?;
    h.coding = crate::compare::latest(root, &h.machine, &lib, clients)?;
    Ok(h)
}

pub(crate) fn choose(
    machine: Machine,
    cat: &Catalog,
    lib: &Library,
    history: impl evidence::Source,
    choices: &Choices,
) -> Result<Home> {
    choices.validate(cat)?;
    let windows = prerequisites::Windows::inspect(&machine);
    let linux = prerequisites::linux(&machine);
    let plans = quotes(&machine, cat, lib, choices, &windows, linux);
    select(machine, cat, history, choices, plans)
}

fn quotes(
    machine: &Machine,
    cat: &Catalog,
    lib: &Library,
    choices: &Choices,
    windows: &prerequisites::Windows,
    linux: Option<prerequisites::LinuxLibrary>,
) -> Vec<Setup> {
    // A known missing driver would leave every GPU plan blocked. Rank
    // complete processor quotes instead, including their own file costs,
    // memory and evidence. Keep an explicit placement or repair unchanged.
    let issue = prerequisites::graphics_issue(machine, windows, linux);
    let mut placement = choices.clone();
    if issue.is_some() && choices.layers.is_none() && !choices.repair_engine {
        placement.layers = Some(0);
    }
    let mut plans = proposals(machine, cat, lib, &placement, windows, linux);
    for setup in &mut plans {
        setup.graphics_issue = issue;
    }
    plans
}

fn proposals(
    machine: &Machine,
    cat: &Catalog,
    lib: &Library,
    choices: &Choices,
    windows: &prerequisites::Windows,
    linux: Option<prerequisites::LinuxLibrary>,
) -> Vec<Setup> {
    let mut runtimes = HashMap::new();
    // A working GPU stays available. At zero layers prefer a complete
    // installation with its own history, then the included server before
    // spending anything on a second CPU engine.
    let package = windows.bundled.as_ref().and_then(|bundled| {
        let processor_only = bundled::processor_only(windows.missing_vc);
        if !processor_only {
            let cpu = Runtime::resolve(lib, "cpu", false);
            let cached = cpu.as_ref().is_ok_and(|runtime| runtime.transfer == 0);
            runtimes.insert(("cpu".to_owned(), false), cpu);
            if cached {
                return None;
            }
        }
        Some(CpuPackage {
            id: bundled.as_ref().ok().map(|runtime| runtime.id.clone()),
            processor_only,
        })
    });
    let processor_only = package.as_ref().is_some_and(|p| p.processor_only);
    let mut plans = Vec::with_capacity(cat.models.len());
    for model in &cat.models {
        let manual = if choices.layers == Some(0) || choices.selected.as_deref() == Some(&model.id)
        {
            choices.layers
        } else {
            None
        };
        let manual = manual.or(processor_only.then_some(0));
        let mut setup = placement(machine, model, choices, manual);
        // A mapped-expert run may waive a RAM estimate. It still cannot
        // waive a missing driver, broken model path or disk check.
        if setup.layers > 0
            && matches!(setup.blocked.as_deref(), Some("memory" | "gpu"))
            && (linux.and_then(|lib| lib.missing(&setup)).is_some()
                || windows.missing(&setup, machine).is_some())
        {
            setup.blocked = None;
        }
        let fresh = choices.repair_engine && choices.selected.as_ref() == Some(&model.id);
        if !fresh || processor_only || setup.backend != "cpu" {
            setup.package.clone_from(&package);
        }
        setup.bundled_cpu = setup.package.is_some() && setup.backend == "cpu";
        setup.installed = lib.installed(model);
        setup.model_bytes = if setup.installed { 0 } else { model.bytes() };
        setup.local_copy_bytes = lib.local_copy_bytes(model);
        let runtime = if let Some(package) = windows.bundled.as_ref().filter(|_| setup.bundled_cpu)
        {
            if fresh {
                Err("cpuPackage")
            } else {
                package.as_ref().map_err(|_| "cpuPackage")
            }
        } else {
            runtimes
                .entry((setup.backend.clone(), fresh))
                .or_insert_with(|| Runtime::resolve(lib, &setup.backend, fresh))
                .as_ref()
                .map_err(|e| {
                    if e.is::<gauge_acquire::RuntimeConflict>() {
                        if fresh {
                            "repairBlocked"
                        } else {
                            "runtimeCopy"
                        }
                    } else {
                        "runtimeUnavailable"
                    }
                })
        };
        if let Ok(runtime) = runtime {
            setup.runtime_bytes = runtime.transfer;
            setup.alternate_engine = runtime.alternate;
            setup.runtime_id.clone_from(&runtime.id);
            setup.local_runtime.clone_from(&runtime.local);
            // A retry can still transfer the whole object if Range is ignored.
            // Recompute only disk use, including when rebuilding under the lease.
            let managed = lib.root.join("models");
            let mut model_space = 0;
            for (part, path) in model.files.iter().zip(lib.paths(model)) {
                // A chosen external copy may be read through a cache symlink.
                // Managed destinations must stay inside this profile.
                if setup.installed && !path.starts_with(&managed) {
                    continue;
                }
                match planned_file_bytes(&lib.root, &path, part.bytes, &part.sha256) {
                    Ok(bytes) if !setup.installed || bytes == 0 => model_space += bytes,
                    _ => {
                        setup.blocked.get_or_insert_with(|| "modelCopy".into());
                        model_space += part.bytes;
                    }
                }
            }
            setup.resumable_bytes = setup.model_bytes.saturating_sub(model_space);
            setup.disk_needed = model_space + setup.local_copy_bytes + runtime.space + 64 * MIB;
            check_disk(&mut setup, machine.disk_available);
            if let Some(name) = linux.and_then(|lib| lib.missing(&setup)) {
                setup.blocked = Some(name.into());
            } else if let Some(reason) = windows.missing(&setup, machine) {
                setup.blocked.get_or_insert_with(|| reason.into());
            }
        } else if let Err(reason) = runtime {
            setup.blocked.get_or_insert_with(|| reason.into());
        }
        plans.push(setup);
    }
    plans
}

fn check_disk(s: &mut Setup, available: Option<u64>) {
    if s.blocked.is_none() {
        match available {
            Some(space) if space < s.disk_needed => s.blocked = Some("disk".into()),
            None if s.model_bytes != 0 || s.runtime_bytes != 0 || s.local_copy_bytes != 0 => {
                s.blocked = Some("diskUnknown".into())
            }
            _ => {}
        }
    }
}

fn candidates<'a, 'b>(
    machine: &'a Machine,
    cat: &'a Catalog,
    choices: &'a Choices,
    plans: Vec<Setup>,
    evidence: &'a evidence::Archive<'b>,
    proofs: &'a HashMap<String, Run>,
) -> impl Iterator<Item = evidence::Candidate> {
    let mut compact = HashMap::new();
    for m in &cat.models {
        compact
            .entry(&m.source)
            .and_modify(|b: &mut u64| *b = (*b).min(m.bytes()))
            .or_insert(m.bytes());
    }
    let required = choices.required_checks();
    plans.into_iter().map(move |mut s| {
        let proof = proofs.get(&s.model.id);
        let record = evidence.for_setup(&mut s, machine, proof, required);
        let compact = compact[&s.model.source] == s.model.bytes();
        evidence::Candidate::new(s, record, compact, machine)
    })
}

/// Only a selected placement that exceeds installed RAM warrants a smaller
/// file. A temporary shortage can clear without changing the selection.
fn oversized(machine: &Machine, choices: &Choices, plans: &[Setup]) -> Option<(u64, String)> {
    let id = choices.selected.as_deref()?;
    if choices.repair_engine
        || machine.busy
        || machine.unavailable
        || !machine.apps_known
        || machine.ram_total == 0
        || machine.ram_available? > machine.ram_total
    {
        return None;
    }
    let s = plans.iter().find(|s| s.model.id == id)?;
    (s.blocked.as_deref() == Some("memory")
        && s.ram_needed.checked_add(s.reserve_ram)? > machine.ram_total)
        .then(|| (s.model.bytes(), s.model.identity()))
}

fn select(
    machine: Machine,
    cat: &Catalog,
    history: impl evidence::Source,
    choices: &Choices,
    plans: Vec<Setup>,
) -> Result<Home> {
    let mut other_setups = evidence::OtherSetups::default();
    let evidence::Snapshot {
        page,
        older_speed,
        selected: mut proofs,
        mut chat,
    } = evidence::read(
        history,
        &machine,
        &plans,
        choices.evidence_level(),
        Some(&mut other_setups),
        |_, _, _| {},
    )?;
    let evidence = evidence::Archive::new(&page, &older_speed, &machine);
    let indexed = |m: &Variant| !m.id.starts_with("hub-");
    let fits = plans
        .iter()
        .filter(|s| indexed(&s.model) && s.blocked.is_none())
        .count();
    let mut measured = 0;
    let mut imported = 0;
    let mut ruled_out_chat = 0;
    let limit = oversized(&machine, choices, &plans);
    let mut smaller: Option<evidence::Candidate> = None;
    let mut eligible = Vec::new();
    for c in candidates(&machine, cat, choices, plans, &evidence, &proofs) {
        let s = &c.setup;
        let model = &s.model;
        let is_chat = model.family == "chat";
        let reviewed = indexed(model);
        if reviewed {
            if let Some(last) = &s.last {
                measured += 1;
                // As in Explore, local answers take precedence. A focused job
                // can have a separate chat result outside the recent history.
                if last.method == "llama-bench" && !chat.contains_key(&model.id) {
                    imported += 1;
                }
            }
            ruled_out_chat += usize::from(is_chat && c.ruled_out());
        }
        if choices
            .selected
            .as_ref()
            .map_or(is_chat, |id| id == &model.id)
        {
            eligible.push(c);
        } else if let Some((bytes, identity)) = &limit
            && is_chat
            && reviewed
            && s.blocked.is_none()
            && !s.runtime_id.is_empty()
            && !c.ruled_out()
            && model.bytes() < *bytes
            && model.identity() != *identity
            && smaller
                .as_ref()
                .is_none_or(|other| c.compare(other, &choices.priority).is_gt())
        {
            // Reuse Auto's ranking and the same evidence without replacing the selection.
            smaller = Some(c);
        }
    }
    eligible.sort_unstable_by(|a, b| a.compare(b, &choices.priority));
    let best = eligible
        .pop()
        .ok_or_else(|| anyhow::anyhow!("No chat model is available in this catalog."))?;
    let no_good_chat = choices.selected.is_none() && !machine.busy && best.ruled_out();
    let peer = eligible
        .last()
        .filter(|other| !machine.busy && best.won_on_speed(other, choices, &proofs, &machine));
    let alternative = peer.and_then(|other| {
        Some(Alternative {
            checks: other.setup.check_run_id.clone()?,
            writing: other.setup.last.as_ref()?.id.clone(),
        })
    });
    let peer_id = peer.map(|c| &c.setup.model.id);
    let local = take_local_failure(&machine, choices, &best, &eligible, &mut proofs);
    let local_review_id = local.as_ref().map(|r| r.id.clone());
    let setup = best.setup;
    let projection = Projection::new(&machine, cat, choices, &setup, &evidence);
    // Keep the history page bounded and every decision inspectable by ID.
    let failure = chat.remove(&setup.model.id).filter(failed);
    let chat_failure_id = failure.as_ref().map(|r| r.id.clone());
    let previous = other_setups.take(&setup);
    let other_setup_id = previous.as_ref().map(|r| r.id.clone());
    let mut history = page.recent;
    let recent = history.len();
    for proof in proofs
        .get(&setup.model.id)
        .into_iter()
        .chain(failure.as_ref())
        .chain(previous.as_ref())
        .chain(local.as_ref())
        .chain(setup.last.as_ref())
        .chain(peer_id.and_then(|id| proofs.get(id)))
        .chain(peer_id.and_then(|id| older_speed.get(id)))
    {
        if !history.iter().any(|r| r.id == proof.id) {
            history.push(proof.clone());
        }
    }
    history[recent..].sort_unstable_by(|a, b| (b.at, &b.id).cmp(&(a.at, &a.id)));
    let variants: HashMap<_, _> = cat.models.iter().map(|m| (m.identity(), m)).collect();
    let reviewable = history
        .iter()
        .filter_map(|r| {
            let model = variants.get(&r.identity)?;
            (r.quant == model.quant).then(|| (r.id.clone(), model.id.clone()))
        })
        .collect();
    Ok(Home {
        coding: None,
        alternative,
        smaller: smaller.map(|c| {
            let model = c.setup.model;
            Smaller {
                identity: model.identity(),
                id: model.id,
                title: model.title,
                quant: model.quant,
            }
        }),
        chat_failure_id,
        other_setup_id,
        local_review_id,
        ruled_out_chat,
        reviewable,
        projection,
        machine,
        setup,
        choices: choices.clone(),
        indexed: cat.models.iter().filter(|m| indexed(m)).count(),
        fits,
        no_good_chat,
        measured,
        imported: (imported > 0).then_some(imported),
        catalog_date: cat.as_of.clone(),
        publisher_checked_at: None,
        history,
    })
}

/// Auto has already ranked the chat files. Reuse each file's decisive
/// answer for this job, even if a newer writing sample supplied its speed.
fn take_local_failure(
    machine: &Machine,
    choices: &Choices,
    best: &evidence::Candidate,
    others: &[evidence::Candidate],
    proofs: &mut HashMap<String, Run>,
) -> Option<Run> {
    let offer = &best.setup;
    if choices.selected.is_some()
        || choices.layers.is_some()
        || choices.repair_engine
        || machine.busy
        || machine.unavailable
        || !machine.apps_known
        || offer.blocked.is_some()
        || best.ruled_out()
        || offer.check_run_id.is_some()
        || (offer.model_bytes == 0 && offer.runtime_bytes == 0)
    {
        return None;
    }
    let file = others
        .iter()
        .map(|c| &c.setup)
        .filter(|s| {
            s.failed_checks
                && s.blocked.is_none()
                && s.installed
                && s.model_bytes == 0
                && s.local_copy_bytes == 0
                && s.runtime_bytes == 0
                && !s.runtime_id.is_empty()
        })
        // The one that came closest is worth another look. A tie goes to the newer test.
        .max_by_key(|s| {
            let run = proofs.get(&s.model.id)?;
            let right = run.checks.iter().filter(|c| c.passed).count();
            Some((right, run.at, &run.id))
        })?;
    proofs.remove(&file.model.id)
}

fn failed(r: &Run) -> bool {
    r.verdict
        .is_some_and(|v| v.reason == crate::verdict::Reason::Failed)
}

pub(crate) fn unresolved_failure(db: &History, h: &Home) -> Result<Option<Run>> {
    let mut snapshot = evidence::read(
        db,
        &h.machine,
        std::slice::from_ref(&h.setup),
        h.choices.evidence_level(),
        None,
        |_, _, _| {},
    )?;
    let id = &h.setup.model.id;
    Ok(snapshot
        .selected
        .remove(id)
        .filter(failed)
        .or_else(|| snapshot.chat.remove(id).filter(failed)))
}

pub fn placement(machine: &Machine, v: &Variant, c: &Choices, manual: Option<u32>) -> Setup {
    let adapter = adapter(machine);
    let candidate = if manual == Some(0) { None } else { adapter };
    let threads = match c.priority {
        Priority::Quiet => machine.threads.div_ceil(4).clamp(1, 4),
        _ => machine.threads.div_ceil(2).clamp(1, 12),
    };
    let weights = v.bytes();
    let cache = cache::Cache::new(v, c.context);
    let reserve_ram = if c.reserve {
        3 * GIB
    } else {
        (machine.ram_total / 8).clamp(512 * MIB, 2 * GIB)
    };
    let reserve_gpu = if c.reserve { 2 * GIB } else { 768 * MIB };
    let gpu_overhead = 768 * MIB;
    let max = v.layers + 1;
    // b13171 assigns the input, output and blocks before choosing backend
    // buffers. Use the file spans on either dedicated backend, even when
    // previewing from zero layers. Actual allocations remain loader readings.
    let layout = adapter
        .filter(|g| !machine.unified && matches!(g.backend.as_str(), "cuda" | "vulkan"))
        .and_then(|_| layout::reviewed(v));
    let weight_bytes = |layers| {
        layout.map_or_else(
            || weights * u64::from(layers) / u64::from(max),
            |cost| cost.bytes(layers),
        )
    };
    let layers = manual
        .unwrap_or_else(|| {
            let Some(card) = candidate else { return 0 };
            if machine.unified {
                // Only the workspace differs when every layer shares one pool.
                let base = reserve_ram + weights + cache.split(0).host();
                let cpu = base + PROCESSOR_WORKSPACE;
                let accelerated = base + gpu_overhead;
                return if machine
                    .ram_available
                    .is_some_and(|n| (cpu..accelerated).contains(&n))
                {
                    0
                } else {
                    max
                };
            }
            let budget = card
                .free
                .unwrap_or_default()
                .saturating_sub(reserve_gpu + gpu_overhead);
            layout::fit(max, budget, |n| weight_bytes(n) + cache.split(n).device())
        })
        .min(max);
    let gpu = candidate.filter(|_| layers > 0);
    let backend = gpu.map_or("cpu", |g| g.backend.as_str());
    // Retain the full host-side allowance for mapped pages. An unreviewed
    // file gets the size-based approximation, never another file’s layout.
    let placed = weight_bytes(layers);
    let context_memory = cache.split(if machine.unified { 0 } else { layers });
    let host = context_memory.host();
    let (gpu_needed, ram_needed) = if layers == 0 {
        (0, weights + host + PROCESSOR_WORKSPACE)
    } else if machine.unified {
        (0, weights + host + gpu_overhead)
    } else {
        (
            placed + context_memory.device() + gpu_overhead,
            weights - placed + host + 384 * MIB,
        )
    };
    let available = machine
        .ram_available
        .filter(|&n| n <= machine.ram_total && machine.ram_total > 0);
    let blocked = if layers > 0 && gpu.is_none() {
        Some("gpuUnknown")
    } else if gpu_needed > 0 && gpu_needed + reserve_gpu > gpu.and_then(|g| g.free).unwrap_or(0) {
        Some("gpu")
    } else {
        match available {
            None => Some("memoryUnknown"),
            Some(n) if ram_needed + reserve_ram > n => Some("memory"),
            _ => None,
        }
    };
    Setup {
        model: v.clone(),
        backend: backend.into(),
        gpu: gpu.map(|g| g.name.clone()),
        layers,
        cpu_experts: 0,
        threads,
        context: c.context,
        cache: "f16".into(),
        installed: false,
        model_bytes: weights,
        local_copy_bytes: 0,
        runtime_bytes: 0,
        runtime_id: String::new(),
        resumable_bytes: 0,
        alternate_engine: false,
        bundled_cpu: false,
        disk_needed: 0,
        gpu_needed,
        ram_needed,
        context_memory,
        cache_profile_date: cache.as_of,
        layout: layout.map(|cost| cost.note()),
        loading_ram: (machine.platform == "windows" && gpu_needed > 0)
            .then_some(weights + host + 384 * MIB),
        reserve_gpu: if gpu_needed > 0 { reserve_gpu } else { 0 },
        reserve_ram,
        blocked: blocked.map(str::to_owned),
        graphics_issue: None,
        last: None,
        timing: None,
        failed_checks: false,
        check_run_id: None,
        local_runtime: None,
        package: None,
    }
}
