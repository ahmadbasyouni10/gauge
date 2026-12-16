#![forbid(unsafe_code)]

use gauge_local::{
    checks::Level,
    machine, model,
    plan::{Choices, Priority},
    process, report,
};

use anyhow::{Context, Result, ensure};
use clap::{Args, Parser, Subcommand, ValueEnum};
use machine::{Doctor, Runtime, Snapshot};
use report::Measurements;
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Write},
    path::{Path, PathBuf},
};

const SNAPSHOT: &str = "gauge.machine.v1";
// Explore includes a plan and potentially two saved measurements per indexed file.
const EXPLORE_LIMIT: usize = 32 * 1024 * 1024;
const OUTPUT_TAKEN: &str = "choose a new --output filename";

#[derive(Parser)]
#[command(
    name = "gauge",
    version,
    about = "Inventory local hardware and measure llama.cpp prompt processing and generation."
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
    /// Write a new JSON file instead of printing it. Existing files are never overwritten.
    #[arg(long, global = true)]
    output: Option<PathBuf>,
}

#[derive(Subcommand)]
enum Command {
    /// Compare a local writing test with the nearest one under different app activity.
    CompareApps { id: String },
    /// Check a proposed public report or preview one local result. No upload.
    Rig {
        #[arg(long, required_unless_present = "check", conflicts_with = "check")]
        preview: Option<String>,
        /// Review against the catalog and reports bundled in this build.
        #[arg(long, value_name = "JSON")]
        check: Option<PathBuf>,
    },
    /// Compare installed models with isolated coding clients on Linux or Windows with WSL.
    Compare(gauge_local::compare::Options),
    /// Ask the measured coding setup for a single ungraded change. No files are edited.
    Edit(gauge_local::compare::edit::Options),
    /// List coding studies, open one, or import a report as unverified evidence.
    Studies {
        #[arg(long, conflicts_with = "import")]
        id: Option<String>,
        #[arg(long)]
        import: Option<PathBuf>,
    },
    /// Inspect model fits, local evidence and tools. Refresh checks GitHub without downloading models.
    Explore {
        #[arg(long)]
        refresh: bool,
        #[command(flatten)]
        preferences: Preferences,
        #[arg(long, value_enum, default_value_t)]
        level: Level,
    },
    /// Inspect public Hugging Face files or a GitHub release. Reads the last local copy by default.
    #[command(after_help = "gauge discover --online
gauge discover --recent --online
gauge discover --search Qwen3.5 --online
gauge discover --files unsloth/Qwen3.5-9B-GGUF --online
gauge discover --files bartowski/Qwen2.5-1.5B-Instruct-GGUF --online --memory
gauge discover --release opencode --online")]
    Discover {
        /// List public GGUF repositories by creation date. The default list is Trending.
        #[arg(long, conflicts_with_all = ["search", "files", "revision", "release"])]
        recent: bool,
        /// Send this public query to Hugging Face. Searches are never cached.
        #[arg(long, requires = "online", conflicts_with_all = ["files","release"])]
        search: Option<String>,
        /// Check model files at one public Hugging Face repository.
        #[arg(long, value_name = "PUBLISHER/REPO", conflicts_with = "release")]
        files: Option<String>,
        /// Look up a specific commit from the reviewed file index.
        #[arg(long, value_name = "SHA", requires = "files", conflicts_with_all = ["recent","search","release"])]
        revision: Option<String>,
        /// Also check the original model on Hugging Face for a CPU estimate (128 KiB extra).
        #[arg(long, requires_all = ["files", "online"], conflicts_with_all = ["recent","search","release","revision"])]
        memory: bool,
        /// Look up the latest GitHub release for a reviewed tool ID.
        #[arg(long, value_name = "TOOL")]
        release: Option<String>,
        /// Request up to 1 MiB of public metadata. No weights or executables.
        #[arg(long)]
        online: bool,
    },
    /// Choose a model from available memory, installed weights and local evidence.
    Recommend(Selection),
    /// Test one verified model, save its measurements and unload it.
    #[command(
        after_help = "Review the costs, then use the quote with the same settings.
  gauge recommend --level json --priority speed --reserve
  gauge test --level json --priority speed --reserve --accept QUOTE"
    )]
    Test {
        #[command(flatten)]
        selection: Selection,
        /// Approve the download or temporary copy from 'gauge recommend' with the same settings.
        #[arg(long, value_name = "QUOTE")]
        accept: Option<String>,
        /// Measure the writing workload alone. No quality verdict.
        #[arg(long, conflicts_with = "level")]
        speed_only: bool,
    },
    /// Record an untimed prefill and decode graph from an already tested installation.
    Xray {
        /// Catalog ID of the tested model.
        #[arg(long)]
        model: String,
        /// Override automatic placement. Zero means processor only.
        #[arg(long)]
        layers: Option<u32>,
        #[command(flatten)]
        preferences: Preferences,
        /// Approve a temporary local copy for split files. Never downloads.
        #[arg(long, value_name = "QUOTE")]
        accept: Option<String>,
    },
    /// Fetch one measurement's timeline without loading the model.
    Replay { id: String },
    /// Read older local result folders without changing their contents.
    Import { path: PathBuf },
    /// Remember a model folder and count complete file sets by name and size.
    Link {
        path: PathBuf,
        /// Check for one exact model ID, including a saved publisher choice.
        #[arg(long)]
        model: Option<String>,
    },
    /// List up to 500 recent completed measurements in this profile.
    History {
        /// Start browsing all saved measurements, up to 40 at a time.
        #[arg(long)]
        page: bool,
        /// Continue from the previous page's next value.
        #[arg(long, value_name = "CURSOR")]
        after: Option<String>,
    },
    /// Read memory, check runtime availability and optionally inspect GGUF shards.
    Doctor {
        #[arg(long)]
        runtime_dir: Option<PathBuf>,
        #[arg(long)]
        model: Option<PathBuf>,
        /// Explicit path to a trusted nvidia-smi. Omit for no external probes.
        #[arg(long)]
        nvidia_smi: Option<PathBuf>,
    },
    /// Inspect the model and preview flags without loading weights or launching a process.
    Plan(Workload),
    /// Run the llama-bench executable in the specified trusted directory.
    Run {
        #[command(flatten)]
        workload: Workload,
        #[arg(long)]
        runtime_dir: PathBuf,
        /// Explicit path to a trusted nvidia-smi.
        #[arg(long)]
        nvidia_smi: Option<PathBuf>,
        /// Stop llama-bench after this many seconds. Excludes model hashing.
        #[arg(long,default_value_t=900,value_parser=clap::value_parser!(u64).range(1..=86400))]
        timeout: u64,
        #[arg(long, value_enum)]
        profile: Profile,
    },
    /// Verify rates, timing dispersion and row pairings in a Gauge or raw llama-bench file.
    Check {
        #[arg(long)]
        input: PathBuf,
    },
    /// Pair a raw llama-bench JSON array with its pre-run doctor snapshot.
    Ingest {
        #[arg(long)]
        input: PathBuf,
        #[arg(long)]
        snapshot: PathBuf,
        #[arg(long, value_enum)]
        profile: Profile,
    },
}

#[derive(Args)]
struct Preferences {
    /// In Auto, speed favors faster writing. Quality prefers deeper passed chat tests,
    /// then larger files on a single device. Quiet limits processor threads.
    #[arg(long, value_enum, default_value_t)]
    priority: Priority,
    /// Leave more memory free for other apps.
    #[arg(long)]
    reserve: bool,
    /// Context length in tokens.
    #[arg(long, default_value_t = Choices::default().context)]
    context: u32,
}

impl Preferences {
    fn into_choices(self) -> Choices {
        Choices {
            priority: self.priority,
            reserve: self.reserve,
            context: self.context,
            ..Default::default()
        }
    }
}

// Keep the options that produce a quote identical to those that redeem it.
#[derive(Args)]
struct Selection {
    /// Use this catalog model ID in place of Auto.
    #[arg(long)]
    model: Option<String>,
    /// Use a separate verified engine without replacing the original.
    #[arg(long, requires = "model")]
    repair_engine: bool,
    /// Override automatic placement for a selected model. Zero means processor only.
    #[arg(long, requires = "model")]
    layers: Option<u32>,
    #[command(flatten)]
    preferences: Preferences,
    /// Quick, standard and deep check chat. Each other choice tests one job three ways.
    #[arg(long, value_enum, default_value_t)]
    level: Level,
}

impl Selection {
    fn into_choices(self) -> Choices {
        Choices {
            selected: self.model,
            repair_engine: self.repair_engine,
            layers: self.layers,
            level: self.level,
            ..self.preferences.into_choices()
        }
    }
}

#[derive(Clone, Copy, ValueEnum, Debug)]
enum Profile {
    Quiet,
    Desktop,
    Busy,
}

#[derive(Clone, Copy, ValueEnum)]
enum Cache {
    F16,
    #[value(name = "q8_0", alias = "q8-0")]
    Q8_0,
}

#[derive(Args)]
struct Workload {
    /// A local GGUF file. For split models choose shard 00001.
    #[arg(long)]
    model: PathBuf,
    /// Comma-separated prior token counts. Include 0. For a sweep try 0,4096,8192,16384.
    #[arg(long,default_value="0",value_delimiter=',',value_parser=clap::value_parser!(u32).range(0..=1048576))]
    depths: Vec<u32>,
    #[arg(long,default_value_t=3,value_parser=clap::value_parser!(u32).range(1..=100))]
    repeats: u32,
    /// Layers requested on the GPU. Zero is the conservative starting point.
    #[arg(long,default_value_t=0,value_parser=clap::value_parser!(u32).range(0..=999))]
    gpu_layers: u32,
    /// Keep expert tensors for this many initial mixture-of-experts layers on CPU.
    #[arg(long,default_value_t=0,value_parser=clap::value_parser!(u32).range(0..=999))]
    cpu_experts: u32,
    /// KV cache format. Q8_0 also requests flash attention.
    #[arg(long, value_enum, default_value = "f16")]
    cache: Cache,
    /// Override the benchmark's thread count.
    #[arg(long,value_parser=clap::value_parser!(u32).range(1..=4096))]
    threads: Option<u32>,
    /// Request flash attention. Required for Q8_0 value caching.
    #[arg(long)]
    flash: bool,
}

impl Workload {
    fn flags(&mut self) -> Result<Vec<String>> {
        self.depths.sort_unstable();
        ensure!(
            self.depths.first() == Some(&0)
                && self.depths.len() <= 64
                && self.depths.windows(2).all(|w| w[0] != w[1]),
            "provide 1–64 distinct depths including 0"
        );
        let mut args = Vec::new();
        let mut push = |key: &str, value: String| args.extend([key.to_owned(), value]);
        push("-ngl", self.gpu_layers.to_string());
        if self.cpu_experts > 0 {
            push("--n-cpu-moe", self.cpu_experts.to_string());
        }
        if let Some(t) = self.threads {
            push("-t", t.to_string());
        }
        if self.flash || matches!(self.cache, Cache::Q8_0) {
            push("-fa", "on".into());
        }
        let cache = match self.cache {
            Cache::F16 => "f16",
            Cache::Q8_0 => "q8_0",
        };
        push("-ctk", cache.into());
        push("-ctv", cache.into());
        push("-p", "512".into());
        push("-n", "128".into());
        push(
            "-d",
            self.depths
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(","),
        );
        push("-r", self.repeats.to_string());
        push("-o", "json".into());
        Ok(args)
    }
}

fn execute(command: Command) -> Result<Value> {
    match command {
        Command::CompareApps { id } => {
            let root = gauge_local::library::app_dir()?;
            Ok(serde_json::to_value(
                gauge_local::conditions::compare_apps(&root, &id)?,
            )?)
        }
        Command::Rig { preview, check } => {
            if let Some(path) = check {
                return Ok(serde_json::to_value(gauge_local::rigs::check_file(&path)?)?);
            }
            let root = gauge_local::library::app_dir()?;
            let id = preview.context("Choose a local test ID.")?;
            let result = gauge_local::rigs::preview(&root, &id)?;
            Ok(serde_json::from_str(&result.payload)?)
        }
        Command::Compare(options) => gauge_local::compare::compare(options),
        Command::Edit(options) => gauge_local::compare::edit::run(options),
        Command::Studies { id, import } => {
            let root = gauge_local::library::app_dir()?;
            let db = gauge_local::history::History::open(&root)?;
            if let Some(file) = import {
                return Ok(serde_json::to_value(
                    db.import_study(&file, &db.catalog()?)?,
                )?);
            }
            if let Some(id) = id {
                return Ok(serde_json::to_value(
                    db.study(&id)?.context("No study with this ID.")?,
                )?);
            }
            Ok(serde_json::to_value(db.studies()?)?)
        }
        Command::Explore {
            refresh,
            preferences,
            level,
        } => {
            let root = gauge_local::library::app_dir()?;
            let opts = Choices {
                level,
                ..preferences.into_choices()
            };
            let index = gauge_local::plan::explore(
                &root,
                opts,
                false,
                refresh.then(process::interruption),
            )?;
            Ok(serde_json::to_value(index)?)
        }
        Command::Discover {
            recent,
            search,
            files,
            revision,
            memory,
            release,
            online,
        } => {
            use gauge_local::index::publisher::{Query, estimate, lookup};
            let query = if recent {
                Query::Recent
            } else if let Some(text) = search {
                Query::Search { text }
            } else if let Some(repo) = files {
                match revision {
                    Some(revision) => Query::Revision { repo, revision },
                    None => Query::Files { repo },
                }
            } else if let Some(tool) = release {
                Query::Release { tool, repo: None }
            } else {
                Query::Trending
            };
            let root = gauge_local::library::app_dir()?;
            let request = online.then(process::interruption);
            let answer = lookup(&root, &query, request)?
                .context("No saved copy. Add --online to check the publisher.")?;
            let answer = if memory {
                estimate(
                    &root,
                    &query,
                    &answer.memory_request()?,
                    request.context("Use --online to check memory.")?,
                )?
            } else {
                answer
            };
            Ok(serde_json::to_value(answer)?)
        }
        Command::Recommend(selection) => {
            let root = gauge_local::library::app_dir()?;
            let opts = selection.into_choices();
            let home = gauge_local::plan::recommend(&root, &opts, false)?;
            let mut report = serde_json::to_value(&home)?;
            if home.setup.blocked.is_none() && !home.machine.busy {
                report["quote"] = Value::String(quote(&home)?);
            }
            Ok(report)
        }
        Command::Test {
            selection,
            accept,
            speed_only,
        } => run_session(
            selection.into_choices(),
            accept.as_deref(),
            gauge_local::session::Job::Test,
            speed_only,
        ),
        Command::Xray {
            model,
            layers,
            preferences,
            accept,
        } => run_session(
            Choices {
                selected: Some(model),
                layers,
                ..preferences.into_choices()
            },
            accept.as_deref(),
            gauge_local::session::Job::Xray,
            false,
        ),
        Command::Replay { id } => {
            let root = gauge_local::library::app_dir()?;
            let db = gauge_local::history::History::open(&root)?;
            Ok(serde_json::to_value(
                db.trace(&id)?
                    .context("No replay recorded for this result.")?,
            )?)
        }
        Command::Import { path } => {
            let root = gauge_local::library::app_dir()?;
            let mut db = gauge_local::history::History::open(&root)?;
            let catalog = db.catalog()?;
            Ok(serde_json::to_value(db.import(&path, &catalog)?)?)
        }
        Command::Link { path, model } => {
            let root = gauge_local::library::app_dir()?;
            link_folder(&root, &std::path::absolute(path)?, model.as_deref())
        }
        Command::History { page, after } => {
            let root = gauge_local::library::app_dir()?;
            let db = gauge_local::history::History::open(&root)?;
            if page || after.is_some() {
                Ok(serde_json::to_value(db.page(after.as_deref())?)?)
            } else {
                Ok(serde_json::to_value(db.list()?)?)
            }
        }
        Command::Doctor {
            runtime_dir,
            model,
            nvidia_smi,
        } => {
            let machine = Snapshot::capture(nvidia_smi.as_deref())?;
            let runtime = Runtime::discover(runtime_dir.as_deref());
            let model = model.as_deref().map(model::inspect).transpose()?;
            let mut notes = machine.notes(model.as_ref());
            if !runtime.bench {
                notes.push("llama-bench missing. Point --runtime-dir to an unpacked llama.cpp release for this OS and CPU.");
            }
            Ok(serde_json::to_value(Doctor {
                schema: SNAPSHOT,
                machine,
                runtime,
                model,
                notes,
            })?)
        }
        Command::Plan(mut workload) => {
            let flags = workload.flags()?;
            let model = model::inspect(&workload.model)?;
            let machine = Snapshot::capture(None)?;
            Ok(
                json!({"mode":"preview","model":model,"benchmarkArgs":flags,"notes":machine.notes(Some(&model))}),
            )
        }
        Command::Run {
            mut workload,
            runtime_dir,
            nvidia_smi,
            timeout,
            profile,
        } => {
            let _lease = gauge_local::session::lease(&gauge_local::library::app_dir()?)?;
            let flags = workload.flags()?;
            let exe = runtime_dir.join(machine::program("llama-bench"));
            ensure!(exe.is_file(), "llama-bench missing in runtime directory");
            let model = model::inspect(&workload.model)?;
            eprintln!("Hashing {} GGUF file(s) before timing", model.shards);
            let hashes = model.hashes()?;
            let mut argv = vec![
                OsString::from("-m"),
                workload.model.canonicalize()?.into_os_string(),
            ];
            argv.extend(flags.iter().map(OsString::from));
            let machine = Snapshot::capture(nvidia_smi.as_deref())?;
            let data = process::invoke(&exe, &argv, timeout, report::LIMIT)?;
            let result = Measurements::parse(
                serde_json::from_slice(&data).context("llama-bench returned invalid JSON")?,
            )?;
            result.verify_request(&model.name, &workload.depths, workload.repeats)?;
            Ok(result.report(&machine, &format!("{profile:?}"), &flags, &hashes))
        }
        Command::Check { input } => {
            let mut value = report::read_json(&input)?;
            if value.is_object() {
                ensure!(value["meta"]["schema"] == 1, "unsupported Gauge schema");
                value = value["rows"].take();
            }
            Ok(Measurements::parse(value)?.summary())
        }
        Command::Ingest {
            input,
            snapshot,
            profile,
        } => {
            let mut snap = report::read_json(&snapshot)?;
            ensure!(
                snap["schema"] == SNAPSHOT,
                "use a doctor snapshot from this machine captured before timing"
            );
            let machine: Snapshot = serde_json::from_value(snap["machine"].take())?;
            machine.validate()?;
            let measurements = Measurements::parse(report::read_json(&input)?)?;
            if let Some(name) = snap["model"]["name"].as_str() {
                measurements.verify_model(name)?;
            }
            Ok(measurements.report(&machine, &format!("{profile:?}"), &[], &[]))
        }
    }
}

// Bind consent to the same immutable parts of a recommendation as the desktop.
// Free bytes and timestamps can change. Resource admission runs again separately.
fn quote(home: &gauge_local::plan::Home) -> Result<String> {
    use gauge_local::session::{Job, Offer};
    use sha2::{Digest, Sha256};
    let offer = Offer::from_home(home, Job::Test);
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(&offer)?)))
}

fn check_consent(home: &gauge_local::plan::Home, accept: Option<&str>) -> Result<()> {
    let s = &home.setup;
    let bytes = s.model_bytes + s.runtime_bytes;
    let copy = s.local_copy_bytes;
    if let Some(accepted) = accept {
        ensure!(
            quote(home)? == accepted,
            "The setup no longer matches your quote. Run 'gauge recommend' again with the same options."
        );
    } else {
        ensure!(
            bytes == 0 && copy == 0,
            "This setup needs {bytes} download bytes and {copy} temporary copy bytes. Review 'gauge recommend' with the same options, then pass --accept QUOTE."
        );
    }
    Ok(())
}

fn link_folder(root: &Path, path: &Path, selected: Option<&str>) -> Result<Value> {
    let db = gauge_local::history::History::open(root)?;
    let catalog = db.selected_catalog(selected)?;
    let identity = selected
        .map(|id| catalog.get(id).map(|m| m.identity()))
        .transpose()?;
    let matched =
        gauge_local::library::Library::matching_sets(root, path, &catalog, identity.as_deref());
    // Empty folders are useful before a move. Registration is independent
    // of today's matches, and only a later hash check verifies the contents.
    db.link(path)?;
    let mut reply = json!({"linked":true, "matchedSets":matched, "model":selected});
    if matched == 0 {
        reply["hint"] = json!(
            "No complete file set matched by name and size. Choose the folder containing all GGUF parts. For a saved publisher choice, include --model ID."
        );
    }
    Ok(reply)
}

fn run_session(
    opts: Choices,
    accept: Option<&str>,
    job: gauge_local::session::Job,
    speed_only: bool,
) -> Result<Value> {
    use gauge_local::session::{Controller, Offer, Stage};
    let root = gauge_local::library::app_dir()?;
    let (home, _) = gauge_local::plan::build(&root, &opts)?;
    let offer = Offer::from_home(&home, job);
    offer.check(&home)?;
    check_consent(&home, accept)?;
    let controller = Controller::default();
    controller.start(
        root,
        if speed_only {
            offer.speed_only()
        } else {
            offer
        },
    )?;
    let mut phase = Stage::Idle;
    loop {
        if process::check_cancel().is_err() {
            controller.stop()
        }
        let state = controller.status();
        if state.stage != phase {
            phase = state.stage;
            eprintln!("{phase:?}");
        }
        if phase.done() {
            if phase == Stage::Complete
                && let Some(graph) = state.graph
            {
                let s = &home.setup;
                let mut value = serde_json::to_value(graph)?;
                value["source"] = json!({
                    "method":"llama.cpp evaluation callback",
                    "timed":false,
                    "receivedAt":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_millis(),
                    "model":s.model.id,"identity":s.model.identity(),"quant":s.model.quant,
                    "build":s.runtime_id,"backend":s.backend,"layers":s.layers,
                    "cpuExperts":s.cpu_experts,"threads":s.threads,"context":s.context,"cache":s.cache
                });
                return Ok(value);
            }
            return trial_output(state);
        }
        std::thread::sleep(std::time::Duration::from_millis(80));
    }
}

fn trial_output(state: gauge_local::session::Status) -> Result<Value> {
    let record = state
        .run
        .context(state.error.unwrap_or_else(|| "Cancelled.".into()))?;
    let mut value = serde_json::to_value(record)?;
    if let Some(earlier) = state.previous_failure {
        value["previousFailure"] = serde_json::to_value(earlier)?;
    }
    Ok(value)
}

fn main() -> Result<()> {
    gauge_local::plan::check_cpu_package_if_requested();
    gauge_local::xray::worker_if_requested();
    let cli = Cli::parse();
    if let Some(path) = &cli.output {
        ensure!(!path.is_symlink() && !path.try_exists()?, OUTPUT_TAKEN);
    }
    process::listen()?;
    let budget = compact_budget(&cli.command);
    let refreshing = matches!(
        cli.command,
        Command::Explore { refresh: true, .. }
            | Command::Discover {
                online: true,
                search: None,
                ..
            }
    );
    let output = execute(cli.command)?;
    // A successful refresh already committed its copy. A late Ctrl+C must
    // not report that update as cancelled.
    if !refreshing {
        process::check_cancel()?;
    }
    let bytes = encode(&output, budget)?;
    if let Some(path) = cli.output {
        save_output(&path, |file| file.write_all(&bytes))?;
    } else {
        io::stdout().lock().write_all(&bytes)?;
    }
    Ok(())
}

fn save_output(path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>) -> Result<()> {
    // A failed write must leave the final name free for a retry. Another
    // writer can still claim it between the initial check and publication.
    let dir = path.parent().context(OUTPUT_TAKEN)?;
    let mut staged = tempfile::NamedTempFile::new_in(dir).context("cannot create output")?;
    write(staged.as_file_mut())
        .and_then(|()| staged.as_file().sync_all())
        .context("cannot save output. Check free disk space.")?;
    if let Err(err) = staged.persist_noclobber(path) {
        ensure!(
            err.error.kind() != io::ErrorKind::AlreadyExists,
            OUTPUT_TAKEN
        );
        return Err(err.error).context("cannot publish output");
    }
    Ok(())
}

fn compact_budget(command: &Command) -> Option<usize> {
    match command {
        Command::Explore { .. } => Some(EXPLORE_LIMIT),
        Command::Discover { .. } => Some(4 * 1024 * 1024),
        // The page bounds source summaries at 2 MB. Allow the envelope,
        // recomputed verdicts and any memory readings restored from replays.
        Command::History { page: true, .. } | Command::History { after: Some(_), .. } => {
            Some(2 * report::LIMIT)
        }
        // The graph has a separate worker limit. Allow a small provenance envelope.
        Command::Xray { .. } => Some(gauge_local::xray::MAX_BYTES + 4096),
        _ => None,
    }
}

fn encode(output: &Value, compact_budget: Option<usize>) -> Result<Vec<u8>> {
    let (mut bytes, limit) = if let Some(limit) = compact_budget {
        (serde_json::to_vec(output)?, limit)
    } else {
        (serde_json::to_vec_pretty(output)?, report::LIMIT)
    };
    bytes.push(b'\n');
    ensure!(
        bytes.len() <= limit,
        "This report exceeds its {limit} byte limit."
    );
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linking_a_folder_distinguishes_registration_from_detection() -> Result<()> {
        let profile = tempfile::tempdir()?;
        let root = profile.path();
        let library = root.join("模型 Zoë");
        std::fs::create_dir_all(&library)?;
        let response = link_folder(root, &library, None)?;
        assert_eq!(response["linked"], true);
        assert_eq!(response["matchedSets"], 0);
        assert!(
            response["hint"]
                .as_str()
                .unwrap()
                .contains("all GGUF parts")
        );
        let model = link_folder(root, &library, Some("q25-05"))?;
        assert_eq!(model["model"], "q25-05");
        assert_eq!(model["matchedSets"], 0);
        let wrong = root.join("not selected");
        std::fs::create_dir(&wrong)?;
        assert!(link_folder(root, &wrong, Some("no-such-id")).is_err());
        let db = gauge_local::history::History::open(root)?;
        assert_eq!(db.links()?.models, [library]);
        Ok(())
    }

    #[test]
    fn output_can_retry_after_a_partial_write() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("結果 Zoë.json");
        let bytes = encode(&json!({"runs": []}), None)?;
        let failed = save_output(&path, |file| {
            file.write_all(&bytes[..4])?;
            Err(io::ErrorKind::StorageFull.into())
        });
        assert!(failed.is_err());
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 0);
        save_output(&path, |file| file.write_all(&bytes))?;
        assert_eq!(std::fs::read(path)?, bytes);
        Ok(())
    }

    #[test]
    fn output_never_replaces_a_file_created_during_export() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("result.json");
        let failed = save_output(&path, |file| {
            file.write_all(b"[]\n")?;
            File::create_new(&path)?.write_all(b"other writer")
        });
        assert_eq!(failed.unwrap_err().to_string(), OUTPUT_TAKEN);
        assert_eq!(std::fs::read(path)?, b"other writer");
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn discovery_requires_consent_for_searches_and_only_one_target() {
        let parse = |args: &str| Cli::try_parse_from(args.split_whitespace());
        assert!(parse("gauge discover").is_ok());
        assert!(parse("gauge discover --recent").is_ok());
        assert!(parse("gauge discover --recent --online").is_ok());
        for other in [
            "--search qwen",
            "--files owner/repo",
            "--revision abc",
            "--release opencode",
        ] {
            assert!(parse(&format!("gauge discover --recent {other} --online")).is_err());
        }
        assert!(parse("gauge discover --files owner/project").is_ok());
        assert!(parse("gauge discover --files owner/project --memory --online").is_ok());
        for invalid in [
            "--memory --online",
            "--files owner/project --memory",
            "--files owner/project --revision sha --memory --online",
            "--search qwen --memory --online",
            "--recent --memory --online",
            "--release opencode --memory --online",
            "--release opencode --revision sha --online",
            "--search qwen --revision sha --online",
        ] {
            assert!(
                parse(&format!("gauge discover {invalid}")).is_err(),
                "{invalid}"
            );
        }
        assert!(parse("gauge discover --search qwen").is_err());
        assert!(parse("gauge discover --search qwen --online").is_ok());
        assert!(parse("gauge discover --files owner/repo --release opencode --online").is_err());
        assert!(parse("gauge discover --files owner/repo --search qwen --online").is_err());
    }

    #[test]
    fn home_preferences_apply_to_every_planning_command() -> Result<()> {
        for command in ["recommend", "explore", "test", "xray"] {
            for priority in ["balanced", "speed", "quality", "quiet"] {
                let mut args = vec!["gauge", command, "--priority", priority, "--reserve"];
                if command == "xray" {
                    args.extend(["--model", "q35-2"]);
                }
                let preferences = match Cli::try_parse_from(args)?.command {
                    Command::Explore { preferences, .. } | Command::Xray { preferences, .. } => {
                        preferences
                    }
                    Command::Recommend(selection) | Command::Test { selection, .. } => {
                        selection.preferences
                    }
                    _ => unreachable!(),
                };
                let choices = preferences.into_choices();
                assert_eq!(json!(choices.priority), priority);
                assert!(choices.reserve);
            }
        }
        Ok(())
    }

    #[test]
    fn default_tests_and_explicit_placement_keep_their_constraints() -> Result<()> {
        for command in ["recommend", "test"] {
            let selection = match Cli::try_parse_from(["gauge", command])?.command {
                Command::Recommend(s) | Command::Test { selection: s, .. } => s,
                _ => unreachable!(),
            };
            assert_eq!(selection.into_choices(), Choices::default());
            assert!(Cli::try_parse_from(["gauge", command, "--priority", "fast"]).is_err());
            assert!(Cli::try_parse_from(["gauge", command, "--layers", "0"]).is_err());
            assert!(Cli::try_parse_from(["gauge", command, "--repair-engine"]).is_err());
        }
        let Command::Test { selection, .. } =
            Cli::try_parse_from(["gauge", "test", "--speed-only", "--priority", "quiet"])?.command
        else {
            unreachable!()
        };
        let quiet = gauge_local::plan::simulate("cpu", &selection.into_choices())?;
        assert_eq!(quiet.setup.threads, 2);
        assert!(
            Cli::try_parse_from(["gauge", "test", "--speed-only", "--level", "quick"]).is_err()
        );
        Ok(())
    }

    #[test]
    fn approval_binds_preferences_even_when_the_same_file_and_costs_fit() -> Result<()> {
        use gauge_local::plan::simulate;
        let fixed = [
            "--model",
            "q35-2",
            "--layers",
            "0",
            "--context",
            "8192",
            "--level",
            "json",
        ];
        let settings = ["--priority", "speed", "--reserve"];
        let args = ["gauge", "recommend"]
            .into_iter()
            .chain(fixed)
            .chain(settings);
        let Command::Recommend(selection) = Cli::try_parse_from(args)?.command else {
            unreachable!()
        };
        let offered = simulate("cpu", &selection.into_choices())?;
        assert_eq!(offered.choices.level, Level::Json);
        assert_eq!(offered.setup.context, 8192);
        assert_eq!(offered.setup.reserve_ram, 3 * 1024 * gauge_local::plan::MIB);
        let decision = quote(&offered)?;
        for (flags, matches) in [
            (settings.as_slice(), true),
            (&["--priority", "speed"], false),
            (&["--priority", "quality", "--reserve"], false),
        ] {
            let args = ["gauge", "test", "--accept", &decision]
                .into_iter()
                .chain(fixed)
                .chain(flags.iter().copied());
            let Command::Test {
                selection, accept, ..
            } = Cli::try_parse_from(args)?.command
            else {
                unreachable!()
            };
            let home = simulate("cpu", &selection.into_choices())?;
            assert_eq!(home.setup.model.id, offered.setup.model.id);
            assert_eq!(home.setup.model_bytes, offered.setup.model_bytes);
            assert_eq!(home.setup.threads, offered.setup.threads);
            assert_eq!(
                check_consent(&home, accept.as_deref()).is_ok(),
                matches,
                "{flags:?}"
            );
        }
        Ok(())
    }

    #[test]
    fn trial_json_preserves_the_flat_run_and_an_optional_previous_failure() -> Result<()> {
        use gauge_local::{history::Run, session::Status};
        let mut fixture: Value =
            serde_json::from_str(include_str!("../../desktop/spec/recorded-splits.json"))?;
        let mut run: Run = serde_json::from_value(fixture["setup"]["last"].take())?;
        run.trace = None;
        let mut state = Status {
            run: Some(run.clone()),
            ..Default::default()
        };
        assert_eq!(trial_output(state.clone())?, json!(run));
        let mut previous = run.clone();
        previous.id = "earlier".into();
        state.previous_failure = Some(Box::new(previous.clone()));
        let mut result = trial_output(state)?;
        assert_eq!(
            result.as_object_mut().unwrap().remove("previousFailure"),
            Some(json!(previous))
        );
        assert_eq!(result, json!(run));
        Ok(())
    }

    #[test]
    fn approval_tracks_the_offered_bytes_and_source_across_commands() {
        let mut h = gauge_local::plan::simulate("cpu", &Default::default()).unwrap();
        h.setup.model_bytes = h.setup.model.bytes();
        assert!(check_consent(&h, None).is_err());
        let decision = quote(&h).unwrap();
        let accepted = Some(decision.as_str());
        h.machine.at += 500;
        check_consent(&h, accepted).unwrap();
        h.setup.model.revision.push('1');
        assert!(check_consent(&h, accepted).is_err());
        h.setup.model.revision.pop();
        h.setup.runtime_bytes += 1;
        assert!(check_consent(&h, accepted).is_err());
        h.setup.runtime_bytes -= 1;
        h.setup.disk_needed += 1;
        assert!(check_consent(&h, accepted).is_err());
        h.setup.disk_needed -= 1;
        h.setup.local_copy_bytes += 1;
        assert!(check_consent(&h, accepted).is_err());
        h.setup.local_copy_bytes -= 1;
        h.choices.level = Level::Deep;
        assert!(check_consent(&h, accepted).is_err());
        h.setup.model_bytes = 0;
        h.setup.runtime_bytes = 0;
        h.setup.local_copy_bytes = 10;
        assert!(check_consent(&h, None).is_err());
        h.setup.local_copy_bytes = 0;
        check_consent(&h, None).unwrap();
        assert!(Cli::try_parse_from(["gauge", "test", "--download"]).is_err());
    }

    #[test]
    fn compact_graphs_have_the_worker_budget_without_expanding_legacy_reports() {
        let node = json!({"op":"MUL_MAT","stage":"feedForward","layer":3,
            "shape":[2048,6,1,1],"device":"CUDA0"});
        let nodes = vec![node; 6000];
        let data = json!({"prefill":{"nodes":nodes},"decode":{"nodes":nodes}});
        let recent = Cli::try_parse_from(["gauge", "history"]).unwrap();
        assert!(encode(&data, compact_budget(&recent.command)).is_err());
        let graph = Cli::try_parse_from(["gauge", "xray", "--model", "sample"]).unwrap();
        let bytes = encode(&data, compact_budget(&graph.command)).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), data);
    }

    #[test]
    fn explore_can_print_a_large_index_without_raising_the_report_limit() {
        let cpu = gauge_local::plan::simulate("cpu", &Default::default()).unwrap();
        let row = json!({"setup": cpu.setup, "answer": null, "ruledOut": false});
        let data = json!({"rows": vec![row; 2400]});
        let recent = Cli::try_parse_from(["gauge", "history"]).unwrap();
        assert!(encode(&data, compact_budget(&recent.command)).is_err());
        let explore = Cli::try_parse_from(["gauge", "explore"]).unwrap();
        let budget = compact_budget(&explore.command);
        let bytes = encode(&data, budget).unwrap();
        assert!(bytes.len() > report::LIMIT);
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), data);
        assert!(encode(&Value::String("a".repeat(EXPLORE_LIMIT)), budget).is_err());
    }

    #[test]
    fn validates_depths_and_flags() {
        let mut cmd = Cli::try_parse_from([
            "gauge", "plan", "--model", "a.gguf", "--depths", "512,0", "--cache", "q8-0",
        ])
        .unwrap();
        let Command::Plan(ref mut work) = cmd.command else {
            panic!()
        };
        let flags = work.flags().unwrap();
        assert!(flags.contains(&"0,512".to_owned()));
        assert!(flags.contains(&"q8_0".to_owned()));
        work.depths = vec![0, 0];
        assert!(work.flags().is_err());
        work.depths = vec![128];
        assert!(work.flags().is_err());
    }
}
