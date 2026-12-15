//! Bounds on the change in the whole-board energy counter for one HTTP request.
//! The two existing sensor polls bracket the stream. No calls on the token path.
use super::Trace;
use gauge_sensors::Gpu;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug)]
pub(super) struct Counter {
    index: u32,
    driver: String,
    capacity: u64,
    mj: u64,
    pub(super) before_prompt: bool,
}

impl Counter {
    pub(super) fn read(gpu: &Gpu) -> Option<Self> {
        if gpu.vendor != "nvidia" || gpu.backend != "cuda" {
            return None;
        }
        Some(Self {
            index: gpu.index,
            driver: gpu.driver.clone().filter(|s| !s.is_empty())?,
            capacity: gpu.total.filter(|n| *n > 0)?,
            mj: gpu.total_energy_mj?,
            before_prompt: false,
        })
    }

    fn follows(&self, previous: &Self) -> bool {
        self.index == previous.index
            && self.driver == previous.driver
            && self.capacity == previous.capacity
            && self.mj >= previous.mj
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Energy {
    /// Earliest possible counter read, including the wait for the sensor thread.
    pub from_ms: u64,
    pub mj: u64,
}

impl Energy {
    pub(super) fn capture(t: &Trace, from_ms: u64) -> Option<Self> {
        let start = t
            .samples
            .iter()
            .position(|s| s.counter.as_ref().is_some_and(|c| c.before_prompt))?;
        let first = t.samples[start].counter.as_ref()?;
        let mut previous = t.samples.first()?.counter.as_ref()?;
        for sample in &t.samples[1..] {
            let counter = sample.counter.as_ref()?;
            if sample.unavailable || !counter.follows(previous) {
                return None;
            }
            previous = counter;
        }
        let energy = Self {
            from_ms,
            mj: previous.mj.checked_sub(first.mj)?,
        };
        energy.valid(t).then_some(energy)
    }

    pub(super) fn valid(&self, t: &Trace) -> bool {
        let Some(end) = t.finished_ms else {
            return false;
        };
        // Whole milliseconds are rounded down. Include a millisecond of
        // uncertainty at each boundary, even when poll and request coincide.
        let span = end.saturating_sub(t.prompt_ms);
        let margin = t
            .prompt_ms
            .saturating_sub(self.from_ms)
            .saturating_add(t.done_ms.saturating_sub(end))
            .saturating_add(2);
        !t.unified
            && t.vram_total.is_some()
            && t.placement.as_ref().is_some_and(|p| p.gpu_layers > 0)
            && self.mj > 0
            && self.mj < (1 << 53)
            && self.from_ms <= t.prompt_ms
            && end <= t.done_ms
            && span >= 500
            && margin <= 50
            && margin <= span / 20
            && t.samples.iter().all(|s| !s.unavailable)
            && t.samples
                .iter()
                .skip(1)
                .any(|s| (self.from_ms..=t.prompt_ms).contains(&s.ms))
    }
}

pub(super) fn thermal_slowdown(gpu: &Gpu) -> Option<bool> {
    match (gpu.hw_thermal_slowdown, gpu.sw_thermal_slowdown) {
        (Some(true), _) | (_, Some(true)) => Some(true),
        (Some(false), Some(false)) => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trace::Target;
    use serde_json::json;

    fn fixture() -> Trace {
        let mut t: Trace = serde_json::from_value(json!({
            "startedAt":1005,"promptMs":2003,"finishedMs":3003,"doneMs":3011,
            "unified":false,"vramTotal":2048,"load":[],"deltaMs":[2100,3000],
            "placement":{"ms":1700,"gpuLayers":8,"totalLayers":8},
            "samples":[{"ms":0,"busy":false},{"ms":2000,"busy":false},
                       {"ms":2800,"busy":true},{"ms":3011,"busy":false}]
        }))
        .unwrap();
        let target = Target {
            name: Some("card".into()),
            backend: "cuda".into(),
        };
        let mut m: gauge_sensors::Machine = serde_json::from_value(json!({
            "platform":"test","arch":"test","cpu":"test","threads":2,
            "ramTotal":256,"unified":false,"at":1005,"apps":[],"busy":false,
            "gpus":[{"name":"card","vendor":"nvidia","index":1,"driver":"v1",
                     "backend":"cuda","total":2048}]
        }))
        .unwrap();
        for (reading, mj) in t.samples.iter_mut().zip([50000, 125000, 180000, 220000]) {
            m.gpus[0].total_energy_mj = Some(mj);
            *reading = target.read(&m, reading.ms);
        }
        t.samples[1].counter.as_mut().unwrap().before_prompt = true;
        t
    }

    #[test]
    fn only_the_delta_after_load_enters_the_recording() {
        let mut t = fixture();
        t.energy = Energy::capture(&t, 1993);
        assert!(t.valid());
        let v = serde_json::to_value(&t).unwrap();
        assert_eq!(v["energy"], json!({"mj":95000,"fromMs":1993}));
        assert!(!v.to_string().contains("125000"));
        assert!(!v.to_string().contains("counter"));
        assert!(serde_json::from_value::<Trace>(v).unwrap().valid());

        t.finished_ms = Some(2999);
        assert!(!t.valid());
        t.finished_ms = None;
        assert!(!t.valid());
        t.energy = None;
        assert!(t.valid());
    }

    #[test]
    fn gaps_delays_and_resets_leave_a_usable_trace_without_energy() {
        for change in [
            |t: &mut Trace| t.samples[2].counter = None,
            |t| t.samples[2].counter.as_mut().unwrap().index = 2,
            |t| t.samples[2].counter.as_mut().unwrap().mj = 10,
            |t| t.samples[3].counter.as_mut().unwrap().mj = 125000,
            |t| t.samples[3].counter.as_mut().unwrap().capacity = 1234,
            |t| t.samples[3].counter.as_mut().unwrap().driver = "v2".into(),
            |t| t.samples[2].unavailable = true,
            |t| t.samples[1].counter.as_mut().unwrap().before_prompt = false,
            |t| t.placement = None,
            |t| {
                t.done_ms += 40;
                t.samples[3].ms = t.done_ms;
            },
            |t| {
                t.prompt_ms = 2600;
                t.delta_ms[0] = 2601;
            },
        ] as [fn(&mut Trace); 11]
        {
            let mut t = fixture();
            change(&mut t);
            assert!(t.valid());
            assert!(Energy::capture(&t, 1993).is_none());
        }
        let t = fixture();
        assert!(Energy::capture(&t, 100).is_none());
        assert!(Energy::capture(&t, 2004).is_none());
    }

    #[test]
    fn thermal_evidence_needs_a_positive_event_or_two_supported_negatives() {
        let mut g: Gpu = serde_json::from_value(json!({
            "name":"card","vendor":"nvidia","backend":"cuda","index":0,
            "temperature":95,"thermalLimit":90
        }))
        .unwrap();
        assert_eq!(thermal_slowdown(&g), None);
        g.sw_thermal_slowdown = Some(false);
        assert_eq!(thermal_slowdown(&g), None);
        g.hw_thermal_slowdown = Some(true);
        assert_eq!(thermal_slowdown(&g), Some(true));
        g.hw_thermal_slowdown = Some(false);
        assert_eq!(thermal_slowdown(&g), Some(false));
        g.hw_thermal_slowdown = None;
        g.sw_thermal_slowdown = Some(true);
        assert_eq!(thermal_slowdown(&g), Some(true));
    }
}
