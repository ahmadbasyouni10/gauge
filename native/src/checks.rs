//! Fixed local checks. Keep responses, prompts and reasoning out of history.
use crate::history::Check;
use anyhow::{Result, ensure};
use gauge_runner::{Response, Server};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fmt::Write,
    sync::atomic::{AtomicBool, Ordering},
};

mod focused;
mod grade;
#[cfg(test)]
mod tests;

#[derive(
    Clone,
    Copy,
    Debug,
    Default,
    PartialEq,
    Eq,
    Hash,
    PartialOrd,
    Ord,
    Serialize,
    Deserialize,
    clap::ValueEnum,
)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    #[default]
    Quick,
    Standard,
    Deep,
    Json,
    Tools,
    Math,
    Recall,
}

impl Level {
    pub fn is_chat(self) -> bool {
        matches!(self, Self::Quick | Self::Standard | Self::Deep)
    }

    /// The one question a focused test shares with the chat suite.
    pub fn anchor(self) -> Option<&'static str> {
        (!self.is_chat()).then(|| self.suite()[0].1)
    }

    fn suite(self) -> &'static [(Task, &'static str, u32)] {
        match self {
            Self::Quick => &SUITE[..3],
            Self::Standard => &SUITE[..5],
            Self::Deep => &SUITE,
            Self::Json => &focused::JSON,
            Self::Tools => &focused::TOOLS,
            Self::Math => &focused::MATH,
            Self::Recall => &focused::RECALL,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Task {
    Chat,
    Instructions,
    Extract,
    Tool,
    Math,
    Recall,
    OpenOrders,
    Correction,
    Lookup,
    SkipLookup,
    Discount,
    Budget,
    LatestBin,
    Route,
}

// Order, names and output limits are part of the suite.
const SUITE: [(Task, &str, u32); 6] = [
    (Task::Chat, "Chat follow-up", 24),
    (Task::Instructions, "Follow instructions", 24),
    (Task::Extract, "Extract JSON", 48),
    (Task::Tool, "Call a tool", 80),
    (Task::Math, "Calculate totals", 48),
    (Task::Recall, "Find two records", 32),
];

pub fn expected(level: Level) -> usize {
    level.suite().len()
}

pub(crate) fn names(level: Level) -> impl Iterator<Item = &'static str> {
    level.suite().iter().map(|&(_, name, _)| name)
}

fn stop_early(done: usize, total: usize, failures: usize) -> bool {
    failures >= 2 && done >= expected(Level::Quick) && done < total
}

/// Reject sequences the worker could not have produced, including a
/// truncated suite that merely contains a single bad answer.
pub(crate) fn valid_sequence(level: Level, checks: &[Check]) -> bool {
    let total = expected(level);
    if checks.len() > total {
        return false;
    }
    let mut failures = 0;
    for (i, (name, row)) in names(level).zip(checks).enumerate() {
        if name != row.name {
            return false;
        }
        failures += usize::from(!row.passed);
        if stop_early(i + 1, total, failures) {
            return checks.len() == i + 1;
        }
    }
    checks.len() == total
}

/// Report completed checks and the original total. Only attempted checks are
/// returned. Passing a level requires the full count and every check to pass.
pub fn run(
    server: &mut Server,
    level: Level,
    context: u32,
    cancel: &AtomicBool,
    progress: &dyn Fn(usize, usize),
) -> Result<Vec<Check>> {
    run_with(level, context, cancel, progress, |request| {
        server.stream(request, cancel, &|_| {})
    })
}

fn run_with(
    level: Level,
    context: u32,
    cancel: &AtomicBool,
    progress: &dyn Fn(usize, usize),
    mut exchange: impl FnMut(Value) -> Result<Response>,
) -> Result<Vec<Check>> {
    let active = || {
        ensure!(!cancel.load(Ordering::Relaxed), "Cancelled.");
        Ok(())
    };
    active()?;
    ensure!(
        context >= 2048,
        "These checks need at least 2,048 tokens of context."
    );
    let total = expected(level);
    let mut checks = Vec::with_capacity(total);
    let mut failures = 0;
    progress(0, total);
    for &(task, name, limit) in level.suite() {
        active()?;
        let reply = exchange(request(task, context, limit))?;
        active()?;
        ensure!(
            (1..=limit).contains(&reply.output)
                && (1..=context - reply.output).contains(&reply.prompt),
            "The runtime reported inconsistent check token counts."
        );
        let result = grade::answer(task, &reply, context);
        let passed = result.is_ok();
        let mut detail = result.unwrap_or_else(|reason| reason).to_owned();
        if let Some(count) = record_count(task, context) {
            write!(detail, " {count} records, {} prompt tokens.", reply.prompt).unwrap();
        }
        failures += usize::from(!passed);
        let done = checks.len() + 1;
        let stop = stop_early(done, total, failures);
        if stop {
            detail.push_str(" Stopped early after multiple failures.");
        }
        checks.push(Check {
            name: name.into(),
            passed,
            detail,
        });
        progress(done, total);
        if stop {
            break;
        }
    }
    active()?;
    Ok(checks)
}

fn user(prompt: &str) -> Value {
    json!({"messages":[{"role":"user", "content":prompt}]})
}

fn request(task: Task, context: u32, limit: u32) -> Value {
    let mut body = match task {
        Task::Chat => json!({"messages":[
            {"role":"user","content":"The atlas is on the oak shelf. The dictionary is on the pine shelf."},
            {"role":"assistant","content":"Got it."},
            {"role":"user","content":"I moved the dictionary to the maple shelf. Where is the atlas? Reply with only the wood name in lowercase."}
        ]}),
        Task::Instructions => user(
            "From this list, return only the second and fourth words in that order. \
             Use lowercase with one slash between the words and no spaces.\nBread, Tea, Rice, Water",
        ),
        Task::Extract => user(
            "Packing note: 17 green folders with no labels. Return only a JSON object with \
             exactly these fields: color (lowercase string), count (integer), labeled (boolean).",
        ),
        Task::Tool => {
            let mut body = user(
                "Check the stock of pencils on shelf 27. Call the provided tool once. \
                 Use the item name exactly as written. Do not add a message.",
            );
            body["tools"] = json!([{"type":"function", "function":{
                "name":"check_stock", "description":"Look up an item on a numbered shelf.",
                "parameters":{"type":"object", "properties":{
                    "item":{"type":"string"}, "shelf":{"type":"integer"}
                }, "required":["item","shelf"], "additionalProperties":false}
            }}]);
            body["tool_choice"] = json!("auto");
            body
        }
        Task::Math => user(
            "A shop has 7 boxes of 14 cards each. It removes 13 damaged cards in total, then \
             makes as many packs of 8 as possible. Return only a JSON object with exactly two \
             integer fields: packs (full packs) and loose (cards left over).",
        ),
        Task::Recall => user(&register(context)),
        Task::OpenOrders => user(focused::OPEN_ORDERS),
        Task::Correction => user(focused::CORRECTION),
        Task::Lookup => focused::library(focused::HOURS),
        Task::SkipLookup => focused::library(focused::NOTICE),
        Task::Discount => user(focused::DISCOUNT),
        Task::Budget => user(focused::BUDGET),
        Task::LatestBin => user(&focused::moves(context)),
        Task::Route => user(&focused::roster(context)),
    };
    body["temperature"] = json!(0);
    body["seed"] = json!(123);
    body["cache_prompt"] = json!(false);
    body["max_tokens"] = json!(limit);
    body
}

fn record_count(task: Task, context: u32) -> Option<u32> {
    match task {
        Task::Recall | Task::LatestBin => Some(rows(context)),
        Task::Route => Some(focused::roster_rows(context)),
        _ => None,
    }
}

// Each ASCII row costs 14 bytes. Reserve 512 for instructions, chat template
// and output. Cap large windows rather than filling an arbitrary context.
fn rows(context: u32) -> u32 {
    ((context - 512) / 14).min(1024)
}

fn targets(context: u32) -> (u32, u32) {
    let n = rows(context);
    (1000 + 3 * n / 4, 1000 + n / 4)
}

fn seal(id: u32) -> String {
    let hash = Sha256::digest(id.to_be_bytes());
    format!("{:02X}{:02X}{:02X}", hash[0], hash[1], hash[2])
}

fn register(context: u32) -> String {
    let mut text = String::from("Box | Seal code\n");
    for id in 1000..1000 + rows(context) {
        writeln!(text, "{id} | {}", seal(id)).unwrap();
    }
    let (first, second) = targets(context);
    write!(
        text,
        "Copy the seal codes for boxes {first} and {second}, in that order. \
        Reply with only the two codes exactly as shown, separated by a slash. No spaces."
    )
    .unwrap();
    text
}
