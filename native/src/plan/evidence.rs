//! Compare fit before correctness, then apply the requested preference.
//! A speed measurement cannot override a known failure.
use super::{History, Machine, Priority, Run, Setup, adapter};
use crate::checks::{self, Level};
use crate::history::Page;
use crate::verdict::{
    Grade, MIN_RATE, OUTPUT, Reason, Verdict, WRITING, assess, complete_sample, placement_matches,
    timing,
};
use anyhow::Result;
use std::{
    cmp::Ordering,
    collections::{BTreeMap, HashMap},
};

/// Inspect rows newest first. Only a saved history can have checks beyond
/// the visible page, with those rows also passed to `older` by value.
pub(crate) trait Source {
    fn page(
        self,
        machine: &Machine,
        setups: &HashMap<String, &Setup>,
        inspect: impl FnMut(&Run),
        older: impl FnMut(Run),
    ) -> Result<Page>;
}

impl Source for &History {
    fn page(
        self,
        machine: &Machine,
        setups: &HashMap<String, &Setup>,
        inspect: impl FnMut(&Run),
        older: impl FnMut(Run),
    ) -> Result<Page> {
        let files = setups
            .iter()
            .map(|(k, s)| (k.as_str(), s.model.quant.as_str()));
        self.for_plan(machine, files, inspect, older)
    }
}

impl Source for Vec<Run> {
    fn page(
        mut self,
        _: &Machine,
        _: &HashMap<String, &Setup>,
        mut inspect: impl FnMut(&Run),
        _: impl FnMut(Run),
    ) -> Result<Page> {
        self.sort_unstable_by(|a, b| (b.at, &b.id).cmp(&(a.at, &a.id)));
        for run in &mut self {
            run.grade();
            inspect(run);
        }
        Ok(Page {
            recent: self,
            ..Page::default()
        })
    }
}

/// A three-question extraction test and a Quick chat test have the same
/// length. Only a retest of the same job can change its decision.
pub(super) struct Snapshot {
    pub page: Page,
    pub older_speed: HashMap<String, Run>,
    pub selected: HashMap<String, Run>,
    /// Keep the chat decision visible alongside a narrower test.
    pub chat: HashMap<String, Run>,
}

/// Explore needs individual checks before chat reduces the same history
/// snapshot to one decision per file. Only Home needs other setups.
pub(super) fn read(
    source: impl Source,
    machine: &Machine,
    plans: &[Setup],
    level: Level,
    mut other: Option<&mut OtherSetups>,
    mut on_checks: impl FnMut(&str, &Run, Verdict),
) -> Result<Snapshot> {
    let setups: HashMap<_, _> = plans.iter().map(|s| (s.model.identity(), s)).collect();
    let mut answers = HashMap::<_, Answers>::new();
    let mut focused = HashMap::<_, Answers>::new();
    let inspect = |r: &Run| {
        if !r.checks.is_empty()
            && let Some(tested) = r.check_level
            && (tested == level || tested.is_chat())
            && let Some(s) = setups.get(&r.identity)
            && r.quant == s.model.quant
        {
            if !r.on(machine) || !same_setup(r, s) {
                if (level.is_chat() || tested == level)
                    && let Some(previous) = other.as_deref_mut()
                {
                    previous.record(s, r);
                }
                return;
            }
            let verdict = assess(r);
            if verdict.grade != Grade::Ungraded {
                let bucket = if tested.is_chat() {
                    on_checks(&s.model.id, r, verdict);
                    &mut answers
                } else {
                    &mut focused
                };
                bucket.entry(&s.model.id).or_default().record(r, verdict);
            }
        }
    };
    let mut older_speed = HashMap::new();
    let speed_for = |r: &Run| {
        setups
            .get(&r.identity)
            .filter(|s| r.on(machine) && comparable(r, s, machine))
    };
    // The archive is newest first. Keep just the latest comparable sample
    // per file, and only if the visible page doesn't already have one.
    let page = source.page(machine, &setups, inspect, |r| {
        if let Some(s) = speed_for(&r) {
            older_speed.entry(s.model.id.clone()).or_insert(r);
        }
    })?;
    for run in &page.recent {
        if older_speed.is_empty() {
            break;
        }
        if let Some(s) = speed_for(run) {
            older_speed.remove(&s.model.id);
        }
    }
    let decisions = |rows: HashMap<&String, Answers>, requested: Level| {
        let required = checks::expected(requested) as u32;
        rows.into_iter()
            .filter_map(|(id, trials)| trials.decisive(required).map(|r| (id.clone(), r)))
            .collect()
    };
    let (selected, chat) = if level.is_chat() {
        (decisions(answers, level), HashMap::new())
    } else {
        (decisions(focused, level), decisions(answers, Level::Quick))
    };
    Ok(Snapshot {
        page,
        older_speed,
        selected,
        chat,
    })
}

// At each depth only its latest graded attempt can still matter. A later
// pass that covers this attempt also covers every earlier one at this depth.
#[derive(Default)]
struct Answers(BTreeMap<u32, (bool, Run)>);

impl Answers {
    fn record(&mut self, r: &Run, v: Verdict) {
        let failed = v.reason == Reason::Failed;
        if self
            .0
            .get(&v.expected)
            .is_none_or(|(was_failed, old)| (r.at, failed, &r.id) > (old.at, *was_failed, &old.id))
        {
            let mut proof = r.clone();
            proof.verdict = Some(v);
            self.0.insert(v.expected, (failed, proof));
        }
    }

    fn decisive(self, required: u32) -> Option<Run> {
        let mut latest_pass_at = None;
        let mut preferred = None;
        for (count, (failed, run)) in self.0.into_iter().rev() {
            if failed {
                // Only a strictly newer pass at this depth or deeper clears it.
                if latest_pass_at.is_none_or(|at| at <= run.at) {
                    return Some(run);
                }
            } else if latest_pass_at.is_none_or(|at| at < run.at) {
                latest_pass_at = Some(run.at);
                // A newer, shorter pass can clear shallower failures without
                // replacing the best evidence for the requested questions.
                if preferred.is_none() || count >= required {
                    preferred = Some(run);
                }
            }
        }
        preferred
    }
}

/// Display only. Follow the newest graded setup for each file and job,
/// keeping at most one attempt per depth. A pass on a different build or
/// placement must not clear an older failure on that setup.
#[derive(Default)]
pub(super) struct OtherSetups(HashMap<String, Answers>);

impl OtherSetups {
    fn record(&mut self, setup: &Setup, r: &Run) {
        // Old answer checks can predate app tracking. Missing settings or an
        // unverified device, though, cannot establish a different setup.
        let device = match r.backend.as_str() {
            "cpu" => r.layers == 0 && r.gpu.is_empty(),
            "cuda" | "metal" | "vulkan" => {
                (1..=setup.model.layers as i32 + 1).contains(&r.layers) && !r.gpu.trim().is_empty()
            }
            _ => false,
        };
        if !device
            || r.cpu.trim().is_empty()
            || r.build.trim().is_empty()
            || r.threads == 0
            || r.cache.trim().is_empty()
            || r.context.is_none_or(|n| n == 0)
            || r.cpu_experts.is_none()
            || r.environment
                .as_ref()
                .is_some_and(|e| e.status == crate::conditions::Status::Device)
        {
            return;
        }
        let verdict = assess(r);
        if verdict.grade == Grade::Ungraded {
            return;
        }
        let trials = self.0.entry(setup.model.id.clone()).or_default();
        if let Some((_, prior)) = trials.0.values().next()
            && !same_recorded_setup(prior, r)
        {
            return;
        }
        trials.record(r, verdict);
    }

    pub(super) fn take(mut self, setup: &Setup) -> Option<Run> {
        if setup.check_run_id.is_some() {
            return None;
        }
        // All passing depths are relevant history, regardless of the
        // requested coverage. Keep the deepest unresolved miss first.
        self.0.remove(&setup.model.id)?.decisive(0)
    }
}

// File, quantization, writing method and job were checked before grouping.
// As for current answer checks, app and driver changes only affect speed.
fn same_recorded_setup(a: &Run, b: &Run) -> bool {
    a.backend == b.backend
        && a.build == b.build
        && a.gpu.trim().eq_ignore_ascii_case(b.gpu.trim())
        && a.threads == b.threads
        && a.layers == b.layers
        && a.cpu_experts == b.cpu_experts
        && a.context == b.context
        && a.cache == b.cache
        && (a.cpu == b.cpu
            || a.cpu
                .split_whitespace()
                .map(str::to_lowercase)
                .eq(b.cpu.split_whitespace().map(str::to_lowercase)))
}

pub(super) struct Archive<'a> {
    records: HashMap<&'a str, Vec<&'a Run>>,
    fallback: &'a HashMap<String, Run>,
}

fn comparable(r: &Run, setup: &Setup, m: &Machine) -> bool {
    r.depth == 0
        && m.apps_known
        && r.cpu == m.cpu
        && r.apps == m.apps
        && r.environment.as_ref().is_some_and(|e| e.matches(m, setup))
        && complete_sample(r)
        && same_setup(r, setup)
}

impl<'a> Archive<'a> {
    pub(super) fn new(
        page: &'a Page,
        older_speed: &'a HashMap<String, Run>,
        machine: &Machine,
    ) -> Self {
        let mut index = Self {
            records: HashMap::new(),
            fallback: &page.fallback,
        };
        for run in page.recent.iter().chain(older_speed.values()) {
            if run.baseline_on(machine) {
                index.records.entry(&run.identity).or_default().push(run);
            }
        }
        index
    }

    pub(super) fn matches(&self, setup: &Setup, m: &Machine) -> impl Iterator<Item = &'a Run> {
        self.records
            .get(setup.model.identity().as_str())
            .into_iter()
            .flatten()
            .copied()
            .filter(move |r| comparable(r, setup, m))
    }

    /// Keep dated measurements on older sliders without ranking an
    /// unobserved background as if it matched the current desktop.
    pub(super) fn legacy(&self, setup: &Setup, m: &Machine) -> impl Iterator<Item = &'a Run> {
        self.records
            .get(setup.model.identity().as_str())
            .into_iter()
            .flatten()
            .copied()
            .filter(move |r| {
                r.environment.is_none()
                    && r.apps == m.apps
                    && complete_sample(r)
                    && same_setup(r, setup)
            })
    }

    pub(super) fn for_setup(
        &self,
        s: &mut Setup,
        m: &Machine,
        proof: Option<&Run>,
        required: u32,
    ) -> Evidence {
        let identity = s.model.identity();
        let runs = self
            .records
            .get(identity.as_str())
            .map(Vec::as_slice)
            .unwrap_or_default();
        let matching = runs.iter().copied().filter(|r| same_setup(r, s));
        let exact = self.matches(s, m).max_by_key(|r| (r.at, &r.id));
        let rate = exact.map_or(0.0, |r| r.decode);
        // A fallback is useful history, but only an exact rate can rank speed.
        let last = exact
            .or_else(|| {
                matching
                    .filter(|r| complete_sample(r))
                    .max_by_key(|r| (r.at, &r.id))
            })
            .or(proof)
            .or_else(|| {
                runs.iter()
                    .copied()
                    .filter(|r| r.quant == s.model.quant)
                    .max_by_key(|r| (r.output == OUTPUT, r.at, &r.id))
            })
            .or_else(|| self.fallback.get(&identity))
            .cloned();
        let checks = match proof.and_then(|r| r.verdict) {
            Some(v) if v.reason == Reason::Failed => Checks::Failed,
            Some(v) => Checks::Passed(v.expected.min(required)),
            None => Checks::Unknown,
        };
        s.failed_checks = checks == Checks::Failed;
        s.check_run_id = proof.map(|r| r.id.clone());
        s.timing = exact.map(timing);
        s.last = last;
        Evidence { checks, rate }
    }
}

pub(crate) fn same_setup(r: &Run, s: &Setup) -> bool {
    r.method == WRITING
        && r.environment
            .as_ref()
            .is_none_or(|e| e.status != crate::conditions::Status::Device)
        && placement_matches(r)
        && r.backend == s.backend
        && r.build == s.runtime_id
        && r.gpu
            .trim()
            .eq_ignore_ascii_case(s.gpu.as_deref().unwrap_or_default().trim())
        && r.threads == s.threads
        && r.layers == s.layers as i32
        && r.cpu_experts == Some(s.cpu_experts)
        && r.context == Some(s.context)
        && r.cache == s.cache
        && r.quant == s.model.quant
}

#[derive(PartialOrd, Ord, PartialEq, Eq)]
enum Checks {
    Failed,
    Unknown,
    // Cap coverage at the requested level, or Deep for the quality preference.
    Passed(u32),
}

pub(super) struct Evidence {
    checks: Checks,
    rate: f64,
}

impl Evidence {
    fn too_slow(&self) -> bool {
        self.rate > 0.0 && self.rate < MIN_RATE
    }

    fn viable(&self) -> bool {
        self.checks != Checks::Failed && !self.too_slow()
    }
}

pub(super) struct Candidate {
    pub setup: Setup,
    evidence: Evidence,
    compact: bool,
    full: bool,
    loading_room: bool,
    pressure: u64,
    bytes: u64,
}

impl Candidate {
    pub(super) fn new(s: Setup, evidence: Evidence, compact: bool, m: &Machine) -> Self {
        let full = s.layers == s.model.layers + 1 || adapter(m).is_none();
        let available = m.ram_available.unwrap_or(0).saturating_sub(s.reserve_ram);
        let loading = s.loading_ram.unwrap_or(0).saturating_sub(available);
        // A soft target must still distinguish two first downloads when
        // neither meets it. Never change the hard fit or a file's quote.
        let pressure = if s.installed || evidence.rate > 0.0 || evidence.checks != Checks::Unknown {
            0
        } else if s.gpu_needed == 0 {
            s.ram_needed.saturating_sub(available / 2)
        } else {
            loading
        };
        Self {
            evidence,
            compact,
            full,
            loading_room: loading == 0,
            pressure,
            bytes: s.model.bytes(),
            setup: s,
        }
    }

    pub(super) fn ruled_out(&self) -> bool {
        self.setup.blocked.is_none() && !self.evidence.viable()
    }

    /// Show a head-to-head result only when the same questions passed in
    /// comparable conditions and writing speed actually decided the order.
    pub(super) fn won_on_speed(
        &self,
        other: &Self,
        choices: &super::Choices,
        proofs: &HashMap<String, Run>,
        machine: &Machine,
    ) -> bool {
        if self.loading_room != other.loading_room || self.evidence.rate <= other.evidence.rate {
            return false;
        }
        match choices.priority {
            Priority::Balanced
                if self.setup.installed == other.setup.installed
                    && self.setup.timing == other.setup.timing => {}
            Priority::Speed => {}
            _ => return false,
        }
        [self, other].iter().all(|c| {
            let s = &c.setup;
            s.blocked.is_none()
                && c.evidence.viable()
                && s.timing.is_some()
                && proofs.get(&s.model.id).is_some_and(|r| {
                    r.check_level == Some(choices.level) && comparable(r, s, machine)
                })
        })
    }

    pub(super) fn compare(&self, other: &Self, priority: &Priority) -> Ordering {
        let a = &self.setup;
        let b = &other.setup;
        if a.blocked.is_some() && b.blocked.is_some() {
            return other
                .bytes
                .cmp(&self.bytes)
                .then_with(|| b.model.id.cmp(&a.model.id));
        }
        a.blocked
            .is_none()
            .cmp(&b.blocked.is_none())
            .then_with(|| self.evidence.viable().cmp(&other.evidence.viable()))
            .then_with(|| self.evidence.checks.cmp(&other.evidence.checks))
            .then(self.loading_room.cmp(&other.loading_room))
            .then_with(|| match priority {
                Priority::Balanced => self.balanced(other),
                Priority::Speed => self
                    .evidence
                    .rate
                    .total_cmp(&other.evidence.rate)
                    .then(self.full.cmp(&other.full))
                    .then(other.bytes.cmp(&self.bytes)),
                Priority::Quiet => self
                    .full
                    .cmp(&other.full)
                    .then(other.bytes.cmp(&self.bytes)),
                Priority::Quality => self
                    .full
                    .cmp(&other.full)
                    .then(self.bytes.cmp(&other.bytes)),
            })
            .then(a.installed.cmp(&b.installed))
            .then_with(|| b.model.id.cmp(&a.model.id))
    }

    fn balanced(&self, other: &Self) -> Ordering {
        let a = &self.setup;
        let b = &other.setup;
        a.installed
            .cmp(&b.installed)
            .then(a.timing.cmp(&b.timing))
            .then(self.evidence.rate.total_cmp(&other.evidence.rate))
            .then(self.full.cmp(&other.full))
            .then(other.pressure.cmp(&self.pressure))
            .then((a.model.experts == 0).cmp(&(b.model.experts == 0)))
            .then(self.compact.cmp(&other.compact))
            .then(self.bytes.cmp(&other.bytes))
    }
}
