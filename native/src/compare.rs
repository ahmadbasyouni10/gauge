//! A controlled coding study. Native code owns verified server processes, the
//! exclusive lease and device identity. The optional adapter owns the isolated
//! Linux clients and held-out graders. No code from an imported study runs.
mod adapter;
mod conditions;
pub mod edit;
mod measured;
mod protocol;
mod recipe;

use crate::history::{
    History,
    studies::{self, Receipt},
};
use crate::{
    catalog::Catalog,
    library::{self, Library},
    plan::Home,
    process, session,
};
use adapter::Adapter;
use anyhow::{Context, Result, ensure};
pub use conditions::Block;
use conditions::{admit, match_host};
use gauge_runner::{Event, select_device, start_study};
use measured::Measured;
use recipe::{Pick, Recipe};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};

const STUDY_STOPPED: &str =
    "Gauge detected a game and stopped the coding study. Try again when the game is closed.";
const EDIT_STOPPED: &str =
    "Gauge detected a game and stopped the edit. Try again when the game is closed.";

#[derive(clap::Args)]
pub struct Options {
    /// JSON picks from your installed catalog. See coding/compare.example.json.
    #[arg(long)]
    recipe: PathBuf,
    /// Run trusted code from this checkout. The default only previews the workload.
    #[arg(long,requires_all=["node","adapter","results"])]
    execute: bool,
    /// Path to your trusted host Node 24 executable.
    #[arg(long)]
    node: Option<PathBuf>,
    /// Path to coding/adapter.mjs in a trusted checkout of this release.
    #[arg(long)]
    adapter: Option<PathBuf>,
    /// New private directory for candidate edits, grading transcripts and the final report.
    #[arg(long)]
    results: Option<PathBuf>,
    /// Explicitly allow a mapped expert placement above the resident estimate.
    /// It can page heavily or run out of memory.
    #[arg(long)]
    allow_mapped: bool,
    /// Windows only. Bound the resident set of every server to this many MiB.
    /// Mapped pages may be reread. GPU allocations and commit are separate.
    #[arg(long,value_parser=clap::value_parser!(u32).range(1024..=1048576))]
    working_set_mib: Option<u32>,
}

struct Study<'a> {
    measured: Option<Measured<'a>>,
    recipe: &'a Recipe,
    root: &'a Path,
    catalog: &'a Catalog,
    allow_mapped: bool,
    working_set_mib: Option<u32>,
    cancel: &'a AtomicBool,
    on_phase: &'a dyn Fn(edit::Phase),
}

fn save(dir: &Path, name: &str, data: &impl serde::Serialize) -> Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dir.join(name))?;
    file.write_all(&serde_json::to_vec_pretty(data)?)?;
    file.sync_all()?;
    Ok(())
}

impl Study<'_> {
    fn game_message(&self) -> &'static str {
        if self.measured.is_some() {
            EDIT_STOPPED
        } else {
            STUDY_STOPPED
        }
    }

    fn guarded<T>(&self, work: impl FnOnce(&Study<'_>) -> Result<T>) -> Result<T> {
        session::guard_coding(self.cancel, self.game_message(), |cancel| {
            work(&Study { cancel, ..*self })
        })
    }

    fn settings(&self, pick: &Pick) -> Result<(Home, Library)> {
        ensure!(!self.cancel.load(Ordering::Relaxed), "Cancelled.");
        let (h, lib) = self.recipe.settings(self.root, pick)?;
        ensure!(!h.machine.has_game(), self.game_message());
        admit(&h, self.allow_mapped, self.working_set_mib)?;
        if let Some(measured) = self.measured {
            measured.verify(&h, self.catalog)?;
        }
        Ok((h, lib))
    }

    fn preview(&self) -> Result<Value> {
        let mut files = vec![];
        for pick in &self.recipe.models {
            let (h, _) = self.recipe.settings(self.root, pick)?;
            let s = &h.setup;
            let problem = admit(&h, self.allow_mapped, self.working_set_mib)
                .err()
                .map(|e| e.to_string());
            files.push(json!({
                "id":pick.id,"title":s.model.title,"quant":s.model.quant,
                "bytes":s.model.bytes(),"installed":s.installed,"build":s.runtime_id,
                "localCopyBytes":s.local_copy_bytes,
                "gpu":s.gpu,"gpuLayers":s.layers,"cpuExperts":s.cpu_experts,
                "readingAt":h.machine.at,"residentEstimate":s.blocked,
                "mappedExperiment":conditions::mapped(&h),"problem":problem
            }));
        }
        Ok(json!({
            "models":files,"tasks":self.recipe.tasks,"clients":self.recipe.clients,
            "context":self.recipe.context,"threads":self.recipe.threads,"cache":"q8_0",
            "rounds":self.recipe.rounds,"attempts":self.recipe.attempts(),
            "workingSetMiB":self.working_set_mib,"downloadBytes":0,"clientTimeLimitSeconds":self.recipe.attempts()*180,
            "scope":"Loading, file verification and grading take extra time. No study started."
        }))
    }

    fn run(&self, adapter: &Adapter, folder: &Path) -> Result<Value> {
        let _lock = session::lease(self.root)?;
        ensure!(
            cfg!(any(target_os = "windows", target_os = "linux")),
            "The coding clients require Linux or Windows with WSL2."
        );
        ensure!(!folder.try_exists()?, "Choose a new results directory.");
        let (study, stamp) = self.guarded(|active| active.measure(adapter, folder))?;
        // Stop observing before committing a complete study. An interrupted
        // adapter must never publish a receipt or replace a previous import.
        save(folder, "conditions.json", &stamp)?;
        process::check_cancel()?;
        History::open(self.root)?.save_study(&study, Some(&stamp))?;
        Ok(
            json!({"id":study.id,"attempts":self.recipe.attempts(),"sha256":stamp.sha256,"complete":true}),
        )
    }

    fn measure(&self, adapter: &Adapter, folder: &Path) -> Result<(crate::coding::Study, Receipt)> {
        let (h, lib) = self.settings(&self.recipe.models[0])?;
        let host = &h.machine;
        let probe = session::installed_launch(&lib, &h.setup, self.cancel)?;
        ensure!(!self.cancel.load(Ordering::Relaxed), "Cancelled.");
        let device = select_device(&probe.spec, self.cancel)?;
        drop(probe);
        let config = self.recipe.config(self.catalog, host, &h.setup, &device)?;
        for pick in &self.recipe.models[1..] {
            let (candidate, _) = self.settings(pick)?;
            same_backend(&h, &candidate)?;
        }
        let mut dir = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        #[cfg(not(unix))]
        dir.recursive(false);
        dir.create(folder)
            .context("Cannot create a new private results directory.")?;
        let request = |op: &str| json!({"action":op,"directory":folder,"config":config});
        eprintln!("Checking the isolated clients and grader.");
        adapter.invoke(None, request("prepare"), 300, self.cancel, || Ok(()))?;
        let mut blocks = vec![];
        for (round, pick) in self.recipe.order() {
            eprintln!(
                "Round {round}/{} · {} · verifying files",
                self.recipe.rounds, pick.id
            );
            let (block, _) = self.block(adapter, &h, &device, pick, round, request("block"))?;
            save(
                folder,
                &format!("{}-r{round}/measurements.json", pick.id),
                &block,
            )?;
            blocks.push(block);
        }
        adapter.invoke(None, request("pack"), 120, self.cancel, || Ok(()))?;
        let (study, digest) = studies::read(&folder.join("coding.json"), self.catalog)?;
        self.recipe.confirm(&study, &blocks, &device)?;
        let stamp = Receipt {
            schema: "gauge.coding-host.v1".into(),
            sha256: digest,
            machine: host.clone(),
            backend: h.setup.backend.clone(),
            gpu: h.setup.gpu.clone(),
            build: h.setup.runtime_id.clone(),
            device,
            threads: self.recipe.threads,
            blocks,
            working_set_mib: self.working_set_mib,
            protocol: adapter.protocol.clone(),
        };
        Ok((study, stamp))
    }

    fn block(
        &self,
        adapter: &Adapter,
        initial: &Home,
        device: &str,
        pick: &Pick,
        round: u32,
        mut request: Value,
    ) -> Result<(Block, Vec<u8>)> {
        let (h, lib) = self.settings(pick)?;
        same_backend(initial, &h)?;
        (self.on_phase)(edit::Phase::Verifying);
        let prepared = session::installed_launch(&lib, &h.setup, self.cancel)?;
        let spec = &prepared.spec;
        let (fresh, _) = self.settings(pick)?;
        same_backend(initial, &fresh)?;
        let mut record = Block::new(&fresh.machine, &h.setup, round)?;
        let sample = RefCell::new(&mut record);
        let start = Instant::now();
        let resident = self
            .working_set_mib
            .map(|n| usize::try_from(u64::from(n) * crate::plan::MIB))
            .transpose()?;
        let progress = |event| {
            let mut b = sample.borrow_mut();
            match event {
                Event::Placement {
                    gpu_layers,
                    total_layers,
                } => {
                    b.layers = Some(gpu_layers);
                    b.total_layers = Some(total_layers);
                }
                Event::ModelBuffers {
                    host_mib,
                    device_mib,
                } => {
                    b.host_buffer_mib = Some(host_mib);
                    b.gpu_buffer_mib = Some(device_mib);
                }
                _ => (),
            }
        };
        let read = || -> Result<_> {
            let machine = gauge_sensors::sample(self.root);
            ensure!(!machine.has_game(), self.game_message());
            Ok(machine)
        };
        let loading = || {
            sample
                .borrow_mut()
                .observe_loading(&initial.machine, &read()?, &h.setup)
        };
        (self.on_phase)(edit::Phase::Loading);
        let mut server = start_study(spec, self.cancel, resident, &progress, &loading)?;
        record.startup_ms = start.elapsed().as_millis() as u64;
        ensure!(
            server.device() == device,
            "The runtime selected a different GPU."
        );
        if spec.layers > 0 {
            let total = record
                .total_layers
                .context("The runtime did not report GPU placement.")?;
            ensure!(
                total > 0 && record.layers == Some(total.min(spec.layers)),
                "Actual GPU placement conflicts with the request."
            );
            eprintln!(
                "Loader reported {}/{} GPU layers.",
                record.layers.unwrap_or(0),
                total
            );
        }
        if let Some(measured) = self.measured {
            measured.placement(&record)?;
        }
        request["model"] = json!(pick.id);
        let editing = request["action"] == "edit";
        if !editing {
            request["round"] = json!(round);
        }
        let mut watch = || record.observe(&initial.machine, &read()?, &h.setup);
        watch()?;
        let attempts = self.recipe.tasks.len() * self.recipe.clients.len();
        (self.on_phase)(edit::Phase::Editing);
        let response = adapter.invoke(
            Some(&mut server),
            request,
            if editing {
                460
            } else {
                attempts as u64 * 230 + 45
            },
            self.cancel,
            &mut watch,
        )?;
        watch()?;
        drop(server);
        Ok((record, response))
    }
}

fn same_backend(first: &Home, next: &Home) -> Result<()> {
    match_host(&first.machine, &next.machine, &first.setup)?;
    ensure!(
        first.setup.runtime_id == next.setup.runtime_id
            && first.setup.backend == next.setup.backend
            && first.setup.gpu == next.setup.gpu,
        "The runtime or GPU changed between blocks."
    );
    Ok(())
}

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub report: studies::Report,
    pub advice: crate::coding_advice::Advice,
    pub clients: bool,
    pub mapped: bool,
    pub blocked: Option<String>,
    /// The picked model or its engine still has to be downloaded.
    pub missing: bool,
}

/// Keep unrelated task suites, imports, different machines and incomplete
/// receipts out of Home. They remain available by ID in the CLI.
pub(crate) fn latest(
    root: &Path,
    machine: &gauge_sensors::Machine,
    library: &Library,
    clients: bool,
) -> Result<Option<Comparison>> {
    let history = History::open(root)?;
    let ids = history.recent_studies()?;
    if ids.is_empty() {
        return Ok(None);
    }
    let catalog = history.catalog()?;
    for id in ids {
        let Ok(Some(report)) = history.study(&id) else {
            continue;
        };
        let advice = crate::coding_advice::advise(&report, machine, &catalog);
        if !advice.comparable || !advice.same_machine {
            continue;
        }
        let mut mapped = false;
        let mut blocked = None;
        let mut missing = false;
        if let (Some(index), Some(receipt)) = (advice.pick, report.local.as_ref()) {
            let measured = Measured {
                report: &report,
                receipt,
                row: &report.study.rows[index],
            };
            let recipe = measured.recipe();
            let quote = recipe.quote(machine, &catalog, library, &recipe.models[0]);
            blocked = quote
                .and_then(|h| {
                    mapped = conditions::mapped(&h);
                    missing = !conditions::ready(&h.setup);
                    admit(&h, true, receipt.working_set_mib)?;
                    measured.verify(&h, &catalog)
                })
                .err()
                .map(|err| err.to_string());
        }
        return Ok(Some(Comparison {
            report,
            advice,
            clients,
            mapped,
            blocked,
            missing,
        }));
    }
    Ok(None)
}

pub fn compare(options: Options) -> Result<Value> {
    ensure!(
        options.working_set_mib.is_none() || cfg!(windows),
        "Working set controls require Windows."
    );
    let root = library::app_dir()?;
    let catalog = History::open(&root)?.catalog()?;
    let recipe = Recipe::load(&options.recipe, &catalog)?;
    let study = Study {
        measured: None,
        recipe: &recipe,
        root: &root,
        catalog: &catalog,
        allow_mapped: options.allow_mapped,
        working_set_mib: options.working_set_mib,
        cancel: process::interruption(),
        on_phase: &|_| {},
    };
    if !options.execute {
        return study.preview();
    }
    let adapter = Adapter::new(
        options
            .node
            .as_deref()
            .context("Supply the path to Node.")?,
        options
            .adapter
            .as_deref()
            .context("Supply the Gauge adapter.")?,
        &recipe.tasks,
    )?;
    let dir = std::path::absolute(
        options
            .results
            .as_deref()
            .context("Supply a fresh results directory.")?,
    )?;
    study.run(&adapter, &dir)
}
