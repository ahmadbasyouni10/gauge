//! A verdict describes a single trial. Never borrow missing checks or
//! first-token timing from a different run, or trust a cached grade as input.
use crate::{checks, history::Run};
use serde::{Deserialize, Serialize};

pub(crate) const WRITING: &str = "llama-server · writing v1";
pub(crate) const OUTPUT: u32 = 128;
pub(crate) const MIN_RATE: f64 = 3.0;
const FAST_RATE: f64 = 15.0;
const FIRST_MS: u64 = 2_000;

/// A writing sample can inform a choice without regrading any answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Timing {
    TooSlow,
    Usable,
    Responsive,
}

pub(crate) fn timing(run: &Run) -> Timing {
    if run.decode < MIN_RATE {
        Timing::TooSlow
    } else if run.decode >= FAST_RATE && run.first_ms.is_some_and(|ms| ms <= FIRST_MS) {
        Timing::Responsive
    } else {
        Timing::Usable
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Grade {
    Cooking,
    Simmering,
    Cooked,
    Ungraded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Passed,
    Slow,
    Late,
    FirstUnknown,
    VerySlow,
    Failed,
    SpeedOnly,
    Incomplete,
    Placement,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    pub grade: Grade,
    pub reason: Reason,
    pub passed: u32,
    pub expected: u32,
}

pub(crate) fn placement_matches(run: &Run) -> bool {
    let Ok(requested) = u32::try_from(run.layers) else {
        return false;
    };
    let trace = run.trace.as_ref().and_then(|t| t.reported_layers());
    if requested > 0 && run.has_trace && run.reported_layers.is_none() && trace.is_none() {
        return false;
    }
    [run.reported_layers, trace]
        .into_iter()
        .flatten()
        .all(|actual| actual == requested)
}

pub(crate) fn complete_sample(run: &Run) -> bool {
    run.output == OUTPUT
        && run.repeats == 1
        && run.prompt > 0
        && run.prefill.is_finite()
        && run.prefill > 0.
        && run.decode.is_finite()
        && run.decode > 0.
}

pub fn assess(run: &Run) -> Verdict {
    use Grade::*;
    use Reason::*;

    // Order is part of the suite. Duplicate, replaced or missing rows cannot
    // satisfy a different task, even when every stored flag says "passed".
    let (passed, expected) = run.check_level.map_or((0, 0), |level| {
        let passed = checks::names(level)
            .zip(&run.checks)
            .filter(|(name, check)| check.passed && check.name == *name)
            .count();
        (passed, checks::expected(level))
    });
    let (grade, reason) = if run.checks.is_empty() && expected == 0 {
        (Ungraded, SpeedOnly)
    } else if run.method != WRITING || run.depth != 0 {
        (Ungraded, Incomplete)
    } else if !placement_matches(run) {
        (Ungraded, Placement)
    } else if !run
        .check_level
        .is_some_and(|level| checks::valid_sequence(level, &run.checks))
    {
        (Ungraded, Incomplete)
    } else if run.checks.iter().any(|check| !check.passed) {
        // A deliberate early stop after wrong answers is still a failure.
        (Cooked, Failed)
    } else if !complete_sample(run) {
        (Ungraded, Incomplete)
    } else {
        match timing(run) {
            Timing::Responsive => (Cooking, Passed),
            Timing::TooSlow => (Cooked, VerySlow),
            Timing::Usable if run.decode < FAST_RATE => (Simmering, Slow),
            Timing::Usable if run.first_ms.is_none() => (Simmering, FirstUnknown),
            Timing::Usable => (Simmering, Late),
        }
    };
    Verdict {
        grade,
        reason,
        passed: passed as u32,
        expected: expected as u32,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::checks::Level;
    use serde_json::json;

    fn trial(level: Level) -> Run {
        serde_json::from_value(json!({
            "id":"fixture", "at":1, "identity":"fixture", "title":"fixture", "quant":"q4",
            "method":"llama-server · writing v1", "build":"fixture",
            "cpu":"Fixture CPU", "gpu":"", "backend":"cpu", "threads":4, "layers":0,
            "cpuExperts":0, "cache":"f16", "context":4096, "depth":0, "prompt":45,
            "output":128, "repeats":1, "prefill":50., "decode":30., "firstMs":100,
            "apps":[], "checkLevel":level,
            "checks":checks::names(level).map(|name|json!({
                "name":name, "passed":true, "detail":""
            })).collect::<Vec<_>>()
        }))
        .unwrap()
    }

    #[test]
    fn chat_boundaries_are_inclusive_and_use_unrounded_measurements() {
        let mut run = trial(Level::Quick);
        for (rate, first, grade, reason) in [
            (15., Some(2000), "cooking", "passed"),
            (15., Some(2001), "simmering", "late"),
            (15., None, "simmering", "firstUnknown"),
            (14.999, Some(20), "simmering", "slow"),
            (3., Some(20), "simmering", "slow"),
            (2.999, Some(20), "cooked", "verySlow"),
        ] {
            run.decode = rate;
            run.first_ms = first;
            let verdict = assess(&run);
            let wire = json!({"grade":grade,"reason":reason,"passed":3,"expected":3});
            assert_eq!(json!(verdict), wire);
            assert_eq!(serde_json::from_value::<Verdict>(wire).unwrap(), verdict);
        }
    }

    #[test]
    fn each_level_requires_every_named_check_exactly_once_in_order() {
        for (level, total) in [
            (Level::Quick, 3),
            (Level::Standard, 5),
            (Level::Deep, 6),
            (Level::Json, 3),
            (Level::Tools, 3),
            (Level::Math, 3),
            (Level::Recall, 3),
        ] {
            let run = trial(level);
            assert_eq!(assess(&run).grade, Grade::Cooking);
            assert_eq!(assess(&run).passed, total);
            assert_eq!(assess(&run).expected, total);
            for i in 0..run.checks.len() {
                let mut failed = run.clone();
                failed.checks[i].passed = false;
                assert_eq!(assess(&failed).grade, Grade::Cooked);
                assert_eq!(assess(&failed).reason, Reason::Failed);
                assert_eq!(assess(&failed).passed, total - 1);
                let mut duplicate = run.clone();
                duplicate.checks[i] = run.checks[(i + 1) % run.checks.len()].clone();
                assert_eq!(assess(&duplicate).grade, Grade::Ungraded);
                assert_eq!(assess(&duplicate).passed, total - 1);
                let mut missing = run.clone();
                missing.checks.remove(i);
                assert_eq!(assess(&missing).reason, Reason::Incomplete);
            }
            let mut extra = run.clone();
            extra.checks.push(run.checks[0].clone());
            assert_eq!(assess(&extra).reason, Reason::Incomplete);
            let mut reordered = run;
            reordered.checks.swap(0, 1);
            assert_eq!(assess(&reordered).reason, Reason::Incomplete);
        }
    }

    #[test]
    fn early_stop_records_wrong_answers_and_keeps_the_original_total() {
        let mut run = trial(Level::Deep);
        run.checks.truncate(3);
        run.checks[0].passed = false;
        run.checks[2].passed = false;
        assert_eq!(
            json!(assess(&run)),
            json!({"grade":"cooked","reason":"failed","passed":1,"expected":6})
        );
    }

    #[test]
    fn a_damaged_failure_cannot_disqualify_another_test() {
        let mut run = trial(Level::Deep);
        run.checks[0].passed = false;
        for n in 1..run.checks.len() {
            let mut partial = run.clone();
            partial.checks.truncate(n);
            assert_eq!(assess(&partial).reason, Reason::Incomplete);
        }
        let mut missing = run.clone();
        missing.check_level = None;
        assert_eq!(assess(&missing).reason, Reason::Incomplete);
        let mut wrong = run.clone();
        wrong.checks.swap(2, 3);
        assert_eq!(assess(&wrong).reason, Reason::Incomplete);
        run.checks[1].passed = false;
        assert_eq!(
            assess(&run).reason,
            Reason::Incomplete,
            "the worker would have stopped"
        );
        run.checks.truncate(3);
        assert_eq!(assess(&run).reason, Reason::Failed);
        run.checks[2].passed = false;
        assert_eq!(assess(&run).reason, Reason::Failed);
        run.checks[0].name.clear();
        assert_eq!(assess(&run).reason, Reason::Incomplete);
    }

    #[test]
    fn speed_and_an_old_grade_cannot_supply_missing_test_evidence() {
        let mut run = trial(Level::Quick);
        run.verdict = Some(assess(&run));
        run.check_level = None;
        assert_eq!(assess(&run).reason, Reason::Incomplete);
        run.checks.clear();
        for method in [WRITING, "llama-bench"] {
            run.method = method.into();
            assert_eq!(
                json!(assess(&run)),
                json!({"grade":"ungraded","reason":"speedOnly","passed":0,"expected":0})
            );
        }
    }

    #[test]
    fn the_writing_trial_and_placement_must_match() {
        let mut run = trial(Level::Quick);
        run.reported_layers = Some(0);
        assert_eq!(assess(&run).grade, Grade::Cooking);
        run.reported_layers = Some(1);
        assert_eq!(assess(&run).grade, Grade::Ungraded);
        assert_eq!(assess(&run).reason, Reason::Placement);
        let invalidate: [fn(&mut Run); 11] = [
            |r| r.method = "llama-bench".into(),
            |r| r.depth = 512,
            |r| r.output = 127,
            |r| r.output = 129,
            |r| r.repeats = 2,
            |r| r.decode = f64::NAN,
            |r| r.decode = f64::INFINITY,
            |r| r.decode = 0.,
            |r| r.prefill = f64::INFINITY,
            |r| r.prompt = 0,
            |r| r.checks.clear(),
        ];
        for edit in invalidate {
            let mut edited = trial(Level::Quick);
            edit(&mut edited);
            assert_eq!(assess(&edited).grade, Grade::Ungraded);
            assert_eq!(assess(&edited).reason, Reason::Incomplete);
        }
    }
}
