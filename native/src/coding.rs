//! Import finalized, versioned coding experiments. Reports are data only.
//! The private wire types can contain source code. Only the summaries below
//! cross the storage / UI boundary.
use crate::catalog::{Catalog, Variant};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[cfg(test)]
mod tests;
mod wire;

/// Also cap the reader at LIMIT + 1 before allocating the input.
pub const LIMIT: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Study {
    pub id: String,
    /// Start of the last recorded attempt, Unix milliseconds.
    pub at: u64,
    pub started_at: u64,
    pub engine: String,
    pub environment: String,
    /// A reported label only. It cannot establish local machine identity.
    pub hardware: String,
    pub cache: String,
    pub arguments: Vec<String>,
    pub context: u32,
    pub rounds: u32,
    pub policy: Policy,
    pub tasks: Vec<Task>,
    pub rows: Vec<Row>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub tokens: u32,
    pub calls: u32,
    pub seconds: u32,
    pub temperature: u32,
    pub seed: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub fingerprint: String,
    pub public_total: u32,
    pub hidden_total: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Client {
    pub id: String,
    pub title: String,
    pub version: String,
    pub mode: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Row {
    pub model_id: String,
    pub identity: String,
    pub title: String,
    pub quant: String,
    /// Requested counts. The study does not record actual placement.
    pub layers: u32,
    pub cpu_experts: u32,
    pub client: Client,
    pub solved: u32,
    /// Number of distinct tasks solved in every round.
    pub reliable: u32,
    pub attempts: u32,
    pub public_passed: u32,
    pub public_total: u32,
    pub hidden_passed: u32,
    pub hidden_total: u32,
    /// Measured subtotal from finished requests only.
    pub output: u32,
    pub wall_ms: u64,
    pub median_ms: f64,
    pub outcomes: Vec<Outcome>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Outcome {
    pub task_id: String,
    pub status: String,
    pub at: u64,
    pub wall_ms: u64,
    pub round: u32,
    pub public_passed: u32,
    pub hidden_passed: u32,
    /// Finished requests only. An interrupted request has no final usage.
    pub output: u32,
    pub calls: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interrupted_ms: Option<u64>,
    pub edited: bool,
    pub solved: bool,
}

impl Row {
    fn summarize(
        model: &Variant,
        (layers, cpu_experts): (u32, u32),
        client: &Client,
        tasks: &[Task],
        rounds: u32,
        outcomes: Vec<Outcome>,
    ) -> Self {
        // A validated study has at least one attempt and the full task × round
        // matrix. All timings, including failed attempts, enter both totals.
        let mut times: Vec<_> = outcomes.iter().map(|o| o.wall_ms).collect();
        times.sort_unstable();
        let n = times.len();
        let median_ms = (times[(n - 1) / 2] + times[n / 2]) as f64 / 2.0;
        let reliable = tasks
            .iter()
            .filter(|t| outcomes.iter().all(|o| o.task_id != t.id || o.solved))
            .count() as u32;
        Self {
            model_id: model.id.clone(),
            identity: model.identity(),
            title: model.title.clone(),
            quant: model.quant.clone(),
            layers,
            cpu_experts,
            client: client.clone(),
            solved: outcomes.iter().filter(|o| o.solved).count() as u32,
            reliable,
            attempts: n as u32,
            public_passed: outcomes.iter().map(|o| o.public_passed).sum(),
            public_total: tasks.iter().map(|t| t.public_total).sum::<u32>() * rounds,
            hidden_passed: outcomes.iter().map(|o| o.hidden_passed).sum(),
            hidden_total: tasks.iter().map(|t| t.hidden_total).sum::<u32>() * rounds,
            output: outcomes.iter().map(|o| o.output).sum(),
            wall_ms: times.iter().sum(),
            median_ms,
            outcomes,
        }
    }
}

/// Read a final gauge.coding.v1 JSON file. This validates consistency with the
/// pinned runner. It cannot authenticate how the caller obtained the report.
pub fn parse(bytes: &[u8], catalog: &Catalog) -> Result<Study> {
    ensure!(bytes.len() <= LIMIT, "Coding report exceeds 16 MiB.");
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    // Deserializer diagnostics can quote untrusted field names or values.
    let wire::Object(report): wire::Object<wire::Report> = serde_json::from_slice(bytes)
        .map_err(|_| anyhow::anyhow!("Invalid coding report structure."))?;
    let settings = report.validate()?;
    let tasks = report
        .tasks
        .iter()
        .map(wire::Task::summary)
        .collect::<Result<Vec<_>>>()?;
    let mut attempts = HashMap::new();
    for attempt in &report.attempts {
        let key = (
            attempt.model.as_str(),
            attempt.client.as_str(),
            attempt.task_id.as_str(),
            attempt.round,
        );
        ensure!(
            attempts.insert(key, attempt).is_none(),
            "Duplicate coding attempt."
        );
    }

    let mut rows = Vec::new();
    let mut placements = HashSet::new();
    let mut started_at = u64::MAX;
    let mut at = 0;
    for entry in &report.models {
        // Compare the digest list element by element. A joined string in one
        // field must never pass for two separately supplied shard digests.
        let model = catalog
            .models
            .iter()
            .find(|m| m.files.iter().map(|p| &p.sha256).eq(&entry.sha256))
            .context("Unknown or incomplete coding model file set.")?;
        let placement = entry.placement(settings.layers)?;
        ensure!(
            placements.insert((&model.id, placement)),
            "Duplicate coding setup."
        );
        for client in &report.clients {
            let mut outcomes = Vec::new();
            for round in 1..=report.rounds {
                for task in &report.tasks {
                    let key = (
                        entry.id.as_str(),
                        client.id.as_str(),
                        task.id.as_str(),
                        round,
                    );
                    let attempt = attempts.remove(&key).context("Missing coding attempt.")?;
                    let outcome = attempt.score(task, settings.context)?;
                    started_at = started_at.min(outcome.at);
                    at = at.max(outcome.at);
                    outcomes.push(outcome);
                }
            }
            rows.push(Row::summarize(
                model,
                placement,
                client,
                &tasks,
                report.rounds,
                outcomes,
            ));
        }
    }
    let mut study = Study {
        id: String::new(),
        at,
        started_at,
        hardware: report.hardware_label().to_owned(),
        environment: report.environment,
        engine: report.engine,
        arguments: report.arguments,
        cache: settings.cache,
        context: settings.context,
        rounds: report.rounds,
        policy: report.policy,
        tasks,
        rows,
    };
    // Reformatting JSON and reordering attempts do not create new studies.
    study.id = format!("coding-{:x}", Sha256::digest(serde_json::to_vec(&study)?));
    Ok(study)
}
