//! Coding evidence belongs to one recorded study. A pick identifies the first
//! setup to try for assisted repairs. It never quotes a launch or current fit.
use crate::{
    catalog::Catalog,
    coding::{Client, Outcome, Policy, Row, Study, Task},
    compare::Block,
    conditions::same_ram,
    history::studies::{Receipt, Report},
    plan::{self, MIB},
    verdict::Grade,
};
use gauge_sensors::Machine;
use serde::Serialize;
use std::{cmp::Reverse, collections::HashSet};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Advice {
    pub local: bool,
    pub same_machine: bool,
    pub same_apps: bool,
    pub same_driver: bool,
    /// A controlled comparison, independently of today's computer and load.
    pub comparable: bool,
    /// Original row indices, best first. Preserve report order when ungraded.
    pub order: Vec<usize>,
    pub pick: Option<usize>,
    /// Historical verdicts for unattended use, indexed by original row.
    pub grades: Vec<Grade>,
}

pub fn advise(report: &Report, machine: &Machine, catalog: &Catalog) -> Advice {
    let study = &report.study;
    let rows = &study.rows;
    let mut advice = Advice {
        local: report.local.is_some(),
        same_machine: false,
        same_apps: false,
        same_driver: false,
        comparable: false,
        order: (0..rows.len()).collect(),
        pick: None,
        grades: vec![Grade::Ungraded; rows.len()],
    };
    let Some(receipt) = &report.local else {
        return advice;
    };
    (advice.same_machine, advice.same_driver) = matches_host(receipt, machine);
    advice.same_apps = !machine.unavailable
        && machine.apps_known
        && receipt.machine.apps_known
        && !receipt.machine.unavailable
        && receipt.machine.apps == machine.apps;
    if !controlled(study, receipt, catalog) {
        return advice;
    }
    advice.comparable = true;
    for (grade, row) in advice.grades.iter_mut().zip(rows) {
        *grade = if row.solved != row.attempts {
            Grade::Cooked
        } else if row.median_ms <= 60_000.0 {
            Grade::Cooking
        } else {
            Grade::Simmering
        };
    }
    // Stable order for exact ties and for setups that solved nothing.
    let correctness = |i: usize| (Reverse(rows[i].reliable), Reverse(rows[i].solved));
    advice.order.sort_by_key(|&i| {
        (
            correctness(i),
            (rows[i].solved > 0).then_some(rows[i].wall_ms),
        )
    });
    let best = advice.order[0];
    let next = advice.order[1];
    // Keep the historical ranking visible even when the timing tie-break
    // cannot support a choice under the current foreground load.
    let leads = correctness(best) != correctness(next)
        || (advice.same_apps && rows[best].wall_ms < rows[next].wall_ms);
    if advice.same_machine
        && advice.same_driver
        && receipt
            .blocks
            .last()
            .is_some_and(|b| b.ended_at <= machine.at)
        && rows[best].solved > 0
        && leads
    {
        advice.pick = Some(best);
    }
    advice
}

fn known(label: &str) -> bool {
    !matches!(
        label.trim().to_ascii_lowercase().as_str(),
        "" | "unknown" | "n/a" | "none" | "unavailable" | "not available"
    )
}

fn matches_host(r: &Receipt, now: &Machine) -> (bool, bool) {
    let then = &r.machine;
    let host = !then.unavailable
        && !now.unavailable
        && then.platform == now.platform
        && then.arch == now.arch
        && known(&then.cpu)
        && then.cpu == now.cpu
        && then.threads > 0
        && then.threads == now.threads
        && then.unified == now.unified
        && same_ram(then.ram_total, now.ram_total);
    let Some(name) = &r.gpu else {
        let cpu = r.backend == "cpu" && r.device == "none";
        return (host && cpu, cpu);
    };
    let Some((old, new)) =
        plan::reading(then, name, &r.backend).zip(plan::reading(now, name, &r.backend))
    else {
        return (false, false);
    };
    let gpu = known(name)
        && old.vendor == new.vendor
        && old.total.is_some_and(|n| n > 0)
        && old.total == new.total;
    let driver = old.driver.as_deref().is_some_and(known) && old.driver == new.driver;
    (host && gpu, driver)
}

// Pin the five repair tasks separately from the transfer pilot. These are
// the source fingerprints preserved in a compact report after wire validation.
const REPAIRS: [(&str, u32, &str); 5] = [
    (
        "intervals",
        5,
        "26751afaa64178b264018c32c79bb50a84a4cb25672b394d6c495790a8bdc486",
    ),
    (
        "lru",
        6,
        "97aa9ea6d3005557ec7380740436965b0487b5bf089d52f8781348acabad88bd",
    ),
    (
        "pages",
        7,
        "7a9bdd3640385d9c89376c6bcba6c91bda0c936911a553b354e676b111e1688a",
    ),
    (
        "pool",
        6,
        "25722e4088519258a970f3ee4aac880972de77cdb3ddcc474d7a3d80973eef48",
    ),
    (
        "csv",
        6,
        "2a7a673a4a72f54c90ec5233688f4706a10550c3ca3be23c85aa450014cd44da",
    ),
];

const BUDGET: Policy = Policy {
    tokens: 2048,
    calls: 8,
    seconds: 180,
    temperature: 0,
    seed: 42,
};

fn clients(a: &Client, b: &Client) -> bool {
    a.id != b.id
        && [a, b].into_iter().all(|c| {
            matches!(
                (
                    c.id.as_str(),
                    c.title.as_str(),
                    c.version.as_str(),
                    c.mode.as_str()
                ),
                ("opencode", "OpenCode", "1.19.6", "Build agent · file tools")
                    | ("aider", "Aider", "0.86.2", "Whole-file edits")
            )
        })
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

// History checks the checksum of the whole saved record. The private report
// and adapter source are absent here, so their digests can only be checked
// for shape. Match the v1 launch flags and pinned build to the stored host.
fn settings(s: &Study, r: &Receipt) -> bool {
    let m = &r.machine;
    let (os, environment) = match m.platform.as_str() {
        "windows" => ("win", "Windows + WSL2"),
        "linux" => ("linux", "Linux"),
        _ => return false,
    };
    let suffix = match m.arch.as_str() {
        "x86_64" => "",
        "aarch64" => "-arm64",
        _ => return false,
    };
    let cpu = r.backend == "cpu";
    let device = match (r.backend.as_str(), &r.gpu) {
        ("cpu", None) => r.device == "none",
        ("cuda" | "vulkan", Some(name)) => {
            let family = if r.backend == "cuda" {
                "CUDA"
            } else {
                "Vulkan"
            };
            r.device
                .strip_prefix(family)
                .is_some_and(|i| i.parse::<u8>().is_ok_and(|n| n.to_string() == i))
                && plan::reading(m, name, &r.backend).is_some()
        }
        _ => false,
    };
    let mut flags = format!(
        "-fa on -ctk q8_0 -ctv q8_0 -c {} -np 1 --cache-ram 0 --offline --reasoning off \
         --no-agent --no-webui --no-webui-mcp-proxy --no-slots --no-cors-credentials \
         --no-cache-prompt --no-context-shift --split-mode none --fit off --threads {} \
         --device {} --verbosity 4",
        s.context, r.threads, r.device
    );
    if cpu {
        flags.push_str(" --no-kv-offload --no-op-offload");
    }
    r.schema == "gauge.coding-host.v1"
        && s.id.strip_prefix("coding-").is_some_and(digest)
        && digest(&r.protocol)
        && digest(&r.sha256)
        && !m.unavailable
        && !m.busy
        && m.at > 0
        && !m.apps.iter().any(|a| {
            matches!(
                a.as_str(),
                "game" | "inference" | "another inference app" | "streaming" | "rendering"
            )
        })
        && r.working_set_mib
            .is_none_or(|cap| os == "win" && (1024..=1_048_576).contains(&cap))
        && r.build == format!("b13171-{os}-{}{suffix}", r.backend)
        && s.environment == environment
        && s.engine == "llama.cpp b13171"
        && s.cache == "q8_0"
        && matches!(s.context, 8192 | 16384 | 32768)
        && (1..=128).contains(&r.threads)
        && r.threads <= m.threads
        && device
        && s.arguments
            .iter()
            .map(String::as_str)
            .eq(flags.split_ascii_whitespace())
        && s.policy == BUDGET
}

fn valid_attempt(o: &Outcome, t: &Task) -> bool {
    let timeout = o.status == "timeout";
    let deadline = u64::from(BUDGET.seconds) * 1000;
    let all_passed = o.public_passed == t.public_total && o.hidden_passed == t.hidden_total;
    let submitted = match o.status.as_str() {
        "complete" => true,
        "incomplete tests" if !all_passed => true,
        "out of scope" | "missing file" | "timeout" | "truncated" => false,
        "budget" if o.output == BUDGET.tokens || o.calls == BUDGET.calls => false,
        _ => return false, // A client or grader failure invalidates the study.
    };
    o.task_id == t.id
        && o.public_passed <= t.public_total
        && o.hidden_passed <= t.hidden_total
        && (submitted || (!o.edited && o.public_passed == 0 && o.hidden_passed == 0))
        && o.solved == (submitted && o.edited && all_passed)
        && o.output <= BUDGET.tokens
        && (o.calls > 0 || (o.interrupted_ms.is_some() && o.output == 0))
        && o.calls <= BUDGET.calls
        && o.interrupted_ms.is_none_or(|ms| {
            timeout
                && (1..=o.wall_ms).contains(&ms)
                && o.calls < BUDGET.calls
                && o.output < BUDGET.tokens
        })
        && if timeout {
            (deadline..=deadline + 60_000).contains(&o.wall_ms)
        } else {
            (1..=deadline).contains(&o.wall_ms)
        }
}

// coding::parse emits one outcome for each round and task in manifest order.
// Check that invariant before using any of the stored totals or medians.
fn valid_row(row: &Row, s: &Study) -> bool {
    let n = s.tasks.len() * s.rounds as usize;
    if row.attempts as usize != n || row.outcomes.len() != n {
        return false;
    }
    let mut solves = [0; REPAIRS.len()];
    let mut times = Vec::with_capacity(n);
    for (i, o) in row.outcomes.iter().enumerate() {
        let index = i % s.tasks.len();
        if o.round as usize != 1 + i / s.tasks.len() || !valid_attempt(o, &s.tasks[index]) {
            return false;
        }
        solves[index] += u32::from(o.solved);
        times.push(o.wall_ms);
    }
    times.sort_unstable();
    row.solved == solves.iter().sum::<u32>()
        && row.reliable == solves.iter().filter(|&&n| n == s.rounds).count() as u32
        && row.wall_ms == times.iter().sum::<u64>()
        && row.median_ms == (times[(n - 1) / 2] + times[n / 2]) as f64 / 2.0
        && row.public_total == 15 * s.rounds
        && row.hidden_total == 30 * s.rounds
        && row.public_passed == row.outcomes.iter().map(|o| o.public_passed).sum::<u32>()
        && row.hidden_passed == row.outcomes.iter().map(|o| o.hidden_passed).sum::<u32>()
        && row.output == row.outcomes.iter().map(|o| o.output).sum::<u32>()
}

fn placement(b: &Block, row: &Row, r: &Receipt) -> bool {
    if b.samples < 2
        || b.missed >= 3
        || b.start_ram_available > r.machine.ram_total
        || b.min_ram_available > b.start_ram_available
        || b.min_ram_available <= 256 * MIB
        || r.working_set_mib
            .is_some_and(|cap| b.start_ram_available < (u64::from(cap) + 2048) * MIB)
    {
        return false;
    }
    let Some(name) = r.gpu.as_deref() else {
        return matches!(
            (b.layers, b.total_layers),
            (None, None) | (Some(0), Some(1..))
        ) && b.gpu_buffer_mib.is_none()
            && b.start_vram_used.is_none()
            && b.peak_vram_used.is_none();
    };
    let total = plan::reading(&r.machine, name, &r.backend).and_then(|g| g.total);
    b.layers == Some(row.layers)
        && b.total_layers.is_some_and(|n| n >= row.layers)
        && b.start_vram_used
            .is_none_or(|v| b.peak_vram_used.is_some_and(|peak| peak >= v))
        && b.peak_vram_used
            .is_none_or(|v| total.is_some_and(|n| v <= n))
}

// The manifest groups clients. The runner alternates them, reverses the
// tasks, and reverses the model order each round. Reconstruct that timeline
// so no duplicated, overlapping or misplaced attempt can fill a missing slot.
fn sessions(s: &Study, r: &Receipt) -> bool {
    let models = s.rows.len() / 2;
    let mut end = r.machine.at;
    let mut first = u64::MAX;
    let mut last = 0;
    for (i, b) in r.blocks.iter().enumerate() {
        let round = i / models; // zero-based
        let model = if round.is_multiple_of(2) {
            i % models
        } else {
            models - 1 - i % models
        };
        let rows = &s.rows[2 * model..2 * model + 2];
        if b.id != rows[0].model_id
            || b.round as usize != round + 1
            || b.started_at < end
            || b.total_layers != r.blocks[model].total_layers
            || !placement(b, &rows[0], r)
        {
            return false;
        }
        let Some(mut cursor) = b.started_at.checked_add(b.startup_ms) else {
            return false;
        };
        let reverse = !(model + round).is_multiple_of(2);
        for position in 0..s.tasks.len() {
            let task = if reverse {
                s.tasks.len() - 1 - position
            } else {
                position
            };
            let swap = task.is_multiple_of(2) == reverse;
            let index = round * s.tasks.len() + task;
            for client in if swap { [1, 0] } else { [0, 1] } {
                let o = &rows[client].outcomes[index];
                let Some(finish) = o.at.checked_add(o.wall_ms) else {
                    return false;
                };
                if o.at < cursor || finish > b.ended_at {
                    return false;
                }
                first = first.min(o.at);
                last = o.at;
                cursor = finish;
            }
        }
        end = b.ended_at;
    }
    s.started_at == first && s.at == last
}

fn controlled(s: &Study, r: &Receipt, catalog: &Catalog) -> bool {
    if !(2..=10).contains(&s.rounds)
        || !(4..=24).contains(&s.rows.len())
        || !s.rows.len().is_multiple_of(2)
        || r.blocks.len() != (s.rows.len() / 2) * s.rounds as usize
        || !clients(&s.rows[0].client, &s.rows[1].client)
        || s.tasks.len() != REPAIRS.len()
        || !REPAIRS.iter().all(|&(id, hidden, pin)| {
            s.tasks.iter().any(|t| {
                t.id == id
                    && t.fingerprint == pin
                    && t.public_total == 3
                    && t.hidden_total == hidden
            })
        })
        || !settings(s, r)
    {
        return false;
    }
    let mut files = HashSet::new();
    for (model, [a, b]) in s.rows.as_chunks::<2>().0.iter().enumerate() {
        let Ok(file) = catalog.get(&a.model_id) else {
            return false;
        };
        let max_layers = file.layers.saturating_add(1);
        if !files.insert(&a.identity)
            || file.files.is_empty()
            || a.identity != file.identity()
            || a.quant != file.quant
            || a.model_id != b.model_id
            || a.title != b.title
            || a.identity != b.identity
            || a.quant != b.quant
            || a.layers != b.layers
            || a.cpu_experts != b.cpu_experts
            || (a.layers == 0) != (r.backend == "cpu")
            || a.layers > max_layers
            || r.blocks[model].total_layers.is_some_and(|n| n > max_layers)
            || (a.cpu_experts > 0
                && (a.layers == 0 || file.experts == 0 || a.cpu_experts > file.layers))
            || a.client != s.rows[0].client
            || b.client != s.rows[1].client
            || !valid_row(a, s)
            || !valid_row(b, s)
        {
            return false;
        }
    }
    sessions(s, r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coding;
    use serde_json::{Value, json};
    use time::{OffsetDateTime, format_description::well_known::Rfc3339};

    const ALL: u16 = (1 << 10) - 1;
    const REPEATED: u16 = (1 << 5) | 1;

    // Synthetic native runs with distinct artifacts. Feed generated
    // attempts through the real parser to obtain its canonical row layout.
    // Each mask specifies solves in manifest order. Times are (win, loss).
    fn fixture<const N: usize>(
        backend: &str,
        masks: [u16; N],
        times: [(u64, u64); N],
    ) -> (Report, Machine, Catalog) {
        let mut catalog = Catalog::bundled().unwrap();
        let split = catalog
            .models
            .iter()
            .position(|m| m.files.len() > 1)
            .unwrap();
        catalog.models.swap(1, split);
        catalog.models.truncate(N / 2);
        catalog.models[0].id = "first".into();
        catalog.models[1].id = "second".into();
        let mut raw: Value = serde_json::from_str(
            include_str!("../../web/coding-sample.mjs")
                .strip_prefix("export default ")
                .unwrap(),
        )
        .unwrap();
        let cpu = backend == "cpu";
        let (device, platform, build) = match backend {
            "vulkan" => ("Vulkan2", "linux", "b13171-linux-vulkan"),
            "cpu" => ("none", "linux", "b13171-linux-cpu"),
            "cuda" => ("CUDA0", "windows", "b13171-win-cuda"),
            _ => unreachable!(),
        };
        raw["hardware"] = json!("Local device");
        raw["environment"] = json!(if platform == "windows" {
            "Windows + WSL2"
        } else {
            "Linux"
        });
        raw["engine"] = json!("llama.cpp b13171");
        raw["arguments"] = json!([
            "-fa",
            "on",
            "-ctk",
            "q8_0",
            "-ctv",
            "q8_0",
            "-c",
            "16384",
            "-np",
            "1",
            "--cache-ram",
            "0",
            "--offline",
            "--reasoning",
            "off",
            "--no-agent",
            "--no-webui",
            "--no-webui-mcp-proxy",
            "--no-slots",
            "--no-cors-credentials",
            "--no-cache-prompt",
            "--no-context-shift",
            "--split-mode",
            "none",
            "--fit",
            "off",
            "--threads",
            "8",
            "--device",
            device,
            "--verbosity",
            "4"
        ]);
        if cpu {
            raw["arguments"]
                .as_array_mut()
                .unwrap()
                .extend([json!("--no-kv-offload"), json!("--no-op-offload")]);
        }
        let layers = if cpu { 0 } else { 12 };
        let models = catalog
            .models
            .iter()
            .map(|model| {
                let mut extra = vec!["-ngl".to_string(), layers.to_string()];
                if !cpu && model.experts > 0 {
                    extra.extend(["--n-cpu-moe".into(), "2".into()]);
                }
                json!({
                    "id": model.id, "title": model.title, "variant": model.quant,
                    "sha256": model.files.iter().map(|part| &part.sha256).collect::<Vec<_>>(),
                    "extra": extra
                })
            })
            .collect();
        raw["models"] = Value::Array(models);
        let mut machine: Machine = serde_json::from_value(json!({
            "at":1_700_000_000_000u64,"platform":platform,"arch":"x86_64","cpu":"Example processor",
            "threads":12,"ramTotal":65536*MIB,"ramAvailable":48000*MIB,"unified":false,"busy":false,
            "apps":["browser"],"appsKnown":true,"gpus":[{
                "name":"Example card","vendor":if backend=="cuda" { "nvidia" } else { "amd" },
                "backend":if cpu { "vulkan" } else { backend },"driver":"1.2.3",
                "total":16384*MIB,"free":15000*MIB,"used":1384*MIB,"index":0
            }]
        }))
        .unwrap();
        let mut receipt = Receipt {
            machine: machine.clone(),
            schema: "gauge.coding-host.v1".into(),
            sha256: "a".repeat(64),
            protocol: "b".repeat(64),
            backend: backend.into(),
            gpu: (!cpu).then(|| "Example card".into()),
            build: build.into(),
            device: device.into(),
            threads: 8,
            working_set_mib: (platform == "windows").then_some(8192),
            blocks: vec![],
        };
        let mut attempts = vec![];
        let blocks: &[(usize, usize, bool)] = match N {
            4 => &[(0, 1, false), (1, 1, true), (1, 2, false), (0, 2, true)],
            6 => &[
                (0, 1, false),
                (1, 1, true),
                (2, 1, false),
                (2, 2, true),
                (1, 2, false),
                (0, 2, true),
            ],
            _ => unreachable!(),
        };
        for &(model, round, reverse) in blocks {
            let file = &catalog.models[model];
            let mut order: [(usize, usize); 10] = [
                (0, 0),
                (0, 1),
                (1, 1),
                (1, 0),
                (2, 0),
                (2, 1),
                (3, 1),
                (3, 0),
                (4, 0),
                (4, 1),
            ];
            if reverse {
                order.reverse();
            }
            let started_at = machine.at;
            machine.at += 1000;
            for (task, client) in order {
                let t = &raw["tasks"][task];
                let i = 2 * model + client;
                let passed = masks[i] & (1 << (5 * (round - 1) + task)) != 0;
                let started = OffsetDateTime::from_unix_timestamp((machine.at / 1000) as i64)
                    .unwrap()
                    .format(&Rfc3339)
                    .unwrap()
                    .replace('Z', ".000Z");
                let hidden = t["tests"]["hidden"].as_array().unwrap().len();
                let edit = t["editable"][0].as_str().unwrap();
                attempts.push(json!({
                    "model":file.id, "client":raw["clients"][client]["id"], "taskId":t["id"],
                    "fingerprint":t["fingerprint"], "round":round,"started":started,
                    "wallMs":if passed { times[i].0 } else { times[i].1 },
                    "calls":[{"input":10,"output":if passed { 12 } else { 2048 },
                        "cached":0,"ms":1,"tools":[],"finish":"stop"}],
                    "edits":if passed { json!({(edit):"changed"}) } else { json!({}) },
                    "status":if passed { "complete" } else { "budget" },
                    "public":vec![passed.then_some(true);3],
                    "hidden":vec![passed.then_some(true);hidden]
                }));
                machine.at += 240_000;
            }
            receipt.blocks.push(Block {
                id: file.id.clone(),
                round: round as u32,
                started_at,
                ended_at: machine.at,
                startup_ms: 1000,
                layers: (!cpu).then_some(layers),
                total_layers: (!cpu).then_some(file.layers + 1),
                host_buffer_mib: None,
                gpu_buffer_mib: None,
                samples: 100,
                missed: 0,
                start_ram_available: 48000 * MIB,
                min_ram_available: 16000 * MIB,
                start_vram_used: (!cpu).then_some(1384 * MIB),
                peak_vram_used: (!cpu).then_some(5000 * MIB),
                max_temperature: None,
            });
        }
        raw["attempts"] = Value::Array(attempts);
        let study = coding::parse(&serde_json::to_vec(&raw).unwrap(), &catalog).unwrap();
        (
            Report {
                study,
                local: Some(receipt),
            },
            machine,
            catalog,
        )
    }

    #[test]
    fn ticket_requires_a_local_study_and_uses_original_row_order() -> anyhow::Result<()> {
        use crate::{history::History, ticket};
        let (mut report, _, fixtures) = fixture("cuda", [ALL, 0, 1, 31], [(1000, 2001); 4]);
        let receipt = report.local.as_mut().unwrap();
        let study = &mut report.study;
        // Restore the bundled IDs behind the fixture's two model aliases.
        let catalog = Catalog::bundled()?;
        for alias in &fixtures.models {
            let file = catalog
                .models
                .iter()
                .find(|m| m.identity() == alias.identity())
                .unwrap();
            for row in study.rows.iter_mut().filter(|r| r.model_id == alias.id) {
                row.model_id = file.id.clone();
                row.title = "/private".into();
            }
            for block in receipt.blocks.iter_mut().filter(|b| b.id == alias.id) {
                block.id = file.id.clone();
                block.max_temperature = Some(80.);
            }
        }
        let root = tempfile::tempdir()?;
        let db = History::open(root.path())?;
        let preview = |row: usize| {
            let source = serde_json::from_value(json!({"kind":"coding","id":study.id,"row":row}))?;
            ticket::preview(root.path(), source)
        };
        db.save_study(study, None)?;
        assert!(preview(3).is_err());
        db.save_study(study, Some(receipt))?;
        assert!(preview(4).is_err());
        assert_eq!(json!(preview(0)?)["grade"], "cooking");
        assert_eq!(
            json!(preview(3)?),
            json!({
                "day":"2023-11-15","title":"Qwen4 35B A3B","quant":"IQ3_XXS",
                "device":"GPU","runtime":"llama.cpp · CUDA","context":16384,
                "kind":"coding","grade":"cooked","reason":null,"level":null,
                "passed":5,"attempted":10,"expected":10,"missed":[],
                "repairs":{"reliable":0,"tasks":5,"rounds":2},
                "requested":12,"confirmed":null,"cpuExperts":2,
                "decode":null,"firstMs":null,"temperature":null,"client":"Aider","medianMs":1500.5
            })
        );
        study.id = format!("coding-{}", "e".repeat(64));
        study.rows[3].solved += 1;
        db.save_study(study, Some(receipt))?;
        let altered = ticket::Source::Coding {
            id: study.id.clone(),
            row: 3,
        };
        assert!(ticket::preview(root.path(), altered).is_err());
        Ok(())
    }

    #[test]
    fn reliability_then_solves_decide_assisted_use_even_with_misses() {
        let (r, mut m, c) = fixture(
            "vulkan",
            [31, 0, REPEATED, REPEATED | 2],
            [(2000, 2000), (10, 10), (10000, 10000), (45000, 45000)],
        );
        m.apps.clear();
        m.ram_available = Some(0);
        m.gpus[0].free = None;
        assert_eq!(
            json!(advise(&r, &m, &c)),
            json!({
                "local":true,"sameMachine":true,"sameDriver":true,"sameApps":false,
                "comparable":true,"order":[3,2,0,1],"pick":3,
                "grades":["cooked","cooked","cooked","cooked"]
            })
        );
    }

    #[test]
    fn time_includes_losses_and_breaks_only_successful_ties_under_the_same_apps() {
        let (r, mut m, c) = fixture("vulkan", [1, 1, 0, 0], [(1, 10), (5, 1), (1, 100), (1, 1)]);
        let a = advise(&r, &m, &c);
        assert_eq!(a.order, [1, 0, 2, 3]);
        assert_eq!(a.pick, Some(1));
        m.apps_known = false;
        assert_eq!(advise(&r, &m, &c).pick, None);
        m.apps_known = true;
        m.apps.clear();
        let changed = advise(&r, &m, &c);
        assert_eq!(changed.order, a.order);
        assert_eq!(changed.pick, None);
        for masks in [[0; 4], [ALL; 4]] {
            let (r, m, c) = fixture("vulkan", masks, [(10, 10); 4]);
            let tie = advise(&r, &m, &c);
            assert!(tie.comparable);
            assert_eq!(tie.pick, None);
        }
    }

    #[test]
    fn cpu_only_and_exact_median_boundary_keep_grades_in_report_order() {
        let (mut r, mut m, c) = fixture(
            "cpu",
            [ALL, ALL, 0, 0],
            [(60_001, 1), (60_000, 1), (1, 1), (1, 1)],
        );
        m.gpus.clear();
        let a = advise(&r, &m, &c);
        assert!(a.same_machine && a.same_driver && a.comparable);
        assert_eq!(a.pick, Some(1));
        assert_eq!(
            a.grades,
            [
                Grade::Simmering,
                Grade::Cooking,
                Grade::Cooked,
                Grade::Cooked
            ]
        );
        r.local.as_mut().unwrap().blocks[0].layers = Some(1);
        assert!(!advise(&r, &m, &c).comparable);
    }

    #[test]
    fn three_models_with_a_working_set_limit_and_first_request_timeout() {
        let (mut r, m, c) = fixture("cuda", [0, 0, 1, REPEATED, 31, 0], [(1, 180_000); 6]);
        let row = &mut r.study.rows[0];
        let attempt = &mut row.outcomes[0];
        row.output -= attempt.output;
        attempt.status = "timeout".into();
        attempt.output = 0;
        attempt.calls = 0;
        attempt.interrupted_ms = Some(179_000);
        let a = advise(&r, &m, &c);
        assert_eq!(a.order, [3, 4, 2, 0, 1, 5]);
        assert_eq!(a.pick, Some(3));
        r.study.rows[0].outcomes[0].interrupted_ms = None;
        assert!(!advise(&r, &m, &c).comparable);
    }

    #[test]
    fn unknowns_ambiguous_cards_and_a_stale_reading_cannot_make_a_pick() {
        let (r, now, c) = fixture("vulkan", [ALL, 0, 0, 0], [(1, 1); 4]);
        let change: [fn(&mut Machine); 13] = [
            |m| m.unavailable = true,
            |m| m.platform = "windows".into(),
            |m| m.arch = "aarch64".into(),
            |m| m.cpu.clear(),
            |m| m.threads += 1,
            |m| m.ram_total -= 1 << 30,
            |m| m.unified = true,
            |m| m.gpus[0].total = None,
            |m| m.gpus[0].backend = "cuda".into(),
            |m| m.gpus.push(m.gpus[0].clone()),
            |m| m.gpus[0].driver = None,
            |m| m.gpus[0].driver = Some("1.2.4".into()),
            |m| m.at -= 1,
        ];
        for (i, mutate) in change.into_iter().enumerate() {
            let mut m = now.clone();
            mutate(&mut m);
            let a = advise(&r, &m, &c);
            assert!(a.comparable && a.pick.is_none(), "change {i}");
        }
        // The total moves by a few pages between boots of the same computer.
        let mut m = now.clone();
        m.ram_total -= 4096;
        assert!(advise(&r, &m, &c).same_machine);
        let mut r = r;
        let mut m = now;
        m.gpus[0].driver = None;
        r.local.as_mut().unwrap().machine.gpus[0].driver = None;
        assert!(!advise(&r, &m, &c).same_driver);
        m.cpu = "unknown".into();
        r.local.as_mut().unwrap().machine.cpu = "unknown".into();
        assert!(!advise(&r, &m, &c).same_machine);
    }

    #[test]
    fn imports_and_pilots_are_ungraded_even_if_they_report_success() {
        let (mut r, m, c) = fixture("vulkan", [ALL, 0, 0, 0], [(1, 1); 4]);
        let receipt = r.local.take();
        let imported = advise(&r, &m, &c);
        assert!(!imported.local && !imported.comparable && imported.pick.is_none());
        assert_eq!(imported.grades, [Grade::Ungraded; 4]);
        r.local = receipt;
        let c = Catalog::bundled().unwrap();
        r.study = coding::parse(
            include_str!("../../web/transfer-sample.mjs")
                .strip_prefix("export default ")
                .unwrap()
                .as_bytes(),
            &c,
        )
        .unwrap();
        let pilot = advise(&r, &m, &c);
        assert!(pilot.local && !pilot.comparable && pilot.pick.is_none());
    }

    #[test]
    fn corrupt_or_incomplete_evidence_withdraws_every_grade() {
        let (r, m, mut c) = fixture("vulkan", [ALL, 0, 0, 0], [(1, 1); 4]);
        assert_eq!(advise(&r, &m, &c).pick, Some(0));
        type Edit = fn(&mut Study, &mut Receipt);
        let edits: &[Edit] = &[
            |s, _| s.id.clear(),
            |s, _| s.rounds = 1,
            |s, _| s.rows.truncate(2),
            |s, _| s.rows.truncate(3),
            |s, _| s.rows[1].client = s.rows[0].client.clone(),
            |s, _| s.rows[2].client.version.clear(),
            |s, _| s.rows[0].identity.clear(),
            |s, _| s.rows[1].quant.clear(),
            |s, _| s.rows[1].title.clear(),
            |s, _| s.rows[0].cpu_experts = 1,
            |s, _| s.tasks[0].fingerprint.clear(),
            |s, _| s.tasks[1] = s.tasks[0].clone(),
            |s, _| s.tasks[0].hidden_total -= 1,
            |s, _| s.tasks.truncate(4),
            |s, _| s.policy.seed += 1,
            |s, _| s.arguments[0] = "--offline".into(),
            |s, _| s.context *= 2,
            |s, _| s.rows[0].outcomes[0].status = "grader timeout".into(),
            |s, _| s.rows[0].outcomes[0].edited = false,
            |s, _| s.rows[0].outcomes[0].hidden_passed -= 1,
            |s, _| s.rows[0].outcomes[0].round += 1,
            |s, _| s.rows[0].outcomes[1] = s.rows[0].outcomes[0].clone(),
            |s, _| s.rows[0].outcomes.truncate(9),
            |s, _| s.rows[0].outcomes[0].wall_ms = u64::MAX,
            |s, _| s.rows[3].reliable = 1,
            |s, _| s.rows[3].solved = 1,
            |s, _| s.rows[0].public_passed -= 1,
            |s, _| s.rows[0].wall_ms += 1,
            |s, _| s.rows[0].median_ms = f64::NAN,
            |s, _| s.started_at += 1,
            |s, _| s.at += 1,
            |s, _| s.rows[1].outcomes[0].at = s.rows[0].outcomes[0].at,
            |s, _| s.rows[0].outcomes[0].at = u64::MAX,
            |_, r| r.blocks.truncate(3),
            |_, r| r.blocks.swap(2, 3),
            |_, r| r.blocks[1].round += 1,
            |_, r| r.blocks[0].layers = Some(11),
            |_, r| r.blocks[1].total_layers = None,
            |_, r| r.blocks[2].total_layers = Some(999),
            |_, r| r.blocks[0].samples = 1,
            |_, r| r.blocks[1].missed = 3,
            |_, r| r.blocks[3].startup_ms = u64::MAX,
            |_, r| r.blocks[1].started_at -= 1,
            |_, r| r.blocks[0].ended_at -= 240_000,
            |_, r| r.machine.at += 1,
            |_, r| r.machine.busy = true,
            |_, r| r.build.clear(),
            |_, r| r.schema.clear(),
            |_, r| r.threads += 1,
            |_, r| r.device = "Vulkan1".into(),
            |_, r| r.protocol = "x".repeat(64),
            |_, r| r.sha256.clear(),
        ];
        let payload = serde_json::to_vec(&r).unwrap();
        for (i, edit) in edits.iter().enumerate() {
            let mut changed: Report = serde_json::from_slice(&payload).unwrap();
            edit(&mut changed.study, changed.local.as_mut().unwrap());
            let a = advise(&changed, &m, &c);
            assert!(!a.comparable && a.pick.is_none(), "edit {i}");
            assert!(a.grades.iter().all(|g| *g == Grade::Ungraded));
        }
        c.models[1].files.reverse();
        assert!(!advise(&r, &m, &c).comparable);
    }
}
