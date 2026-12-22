//! One local job. A page can accept a quote, send chat text, or stop the job.
//! Files, commands, ports and runtime credentials never cross the page boundary.
use crate::{
    history::{History, Run},
    library::{Library, Prepared, VerifiedParts},
    plan::{self, AdapterDetails, Choices, Home, Setup},
    trace::Recorder,
};
use anyhow::{Context, Result, bail, ensure};
use gauge_acquire::{
    Artifact, RuntimeConflict, check_file_in, ensure_engine, ensure_file_in, planned_file_bytes,
    validate_runtime_cancellable,
};
use gauge_runner::{Event, GraphicsUnavailable, Launch, Server};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    fs::{File, OpenOptions},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

mod activity;
#[cfg(all(test, unix))]
mod device_tests;
#[cfg(test)]
mod force_quit_tests;
#[cfg(test)]
mod publisher_tests;
#[cfg(test)]
mod trial_tests;
pub(crate) use activity::guard_coding;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Job {
    Test,
    Chat,
    Xray,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Offer {
    choices: Choices,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    repeat_of: Option<String>,
    apps: Vec<String>,
    #[serde(default)]
    apps_known: bool,
    model: String,
    identity: String,
    backend: String,
    gpu: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    adapter: Option<AdapterDetails>,
    layers: u32,
    threads: u32,
    runtime: String,
    #[serde(default)]
    alternate_engine: bool,
    model_bytes: u64,
    runtime_bytes: u64,
    disk_needed: u64,
    ram_needed: u64,
    gpu_needed: u64,
    reserve_ram: u64,
    reserve_gpu: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    loading_ram: Option<u64>,
    #[serde(default)]
    local_copy_bytes: u64,
    #[serde(default)]
    sources: Vec<String>,
    job: Job,
    // Only the native timing harness can omit the user-facing checks.
    #[serde(skip)]
    speed_only: bool,
}

impl Offer {
    pub fn from_home(h: &Home, job: Job) -> Self {
        let s = &h.setup;
        Self {
            choices: h.choices.clone(),
            repeat_of: None,
            apps: h.machine.apps.clone(),
            apps_known: h.machine.apps_known,
            model: s.model.id.clone(),
            identity: s.model.identity(),
            backend: s.backend.clone(),
            gpu: s.gpu.clone(),
            adapter: s
                .gpu
                .as_deref()
                .and_then(|name| plan::reading(&h.machine, name, &s.backend))
                .map(AdapterDetails::from),
            layers: s.layers,
            threads: s.threads,
            runtime: s.runtime_id.clone(),
            alternate_engine: s.alternate_engine,
            model_bytes: s.model_bytes,
            runtime_bytes: s.runtime_bytes,
            disk_needed: s.disk_needed,
            ram_needed: s.ram_needed,
            gpu_needed: s.gpu_needed,
            reserve_ram: s.reserve_ram,
            reserve_gpu: s.reserve_gpu,
            loading_ram: s.loading_ram,
            local_copy_bytes: s.local_copy_bytes,
            sources: s.model.files.iter().map(|f| s.model.url(f)).collect(),
            job,
            speed_only: false,
        }
    }

    pub fn speed_only(mut self) -> Self {
        self.speed_only = true;
        self
    }

    pub fn installed_test(&self, id: &str) -> bool {
        self.job == Job::Test
            && self.model == id
            && self.model_bytes == 0
            && self.runtime_bytes == 0
            && self.local_copy_bytes == 0
    }

    /// The installed small trial authorizes one fresh file and one host's CPU engine.
    pub fn small_cpu_trial(&self) -> bool {
        use std::env::consts::{ARCH, OS};
        self.small_cpu_trial_on(OS, ARCH, option_env!("GAUGE_CPU_SHA256"))
    }

    fn small_cpu_trial_on(&self, os: &str, arch: &str, packaged_pin: Option<&str>) -> bool {
        const MODEL_BYTES: u64 = 397_808_192;
        const SHA256: &str = "6eb923e7d26e9cea28811e1a8e852009b21242fb157b26149d3b188f3a8c8653";
        // Archive and extraction costs from the approved b13171 pins. Apple
        // silicon shares one binary between CPU and Metal placements.
        let packaged = packaged_pin
            .filter(|pin| crate::catalog::digest(pin, 64))
            .map(|pin| format!("b13171-win-static-{pin}"));
        let (archive, expanded) = match (os, arch, self.runtime.as_str()) {
            ("linux", "x86_64", "b13171-linux-cpu") => (23_947_989, 61_305_854),
            ("macos", "aarch64", "b13171-macos-metal-arm64") => (17_281_988, 44_905_494),
            ("windows", "x86_64", id) if packaged.as_deref() == Some(id) => (0, 0),
            ("windows", "x86_64", "b13171-win-cpu") if packaged_pin.is_none() => {
                (25_741_203, 67_541_277)
            }
            _ => return false,
        };
        // A catalog update cannot increase the trial budget or swap the file.
        let Ok(catalog) = crate::catalog::Catalog::bundled() else {
            return false;
        };
        let Ok(model) = catalog.get("q25-05") else {
            return false;
        };
        let [file] = model.files.as_slice() else {
            return false;
        };
        let choices = Choices {
            selected: Some(model.id.clone()),
            layers: Some(0),
            level: crate::checks::Level::Quick,
            context: 4096,
            ..Choices::default()
        };
        self.job == Job::Test
            && !self.speed_only
            && self.repeat_of.is_none()
            && self.choices == choices
            && self.model == model.id
            && model.title == "Qwen2.5 0.5B"
            && model.quant == "Q4_K_M"
            && self.identity == SHA256
            && file.sha256 == SHA256
            && self.sources == [model.url(file)]
            && self.model_bytes == MODEL_BYTES
            && file.bytes == MODEL_BYTES
            && self.local_copy_bytes == 0
            && self.backend == "cpu"
            && self.layers == 0
            && self.gpu.is_none()
            && self.adapter.is_none()
            && self.gpu_needed == 0
            && self.reserve_gpu == 0
            && self.loading_ram.is_none()
            // At 4096 tokens this file uses 48 MiB of F16 cache. The worker
            // rechecks the exact thread count and reserve against the host.
            && self.ram_needed == MODEL_BYTES + 48 * plan::MIB + plan::PROCESSOR_WORKSPACE
            && (512 * plan::MIB..=2048 * plan::MIB).contains(&self.reserve_ram)
            && (1..=12).contains(&self.threads)
            && !self.alternate_engine
            && self.runtime_bytes == archive
            && self.disk_needed == MODEL_BYTES + archive + expanded + 64 * plan::MIB
    }

    /// Bound the opt-in installed-app test before the worker sees the quote.
    pub fn first_cpu_trial(&self) -> bool {
        self.job == Job::Test
            && self.choices == Choices::default()
            && self.backend == "cpu"
            && self.layers == 0
            && self.gpu.is_none()
            && self.adapter.is_none()
            && (1..=6_000_000_000).contains(&self.model_bytes)
            && self.runtime_bytes == 0
            && self.local_copy_bytes == 0
            && self.runtime.starts_with("b13171-win-static-")
    }

    // Check the original offer both before transfer and immediately before load.
    fn check_machine(&self, machine: &gauge_sensors::Machine) -> Result<()> {
        ensure!(
            !machine.unavailable,
            "Gauge couldn’t check current activity. Check the setup again."
        );
        ensure!(
            !machine.busy,
            "A game or heavy graphics workload is running. Try again when it finishes."
        );
        ensure!(
            match (&self.gpu, &self.adapter) {
                (None, None) => self.backend == "cpu",
                (Some(name), Some(expected)) => plan::reading(machine, name, &self.backend)
                    .is_some_and(|gpu| AdapterDetails::from(gpu) == *expected),
                _ => false,
            },
            "The graphics device or driver changed. Check the recommendation again."
        );
        // The sensor returns distinct categories. Order alone cannot change the
        // workload, but a new category can invalidate the speed comparison.
        ensure!(
            self.apps_known == machine.apps_known
                && self.apps.len() == machine.apps.len()
                && machine.apps.iter().all(|app| self.apps.contains(app)),
            "Open apps changed. Check the recommendation again."
        );
        Ok(())
    }

    // Bind the estimates shown on Home. Free memory is a live reading and
    // can change as long as the same placement still fits.
    fn same_memory(&self, s: &Setup) -> bool {
        self.ram_needed == s.ram_needed
            && self.gpu_needed == s.gpu_needed
            && self.reserve_ram == s.reserve_ram
            && self.reserve_gpu == s.reserve_gpu
            && self.loading_ram == s.loading_ram
    }

    // Recheck the accepted split, never a new Auto placement. Engine setup
    // can take minutes before the first weights move. Check again at load.
    fn check_fit(&self, machine: &gauge_sensors::Machine, s: &Setup) -> Result<()> {
        self.check_machine(machine)?;
        let check = plan::placement(machine, &s.model, &self.choices, Some(self.layers));
        ensure!(
            check.blocked.is_none()
                && self.same_memory(&check)
                && check.backend == self.backend
                && check.gpu == self.gpu
                && check.threads == self.threads,
            "Available memory or processor settings changed. Check the recommendation again."
        );
        Ok(())
    }

    fn check_transfer(
        &self,
        machine: &gauge_sensors::Machine,
        lib: &Library,
        s: &Setup,
    ) -> Result<()> {
        self.check_fit(machine, s)?;
        // The engine is on disk now. Count only outstanding model bytes,
        // including any partial files that went away during installation.
        let mut needed = s.local_copy_bytes;
        if !s.installed {
            for (part, path) in s.model.files.iter().zip(lib.paths(&s.model)) {
                needed += planned_file_bytes(&lib.root, &path, part.bytes, &part.sha256)
                    .map_err(model_error)?;
            }
            ensure!(
                needed <= s.model_bytes.saturating_sub(s.resumable_bytes),
                "The model needs more disk space than before. Check the setup again."
            );
        }
        ensure!(
            machine
                .disk_available
                .is_some_and(|n| n >= needed + 64 * plan::MIB),
            "Check free disk space for the model and try again."
        );
        Ok(())
    }

    /// Reject the initial quote before asking for transfer permission.
    /// The worker checks it again with fresh resources before doing any work.
    pub fn check(&self, h: &Home) -> Result<()> {
        let s = &h.setup;
        ensure!(
            s.model.id == self.model
                && h.choices.context == self.choices.context
                && h.choices.level == self.choices.level
                && h.choices.priority == self.choices.priority
                && h.choices.reserve == self.choices.reserve
                && h.choices.repair_engine == self.choices.repair_engine
                && s.model.identity() == self.identity
                && s.backend == self.backend
                && s.gpu == self.gpu
                && s.layers == self.layers
                && s.threads == self.threads
                && s.runtime_id == self.runtime
                && s.alternate_engine == self.alternate_engine
                && self.same_memory(s)
                && s.model_bytes <= self.model_bytes
                && s.disk_needed <= self.disk_needed
                && s.local_copy_bytes <= self.local_copy_bytes
                && (s.model_bytes == 0
                    || s.model
                        .files
                        .iter()
                        .map(|f| s.model.url(f))
                        .eq(self.sources.iter().cloned()))
                && s.runtime_bytes <= self.runtime_bytes,
            "The available setup changed. Check the revised recommendation before starting."
        );
        self.check_machine(&h.machine)?;
        if let Some(block) = s.blocked.as_deref() {
            match (s.backend.as_str(), block) {
                (_, "modelCopy") => bail!(crate::library::ModelMismatch),
                (_, "runtimeCopy") => bail!(RuntimeConflict),
                ("cuda", "cudaDriver") => {
                    bail!(GraphicsUnavailable(
                        "Gauge couldn’t find nvcuda.dll. Check the NVIDIA driver."
                    ))
                }
                ("vulkan", "vulkanDriver") => {
                    bail!(GraphicsUnavailable(
                        "Gauge couldn’t find vulkan-1.dll. Check the graphics driver."
                    ))
                }
                ("cuda", "libcuda.so.1") => bail!(GraphicsUnavailable(
                    "Missing libcuda.so.1. Check the NVIDIA driver on the host computer."
                )),
                ("vulkan", "libvulkan.so.1") => bail!(GraphicsUnavailable(
                    "Missing libvulkan.so.1. On Ubuntu, install libvulkan1 and check again."
                )),
                _ => {}
            }
            if let Some(package) = plan::linux_package(block) {
                bail!("Missing {block}. On Ubuntu, install {package} and check again.");
            }
            let reason = match block {
                "diskUnknown" => "Gauge couldn’t check free disk space.",
                "disk" => "There’s no longer enough disk space for this setup.",
                "gpu" => "There’s too little free GPU memory for this placement.",
                "gpuUnknown" => "Gauge couldn’t confirm the selected graphics card.",
                "memory" => "There’s too little free RAM for this model.",
                "memoryUnknown" => "Gauge couldn’t check free RAM.",
                "runtimeUnavailable" => "No verified llama.cpp build is available for this system.",
                "repairBlocked" => {
                    "Check permissions on both engine folders in Gauge’s data folder."
                }
                "vcRuntime" => "This engine requires the Microsoft Visual C++ v14 runtime.",
                "cpuPackage" => "Reinstall Gauge to restore its included processor engine.",
                _ => "This setup is no longer available.",
            };
            bail!("{reason} Check the recommendation again.");
        }
        ensure!(
            self.job != Job::Xray || !s.bundled_cpu,
            "This CPU engine does not expose a forward-pass trace."
        );
        if self.job != Job::Test {
            ensure!(
                s.installed && s.runtime_bytes == 0,
                "The model or runtime moved. Test it again before continuing."
            );
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    #[default]
    Idle,
    Preflight,
    Runtime,
    Device,
    File,
    Verify,
    Load,
    Prompt,
    Generate,
    Check,
    Saving,
    Complete,
    Ready,
    Reply,
    Stopping,
    Cancelled,
    Failed,
}
impl Stage {
    pub fn done(&self) -> bool {
        matches!(
            self,
            Self::Idle | Self::Complete | Self::Failed | Self::Cancelled
        )
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Interruption {
    Game,
    ModelCopy,
    RuntimeCopy,
    Graphics,
}

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub stage: Stage,
    pub job: Option<Job>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub fraction: Option<f64>,
    /// The recorder's own latest reading, only while the model loads. A window
    /// can draw it without asking the sensors again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<Box<gauge_sensors::Machine>>,
    pub output: String,
    pub reply_id: Option<u32>,
    pub idle_warning: bool,
    pub truncated: bool,
    pub retry_download: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interruption: Option<Interruption>,
    pub run: Option<Run>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_failure: Option<Box<Run>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub graph: Option<Arc<gauge_xray::Trace>>,
    pub error: Option<String>,
}

enum Outcome {
    Measured(Box<Run>, Option<Box<Run>>),
    Graph(Arc<gauge_xray::Trace>),
    Closed,
}

#[derive(Default)]
struct Progress {
    status: Mutex<Status>,
    cancelled: AtomicBool,
    typed: AtomicBool,
}

impl Progress {
    fn begin(job: Job) -> Self {
        // Commands can arrive after a different worker has taken the slot.
        // The identifier only needs to live as long as this process.
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let status = Status {
            job: Some(job),
            session_id: Some(NEXT.fetch_add(1, Ordering::Relaxed).to_string()),
            stage: Stage::Preflight,
            ..Status::default()
        };
        Self {
            status: Mutex::new(status),
            ..Self::default()
        }
    }

    fn lock(&self) -> MutexGuard<'_, Status> {
        self.status.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn stage(&self, next: Stage, fraction: Option<f64>) {
        let mut s = self.lock();
        if !self.stopped() {
            if next != Stage::Load {
                s.machine = None;
            }
            s.stage = next;
            s.fraction = fraction.map(|x| x.clamp(0.0, 1.0));
        }
    }

    fn stopped(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }

    fn check(&self) -> Result<()> {
        ensure!(!self.stopped(), "Cancelled.");
        Ok(())
    }

    fn chat_idle_expired(&self, idle: Duration) -> bool {
        const LIMIT: Duration = Duration::from_secs(600);
        if idle < LIMIT - Duration::from_secs(60) {
            return false;
        }
        // Send and expiry contend for the same ready slot. A message accepted
        // just after recv_timeout must never be discarded by a late timeout.
        let mut state = self.lock();
        if state.stage != Stage::Ready {
            return false;
        }
        state.idle_warning = idle < LIMIT;
        if idle >= LIMIT {
            state.stage = Stage::Stopping;
            return true;
        }
        false
    }

    fn stop(&self, reason: Option<Interruption>) {
        let mut s = self.lock();
        if s.stage.done() || s.stage == Stage::Saving || self.stopped() {
            return;
        }
        self.cancelled.store(true, Ordering::Relaxed);
        s.stage = Stage::Stopping;
        s.idle_warning = false;
        s.fraction = None;
        s.output.clear();
        s.truncated = false;
        s.interruption = reason;
    }

    fn observe(&self, machine: &gauge_sensors::Machine) {
        if machine.has_game() {
            self.stop(Some(Interruption::Game));
        }
        let mut s = self.lock();
        if s.stage == Stage::Load {
            s.machine = Some(Box::new(machine.clone()));
        }
    }

    fn finish(&self, result: Result<Outcome>) {
        let mut s = self.lock();
        s.idle_warning = false;
        s.fraction = None;
        s.machine = None;
        s.output.clear();
        match result {
            Ok(Outcome::Measured(run, earlier)) => {
                s.stage = Stage::Complete;
                s.run = Some(*run);
                s.previous_failure = earlier;
            }
            _ if s.interruption == Some(Interruption::Game) => {
                s.stage = Stage::Failed;
                s.error = Some(match s.job {
                    Some(Job::Chat) => "Gauge detected a game and stopped local chat. Try again when the game is closed.",
                    Some(Job::Xray) => "Gauge stopped the trace without saving a graph. Try again when the game is closed.",
                    _ => "Gauge stopped the test without saving a result. Try again when the game is closed.",
                }.into());
            }
            _ if self.stopped() => s.stage = Stage::Cancelled,
            Ok(Outcome::Graph(graph)) => {
                s.stage = Stage::Complete;
                s.graph = Some(graph);
            }
            Ok(Outcome::Closed) => s.stage = Stage::Idle,
            Err(e) => {
                s.stage = Stage::Failed;
                if e.is::<crate::library::ModelMismatch>() {
                    s.interruption = Some(Interruption::ModelCopy);
                } else if e.is::<RuntimeConflict>() {
                    s.interruption = Some(Interruption::RuntimeCopy);
                } else if let Some(reason) = e.downcast_ref::<GraphicsUnavailable>() {
                    s.interruption = Some(Interruption::Graphics);
                    s.error = Some(reason.to_string());
                    return;
                }
                s.retry_download =
                    s.job == Some(Job::Test) && e.is::<gauge_acquire::TransferError>();
                s.error = Some(e.to_string());
            }
        }
    }
}

struct Task {
    progress: Arc<Progress>,
    messages: mpsc::SyncSender<String>,
}

#[derive(Default)]
pub struct Controller(Mutex<Option<Task>>);

impl Controller {
    pub fn start(&self, root: PathBuf, offer: Offer) -> Result<()> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        ensure!(
            slot.as_ref().is_none_or(|t| t.progress.lock().stage.done()),
            "A local session is already running."
        );
        let progress = Arc::new(Progress::begin(offer.job));
        let worker = progress.clone();
        let (messages, inbox) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("gauge-session".into())
            .spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    execute(&root, offer, &worker, inbox)
                }))
                .unwrap_or_else(|_| Err(anyhow::anyhow!("The local test stopped unexpectedly.")));
                worker.finish(result);
            })?;
        *slot = Some(Task { progress, messages });
        Ok(())
    }

    pub fn stop(&self) {
        self.stop_matching(None);
    }

    pub fn stop_session(&self, session_id: &str) {
        self.stop_matching(Some(session_id));
    }

    fn stop_matching(&self, session_id: Option<&str>) {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(job) = slot.as_ref() {
            if let Some(expected) = session_id
                && job.progress.lock().session_id.as_deref() != Some(expected)
            {
                return;
            }
            job.progress.stop(None);
        }
    }

    pub fn status(&self) -> Status {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        slot.as_ref()
            .map(|t| t.progress.lock().clone())
            .unwrap_or_default()
    }

    /// Someone is writing. Don't free the model under an unsent message.
    pub fn typing(&self, session_id: &str) {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(t) = slot.as_ref() else { return };
        let mut state = t.progress.lock();
        if state.job == Some(Job::Chat)
            && state.stage == Stage::Ready
            && state.session_id.as_deref() == Some(session_id)
        {
            state.idle_warning = false;
            t.progress.typed.store(true, Ordering::Relaxed);
        }
    }

    pub fn send(&self, session_id: &str, text: String, reply_id: u32) -> Result<()> {
        ensure!(
            !text.trim().is_empty() && text.chars().count() <= 4000,
            "Use a message of 1 to 4,000 characters."
        );
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let t = slot.as_ref().context("No model is running.")?;
        let mut state = t.progress.lock();
        ensure!(
            state.job == Some(Job::Chat) && state.session_id.as_deref() == Some(session_id),
            "This chat has ended."
        );
        ensure!(
            state.stage == Stage::Ready,
            "Wait for the current reply to finish."
        );
        ensure!(
            reply_id > state.reply_id.unwrap_or_default(),
            "This message has already been handled."
        );
        t.messages
            .try_send(text)
            .map_err(|_| anyhow::anyhow!("Local chat has stopped."))?;
        // The worker writes tokens under the same lock. A status read can
        // never attribute text left over from an earlier turn to this one.
        state.stage = Stage::Reply;
        state.idle_warning = false;
        state.output.clear();
        state.truncated = false;
        state.reply_id = Some(reply_id);
        Ok(())
    }
}

impl Drop for Controller {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn lease(root: &Path) -> Result<File> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("inference.lock"))
        .context("Cannot open the local test lock.")?;
    lock.try_lock()
        .context("Another Gauge session is using this computer. Stop it first.")?;
    Ok(lock)
}

/// Keep the loader's private split names until the last server handle closes.
pub(crate) struct PreparedLaunch {
    pub(crate) spec: Launch,
    model: Prepared,
}

pub(crate) fn installed_launch(
    lib: &Library,
    s: &Setup,
    cancel: &AtomicBool,
) -> Result<PreparedLaunch> {
    ensure!(
        s.installed && s.model_bytes == 0 && s.runtime_bytes == 0 && s.local_copy_bytes == 0,
        "Install the verified model and runtime first."
    );
    files(lib, s, &Progress::default(), cancel, None)
}

fn verify_engine(path: &Path, s: &Setup, cancel: &AtomicBool) -> Result<()> {
    if s.bundled_cpu {
        plan::bundled::validate(s, path, cancel)
            .context("The CPU engine failed verification. Reinstall Gauge before retrying.")
    } else {
        validate_runtime_cancellable(path, &s.backend, cancel)
            .context(RuntimeConflict)
            .context(if s.alternate_engine {
                "The second copy failed verification. Check the engine files before testing."
            } else {
                "The engine failed verification. Review a separate copy before testing."
            })
    }
}

fn engine(lib: &Library, s: &Setup, p: &Progress, cancel: &AtomicBool) -> Result<PathBuf> {
    p.check()?;
    p.stage(Stage::Runtime, None);
    if s.runtime_bytes == 0 {
        let path = s
            .local_runtime
            .clone()
            .unwrap_or_else(|| lib.root.join("runtimes").join(&s.runtime_id));
        verify_engine(&path, s, cancel)?;
        Ok(path)
    } else {
        ensure_engine(
            &lib.root,
            &s.backend,
            s.alternate_engine,
            cancel,
            &|done, total| p.stage(Stage::Runtime, Some(done as f64 / total.max(1) as f64)),
        )
        .map_err(|error| {
            if error.is::<gauge_acquire::ExistingFileMismatch>() {
                error.context(RuntimeConflict)
            } else {
                error
            }
        })
    }
}

fn model_error(error: anyhow::Error) -> anyhow::Error {
    if error.is::<gauge_acquire::ExistingFileMismatch>() {
        error.context(crate::library::ModelMismatch)
    } else {
        error
    }
}

fn files(
    lib: &Library,
    s: &Setup,
    p: &Progress,
    cancel: &AtomicBool,
    offer: Option<&Offer>,
) -> Result<PreparedLaunch> {
    prepare(
        lib,
        s,
        p,
        cancel,
        || engine(lib, s, p, cancel),
        || {
            let offer = offer.context("Install the verified model and runtime first.")?;
            let fresh = gauge_sensors::preflight(&lib.root);
            p.observe(&fresh);
            p.check()?;
            offer.check_transfer(&fresh, lib, s)
        },
    )
}

fn prepare(
    lib: &Library,
    s: &Setup,
    p: &Progress,
    cancel: &AtomicBool,
    resolve: impl FnOnce() -> Result<PathBuf>,
    before_transfer: impl FnOnce() -> Result<()>,
) -> Result<PreparedLaunch> {
    p.check()?;
    ensure!(
        s.installed == lib.installed(&s.model)
            && s.local_copy_bytes == lib.local_copy_bytes(&s.model),
        "The local model changed. Check the setup again."
    );
    let checked_engine = |transfer: bool| -> Result<PathBuf> {
        let dir = resolve()?;
        if transfer {
            p.stage(Stage::Device, None);
            gauge_runner::probe_device(
                &dir,
                &s.backend,
                s.gpu.as_deref(),
                s.gpu_needed + s.reserve_gpu,
                cancel,
            )?;
            p.check()?;
        }
        Ok(dir)
    };
    let check_transfer = || {
        before_transfer()?;
        p.check()
    };
    // A publisher alternative is a single file. Check its layout as soon
    // as its hash passes, before resolving the engine if it is already here.
    let check_layout = |path: &Path| -> Result<()> {
        if s.model.id.starts_with("hub-") {
            p.stage(Stage::Verify, None);
            crate::model::check_layout(path, &s.model, s.context, cancel)?;
        }
        Ok(())
    };
    let local = || -> Result<Prepared> {
        p.stage(Stage::Verify, Some(0.0));
        let model = lib.prepare(&s.model, s.local_copy_bytes, cancel, &|done, total| {
            p.stage(Stage::Verify, Some(done as f64 / total as f64))
        })?;
        check_layout(&model.first)?;
        Ok(model)
    };
    let (model, dir, transfer) = if s.local_copy_bytes > 0 {
        // A bad split cache must not cost an engine download either. The
        // staged files still get their own hashes after the device check.
        if s.runtime_bytes > 0 {
            p.stage(Stage::Verify, None);
            for (part, path) in s.model.files.iter().zip(lib.paths(&s.model)) {
                let hash = gauge_acquire::hash_file(&path, cancel, &|_, _| {})
                    .context("Cannot read the cached model. Check the model folder.")?;
                ensure!(hash == part.sha256, crate::library::ModelMismatch);
            }
        }
        let dir = checked_engine(true)?;
        check_transfer()?;
        (local()?, dir, true)
    } else if s.installed {
        // No weights to move. Reject a corrupt file before spending anything
        // on an engine. The launch still resolves the selected GPU.
        (local()?, checked_engine(false)?, false)
    } else {
        let paths = lib.paths(&s.model);
        let mut verified = VerifiedParts::default();
        let mut missing = Vec::with_capacity(paths.len());
        let total = s.model.bytes();
        let mut before = 0;
        for (part, path) in s.model.files.iter().zip(&paths) {
            p.check()?;
            let asset = Artifact {
                url: s.model.url(part),
                bytes: part.bytes,
                sha256: part.sha256.clone(),
            };
            missing.push((asset, path));
        }
        // A bad final shard must not cost a download of the first. Revisit
        // only pending paths after engine setup, then read free space again.
        let mut check_parts = || -> Result<bool> {
            for (asset, path) in std::mem::take(&mut missing) {
                p.check()?;
                if check_file_in(&lib.root, &asset, path, cancel, &|_, _| {
                    p.stage(Stage::Verify, None)
                })
                .map_err(model_error)?
                {
                    verified.hold(path, asset.bytes)?;
                    check_layout(path)?;
                    before += asset.bytes;
                } else {
                    missing.push((asset, path));
                }
            }
            Ok(!missing.is_empty())
        };
        let transfer = check_parts()?;
        let dir = checked_engine(transfer)?;
        if transfer {
            check_parts()?;
            check_transfer()?;
        }
        for (asset, path) in missing {
            p.check()?;
            verified.recheck(cancel)?;
            let progress = |done| Some((before + done) as f64 / total as f64);
            p.stage(Stage::File, progress(0));
            ensure_file_in(&lib.root, &asset, path, cancel, &|done, _| {
                if done == asset.bytes {
                    p.stage(Stage::Verify, None)
                } else {
                    p.stage(Stage::File, progress(done))
                }
            })
            .map_err(model_error)?;
            verified.hold(path, asset.bytes)?;
            check_layout(path)?;
            before += asset.bytes;
        }
        (verified.finish(&paths, cancel)?, dir, transfer)
    };
    if transfer {
        // The engine could have changed during the transfer. Recheck the
        // same directory without fetching anything or switching releases.
        p.stage(Stage::Runtime, None);
        verify_engine(&dir, s, cancel)?;
    }
    let spec = Launch {
        dir,
        model: model.first.clone(),
        layers: s.layers,
        cpu_experts: s.cpu_experts,
        threads: s.threads,
        context: s.context,
        cache: s.cache.clone(),
        backend: s.backend.clone(),
        gpu: s.gpu.clone(),
    };
    Ok(PreparedLaunch { spec, model })
}

fn execute(
    root: &Path,
    offer: Offer,
    p: &Arc<Progress>,
    inbox: mpsc::Receiver<String>,
) -> Result<Outcome> {
    let began = Instant::now();
    let lock = lease(root)?;
    p.check()?;
    // Pin the chosen file. A preference change must never authorize a different download.
    let mut choices = offer.choices.clone();
    choices.selected = Some(offer.model.clone());
    let (h, library) = plan::build_with_lease(root, &choices, Some(&lock))?;
    p.check()?;
    offer.check(&h)?;
    if let Some(id) = offer.repeat_of.as_deref() {
        ensure!(
            offer.job == Job::Test
                && !offer.speed_only
                && crate::conditions::can_repeat(
                    root,
                    id,
                    &h,
                    crate::conditions::RepeatStep::Start
                )?,
            "The earlier test or the open apps changed. Review the comparison again."
        );
    }
    let _watch = activity::Watch::start(p)?;
    let prepared = files(&library, &h.setup, p, &p.cancelled, Some(&offer))?;
    p.check()?;
    if h.setup.model.id.starts_with("hub-") {
        // Engine setup can take minutes after verification of a local file.
        prepared.model.recheck(&p.cancelled)?;
        crate::index::publisher::remember(&History::open(root)?, &h.setup.model, &p.cancelled)?;
        p.check()?;
    }
    let m = gauge_sensors::preflight(root);
    let sampled_at = Instant::now();
    p.observe(&m);
    offer.check_fit(&m, &h.setup)?;
    prepared.model.recheck(&p.cancelled)?;
    let ready = Ready {
        began,
        home: h,
        prepared,
        machine: m,
        sampled_at,
    };
    perform(root, offer, p, inbox, ready)
}

/// Every check has passed. Only the model load and the job itself remain.
struct Ready {
    began: Instant,
    home: Home,
    prepared: PreparedLaunch,
    machine: gauge_sensors::Machine,
    sampled_at: Instant,
}

fn perform(
    root: &Path,
    offer: Offer,
    p: &Arc<Progress>,
    inbox: mpsc::Receiver<String>,
    ready: Ready,
) -> Result<Outcome> {
    let Ready {
        began,
        home: h,
        prepared,
        machine: m,
        sampled_at,
    } = ready;
    let launch = &prepared.spec;
    p.stage(Stage::Load, None);
    if offer.job == Job::Xray {
        let graph = gauge_xray::trace(launch, &p.cancelled)?;
        p.check()?;
        return Ok(Outcome::Graph(Arc::new(graph)));
    }
    let observer = p.clone();
    let recorder = Recorder::start(offer.job, sampled_at, root, &m, launch, move |sample| {
        observer.observe(sample)
    });
    let launch_server = if recorder.is_some() && launch.layers > 0 {
        gauge_runner::start_with_placement
    } else {
        gauge_runner::start
    };
    let start = Instant::now();
    let reported = Cell::new(None);
    let mut server = launch_server(launch, &p.cancelled, &|event| {
        if let Some(record) = &recorder {
            record.event(&event);
        }
        if let Event::Placement { gpu_layers, .. } = event {
            reported.set(Some(gpu_layers));
        }
        if let Event::Load(f) = event {
            p.stage(Stage::Load, Some(f))
        }
    })?;
    let load_ms = start.elapsed().as_millis() as u64;
    if offer.job == Job::Chat {
        converse(&mut server, p, inbox)?;
        return Ok(Outcome::Closed);
    }
    let mut run = measure(root, &h.setup, m, &mut server, load_ms, p, recorder)?;
    run.repeat_of = offer.repeat_of;
    // Placement is still evidence when an optional recording is missing.
    run.reported_layers = reported.get().or(run.reported_layers);
    // End the speed trace before asking the correctness questions. No
    // generated answer or tool argument enters the replay or database.
    if !offer.speed_only {
        let level = offer.choices.level;
        let started = Instant::now();
        run.checks = crate::checks::run(
            &mut server,
            level,
            h.setup.context,
            &p.cancelled,
            &|done, total| {
                p.stage(Stage::Check, Some(done as f64 / total as f64));
            },
        )
        .context(
            "The answer checks stopped before a score could be saved. Check the runtime and retry.",
        )?;
        run.check_ms = Some(started.elapsed().as_millis() as u64);
        run.check_level = Some(level);
        run.grade();
    }
    drop(server);
    p.stage(Stage::Saving, None);
    p.check()?;
    if h.setup.runtime_bytes + h.setup.model_bytes + h.setup.local_copy_bytes == 0 {
        run.elapsed_ms = Some(began.elapsed().as_millis() as u64);
    }
    run.id = format!("local-{}-{}", run.at, &run.identity[..12]);
    let db = History::open(root)?;
    ensure!(
        db.store_observed(&run, reported.get())?,
        "This result is already saved."
    );
    let earlier = previous_failure(&db, &h, &run)?;
    Ok(Outcome::Measured(Box::new(run), earlier))
}

fn previous_failure(db: &History, h: &Home, run: &Run) -> Result<Option<Box<Run>>> {
    // Another run or a clock change can make the offer's history stale.
    // A shorter pass or a different job cannot repair a chat failure.
    // Correct answers still count when writing was too slow for this job.
    if run
        .verdict
        .is_none_or(|v| v.grade == crate::verdict::Grade::Ungraded || v.passed != v.expected)
    {
        return Ok(None);
    }
    Ok(plan::unresolved_failure(db, h)
        .context("Saved this test but could not check it against earlier runs. Reopen Home.")?
        .map(Box::new))
}

const WRITING_PROMPT: &str = "Write a 300-word introduction to how a bicycle turns. Cover steering, leaning and tire grip. Write in complete sentences and begin directly with the explanation.";

fn measure(
    root: &Path,
    s: &Setup,
    machine: gauge_sensors::Machine,
    server: &mut Server,
    load_ms: u64,
    p: &Progress,
    recorder: Option<Recorder>,
) -> Result<Run> {
    if let Some(record) = &recorder {
        p.check()?;
        record.loaded();
    }
    p.check()?;
    p.stage(Stage::Prompt, None);
    let answer = server.stream(
        json!({
            "messages": [{"role":"user", "content":WRITING_PROMPT}],
            "temperature":0, "seed":123, "max_tokens":crate::verdict::OUTPUT, "cache_prompt":false,
            "timings_per_token": recorder.is_some()
        }),
        &p.cancelled,
        &|event| {
            if let Some(record) = &recorder {
                record.event(&event);
            }
            if matches!(event, Event::Token(_) | Event::Thinking(_)) {
                p.stage(Stage::Generate, None)
            }
        },
    )?;
    ensure!(
        answer.output >= 2 && answer.decode > 0. && answer.prompt > 0 && answer.prefill > 0.,
        "The model stopped before a speed measurement was possible."
    );
    p.check()?;
    let after = gauge_sensors::sample(root);
    p.observe(&after);
    p.check()?;
    let trace = recorder
        .zip(answer.arrivals)
        .and_then(|(r, times)| r.finish(times, &after, &machine.apps));
    let gpu = if s.layers > 0 {
        s.gpu.clone().unwrap_or_default()
    } else {
        String::new()
    };
    let temperature = plan::reading(&machine, &gpu, &s.backend)
        .filter(|_| machine.unified == after.unified)
        .and_then(|g| plan::same_device(&after, g))
        .and_then(|g| g.temperature);
    let environment = crate::conditions::Environment::capture(&machine, s, trace.as_ref());
    Ok(Run {
        id: String::new(),
        at: after.at,
        identity: s.model.identity(),
        title: s.model.title.clone(),
        quant: s.model.quant.clone(),
        method: crate::verdict::WRITING.into(),
        build: s.runtime_id.clone(),
        cpu: machine.cpu,
        gpu,
        backend: if s.layers > 0 {
            s.backend.clone()
        } else {
            "cpu".into()
        },
        threads: s.threads,
        layers: s.layers as i32,
        cpu_experts: Some(s.cpu_experts),
        cache: s.cache.clone(),
        context: Some(s.context),
        depth: 0,
        prompt: answer.prompt,
        output: answer.output,
        repeats: 1,
        prefill: answer.prefill,
        decode: answer.decode,
        first_ms: Some(answer.first_ms),
        load_ms: Some(load_ms),
        elapsed_ms: None,
        temperature,
        apps: machine.apps,
        environment: Some(environment),
        repeat_of: None,
        checks: Vec::new(),
        check_level: None,
        check_ms: None,
        verdict: None,
        has_trace: trace.is_some(),
        memory_change: trace.as_ref().and_then(|t| t.memory_change().measured()),
        reported_layers: trace.as_ref().and_then(|t| t.reported_layers()),
        trace,
    })
}

fn converse(server: &mut Server, p: &Progress, inbox: mpsc::Receiver<String>) -> Result<()> {
    let mut messages: Vec<Value> = vec![];
    let mut idle = Instant::now();
    p.stage(Stage::Ready, None);
    loop {
        p.check()?;
        let text = match inbox.recv_timeout(Duration::from_millis(200)) {
            Ok(text) => text,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                ensure!(
                    server.alive(),
                    "The local runtime exited. Memory has been released."
                );
                if p.typed.swap(false, Ordering::Relaxed) {
                    idle = Instant::now();
                }
                if p.chat_idle_expired(idle.elapsed()) {
                    return Ok(());
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
        };
        if messages.len() >= 96 {
            bail!("Start a new chat to keep the conversation within memory.")
        }
        p.check_game(gauge_sensors::game_running())?;
        messages.push(json!({"role":"user","content":text}));
        let response = server.stream(
            json!({
                "messages": messages, "temperature":0.3, "max_tokens":768,
                "cache_prompt":true,
            }),
            &p.cancelled,
            &|e| {
                if let Event::Token(t) = e {
                    p.lock().output.push_str(&t);
                }
            },
        )?;
        p.lock().truncated = response.finish == "length";
        messages.push(json!({"role":"assistant","content":response.text}));
        idle = Instant::now();
        p.stage(Stage::Ready, None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slow_focused_pass_keeps_the_earlier_chat_miss() -> Result<()> {
        use crate::{
            checks::{self, Level},
            history::Check,
            verdict::Reason,
        };
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let h = plan::simulate(
            "cpu",
            &Choices {
                level: Level::Json,
                ..Choices::default()
            },
        )?;
        let s = &h.setup;
        let mut run: Run = serde_json::from_value(json!({
            "id":"chat", "at":1, "identity":s.model.identity(), "title":s.model.title,
            "quant":s.model.quant, "method":crate::verdict::WRITING, "build":s.runtime_id,
            "cpu":h.machine.cpu, "gpu":"", "backend":"cpu", "threads":s.threads,
            "layers":0, "cpuExperts":0, "cache":s.cache, "context":s.context, "depth":0,
            "prompt":45, "output":128, "repeats":1, "prefill":50., "decode":30.,
            "firstMs":100, "apps":[], "checkLevel":"quick"
        }))?;
        let checks = |level| {
            checks::names(level)
                .map(|name| Check {
                    name: name.into(),
                    passed: true,
                    detail: String::new(),
                })
                .collect::<Vec<_>>()
        };
        run.checks = checks(Level::Quick);
        run.checks[1].passed = false;
        db.store(&run)?;
        run.id = "focused".into();
        run.at += 1;
        run.check_level = Some(Level::Json);
        run.checks = checks(Level::Json);
        run.decode = 2.99;
        run.grade();
        db.store(&run)?;
        assert_eq!(run.verdict.unwrap().reason, Reason::VerySlow);
        let earlier = previous_failure(&db, &h, &run)?.unwrap();
        assert_eq!(earlier.id, "chat");
        assert_eq!(earlier.verdict.unwrap().reason, Reason::Failed);
        run.checks[1].passed = false;
        run.grade();
        assert!(previous_failure(&db, &h, &run)?.is_none());
        run.checks.pop();
        run.grade();
        assert!(previous_failure(&db, &h, &run)?.is_none());
        run.check_level = None;
        run.checks.clear();
        run.grade();
        assert!(previous_failure(&db, &h, &run)?.is_none());
        Ok(())
    }

    #[test]
    fn only_a_failed_transfer_can_offer_a_same_quote_retry() {
        let p = Progress::default();
        p.lock().job = Some(Job::Test);
        p.finish(Err(anyhow::anyhow!(gauge_acquire::TransferError::TimedOut)));
        assert!(p.lock().retry_download);
        p.finish(Err(anyhow::anyhow!(
            "Download interrupted. Retry to resume."
        )));
        assert!(!p.lock().retry_download);
        p.lock().job = Some(Job::Chat);
        p.finish(Err(anyhow::anyhow!(
            gauge_acquire::TransferError::Interrupted
        )));
        assert!(!p.lock().retry_download);
    }

    #[test]
    fn a_model_mismatch_and_a_conflicting_runtime_are_different_problems() {
        let p = Progress::default();
        p.lock().job = Some(Job::Test);
        p.finish(Err(anyhow::anyhow!(gauge_acquire::ExistingFileMismatch)));
        assert!(p.lock().interruption.is_none());
        let p = Progress::default();
        p.finish(Err(anyhow::anyhow!(RuntimeConflict)));
        assert_eq!(p.lock().interruption, Some(Interruption::RuntimeCopy));
        let p = Progress::default();
        p.lock().job = Some(Job::Test);
        p.finish(Err(anyhow::anyhow!(gauge_acquire::ExistingFileMismatch)
            .context(crate::library::ModelMismatch)));
        assert_eq!(p.lock().interruption, Some(Interruption::ModelCopy));
        assert!(!p.lock().retry_download);
    }

    #[test]
    fn transfer_rechecks_the_approved_split_activity_and_remaining_disk() -> Result<()> {
        let root = tempfile::tempdir()?;
        let cat = crate::catalog::Catalog::bundled()?;
        let lib = Library::from_dirs(root.path(), vec![], &[], &cat);
        for profile in ["cpu", "apple-128", "offline", "amd"] {
            let mut h = plan::simulate(profile, &Choices::default())?;
            h.setup.blocked = None;
            h.machine.disk_available = Some(h.setup.model_bytes + 64 * plan::MIB);
            let offer = Offer::from_home(&h, Job::Test);
            let check = |m: &gauge_sensors::Machine| offer.check_transfer(m, &lib, &h.setup);
            check(&h.machine)?;
            let mut fresh = h.machine.clone();
            fresh.disk_available = fresh.disk_available.map(|v| v - 1);
            assert!(check(&fresh).is_err());
            fresh = h.machine.clone();
            fresh.apps.push("browser".into());
            assert!(check(&fresh).is_err());
            fresh = h.machine.clone();
            fresh.threads = 1;
            assert!(check(&fresh).is_err());
            fresh = h.machine.clone();
            fresh.ram_available = None;
            assert!(check(&fresh).is_err());
            if h.setup.layers > 0 {
                fresh = h.machine.clone();
                fresh.gpus[0].driver = Some("changed".into());
                assert!(check(&fresh).is_err());
            }
            if h.setup.gpu_needed > 0 {
                fresh = h.machine.clone();
                let enough = h.setup.gpu_needed + h.setup.reserve_gpu;
                fresh.gpus[0].free = Some(enough);
                check(&fresh)?;
                fresh.gpus[0].free = Some(enough - 1);
                assert!(check(&fresh).is_err());
            }
        }
        Ok(())
    }

    #[test]
    fn a_lost_partial_requires_a_new_quote_after_installing_the_engine() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let cat = crate::catalog::Catalog::bundled()?;
        let lib = Library::from_dirs(tmp.path(), vec![], &[], &cat);
        let mut h = plan::simulate("cpu", &Choices::default())?;
        h.machine.disk_available = Some(h.setup.model_bytes + 64 * plan::MIB);
        h.setup.resumable_bytes = 64;
        let file = &h.setup.model.files[0];
        let dest = lib.paths(&h.setup.model).remove(0);
        let dir = dest.parent().unwrap();
        std::fs::create_dir_all(dir)?;
        let part = dir.join(format!(".gauge-{}.part", file.sha256));
        std::fs::write(&part, [1; 64])?;
        let offer = Offer::from_home(&h, Job::Test);
        offer.check_transfer(&h.machine, &lib, &h.setup)?;
        std::fs::rename(part, dir.join("different.part"))?;
        let err = offer
            .check_transfer(&h.machine, &lib, &h.setup)
            .unwrap_err();
        assert!(err.to_string().contains("more disk space"));
        Ok(())
    }

    #[test]
    fn only_graphics_dependencies_offer_the_processor() -> Result<()> {
        for (profile, block, graphics) in [
            ("offline", "cudaDriver", true),
            ("amd", "vulkanDriver", true),
            ("offline", "libcuda.so.1", true),
            ("amd", "libvulkan.so.1", true),
            ("offline", "libgomp.so.1", false),
            ("offline", "vcRuntime", false),
            ("offline", "disk", false),
            ("offline", "memory", false),
            ("cpu", "libcuda.so.1", false),
        ] {
            let mut home = plan::simulate(profile, &Choices::default())?;
            let offer = Offer::from_home(&home, Job::Test);
            home.setup.blocked = Some(block.into());
            assert_eq!(
                offer.check(&home).unwrap_err().is::<GraphicsUnavailable>(),
                graphics
            );
        }
        Ok(())
    }

    #[test]
    fn a_changed_setup_explains_the_block_instead_of_an_internal_code() -> Result<()> {
        let mut home = plan::simulate("cpu", &Choices::default())?;
        let offer = Offer::from_home(&home, Job::Test);
        for (code, words) in [
            ("diskUnknown", "free disk space"),
            ("memoryUnknown", "free RAM"),
            ("repairBlocked", "permissions"),
            ("cpuPackage", "Reinstall Gauge"),
            ("runtimeUnavailable", "verified llama.cpp"),
            ("unexpectedBlock", "no longer available"),
        ] {
            home.setup.blocked = Some(code.into());
            let message = offer.check(&home).unwrap_err().to_string();
            assert!(message.contains(words) && !message.contains(code));
        }
        Ok(())
    }

    #[test]
    fn an_engine_repair_requires_a_new_quote_even_at_the_same_price() {
        let mut home = fixture();
        let original = Offer::from_home(&home, Job::Test);
        home.choices.repair_engine = true;
        assert!(original.check(&home).is_err());
        home.choices.repair_engine = false;
        home.setup.alternate_engine = !home.setup.alternate_engine;
        assert!(original.check(&home).is_err());
        Offer::from_home(&home, Job::Test).check(&home).unwrap();
    }

    #[test]
    fn a_corrupt_later_shard_stops_the_job_before_the_engine_or_first_shard() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let _lease = lease(root)?;
        let mut catalog = crate::catalog::Catalog::bundled()?;
        let mut s = fixture().setup;
        s.model = catalog.get("q4-35")?.clone();
        for part in &mut s.model.files {
            part.bytes = 64;
        }
        catalog.models = vec![s.model.clone()];
        // The file has the advertised size, but different contents.
        let dir = root.join("models").join(&s.model.id);
        std::fs::create_dir_all(&dir)?;
        let last = dir.join(&s.model.files[1].name);
        std::fs::write(&last, [77; 64])?;
        let lib = Library::from_dirs(root, vec![root.join("models")], &[], &catalog);
        s.installed = false;
        s.local_copy_bytes = 0;
        s.runtime_bytes = 0;
        s.local_runtime = Some(root.join("missing-engine"));
        let p = Progress::default();
        let err = files(&lib, &s, &p, &p.cancelled, None).err().unwrap();
        assert!(err.is::<crate::library::ModelMismatch>());
        assert!(!dir.join(&s.model.files[0].name).exists());
        assert_eq!(std::fs::read(last)?, [77; 64]);
        assert!(!root.join("runtimes").exists());
        Ok(())
    }

    #[test]
    fn a_cancelled_callback_cannot_publish_a_completed_graph() {
        let p = Progress::default();
        p.cancelled.store(true, Ordering::Relaxed);
        p.finish(Ok(Outcome::Graph(Arc::new(gauge_xray::Trace {
            prompt_tokens: 1,
            prefill: Default::default(),
            decode: Default::default(),
        }))));
        assert_eq!(p.lock().stage, Stage::Cancelled);
        assert!(p.lock().graph.is_none());
    }

    fn fixture() -> Home {
        let mut home = plan::simulate("cpu", &Choices::default()).unwrap();
        home.setup.blocked = None;
        home
    }

    #[test]
    fn a_corrected_memory_estimate_needs_a_new_quote_even_if_the_file_still_fits() -> Result<()> {
        let choices = Choices {
            selected: Some("q35-08".into()),
            ..Choices::default()
        };
        for profile in ["cpu", "apple-128", "offline"] {
            let mut h = plan::simulate(profile, &choices)?;
            let mut model = h.setup.model.clone();
            h.setup = plan::placement(&h.machine, &model, &choices, None);
            let offer = Offer::from_home(&h, Job::Test);
            offer.check(&h)?;
            offer.check_fit(&h.machine, &h.setup)?;
            let original = serde_json::to_vec(&offer)?;

            // A reviewed index can correct the KV estimate without changing
            // the file, URL, transfer, runtime, or number of offloaded layers.
            model.kv_bytes *= 4;
            let next = plan::placement(&h.machine, &model, &choices, None);
            assert_eq!(next.layers, h.setup.layers);
            assert_eq!(next.blocked, None);
            let extra = (model.kv_bytes - h.setup.model.kv_bytes) * u64::from(choices.context);
            if h.setup.gpu_needed == 0 {
                assert_eq!(next.ram_needed, h.setup.ram_needed + extra);
            } else {
                assert_eq!(next.gpu_needed, h.setup.gpu_needed + extra);
            }
            h.setup = next;
            assert!(offer.check(&h).is_err());
            assert!(offer.check_fit(&h.machine, &h.setup).is_err());
            let revised = Offer::from_home(&h, Job::Test);
            assert_ne!(serde_json::to_vec(&revised)?, original);
            revised.check(&h)?;
        }
        Ok(())
    }

    #[test]
    fn memory_terms_round_trip_exactly_and_ignore_live_free_bytes() -> Result<()> {
        let choices = Choices {
            selected: Some("q35-08".into()),
            ..Choices::default()
        };
        let mut h = plan::simulate("offline", &choices)?;
        h.machine.platform = "windows".into();
        h.setup = plan::placement(&h.machine, &h.setup.model, &h.choices, None);
        let raw = serde_json::to_value(Offer::from_home(&h, Job::Test))?;
        let setup = serde_json::to_value(&h.setup)?;
        let offer: Offer = serde_json::from_value(raw.clone())?;
        h.machine.ram_available = h.machine.ram_available.map(|n| n + 1);
        h.machine.gpus[0].free = h.machine.gpus[0].free.map(|n| n + 1);
        h.machine.gpus[0].used = h.machine.gpus[0].used.map(|n| n - 1);
        offer.check(&h)?;
        offer.check_fit(&h.machine, &h.setup)?;
        for key in [
            "ramNeeded",
            "gpuNeeded",
            "reserveRam",
            "reserveGpu",
            "loadingRam",
        ] {
            let bytes = setup[key].as_u64().unwrap();
            assert_eq!(raw[key], bytes);
            let mut missing = raw.clone();
            missing.as_object_mut().unwrap().remove(key);
            if let Ok(partial) = serde_json::from_value::<Offer>(missing) {
                assert!(partial.check(&h).is_err(), "{key}");
            }
            for changed in [bytes - 1, bytes + 1] {
                let mut other = raw.clone();
                other[key] = json!(changed);
                let stale: Offer = serde_json::from_value(other)?;
                assert!(stale.check(&h).is_err(), "{key}");
                assert!(stale.check_fit(&h.machine, &h.setup).is_err(), "{key}");
            }
        }
        Ok(())
    }

    #[test]
    fn every_job_checks_the_quoted_apps_before_transfer_and_again_before_loading() {
        let mut h = fixture();
        h.setup.installed = true;
        h.setup.model_bytes = 0;
        h.setup.runtime_bytes = 0;
        h.setup.bundled_cpu = false;
        let apps = vec!["browser".to_owned(), "voice chat".to_owned()];
        h.machine.apps = apps.clone();
        for offer in [
            Offer::from_home(&h, Job::Test),
            Offer::from_home(&h, Job::Test).speed_only(),
            Offer::from_home(&h, Job::Chat),
            Offer::from_home(&h, Job::Xray),
        ] {
            h.machine.apps = apps.clone();
            h.machine.apps.reverse();
            offer.check(&h).unwrap();
            for changed in [
                vec!["browser"],
                vec!["browser", "rendering"],
                vec!["browser", "voice chat", "rendering"],
            ] {
                h.machine.apps = changed.into_iter().map(str::to_owned).collect();
                let error = offer.check(&h).unwrap_err().to_string();
                assert!(error.contains("Open apps changed"));
                let after = offer.check_machine(&h.machine).unwrap_err().to_string();
                assert_eq!(after, error);
            }
        }
        h.machine.apps.clear();
        let quiet = Offer::from_home(&h, Job::Test);
        quiet.check(&h).unwrap();
        h.machine.unavailable = true;
        assert!(quiet.check_machine(&h.machine).is_err());
    }

    #[test]
    fn every_job_rechecks_the_original_card_before_transfer_and_before_loading() -> Result<()> {
        let mut h = plan::simulate("offline", &Choices::default())?;
        h.setup.blocked = None;
        h.setup.installed = true;
        h.setup.model_bytes = 0;
        h.machine.gpus[0].driver = Some("1.0".into());
        let original = h.machine.gpus[0].clone();
        assert_eq!(h.setup.backend, "cuda");
        let changes: [fn(&mut gauge_sensors::Gpu); 5] = [
            |gpu| gpu.index += 1,
            |gpu| gpu.vendor.push('2'),
            |gpu| gpu.driver = Some("1.1".into()),
            |gpu| gpu.driver = None,
            |gpu| gpu.total = gpu.total.map(|n| n + 1),
        ];
        for offer in [
            Offer::from_home(&h, Job::Test),
            Offer::from_home(&h, Job::Test).speed_only(),
            Offer::from_home(&h, Job::Chat),
            Offer::from_home(&h, Job::Xray),
        ] {
            offer.check(&h)?;
            // CLI consent hashes the serialized offer.
            let quoted = serde_json::to_vec(&offer)?;
            for change in changes {
                change(&mut h.machine.gpus[0]);
                let revised = Offer::from_home(&h, offer.job);
                assert_ne!(serde_json::to_vec(&revised)?, quoted);
                revised.check(&h)?;
                let error = offer.check(&h).unwrap_err().to_string();
                assert!(error.contains("graphics device"));
                let before_load = offer.check_machine(&h.machine).unwrap_err().to_string();
                assert_eq!(before_load, error);
                h.machine.gpus[0] = original.clone();
            }
        }
        Ok(())
    }

    #[test]
    fn an_offer_needs_one_identifiable_card_but_not_frozen_sensor_readings() -> Result<()> {
        let mut h = plan::simulate("amd", &Choices::default())?;
        h.setup.blocked = None;
        assert_eq!(h.setup.backend, "vulkan");
        let mut raw = serde_json::to_value(Offer::from_home(&h, Job::Test))?;
        let offer: Offer = serde_json::from_value(raw.clone())?;
        let gpu = &mut h.machine.gpus[0];
        assert_eq!(
            raw["adapter"],
            json!({"index":0, "vendor":"amd", "driver":null, "total":gpu.total})
        );
        gpu.free = gpu.free.map(|n| n - 1);
        gpu.used = gpu.used.map(|n| n + 1);
        gpu.temperature = None;
        gpu.utilization = Some(10.);
        let mut other = gpu.clone();
        other.backend = "cuda".into();
        other.index += 1;
        h.machine.gpus.insert(0, other);
        offer.check(&h)?;
        assert_eq!(serde_json::to_value(Offer::from_home(&h, Job::Test))?, raw);
        raw["adapter"]["extra"] = json!("unexpected");
        assert!(serde_json::from_value::<Offer>(raw.clone()).is_err());
        raw.as_object_mut().unwrap().remove("adapter");
        assert!(serde_json::from_value::<Offer>(raw)?.check(&h).is_err());
        h.machine.gpus[0].backend = "vulkan".into();
        assert!(offer.check(&h).is_err());
        assert!(Offer::from_home(&h, Job::Test).check(&h).is_err());
        h.machine.gpus.clear();
        assert!(offer.check_machine(&h.machine).is_err());
        Ok(())
    }

    #[test]
    fn shared_memory_can_be_unknown_and_cpu_quotes_ignore_unselected_cards() -> Result<()> {
        let mut h = plan::simulate("apple-128", &Choices::default())?;
        h.setup.blocked = None;
        let offer = Offer::from_home(&h, Job::Test);
        assert_eq!(h.setup.backend, "metal");
        assert_eq!(h.machine.gpus[0].total, None);
        offer.check(&h)?;
        h.machine.gpus[0].total = Some(h.machine.ram_total);
        assert!(offer.check_machine(&h.machine).is_err());

        let mut cpu = plan::simulate("cpu", &Choices::default())?;
        cpu.setup.blocked = None;
        let offer = Offer::from_home(&cpu, Job::Test);
        assert!(serde_json::to_value(&offer)?.get("adapter").is_none());
        cpu.machine.gpus = h.machine.gpus;
        offer.check(&cpu)?;
        Ok(())
    }

    #[test]
    fn a_busy_card_cannot_stop_its_own_run_but_a_game_in_a_partial_scan_can() {
        let mut machine = fixture().machine;
        machine.busy = true;
        machine.apps = vec!["inference".into()];
        let progress = Progress::default();
        progress.stage(Stage::Generate, None);
        progress.observe(&machine);
        progress.check().unwrap();
        machine.apps_known = false;
        machine.apps.push("game".into());
        progress.observe(&machine);
        assert_eq!(progress.lock().interruption, Some(Interruption::Game));
        assert!(progress.stopped());
    }

    #[test]
    fn a_changed_device_file_or_transfer_voids_the_offer() {
        let mut h = fixture();
        let terms = Offer::from_home(&h, Job::Test);
        assert!(terms.check(&h).is_ok());
        h.machine.busy = true;
        assert!(terms.check(&h).is_err());
        h.machine.busy = false;
        h.setup.runtime_bytes += 1;
        assert!(terms.check(&h).is_err());
        h.setup.runtime_bytes = 0;
        h.setup.model_bytes += 1;
        assert!(terms.check(&h).is_err());
        h.setup.model_bytes = 0;
        h.setup.gpu = Some("Other device".into());
        assert!(terms.check(&h).is_err());
        h.setup.gpu = terms.gpu.clone();
        h.setup.threads += 1;
        assert!(terms.check(&h).is_err());
        h.setup.threads = terms.threads;
        assert!(terms.check(&h).is_ok());
        h.setup.model.files[0].sha256.clear();
        assert!(terms.check(&h).is_err());
    }

    #[test]
    fn missing_linux_dependency_names_the_package_before_any_transfer() {
        let mut h = fixture();
        h.setup.blocked = Some("libgomp.so.1".into());
        h.setup.model_bytes = h.setup.model.bytes();
        let message = Offer::from_home(&h, Job::Test)
            .check(&h)
            .unwrap_err()
            .to_string();
        assert!(message.contains("libgomp.so.1") && message.contains("libgomp1"));
    }

    #[test]
    fn first_launch_test_needs_a_fresh_bounded_default_cpu_quote() {
        let h = fixture();
        let mut offer = Offer::from_home(&h, Job::Test);
        offer.backend = "cpu".into();
        offer.gpu = None;
        offer.adapter = None;
        offer.runtime_bytes = 0;
        offer.runtime = format!("b13171-win-static-{}", "a".repeat(64));
        offer.layers = 0;
        offer.model_bytes = 6_000_000_001;
        assert!(!offer.first_cpu_trial());
        offer.model_bytes = 0;
        assert!(!offer.first_cpu_trial());
        offer.model_bytes = 6_000_000_000;
        assert!(offer.first_cpu_trial());
        offer.choices.selected = Some(offer.model.clone());
        assert!(!offer.first_cpu_trial());
        offer.choices.selected = None;
        offer.runtime_bytes = 1;
        assert!(!offer.first_cpu_trial());
    }

    #[test]
    fn a_single_executable_cannot_authorize_a_trace_or_swap_runtimes() {
        let mut h = fixture();
        h.setup.installed = true;
        h.setup.model_bytes = 0;
        h.setup.runtime_bytes = 0;
        h.setup.bundled_cpu = true;
        h.setup.runtime_id = "fixture-cpu".into();
        let quote = Offer::from_home(&h, Job::Test);
        quote.check(&h).unwrap();
        assert!(Offer::from_home(&h, Job::Xray).check(&h).is_err());
        h.setup.runtime_id = "different".into();
        assert!(quote.check(&h).is_err());
    }

    #[test]
    fn the_worker_cannot_switch_download_origins_or_silently_copy_a_cache() {
        let mut h = fixture();
        h.setup.model_bytes = h.setup.model.bytes();
        let quote = Offer::from_home(&h, Job::Test);
        quote.check(&h).unwrap();
        h.choices.selected = Some(quote.model.clone());
        quote.check(&h).unwrap();
        h.setup.model.repo.push_str("-mirror");
        assert!(quote.check(&h).is_err());
        h.setup.model_bytes = 0;
        h.setup.local_copy_bytes = 1024;
        assert!(quote.check(&h).is_err());
        let second = Offer::from_home(&h, Job::Test);
        second.check(&h).unwrap();
        h.choices.context = 32768;
        assert!(second.check(&h).is_err());
    }

    #[test]
    fn chat_never_downloads() {
        let mut h = fixture();
        h.setup.installed = false;
        h.setup.model_bytes = h.setup.model.bytes();
        h.setup.runtime_bytes = 0;
        assert!(Offer::from_home(&h, Job::Chat).check(&h).is_err());
        h.setup.installed = true;
        h.setup.model_bytes = 0;
        h.setup.runtime_bytes = 1;
        assert!(Offer::from_home(&h, Job::Chat).check(&h).is_err());
        h.setup.runtime_bytes = 0;
        assert!(Offer::from_home(&h, Job::Chat).check(&h).is_ok());
    }

    #[test]
    fn profile_lock_tracks_lifetime_not_a_stale_file() {
        let dir = tempfile::tempdir().unwrap();
        let first = lease(dir.path()).unwrap();
        assert!(lease(dir.path()).is_err());
        drop(first);
        assert!(lease(dir.path()).is_ok());
    }

    #[test]
    fn idle_expiry_and_send_cannot_both_claim_the_ready_slot() {
        let progress = Arc::new(Progress::begin(Job::Chat));
        let id = progress.lock().session_id.clone().unwrap();
        let (messages, inbox) = mpsc::sync_channel(1);
        let controller = Controller(Mutex::new(Some(Task {
            progress: progress.clone(),
            messages,
        })));
        progress.stage(Stage::Ready, None);
        assert!(!progress.chat_idle_expired(Duration::from_secs(539)));
        assert!(!controller.status().idle_warning);
        assert!(!progress.chat_idle_expired(Duration::from_secs(540)));
        assert!(controller.status().idle_warning);
        controller.typing("another chat");
        assert!(controller.status().idle_warning);
        assert!(!progress.typed.load(Ordering::Relaxed));
        controller.typing(&id);
        assert!(!controller.status().idle_warning);
        assert!(progress.typed.load(Ordering::Relaxed));
        controller.send(&id, "in time".into(), 1).unwrap();
        assert!(!progress.chat_idle_expired(Duration::from_secs(600)));
        assert_eq!(inbox.try_recv().unwrap(), "in time");
        assert!(!controller.status().idle_warning);
        assert_eq!(controller.status().stage, Stage::Reply);
        progress.stage(Stage::Ready, None);
        assert!(!progress.chat_idle_expired(Duration::from_secs(599)));
        assert!(progress.chat_idle_expired(Duration::from_secs(600)));
        assert!(!controller.status().idle_warning);
        assert_eq!(controller.status().stage, Stage::Stopping);
        assert!(controller.send(&id, "too late".into(), 2).is_err());
        assert!(inbox.try_recv().is_err());
    }

    #[test]
    fn only_an_accepted_turn_can_claim_the_reply() {
        let progress = Arc::new(Progress::begin(Job::Chat));
        let id = progress.lock().session_id.clone().unwrap();
        let (messages, inbox) = mpsc::sync_channel(1);
        let controller = Controller(Mutex::new(Some(Task {
            progress: progress.clone(),
            messages,
        })));
        progress.stage(Stage::Ready, None);
        controller.send(&id, "first".into(), 2).unwrap();
        assert_eq!(inbox.try_recv().unwrap(), "first");
        assert_eq!(controller.status().reply_id, Some(2));
        assert!(controller.send(&id, "busy".into(), 3).is_err());
        progress.lock().output = "previous".into();
        progress.lock().truncated = true;
        progress.stage(Stage::Ready, None);
        assert!(controller.send(&id, "duplicate".into(), 2).is_err());
        assert!(controller.send(&id, "late".into(), 1).is_err());
        assert!(controller.send(&id, " ".into(), 4).is_err());
        assert_eq!(controller.status().reply_id, Some(2));
        assert_eq!(controller.status().output, "previous");
        controller.send(&id, "second".into(), 5).unwrap();
        assert_eq!(inbox.try_recv().unwrap(), "second");
        let status = controller.status();
        assert_eq!(status.reply_id, Some(5));
        assert_eq!(status.stage, Stage::Reply);
        assert!(!status.truncated);
        assert!(status.output.is_empty());
        drop(inbox);
        progress.stage(Stage::Ready, None);
        assert!(controller.send(&id, "disconnected".into(), 6).is_err());
        assert_eq!(controller.status().reply_id, Some(5));
    }

    #[test]
    fn a_previous_chat_cannot_send_or_stop_a_replacement() {
        let controller = Controller::default();
        let open = || {
            let progress = Arc::new(Progress::begin(Job::Chat));
            progress.stage(Stage::Ready, None);
            let (messages, inbox) = mpsc::sync_channel(1);
            *controller.0.lock().unwrap() = Some(Task { progress, messages });
            (controller.status().session_id.unwrap(), inbox)
        };
        let (old, _) = open();
        controller.stop_session(&old);
        assert_eq!(controller.status().stage, Stage::Stopping);
        let (current, inbox) = open();
        assert_ne!(old, current);
        controller.stop_session(&old);
        assert!(controller.send(&old, "private".into(), 99).is_err());
        assert!(inbox.try_recv().is_err());
        let state = controller.status();
        assert_eq!(state.stage, Stage::Ready);
        assert!(state.reply_id.is_none());
        assert!(state.output.is_empty());
        controller.send(&current, "new".into(), 1).unwrap();
        assert_eq!(inbox.try_recv().unwrap(), "new");
        controller.stop_session(&current);
        assert_eq!(controller.status().stage, Stage::Stopping);
    }

    #[test]
    fn cancellation_cannot_turn_into_a_result_or_accept_a_new_message() {
        let controller = Controller::default();
        let progress = Arc::new(Progress::begin(Job::Chat));
        let id = progress.lock().session_id.clone().unwrap();
        progress.stage(Stage::Verify, Some(0.25));
        let (messages, _receiver) = mpsc::sync_channel(1);
        *controller.0.lock().unwrap() = Some(Task {
            progress: progress.clone(),
            messages,
        });
        assert!(controller.send(&id, "hello".to_string(), 1).is_err());
        controller.stop();
        progress.stage(Stage::Load, Some(1.));
        assert_eq!(controller.status().stage, Stage::Stopping);
        progress.finish(Err(anyhow::anyhow!("test")));
        assert_eq!(controller.status().stage, Stage::Cancelled);
        assert!(controller.status().run.is_none());
    }

    #[test]
    fn unknown_instructions_never_reach_the_worker() {
        let mut raw = json!({
            "choices": {}, "apps":[], "model":"q35-9","identity":"x","gpu":null, "backend":"cpu",
            "ramNeeded":1, "gpuNeeded":0, "reserveRam":1, "reserveGpu":0,
            "layers":0, "threads":4, "runtime":"bogus", "modelBytes":0, "runtimeBytes":0, "diskNeeded":0, "job":"test"
        });
        assert!(serde_json::from_value::<Offer>(raw.clone()).is_ok());
        let mut extra = raw.clone();
        extra["path"] = json!("not allowed");
        assert!(serde_json::from_value::<Offer>(extra).is_err());
        raw.as_object_mut().unwrap().remove("apps");
        assert!(serde_json::from_value::<Offer>(raw).is_err());
        assert!(serde_json::from_value::<Choices>(json!({"url":"https://example.org"})).is_err());
    }
}
