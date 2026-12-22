//! Compare complete, local writing trials. Select by time and conditions,
//! before looking at either rate. Never assume an empty process list is a
//! clean machine or attribute a difference to one application.
use crate::{
    history::{History, Run},
    plan::{self, Setup},
    trace::Trace,
    verdict,
};
use anyhow::{Result, ensure};
use gauge_sensors::Machine;
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const WEEK: u64 = 7 * 24 * 60 * 60 * 1000;

#[cfg(test)]
mod tests;

/// The same installed memory, read on two occasions. A kernel keeps a slightly
/// different amount for itself after each boot, so the totals differ by a few
/// pages. No memory upgrade is this small.
pub(crate) fn same_ram(a: u64, b: u64) -> bool {
    a > 0 && b > 0 && a.abs_diff(b) <= 64 << 20
}

// These are the only app names a comparison may display.
fn ordinary(group: &str) -> bool {
    matches!(
        group,
        "browser" | "voice chat" | "editor" | "music" | "rendering" | "streaming"
    )
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Observation {
    Before,
    Running,
    Changed,
    Conflict,
    Unknown,
}

impl Observation {
    /// During startup, llama-server may or may not have appeared yet.
    /// From the forced post-load observation onward it must be visible.
    pub(crate) fn read(m: &Machine, expected: &[String], ready: bool) -> Self {
        if m.unavailable || !m.apps_known {
            return Self::Unknown;
        }
        if expected.iter().any(|s| !ordinary(s))
            || m.apps.iter().any(|s| s != "inference" && !ordinary(s))
        {
            return Self::Conflict;
        }
        if m.apps
            .iter()
            .filter(|s| *s != "inference")
            .ne(expected.iter())
        {
            return Self::Changed;
        }
        if !ready {
            Self::Before
        } else if m.apps.iter().any(|s| s == "inference") {
            Self::Running
        } else {
            Self::Unknown
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Stable,
    Changed,
    Conflict,
    Device,
    Unknown,
    Missing,
}

fn observed(trace: &Trace) -> Status {
    let mut ready = None;
    for (i, s) in trace.samples.iter().enumerate() {
        if s.unavailable {
            return Status::Unknown;
        }
        // A later return to the preflight driver cannot make this writing
        // interval comparable. Preserve the independent app and RAM readings.
        if s.device_unverified {
            return Status::Device;
        }
        match s.observation {
            None | Some(Observation::Unknown) => return Status::Unknown,
            Some(Observation::Conflict) => return Status::Conflict,
            Some(Observation::Changed) => return Status::Changed,
            Some(Observation::Before) if ready.is_none() && s.ms <= trace.prompt_ms => (),
            Some(Observation::Running) if i > 0 => {
                ready.get_or_insert(i);
            }
            _ => return Status::Unknown,
        }
    }
    // Two readings at minimum after loading, one before the prompt and
    // another before the server unloads. A startup reading alone isn't enough.
    if ready.is_some_and(|i| i + 1 < trace.samples.len() && trace.samples[i].ms <= trace.prompt_ms)
    {
        Status::Stable
    } else {
        Status::Unknown
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Environment {
    pub platform: String,
    pub arch: String,
    pub threads: u32,
    pub driver: Option<String>,
    pub status: Status,
}

impl Environment {
    /// Another engine or a swapped device was seen while the clock ran.
    pub(crate) fn interrupted(&self) -> bool {
        matches!(self.status, Status::Conflict | Status::Device)
    }

    fn identifiable(&self, cpu: &str, backend: &str) -> bool {
        fn known(value: &str) -> bool {
            !matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "" | "unknown" | "n/a" | "none" | "unavailable" | "not available"
            )
        }
        known(cpu)
            && known(&self.platform)
            && known(&self.arch)
            && self.threads > 0
            && match (backend, self.driver.as_deref()) {
                // Metal and Vulkan may omit the version on both sides.
                ("cpu" | "metal" | "vulkan", None) => true,
                ("cuda" | "metal" | "vulkan", Some(version)) => known(version),
                _ => false,
            }
    }

    pub(crate) fn matches(&self, m: &Machine, s: &Setup) -> bool {
        self.status == Status::Stable
            && !m.unavailable
            && self.identifiable(&m.cpu, &s.backend)
            && self.platform == m.platform
            && self.arch == m.arch
            && self.threads == m.threads
            && match &s.gpu {
                None => self.driver.is_none(),
                Some(name) => {
                    plan::reading(m, name, &s.backend).is_some_and(|g| g.driver == self.driver)
                }
            }
    }

    pub(crate) fn capture(m: &Machine, s: &Setup, trace: Option<&Trace>) -> Self {
        let driver = s
            .gpu
            .as_ref()
            .and_then(|name| plan::reading(m, name, &s.backend))
            .and_then(|card| card.driver.clone());
        Self {
            platform: m.platform.clone(),
            arch: m.arch.clone(),
            threads: m.threads,
            driver,
            status: trace.map(observed).unwrap_or(Status::Missing),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    id: String,
    at: u64,
    apps: Vec<String>,
    decode: f64,
    first_ms: Option<u64>,
    ram_free: Option<u64>,
    graphics_free: Option<u64>,
    check_level: Option<crate::checks::Level>,
    passed: u32,
    attempted: usize,
    expected: u32,
}

impl Reading {
    fn from_recording(r: &Run, t: &Trace) -> Self {
        let v = verdict::assess(r);
        let start = &t.samples[0];
        Self {
            id: r.id.clone(),
            at: r.at,
            apps: r.apps.clone(),
            decode: r.decode,
            first_ms: r.first_ms,
            ram_free: start.ram_available,
            graphics_free: start.vram_free,
            check_level: r.check_level,
            passed: v.passed,
            attempted: r.checks.len(),
            expected: v.expected,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Comparison {
    Unavailable {
        reason: Status,
    },
    Single {
        selected: Reading,
    },
    Pair {
        fewer: Reading,
        more: Reading,
        shared: bool,
        driver_checked: bool,
    },
}

fn matches(a: &Run, b: &Run) -> bool {
    a.identity == b.identity
        && a.method == b.method
        && a.build == b.build
        && a.quant == b.quant
        && a.cpu == b.cpu
        && a.gpu == b.gpu
        && a.backend == b.backend
        && a.threads == b.threads
        && a.layers == b.layers
        && a.cpu_experts == b.cpu_experts
        && a.cache == b.cache
        && a.context == b.context
        && a.prompt == b.prompt
        && a.depth == b.depth
        && a.output == b.output
        && a.repeats == b.repeats
        && a.check_level == b.check_level
        && a.environment == b.environment
}

fn nested(a: &[String], b: &[String]) -> bool {
    a.len() < b.len() && a.iter().all(|app| b.contains(app))
}

fn recording(db: &History, r: &Run, now: u64) -> Result<Trace, Status> {
    let env = r.environment.as_ref().ok_or(Status::Missing)?;
    if env.status != Status::Stable {
        return Err(env.status);
    }
    if r.check_ms
        .and_then(|ms| r.at.checked_add(ms))
        .is_none_or(|end| end > now)
        || !r.has_trace
        || !env.identifiable(&r.cpu, &r.backend)
        || r.apps.iter().any(|s| !ordinary(s))
        || r.apps.windows(2).any(|w| w[0] >= w[1])
        || r.threads == 0
        || r.build.is_empty()
        || r.quant.is_empty()
        || r.cache.is_empty()
        || r.context.is_none()
        || r.cpu_experts.is_none()
    {
        return Err(Status::Missing);
    }
    let trace = db.trace(&r.id).ok().flatten().ok_or(Status::Missing)?;
    let layers = r.validate_recording(&trace).map_err(|_| Status::Missing)?;
    let available = if layers == 0 {
        r.backend == "cpu" && r.gpu.is_empty() && trace.vram_total.is_none()
    } else {
        !r.gpu.trim().is_empty()
            && matches!(r.backend.as_str(), "cuda" | "vulkan" | "metal")
            && (trace.unified || trace.vram_total.is_some())
    };
    if !available || trace.ram_total.is_none() || trace.started_at > r.at || trace.samples[0].busy {
        return Err(Status::Missing);
    }
    let status = observed(&trace);
    if status != Status::Stable {
        return Err(status);
    }
    Ok(trace)
}

fn separate(earlier: &Run, recording: &Trace, later: &Trace) -> bool {
    recording
        .started_at
        .checked_add(recording.done_ms)
        .and_then(|end| end.max(earlier.at).checked_add(earlier.check_ms?))
        .is_some_and(|end| end < later.started_at)
}

fn same_capacity(t: &Trace, m: &Machine, device: Option<&str>, backend: &str) -> bool {
    let dedicated = device
        .filter(|_| !m.unified)
        .and_then(|name| plan::reading(m, name, backend))
        .and_then(|card| card.total);
    t.ram_total.is_some_and(|n| same_ram(n, m.ram_total))
        && t.unified == m.unified
        && t.vram_total == dedicated
}

pub enum RepeatStep {
    Review,
    Start,
}

/// During review the app can explain why a group should be added or
/// removed. Before a transfer we also require the new groups to qualify.
pub fn can_repeat(root: &Path, id: &str, h: &plan::Home, step: RepeatStep) -> Result<bool> {
    ensure!(
        id.starts_with("local-") && id.len() <= 64,
        "Choose a local test."
    );
    let db = History::open(root)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    let m = &h.machine;
    let s = &h.setup;
    db.with_recording(id, |r| {
        Ok(now.saturating_sub(r.at) < WEEK
            && (matches!(step, RepeatStep::Review)
                || (m.apps_known
                    && m.apps.iter().all(|s| ordinary(s))
                    && (nested(&m.apps, &r.apps) || nested(&r.apps, &m.apps))))
            && r.check_level == Some(h.choices.level)
            && r.identity == s.model.identity()
            && r.cpu == m.cpu
            && r.gpu == s.gpu.as_deref().unwrap_or_default()
            && plan::same_setup(r, s)
            && r.environment.as_ref().is_some_and(|e| e.matches(m, s))
            && recording(&db, r, now)
                .is_ok_and(|t| same_capacity(&t, m, s.gpu.as_deref(), &s.backend)))
    })
}

fn compare(db: &History, id: &str, now: u64) -> Result<Comparison> {
    ensure!(
        id.starts_with("local-") && id.len() <= 64,
        "Choose a local writing test."
    );
    db.with_recording(id, |anchor| {
        let a = match recording(db, anchor, now) {
            Ok(t) => t,
            Err(reason) => return Ok(Comparison::Unavailable { reason }),
        };
        let selected = Reading::from_recording(anchor, &a);
        let eligible = |other: &Run| {
            let fewer_first = nested(&anchor.apps, &other.apps);
            if !(fewer_first || nested(&other.apps, &anchor.apps)) || !matches(anchor, other) {
                return None;
            }
            let b = recording(db, other, now).ok()?;
            if !a
                .ram_total
                .zip(b.ram_total)
                .is_some_and(|(a, b)| same_ram(a, b))
                || a.vram_total != b.vram_total
                || a.unified != b.unified
                || !(separate(anchor, &a, &b) || separate(other, &b, &a))
            {
                return None;
            }
            Some((fewer_first, Reading::from_recording(other, &b)))
        };
        // A repeat is a request to measure against one particular test.
        // A closer result must never silently change that comparison.
        let candidate = if let Some(id) = &anchor.repeat_of {
            db.by_id(id)?
                .filter(|r| r.at < anchor.at && anchor.at - r.at <= WEEK)
                .as_ref()
                .and_then(eligible)
        } else {
            db.nearest(anchor, WEEK, now, eligible)?
        };
        if let Some((fewer_first, candidate)) = candidate {
            let (fewer, more) = if fewer_first {
                (selected, candidate)
            } else {
                (candidate, selected)
            };
            let driver_checked = anchor
                .environment
                .as_ref()
                .and_then(|e| e.driver.as_deref())
                .is_some_and(|d| !d.trim().is_empty());
            return Ok(Comparison::Pair {
                fewer,
                more,
                shared: a.unified,
                driver_checked,
            });
        }
        Ok(Comparison::Single { selected })
    })
}

pub fn compare_apps(root: &Path, id: &str) -> Result<Comparison> {
    let db = History::open(root)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    compare(&db, id, now)
}
