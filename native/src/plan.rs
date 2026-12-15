//! An offer is a bounded commitment. Rebuild it immediately before spending any bytes.
use crate::{
    catalog::{Catalog, Variant},
    history::{History, Run},
    library::Library,
};
use anyhow::{Result, ensure};
use gauge_acquire::{runtime_plan, runtime_storage_bytes, validate_runtime};
use gauge_sensors::{Gpu, Machine};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq, Eq)]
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
    pub reserve: bool,
    pub context: u32,
    pub selected: Option<String>,
    pub layers: Option<u32>,
}

impl Default for Choices {
    fn default() -> Self {
        Self {
            priority: Priority::Balanced,
            reserve: false,
            context: 4096,
            selected: None,
            layers: None,
        }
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
    pub runtime_bytes: u64,
    pub runtime_id: String,
    pub disk_needed: u64,
    pub gpu_needed: u64,
    pub ram_needed: u64,
    pub reserve_gpu: u64,
    pub reserve_ram: u64,
    pub blocked: Option<String>,
    pub last: Option<Run>,
    #[serde(skip)]
    pub local_runtime: Option<PathBuf>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Home {
    pub machine: Machine,
    pub choices: Choices,
    pub setup: Setup,
    pub indexed: usize,
    pub fits: usize,
    pub measured: usize,
    pub catalog_date: String,
    pub history: Vec<Run>,
}

pub fn adapter(machine: &Machine) -> Option<&Gpu> {
    machine
        .gpus
        .iter()
        .filter(|g| {
            (machine.unified && g.backend == "metal")
                || (matches!(g.backend.as_str(), "cuda" | "vulkan")
                    && g.total.is_some_and(|v| v >= GIB)
                    && g.free.is_some())
        })
        .max_by_key(|g| g.free.unwrap_or(0))
}

struct Runtime {
    id: String,
    transfer: u64,
    space: u64,
    local: Option<PathBuf>,
}

impl Runtime {
    fn resolve(lib: &Library, backend: &str) -> Result<Self> {
        let spec = runtime_plan(&lib.root, backend)?;
        let local = if spec.installed {
            None
        } else {
            lib.locations
                .iter()
                .find(|dir| {
                    let server = dir.join(crate::machine::program("llama-server"));
                    server.is_file() && validate_runtime(dir, backend).is_ok()
                })
                .cloned()
        };
        let have = spec.installed || local.is_some();
        Ok(Self {
            id: spec.id,
            transfer: if have { 0 } else { spec.bytes },
            space: if have {
                0
            } else {
                runtime_storage_bytes(backend)?
            },
            local,
        })
    }
}

pub fn build(root: &Path, choices: &Choices) -> Result<(Home, Library)> {
    let machine = gauge_sensors::sample(root);
    let db = History::open(root)?;
    let catalog = Catalog::bundled()?;
    let lib = Library::scan(root, &db.links()?, &catalog);
    let history = db.list()?;
    let home = choose(machine, &catalog, &lib, history, choices)?;
    Ok((home, lib))
}

fn choose(
    machine: Machine,
    cat: &Catalog,
    lib: &Library,
    history: Vec<Run>,
    choices: &Choices,
) -> Result<Home> {
    ensure!(
        [2048, 4096, 8192, 16384, 32768].contains(&choices.context),
        "Use a supported context length."
    );
    if let Some(id) = &choices.selected {
        let selected = cat.get(id)?;
        ensure!(
            choices.layers.is_none_or(|n| n <= selected.layers + 1),
            "The requested layer count is out of range."
        );
    } else {
        ensure!(
            choices.layers.is_none(),
            "Choose the model before setting layers."
        );
    }
    let gpu = adapter(&machine);
    let backend = gpu.map_or("cpu", |g| g.backend.as_str());
    let runtime = Runtime::resolve(lib, backend)?;
    let mut candidates: Vec<_> = cat
        .models
        .iter()
        .map(|model| {
            let selected = choices.selected.as_deref() == Some(&model.id);
            let prior = history
                .iter()
                .filter(|r| r.on(&machine) && r.for_variant(model) && r.depth == 0)
                .max_by_key(|r| r.at)
                .cloned();
            let mut setup = placement(
                &machine,
                model,
                choices,
                if selected { choices.layers } else { None },
            );
            setup.last = prior;
            setup.installed = lib.installed(model);
            setup.model_bytes = if setup.installed { 0 } else { model.bytes() };
            setup.runtime_bytes = runtime.transfer;
            setup.runtime_id = runtime.id.clone();
            setup.local_runtime = runtime.local.clone();
            setup.disk_needed = setup.model_bytes + runtime.space + 64 * MIB;
            if setup.blocked.is_none() {
                match machine.disk_available {
                    Some(space) if space < setup.disk_needed => setup.blocked = Some("disk".into()),
                    None if setup.disk_needed > 64 * MIB => {
                        setup.blocked = Some("diskUnknown".into())
                    }
                    _ => {}
                }
            }
            setup
        })
        .collect();
    let fits = candidates.iter().filter(|s| s.blocked.is_none()).count();
    let measured = candidates.iter().filter(|s| s.last.is_some()).count();
    candidates.sort_by_key(|s| std::cmp::Reverse(rank(s, choices)));
    let idx = choices
        .selected
        .as_ref()
        .and_then(|id| candidates.iter().position(|s| s.model.id == *id))
        .unwrap_or(0);
    let setup = candidates.remove(idx);
    Ok(Home {
        machine,
        setup,
        choices: choices.clone(),
        indexed: cat.models.len(),
        fits,
        measured,
        catalog_date: cat.as_of.clone(),
        history,
    })
}

// This orders experiments, never claims a quality score. Prefer a known usable artifact and
// hardware placement. For otherwise equal unknowns, choose a predictable first download.
fn rank(s: &Setup, c: &Choices) -> (bool, bool, bool, bool, bool, i64, i64) {
    let known_bad = s
        .last
        .as_ref()
        .is_some_and(|r| r.decode < 4.0 || r.checks.iter().any(|t| !t.passed));
    let passed = s
        .last
        .as_ref()
        .is_some_and(|r| !r.checks.is_empty() && r.checks.iter().all(|t| t.passed));
    let full = s.gpu.is_none() || s.layers > s.model.layers;
    let target = match c.priority {
        Priority::Speed | Priority::Quiet => {
            if s.gpu.is_some() {
                2600
            } else {
                850
            }
        }
        Priority::Balanced => {
            if s.gpu.is_some() {
                5400
            } else {
                2300
            }
        }
        Priority::Quality => {
            if s.gpu.is_some() {
                9000
            } else {
                4600
            }
        }
    };
    let mib = (s.model.bytes() / MIB) as i64;
    let measured = s
        .last
        .as_ref()
        .map(|r| (r.decode.min(500.0) * 10.0) as i64)
        .unwrap_or(0);
    let preferred = match c.priority {
        Priority::Speed if measured > 0 => measured,
        Priority::Balanced if s.installed && s.last.is_some() => 10000 + measured,
        _ => -(mib - target).abs(),
    };
    (
        s.blocked.is_none(),
        !known_bad,
        passed,
        full,
        s.model.family == "chat",
        preferred,
        -mib,
    )
}

pub fn placement(machine: &Machine, v: &Variant, c: &Choices, manual: Option<u32>) -> Setup {
    let gpu = adapter(machine);
    let backend = gpu.map_or("cpu", |g| g.backend.as_str());
    let threads = match c.priority {
        Priority::Quiet => machine.threads.div_ceil(4).clamp(1, 4),
        _ => machine.threads.div_ceil(2).clamp(1, 12),
    };
    let weights = v.bytes();
    let kv = u64::from(c.context) * v.kv_bytes;
    let reserve_ram = if c.reserve {
        3 * GIB
    } else {
        (machine.ram_total / 8).clamp(512 * MIB, 2 * GIB)
    };
    let reserve_gpu = if c.reserve { 2 * GIB } else { 768 * MIB };
    let overhead = if gpu.is_some() { 768 * MIB } else { 512 * MIB };
    let budget = gpu
        .and_then(|g| g.free)
        .unwrap_or_default()
        .saturating_sub(reserve_gpu + overhead + kv);
    let max = v.layers + 1;
    let auto = if gpu.is_none() {
        0
    } else if machine.unified || weights <= budget {
        max
    } else {
        ((budget * u64::from(max) / weights) as u32).min(v.layers)
    };
    let layers = manual.unwrap_or(auto).min(max);
    // Per-layer sizes vary. This linear estimate is conservative about the KV cache but
    // does not model the working set of mmap'd experts. Runtime logs are authoritative.
    let placed = if gpu.is_some() {
        weights * u64::from(layers) / u64::from(max)
    } else {
        0
    };
    let (gpu_needed, ram_needed) = if machine.unified || layers == 0 {
        (0, weights + kv + overhead)
    } else {
        (placed + kv + overhead, weights - placed + 384 * MIB)
    };
    let blocked = if layers > 0 && gpu.is_none() {
        Some("gpuUnknown")
    } else if gpu_needed > 0 && gpu_needed + reserve_gpu > gpu.and_then(|g| g.free).unwrap_or(0) {
        Some("gpu")
    } else if machine.ram_available.is_none() {
        Some("memoryUnknown")
    } else if ram_needed + reserve_ram > machine.ram_available.unwrap_or_default() {
        Some("memory")
    } else {
        None
    };
    Setup {
        model: v.clone(),
        backend: backend.to_owned(),
        gpu: gpu.map(|g| g.name.clone()),
        layers,
        cpu_experts: 0,
        threads,
        context: c.context,
        cache: "f16".into(),
        installed: false,
        model_bytes: weights,
        runtime_bytes: 0,
        runtime_id: String::new(),
        disk_needed: 0,
        gpu_needed,
        ram_needed,
        reserve_gpu,
        reserve_ram,
        blocked: blocked.map(str::to_owned),
        last: None,
        local_runtime: None,
    }
}
