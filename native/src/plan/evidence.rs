//! Compare fit before correctness, then apply the requested preference.
//! A speed measurement cannot override a known failure.
use super::{Machine, Priority, Run, Setup, adapter};
use std::{cmp::Ordering, collections::HashMap};

const WRITING: &str = "llama-server · writing v1";

pub(super) struct Archive<'a>(HashMap<&'a str, Vec<&'a Run>>);

impl<'a> Archive<'a> {
    pub(super) fn new(records: &'a [Run], machine: &Machine) -> Self {
        let mut index = Self(HashMap::new());
        for run in records {
            if matches!(run.method.as_str(), WRITING | "llama-bench")
                && run.depth == 0
                && run.on(machine)
                && run.decode.is_finite()
                && run.decode > 0.0
            {
                index.0.entry(&run.identity).or_default().push(run);
            }
        }
        index
    }

    pub(super) fn matches(&self, setup: &Setup, apps: &[String]) -> impl Iterator<Item = &'a Run> {
        self.0
            .get(setup.model.identity().as_str())
            .into_iter()
            .flatten()
            .copied()
            .filter(move |r| r.apps == apps && r.output == 128 && same_setup(r, setup))
    }

    pub(super) fn for_setup(&self, s: &mut Setup, apps: &[String]) -> Evidence {
        let Some(runs) = self.0.get(s.model.identity().as_str()) else {
            return Evidence::default();
        };
        // A speed-only run must not erase a previous failure on the same setup.
        let matching = runs.iter().copied().filter(|r| same_setup(r, s));
        let exact = self.matches(s, apps).max_by_key(|r| r.at);
        let rate = exact.map_or(0.0, |r| r.decode);
        let last = exact
            .or_else(|| {
                matching
                    .clone()
                    .filter(|r| r.output == 128)
                    .max_by_key(|r| r.at)
            })
            .or_else(|| runs.iter().copied().max_by_key(|r| (r.output == 128, r.at)))
            .cloned();
        let checks = match matching
            .filter(|r| !r.checks.is_empty())
            .max_by_key(|r| r.at)
        {
            None => Checks::Unknown,
            Some(run) => {
                s.check_run_id = Some(run.id.clone());
                s.failed_checks = run.checks.iter().any(|c| !c.passed);
                if s.failed_checks {
                    Checks::Failed
                } else {
                    Checks::Passed
                }
            }
        };
        s.last = last;
        Evidence { checks, rate }
    }
}

fn same_setup(r: &Run, s: &Setup) -> bool {
    r.method == WRITING
        && r.reported_layers.is_none_or(|n| n == s.layers)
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

#[derive(Default, PartialOrd, Ord, PartialEq, Eq)]
enum Checks {
    Failed,
    #[default]
    Unknown,
    Passed,
}

#[derive(Default)]
pub(super) struct Evidence {
    checks: Checks,
    rate: f64,
}

pub(super) struct Candidate {
    pub setup: Setup,
    evidence: Evidence,
    compact: bool,
    full: bool,
    loading_room: bool,
    room: bool,
    bytes: u64,
}

impl Candidate {
    pub(super) fn new(s: Setup, evidence: Evidence, compact: bool, m: &Machine) -> Self {
        let full = s.layers == s.model.layers + 1 || adapter(m).is_none();
        let room = s.gpu_needed > 0
            || m.ram_available.is_some_and(|free| {
                // Leave half the unreserved host memory free on a first download.
                // A dedicated GPU already has a separate display reserve.
                s.ram_needed <= free.saturating_sub(s.reserve_ram) / 2
            });
        Self {
            evidence,
            compact,
            full,
            loading_room: s.loading_ram.is_none_or(|n| {
                m.ram_available
                    .is_some_and(|free| n.saturating_add(s.reserve_ram) <= free)
            }),
            room,
            bytes: s.model.bytes(),
            setup: s,
        }
    }

    pub(super) fn compare(&self, other: &Self, priority: &Priority) -> Ordering {
        let a = &self.setup;
        let b = &other.setup;
        if a.blocked.is_some() && b.blocked.is_some() {
            return other.bytes.cmp(&self.bytes);
        }
        a.blocked
            .is_none()
            .cmp(&b.blocked.is_none())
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
            .then((self.evidence.rate > 0.0).cmp(&(other.evidence.rate > 0.0)))
            .then(self.full.cmp(&other.full))
            .then(
                a.last
                    .as_ref()
                    .is_some_and(|r| r.output == 128)
                    .cmp(&b.last.as_ref().is_some_and(|r| r.output == 128)),
            )
            .then(self.room.cmp(&other.room))
            .then((a.model.experts == 0).cmp(&(b.model.experts == 0)))
            .then(self.compact.cmp(&other.compact))
            .then(self.bytes.cmp(&other.bytes))
    }
}
