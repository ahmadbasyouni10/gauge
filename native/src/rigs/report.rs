//! The public format is deliberately smaller than a test summary. Do not
//! serialize a Run and then remove sensitive keys. Build the public value.
use super::hardware::{self, Hardware};
use crate::{
    catalog::{Catalog, digest},
    checks::{self, Level},
    history::{Check, Run},
    index, plan,
    trace::Trace,
    verdict::{self, Grade},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use time::{Date, OffsetDateTime};

pub const MAX_REPORT: usize = 12 * 1024;

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    pub schema: u8,
    pub day: String,
    pub model: String,
    pub identity: String,
    pub build: String,
    pub hardware: Hardware,
    pub threads: u32,
    pub context: u32,
    pub layers: u32,
    pub cpu_experts: u32,
    pub cache: String,
    pub prompt: u32,
    pub output: u32,
    pub decode_milli: u32,
    #[serde(deserialize_with = "Option::deserialize")]
    pub first_ms: Option<u64>,
    pub level: Level,
    pub checks: Vec<bool>,
}

pub(super) fn utc_day(s: &str) -> Result<Date> {
    ensure!(s.len() == 10, "Use a UTC calendar day.");
    let day = index::date(&format!("{s}T00:00:00Z"))?.date();
    ensure!(day.to_string() == s, "Invalid UTC day.");
    Ok(day)
}

impl Report {
    fn backend(&self) -> Result<&'static str> {
        if self.build == "b13171-win-static" {
            return Ok("cpu");
        }
        ensure!(
            gauge_acquire::pinned_build(&self.build),
            "Unreviewed engine build."
        );
        match self.build.split('-').nth(2) {
            Some("cpu") => Ok("cpu"),
            Some("metal") if self.layers == 0 => Ok("cpu"),
            Some("metal") => Ok("metal"),
            Some("cuda") => Ok("cuda"),
            Some("vulkan") => Ok("vulkan"),
            _ => anyhow::bail!("Unexpected engine type."),
        }
    }

    pub(super) fn validate(&self, catalog: &Catalog, through: Date) -> Result<()> {
        // The checked writing suite first shipped on this UTC day.
        ensure!(
            self.schema == 1 && self.day.as_str() >= "2026-12-15" && utc_day(&self.day)? <= through,
            "Check the report version and date."
        );
        let model = catalog.get(&self.model)?;
        ensure!(
            model.identity() == self.identity,
            "The file hashes do not match the catalog."
        );
        let backend = self.backend()?;
        hardware::validate(&self.hardware, backend)?;
        ensure!(
            (self.hardware.pool == "shared") == (self.build == "b13171-macos-metal-arm64"),
            "The memory pool does not match the engine."
        );
        plan::Choices {
            context: self.context,
            ..Default::default()
        }
        .validate_context()?;
        ensure!(
            self.layers <= model.layers + 1
                && (self.layers == 0) == (backend == "cpu")
                && self.cpu_experts == 0
                && self.cache == "f16"
                && (1..=12).contains(&self.threads),
            "Unsupported placement, cache or thread count."
        );
        ensure!(
            self.output == verdict::OUTPUT
                && (1..=self.context - self.output).contains(&self.prompt)
                && (1..=100_000_000).contains(&self.decode_milli)
                && self.first_ms.is_none_or(|n| n <= 3_600_000),
            "This writing sample is outside the supported range."
        );
        ensure!(
            self.checks.len() <= checks::expected(self.level),
            "Unexpected checks."
        );
        let answers: Vec<_> = checks::names(self.level)
            .zip(&self.checks)
            .map(|(name, passed)| Check {
                name: name.to_owned(),
                passed: *passed,
                detail: String::new(),
            })
            .collect();
        ensure!(
            checks::valid_sequence(self.level, &answers),
            "These answers do not follow the test’s stopping rule."
        );
        Ok(())
    }

    pub(super) fn from_run(run: &Run, trace: &Trace, catalog: &Catalog) -> Result<Self> {
        let level = run
            .check_level
            .context("Choose a test with answer checks.")?;
        ensure!(
            run.identity.len() >= 12
                && run.identity.is_ascii()
                && run.id == format!("local-{}-{}", run.at, &run.identity[..12])
                && verdict::complete_sample(run)
                && verdict::chat(run).grade != Grade::Ungraded
                && trace.valid_for(run.output),
            "Choose a complete, locally recorded chat test."
        );
        let layers = u32::try_from(run.layers)?;
        // The two monotonic offsets are floored separately. Allow a single
        // millisecond for that, and ten seconds for wall-clock sampling.
        let first = trace.delta_ms[0] - trace.prompt_ms;
        ensure!(
            run.first_ms.is_none_or(|n| n.abs_diff(first) <= 1)
                && trace
                    .started_at
                    .checked_add(trace.done_ms)
                    .is_some_and(|at| at.abs_diff(run.at) <= 10_000),
            "The saved measurements and playback times disagree."
        );
        ensure!(
            run.reported_layers.is_none_or(|n| n == layers)
                && trace.reported_layers().is_none_or(|n| n == layers)
                && (layers == 0
                    || run
                        .reported_layers
                        .or_else(|| trace.reported_layers())
                        .is_some()),
            "The loader could not confirm the selected placement."
        );
        let model = catalog
            .models
            .iter()
            .find(|m| run.for_variant(m) && m.quant == run.quant)
            .context("This exact file is no longer in the index.")?;
        let day = OffsetDateTime::from_unix_timestamp_nanos(i128::from(run.at) * 1_000_000)?.date();
        // Drop the per-build static binary fingerprint. Only the reviewed
        // source revision and the type of CPU server belong in the export.
        let build = if run
            .build
            .strip_prefix("b13171-win-static-")
            .is_some_and(|pin| digest(pin, 64))
        {
            "b13171-win-static".into()
        } else {
            ensure!(
                gauge_acquire::pinned_build(&run.build),
                "Unreviewed engine build."
            );
            run.build.clone()
        };
        let report = Self {
            schema: 1,
            day: day.to_string(),
            model: model.id.clone(),
            identity: model.identity(),
            build,
            hardware: hardware::describe(run, trace)?,
            threads: run.threads,
            context: run
                .context
                .context("No conversation length was recorded.")?,
            layers,
            cpu_experts: run.cpu_experts.context("Unknown expert placement.")?,
            cache: run.cache.clone(),
            prompt: run.prompt,
            output: run.output,
            decode_milli: (run.decode * 1000.).round() as u32,
            first_ms: run.first_ms,
            level,
            checks: run.checks.iter().map(|check| check.passed).collect(),
        };
        ensure!(
            report.backend()? == run.backend,
            "The engine and placement disagree."
        );
        report.validate(catalog, OffsetDateTime::now_utc().date())?;
        Ok(report)
    }

    pub(super) fn same_setup(&self, other: &Self) -> bool {
        self.hardware == other.hardware
            && self.identity == other.identity
            && self.build == other.build
            && self.layers == other.layers
            && self.threads == other.threads
            && self.context == other.context
            && self.cache == other.cache
            && self.cpu_experts == other.cpu_experts
            && self.prompt == other.prompt
            && self.output == other.output
            && self.level == other.level
    }
}
