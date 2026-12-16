//! A ticket is a projection of one saved result. No display text is accepted
//! from the caller, the machine, or a downloaded catalog.
use crate::{
    catalog::{Catalog, Variant},
    checks::{self, Level},
    coding_advice,
    history::{History, Run, studies::Report},
    rigs::hardware,
    verdict::{self, Grade, Reason},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::path::Path;
use time::OffsetDateTime;

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Source {
    Run { id: String },
    Coding { id: String, row: usize },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Chat,
    Task,
    Speed,
    Coding,
}

#[derive(Debug, Serialize)]
struct Repairs {
    reliable: u32,
    tasks: usize,
    rounds: u32,
}

#[derive(Debug, Serialize)]
struct Sample {
    benchmark: bool,
    depth: u32,
    repeats: u32,
    output: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    day: String,
    title: String,
    quant: Option<String>,
    device: String,
    runtime: &'static str,
    context: Option<u32>,
    requested: Option<u32>,
    confirmed: Option<u32>,
    cpu_experts: Option<u32>,
    kind: Kind,
    grade: Grade,
    reason: Option<Reason>,
    level: Option<Level>,
    passed: u32,
    attempted: u32,
    expected: u32,
    missed: Vec<&'static str>,
    decode: Option<f64>,
    first_ms: Option<u64>,
    temperature: Option<f64>,
    client: Option<&'static str>,
    median_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repairs: Option<Repairs>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sample: Option<Sample>,
}

pub fn preview(root: &Path, source: Source) -> Result<Ticket> {
    let db = History::open(root)?;
    match source {
        Source::Run { id } => {
            ensure!(!id.is_empty() && id.len() <= 280, "Invalid test ID.");
            let run = db.by_id(&id)?.context("Could not read this saved test.")?;
            let mut ticket = writing(&run, &db.catalog()?)?;
            if ticket.quant.is_none()
                && let Some((_, file)) =
                    crate::index::publisher::verified(&db, &Catalog::bundled()?)?
                        .into_iter()
                        .find(|(_, m)| m.identity() == run.identity && m.quant == run.quant)
            {
                ticket.title = file.title;
                ticket.quant = Some(file.quant);
            }
            Ok(ticket)
        }
        Source::Coding { id, row } => {
            let report = db.study(&id)?.context("Could not read this saved study.")?;
            coding(&report, row, &db.catalog()?)
        }
    }
}

fn day(at: u64) -> Result<String> {
    let date = OffsetDateTime::from_unix_timestamp_nanos(i128::from(at) * 1_000_000)?.date();
    ensure!(date.year() <= 9999, "Invalid test date.");
    Ok(date.to_string())
}

fn labels(identity: &str, current: &Catalog) -> Result<(String, Option<String>)> {
    let matches = |model: &Variant| model.identity() == identity;
    if let Some(file) = Catalog::bundled()?.models.into_iter().find(matches) {
        return Ok((file.title, Some(file.quant)));
    }
    // Only a public, validated digest may stand in for an unreviewed title.
    let title = match current.models.iter().find(|m| matches(m)) {
        Some(file) => {
            let label = if file.files.len() == 1 {
                "File"
            } else {
                "Shard 1"
            };
            format!("{label} {}", &file.files[0].sha256[..12])
        }
        None => "Unlisted model".into(),
    };
    Ok((title, None))
}

fn engine(backend: &str, name: &str) -> (String, &'static str) {
    let gpu = hardware::gpu(name);
    let (runtime, compatible) = match backend {
        "cpu" => return ("CPU".into(), "llama.cpp · CPU"),
        "cuda" => ("llama.cpp · CUDA", gpu.starts_with("GeForce ")),
        "metal" => ("llama.cpp · Metal", gpu.starts_with("Apple ")),
        "vulkan" => ("llama.cpp · Vulkan", !gpu.starts_with("Apple ")),
        _ => return ("Unknown".into(), "llama.cpp"),
    };
    (if compatible { gpu } else { "GPU".into() }, runtime)
}

fn writing(run: &Run, catalog: &Catalog) -> Result<Ticket> {
    let (title, quant) = labels(&run.identity, catalog)?;
    let (device, runtime) = match run.method.as_str() {
        verdict::WRITING | "llama-bench" => engine(&run.backend, &run.gpu),
        _ => ("Unknown".into(), "Unknown"),
    };
    let v = verdict::assess(run);
    let missed = run
        .check_level
        .filter(|&level| checks::valid_sequence(level, &run.checks))
        .into_iter()
        .flat_map(checks::names)
        .zip(&run.checks)
        .filter_map(|(name, check)| (!check.passed).then_some(name))
        .collect();
    Ok(Ticket {
        day: day(run.at)?,
        title,
        quant,
        device,
        runtime,
        context: run.context,
        requested: run.layers.try_into().ok(),
        confirmed: run
            .reported_layers
            .or_else(|| run.trace.as_ref()?.reported_layers()),
        cpu_experts: run.cpu_experts,
        kind: if v.reason == Reason::SpeedOnly {
            Kind::Speed
        } else if run.check_level.is_some_and(|level| !level.is_chat()) {
            Kind::Task
        } else {
            Kind::Chat
        },
        grade: v.grade,
        reason: Some(v.reason),
        level: run.check_level,
        passed: v.passed,
        attempted: run.checks.len().try_into()?,
        expected: v.expected,
        missed,
        decode: (run.decode.is_finite() && run.decode > 0.).then_some(run.decode),
        first_ms: run.first_ms,
        temperature: run.temperature.filter(|c| {
            run.method == verdict::WRITING
                && run.layers > 0
                && matches!(run.backend.as_str(), "cuda" | "vulkan" | "metal")
                && (-50.0..=200.0).contains(c)
        }),
        client: None,
        median_ms: None,
        repairs: None,
        sample: Some(Sample {
            benchmark: run.method == "llama-bench",
            depth: run.depth,
            repeats: run.repeats,
            output: run.output,
        }),
    })
}

fn coding(report: &Report, index: usize, catalog: &Catalog) -> Result<Ticket> {
    let receipt = report
        .local
        .as_ref()
        .context("Choose a local coding study.")?;
    let study = &report.study;
    let row = study
        .rows
        .get(index)
        .context("Choose a saved coding pair.")?;
    // Use the historical grades in report order, never today's pick or rank.
    let advice = coding_advice::advise(report, &receipt.machine, catalog);
    ensure!(advice.comparable, "Choose a complete local coding study.");
    let (title, quant) = labels(&row.identity, catalog)?;
    let (device, runtime) = engine(&receipt.backend, receipt.gpu.as_deref().unwrap_or_default());
    let client = match row.client.id.as_str() {
        "aider" => "Aider",
        "opencode" => "OpenCode",
        _ => bail!("Unknown coding client."),
    };
    Ok(Ticket {
        day: day(row
            .outcomes
            .iter()
            .map(|o| o.at)
            .max()
            .context("No attempts.")?)?,
        title,
        quant,
        device,
        runtime,
        context: Some(study.context),
        requested: Some(row.layers),
        confirmed: None,
        cpu_experts: Some(row.cpu_experts),
        kind: Kind::Coding,
        grade: advice.grades[index],
        reason: None,
        level: None,
        passed: row.solved,
        attempted: row.attempts,
        expected: row.attempts,
        missed: vec![],
        decode: None,
        first_ms: None,
        // Each recorded temperature peak spans both clients.
        temperature: None,
        client: Some(client),
        median_ms: Some(row.median_ms),
        sample: None,
        repairs: Some(Repairs {
            reliable: row.reliable,
            tasks: study.tasks.len(),
            rounds: study.rounds,
        }),
    })
}
