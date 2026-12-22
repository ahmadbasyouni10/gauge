//! One row per file measured on this computer. A row groups repeated tests of
//! one setup. It never averages across settings, borrows a speed from another
//! device or folds speed and answers into a single score.
use crate::{
    checks::Level,
    coding::{Client, Outcome, Task},
    coding_advice,
    history::{Check, History, Run},
    verdict::{self, Grade},
};
use anyhow::{Result, ensure};
use gauge_sensors::Machine;
use serde::Serialize;
use std::{collections::HashMap, path::Path};

#[cfg(test)]
mod tests;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    /// Recent tests that ran on this processor or one of its graphics cards.
    pub tests: usize,
    /// Saved tests from a different processor or card. They never get a row.
    pub elsewhere: usize,
    pub rows: Vec<Row>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub identity: String,
    pub title: String,
    pub quant: String,
    pub speed: Option<Speed>,
    pub answers: Option<Answers>,
    pub coding: Vec<Coding>,
}

/// The middle of several tests, with the slowest and fastest still visible.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Spread {
    pub median: f64,
    pub min: f64,
    pub max: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Speed {
    /// The latest test in the group. It carries the settings all of them share.
    pub run: Run,
    pub samples: usize,
    pub writing: Spread,
    pub reading: Spread,
    pub first_ms: Option<Spread>,
    /// Extra memory in use at the peak of a test, across all apps.
    pub vram: Option<Spread>,
    pub ram: Option<Spread>,
    /// Slower splits of this file between the processor and graphics card.
    pub other_splits: usize,
    /// The latest test in the group with a recording to draw.
    pub recording: Option<Run>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answers {
    pub run: String,
    pub at: u64,
    pub level: Level,
    pub grade: Grade,
    pub passed: u32,
    pub expected: u32,
    pub checks: Vec<Check>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coding {
    pub client: Client,
    pub study: String,
    pub at: u64,
    pub solved: u32,
    pub attempts: u32,
    /// Distinct tasks solved in every round.
    pub reliable: u32,
    pub tasks: usize,
    pub median_ms: f64,
    pub repairs: Vec<Task>,
    pub outcomes: Vec<Outcome>,
}

fn spread(values: impl Iterator<Item = f64>) -> Option<Spread> {
    let mut all: Vec<_> = values.collect();
    all.sort_by(f64::total_cmp);
    let n = all.len();
    (n > 0).then(|| Spread {
        median: (all[(n - 1) / 2] + all[n / 2]) / 2.0,
        min: all[0],
        max: all[n - 1],
    })
}

/// A lone writing sample from the app, or an imported llama-bench average.
/// The two use different prompts, so they never share a group.
fn timed(run: &Run) -> bool {
    if run.depth != 0 {
        return false;
    }
    if run.method != verdict::WRITING {
        return run.method == "llama-bench";
    }
    verdict::complete_sample(run)
        && verdict::placement_matches(run)
        // Older tests predate this check. A known interruption still counts out.
        && run
            .environment
            .as_ref()
            .is_none_or(|e| !e.interrupted())
}

fn split(run: &Run) -> (&str, &str, i32, Option<u32>) {
    (&run.backend, &run.gpu, run.layers, run.cpu_experts)
}

/// Everything that can move a speed apart from chance and other open apps.
fn same_conditions(a: &Run, b: &Run) -> bool {
    let host = |r: &Run| {
        r.environment
            .as_ref()
            .map(|e| (e.platform.clone(), e.driver.clone()))
    };
    split(a) == split(b)
        && (&a.method, &a.build, &a.cache, a.context, a.threads)
            == (&b.method, &b.build, &b.cache, b.context, b.threads)
        && (a.prompt, a.output, a.repeats) == (b.prompt, b.output, b.repeats)
        && host(a) == host(b)
}

/// Follow the newest settings of each split, then keep the fastest split.
/// The app's own test wins over an import, whatever the two speeds were.
fn speed(runs: &[&Run]) -> Option<Speed> {
    let mut groups: Vec<Vec<&Run>> = Vec::new();
    for run in runs.iter().filter(|r| timed(r)) {
        match groups
            .iter_mut()
            .find(|g| split(g[0]) == split(run) && g[0].method == run.method)
        {
            Some(group) if same_conditions(group[0], run) => group.push(run),
            Some(_) => (),
            None => groups.push(vec![run]),
        }
    }
    let own = groups.iter().any(|g| g[0].method == verdict::WRITING);
    groups.retain(|g| !own || g[0].method == verdict::WRITING);
    let other_splits = groups.len().saturating_sub(1);
    let rate = |g: &[&Run]| spread(g.iter().map(|r| r.decode)).map_or(0.0, |s| s.median);
    let group = groups
        .into_iter()
        .max_by(|a, b| rate(a).total_cmp(&rate(b)))?;
    let memory = |pick: fn(&crate::trace::MemoryChange) -> Option<u64>| {
        spread(
            group
                .iter()
                .filter_map(|r| r.memory_change.as_ref().and_then(pick))
                .map(|bytes| bytes as f64),
        )
    };
    Some(Speed {
        run: group[0].clone(),
        samples: group.len(),
        writing: spread(group.iter().map(|r| r.decode))?,
        reading: spread(group.iter().map(|r| r.prefill))?,
        first_ms: spread(group.iter().filter_map(|r| r.first_ms).map(|n| n as f64)),
        vram: memory(|m| m.vram_bytes),
        ram: memory(|m| m.ram_bytes),
        other_splits,
        recording: group.iter().find(|r| r.has_trace).map(|r| (*r).clone()),
    })
}

/// The most thorough chat test, then the newest. A shorter pass never hides
/// what a longer one found.
fn answers(runs: &[&Run]) -> Option<Answers> {
    let depth = |level: Level| crate::checks::expected(level);
    let (run, level, verdict) = runs
        .iter()
        .filter_map(|r| {
            let level = r.check_level.filter(|l| l.is_chat())?;
            let verdict = r.verdict.filter(|v| v.grade != Grade::Ungraded)?;
            Some((r, level, verdict))
        })
        .max_by_key(|(r, level, _)| (depth(*level), r.at))?;
    Some(Answers {
        run: run.id.clone(),
        at: run.at,
        level,
        grade: verdict.grade,
        passed: verdict.passed,
        expected: verdict.expected,
        checks: run.checks.clone(),
    })
}

fn assemble(runs: &[Run], machine: &Machine) -> Board {
    let mut board = Board::default();
    let mut files: Vec<(&str, Vec<&Run>)> = Vec::new();
    let mut index = HashMap::new();
    for run in runs {
        if !run.on(machine) {
            board.elsewhere += 1;
            continue;
        }
        board.tests += 1;
        let at = *index.entry(run.identity.as_str()).or_insert_with(|| {
            files.push((&run.identity, Vec::new()));
            files.len() - 1
        });
        files[at].1.push(run);
    }
    for (identity, runs) in files {
        let (speed, answers) = (speed(&runs), answers(&runs));
        if speed.is_some() || answers.is_some() {
            board.rows.push(Row {
                identity: identity.into(),
                title: runs[0].title.clone(),
                quant: runs[0].quant.clone(),
                speed,
                answers,
                coding: Vec::new(),
            });
        }
    }
    board
}

/// The catalog and history are local. Nothing here starts a model or a request.
pub fn read(root: &Path, machine: &Machine) -> Result<Board> {
    // Without a reading, every saved test would look like another computer's.
    ensure!(
        !machine.unavailable,
        "Gauge couldn’t identify this computer’s hardware. Check again in a moment."
    );
    let history = History::open(root)?;
    let mut board = assemble(&history.list()?, machine);
    let studies = history.recent_studies()?;
    if studies.is_empty() {
        return Ok(board);
    }
    let catalog = history.catalog()?;
    for id in studies {
        // A damaged study can't hide the tests above.
        let Ok(Some(report)) = history.study(&id) else {
            continue;
        };
        let advice = coding_advice::advise(&report, machine, &catalog);
        if !advice.comparable || !advice.same_machine {
            continue;
        }
        for pair in &report.study.rows {
            let at = board
                .rows
                .iter()
                .position(|r| r.identity == pair.identity)
                .unwrap_or_else(|| {
                    board.rows.push(Row {
                        identity: pair.identity.clone(),
                        title: pair.title.clone(),
                        quant: pair.quant.clone(),
                        speed: None,
                        answers: None,
                        coding: Vec::new(),
                    });
                    board.rows.len() - 1
                });
            let coding = &mut board.rows[at].coding;
            // Studies arrive newest first. Keep one record per coding tool.
            if coding.iter().all(|c| c.client.id != pair.client.id) {
                coding.push(Coding {
                    client: pair.client.clone(),
                    study: report.study.id.clone(),
                    at: report.study.at,
                    solved: pair.solved,
                    attempts: pair.attempts,
                    reliable: pair.reliable,
                    tasks: report.study.tasks.len(),
                    median_ms: pair.median_ms,
                    repairs: report.study.tasks.clone(),
                    outcomes: pair.outcomes.clone(),
                });
            }
        }
    }
    Ok(board)
}
