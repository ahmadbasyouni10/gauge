//! A replay of one writing trial. Only numbers and flags survive capture.
//! All offsets share one monotonic clock, anchored to the preflight sample.
mod energy;
use energy::{Counter, Energy};

use crate::conditions::Observation;
use crate::session::Job;
use gauge_runner::{Arrivals, Event, Launch, MAX_ARRIVALS};
use gauge_sensors::{Gpu, Machine};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    ffi::OsStr,
    path::Path,
    sync::mpsc::{self, RecvTimeoutError, SyncSender},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const INTERVAL: Duration = Duration::from_millis(750);
const MAX_SAMPLES: usize = 3072;
const MAX_LOAD: usize = 512;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trace {
    /// Unix milliseconds of the preflight reading.
    pub started_at: u64,
    /// Offsets of the HTTP request and final reading before release.
    pub prompt_ms: u64,
    pub done_ms: u64,
    /// Receipt of the final stream marker, before the last machine poll.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub energy: Option<Energy>,
    pub ram_total: Option<u64>,
    pub vram_total: Option<u64>,
    pub unified: bool,
    pub thermal_limit: Option<f64>,
    #[serde(default)]
    pub fan_target: bool,
    pub placement: Option<Placement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_buffers: Option<ModelBuffers>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_buffers: Option<CacheBuffers>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recurrent_buffers: Option<CacheBuffers>,
    pub load: Vec<Load>,
    pub samples: Vec<Sample>,
    pub delta_ms: Vec<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_ms: Option<Vec<u64>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Placement {
    pub ms: u64,
    pub gpu_layers: u32,
    pub total_layers: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelBuffers {
    pub host_mib: f64,
    pub device_mib: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheBuffers {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_mib: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_mib: Option<f64>,
}

impl From<gauge_runner::CacheBuffers> for CacheBuffers {
    fn from(buffers: gauge_runner::CacheBuffers) -> Self {
        let mib = |n| f64::from(n) / 100.;
        Self {
            host_mib: buffers.host.map(mib),
            device_mib: buffers.device.map(mib),
        }
    }
}

impl CacheBuffers {
    fn valid(&self) -> bool {
        // Match the runner's u32 hundredths limit per side (about 41 TiB).
        // A loader allocation is not a measurement of resident memory.
        let reported = |mib: f64| {
            let n = (100. * mib).round();
            (1.0..=f64::from(u32::MAX)).contains(&n) && n / 100. == mib
        };
        (self.host_mib.is_some() || self.device_mib.is_some())
            && self.host_mib.is_none_or(reported)
            && self.device_mib.is_none_or(reported)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Load {
    pub ms: u64,
    pub fraction: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sample {
    pub ms: u64,
    pub ram_available: Option<u64>,
    pub vram_free: Option<u64>,
    pub vram_used: Option<u64>,
    pub temperature: Option<f64>,
    pub utilization: Option<f64>,
    pub fan: Option<f64>,
    pub watts: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal_slowdown: Option<bool>,
    #[serde(skip)]
    counter: Option<Counter>,
    /// Live evidence for the saved environment. Replay keeps the gap in GPU
    /// readings without storing device identifiers or dropping a valid RAM poll.
    #[serde(skip)]
    pub(crate) device_unverified: bool,
    /// Machine-wide activity hint. This can include the trial itself.
    pub busy: bool,
    /// Whether the same categories were visible. No process names enter a recording.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observation: Option<Observation>,
    #[serde(default)]
    pub unavailable: bool,
}

/// Independent peaks across all apps, relative to this recording's preflight.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryChange {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ram_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vram_bytes: Option<u64>,
    /// Older cached peaks may include readings from a failed poll.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) gaps_excluded: bool,
}

impl MemoryChange {
    pub(crate) fn measured(self) -> Option<Self> {
        (self.ram_bytes.is_some() || self.vram_bytes.is_some()).then_some(self)
    }
}

impl Trace {
    // Older recordings can carry stale fields on failed polls. Keep the gap
    // and its time, but never use those values for a peak, plot or warning.
    pub(crate) fn clear_missing(&mut self) {
        for s in self.samples.iter_mut().filter(|s| s.unavailable) {
            self.energy = None;
            s.ram_available = None;
            s.vram_free = None;
            s.vram_used = None;
            s.temperature = None;
            s.fan = None;
            s.watts = None;
            s.utilization = None;
            s.thermal_slowdown = None;
            s.counter = None;
        }
    }

    pub(crate) fn memory_change(&self) -> MemoryChange {
        let Some((before, later)) = self.samples.split_first() else {
            return MemoryChange::default();
        };
        MemoryChange {
            gaps_excluded: self.samples.iter().any(|s| s.unavailable),
            ram_bytes: before
                .ram_available
                .zip(later.iter().filter_map(|s| s.ram_available).min())
                .map(|(initial, low)| initial.saturating_sub(low)),
            // A driver may also reserve VRAM. Compare only observed used bytes.
            vram_bytes: before
                .vram_used
                .zip(later.iter().filter_map(|s| s.vram_used).max())
                .map(|(initial, high)| high.saturating_sub(initial)),
        }
    }

    pub(crate) fn reported_layers(&self) -> Option<u32> {
        self.placement.as_ref().map(|p| p.gpu_layers)
    }

    fn dedicated(&self) -> bool {
        !self.unified && self.reported_layers().is_some_and(|n| n > 0)
    }

    pub(crate) fn valid_for(&self, output: u32) -> bool {
        self.token_ms
            .as_ref()
            .is_none_or(|t| t.len() == output as usize)
            && self.valid()
    }

    pub(crate) fn valid(&self) -> bool {
        let arrivals = |a: &[u64]| {
            !a.is_empty()
                && a.len() <= MAX_ARRIVALS
                && a.is_sorted()
                && a[0] >= self.prompt_ms
                && a[a.len() - 1] <= self.finished_ms.unwrap_or(self.done_ms)
        };
        self.started_at > 0
            && self.ram_total != Some(0)
            && self.vram_total != Some(0)
            && self
                .thermal_limit
                .is_none_or(|c| (1.0..=200.0).contains(&c))
            && (!self.unified || self.vram_total.is_none())
            && self.prompt_ms <= self.done_ms
            && self
                .finished_ms
                .is_none_or(|end| (self.prompt_ms..=self.done_ms).contains(&end))
            && self.energy.as_ref().is_none_or(|e| e.valid(self))
            && arrivals(&self.delta_ms)
            && self.token_ms.as_deref().is_none_or(arrivals)
            && (3..=MAX_SAMPLES).contains(&self.samples.len())
            && self.samples[0].ms == 0
            && self.samples[1].ms <= self.prompt_ms
            && self.samples.last().is_some_and(|s| s.ms == self.done_ms)
            && self.samples.iter().map(|s| s.ms).is_sorted()
            && self.samples.iter().all(|s| {
                let percent = |n| (0.0..=100.0).contains(&n);
                (!s.unavailable
                    || (s.thermal_slowdown.is_none()
                        && s.ram_available.is_none()
                        && s.vram_free.is_none()
                        && s.vram_used.is_none()
                        && s.temperature.is_none()
                        && s.utilization.is_none()
                        && s.fan.is_none()
                        && s.watts.is_none()))
                    && s.temperature.is_none_or(|c| (-50.0..=200.0).contains(&c))
                    && s.utilization.is_none_or(percent)
                    && s.fan.is_none_or(|n| {
                        percent(n) || (self.fan_target && n >= 0. && n < f64::from(u32::MAX))
                    })
                    && s.watts.is_none_or(|w| w.is_finite() && w >= 0.0)
                    && self
                        .ram_total
                        .zip(s.ram_available)
                        .is_none_or(|(total, free)| free <= total)
                    && (!self.unified || (s.vram_used.is_none() && s.vram_free.is_none()))
                    && self.vram_total.is_none_or(|total| {
                        let used = s.vram_used.unwrap_or(0);
                        used <= total && s.vram_free.is_none_or(|free| free <= total - used)
                    })
            })
            && self.load.len() <= MAX_LOAD
            && self.load.iter().map(|e| e.ms).is_sorted()
            && self
                .load
                .iter()
                .all(|e| e.ms <= self.prompt_ms && (0.0..=1.0).contains(&e.fraction))
            && self.placement.as_ref().is_none_or(|p| {
                p.ms <= self.done_ms && p.total_layers > 0 && p.gpu_layers <= p.total_layers
            })
            && self.model_buffers.as_ref().is_none_or(|b| {
                self.dedicated()
                    && b.host_mib > 0.
                    && b.device_mib > 0.
                    && (b.host_mib + b.device_mib).is_finite()
            })
            && [&self.kv_buffers, &self.recurrent_buffers]
                .into_iter()
                .flatten()
                .all(|b| self.dedicated() && b.valid())
    }
}

#[derive(Clone)]
struct Target {
    origin: Option<Gpu>,
    unified: bool,
}

impl Target {
    fn gpu<'a>(&self, m: &'a Machine) -> Option<&'a Gpu> {
        if self.unified != m.unified {
            return None;
        }
        crate::plan::same_device(m, self.origin.as_ref()?)
    }

    fn read(&self, m: &Machine, ms: u64) -> Sample {
        let card = self.gpu(m);
        let dedicated = card.filter(|_| !m.unified);
        Sample {
            ms,
            ram_available: if m.unavailable { None } else { m.ram_available },
            vram_free: dedicated.and_then(|g| g.free),
            vram_used: dedicated.and_then(|g| g.used),
            temperature: card.and_then(|g| g.temperature),
            utilization: card.and_then(|g| g.utilization),
            fan: card.and_then(|g| g.fan),
            watts: card.and_then(|g| g.watts),
            thermal_slowdown: card.and_then(energy::thermal_slowdown),
            counter: dedicated.and_then(Counter::read),
            device_unverified: self.origin.is_some() && card.is_none() && !m.unavailable,
            busy: m.busy,
            observation: None,
            unavailable: m.unavailable,
        }
    }
}

enum Signal {
    Loaded(SyncSender<()>),
    Stop,
}

// There is exactly one writer. It wakes on stop, even mid-interval, and
// never queues catch-up reads when a driver is slow.
struct Sampler {
    signal: SyncSender<Signal>,
    worker: Option<JoinHandle<Vec<Sample>>>,
}

impl Sampler {
    fn start(
        delay: Duration,
        mut read: impl FnMut(bool) -> Sample + Send + 'static,
    ) -> Option<Self> {
        let (signal, rx) = mpsc::sync_channel(1);
        let worker = thread::Builder::new()
            .name("gauge-sampler".into())
            .spawn(move || {
                let mut samples = Vec::new();
                let mut ready = false;
                // Reserve the first and last positions for the caller's two reads.
                while samples.len() < MAX_SAMPLES - 2 {
                    match rx.recv_timeout(delay) {
                        Ok(Signal::Loaded(ack)) => {
                            ready = true;
                            let mut sample = read(true);
                            if let Some(counter) = &mut sample.counter {
                                counter.before_prompt = true;
                            }
                            samples.push(sample);
                            let _ = ack.send(());
                        }
                        Err(RecvTimeoutError::Timeout) => samples.push(read(ready)),
                        _ => break,
                    }
                }
                samples
            })
            .ok()?;
        Some(Self {
            signal,
            worker: Some(worker),
        })
    }

    fn loaded(&self) {
        let (ack, ready) = mpsc::sync_channel(1);
        if self.signal.send(Signal::Loaded(ack)).is_ok() {
            let _ = ready.recv();
        }
    }

    fn stop(&mut self) -> Option<Vec<Sample>> {
        let worker = self.worker.take()?;
        let _ = self.signal.send(Signal::Stop);
        worker.join().ok()
    }
}

impl Drop for Sampler {
    fn drop(&mut self) {
        self.stop();
    }
}

pub(crate) struct Recorder {
    start: Instant,
    target: Target,
    sampler: Sampler,
    // Runner callbacks run on the session thread, independently of the sampler.
    trace: RefCell<Trace>,
    before_prompt: std::cell::Cell<Option<u64>>,
}

fn enabled(job: Job, setting: Option<&OsStr>) -> bool {
    job == Job::Test && setting != Some(OsStr::new("0"))
}

impl Recorder {
    pub fn start(
        job: Job,
        start: Instant,
        root: &Path,
        before: &Machine,
        launch: &Launch,
        observe: impl Fn(&Machine) + Send + 'static,
    ) -> Option<Self> {
        if !enabled(job, std::env::var_os("GAUGE_TRACE").as_deref()) {
            return None;
        }
        let target = Target {
            origin: launch
                .gpu
                .as_deref()
                .filter(|_| launch.layers > 0)
                .and_then(|name| crate::plan::reading(before, name, &launch.backend))
                .cloned(),
            unified: before.unified,
        };
        let root = root.to_path_buf();
        let sensor = target.clone();
        let apps = before.apps.clone();
        let sampler = Sampler::start(INTERVAL, move |ready| {
            let snapshot = gauge_sensors::sample(&root);
            observe(&snapshot);
            let mut reading = sensor.read(&snapshot, start.elapsed().as_millis() as u64);
            reading.observation = Some(Observation::read(&snapshot, &apps, ready));
            reading
        })?;
        Some(Self::new(start, before, target, sampler))
    }

    fn new(start: Instant, before: &Machine, target: Target, sampler: Sampler) -> Self {
        let gpu = target.gpu(before);
        let mut first = target.read(before, 0);
        first.observation = Some(Observation::read(before, &before.apps, false));
        let trace = Trace {
            started_at: before.at,
            prompt_ms: 0,
            done_ms: 0,
            finished_ms: None,
            energy: None,
            ram_total: (before.ram_total > 0).then_some(before.ram_total),
            vram_total: gpu.filter(|_| !before.unified).and_then(|g| g.total),
            unified: before.unified,
            thermal_limit: gpu.and_then(|g| g.thermal_limit),
            fan_target: gpu.is_some_and(|g| g.vendor == "nvidia" && g.backend == "cuda"),
            placement: None,
            model_buffers: None,
            kv_buffers: None,
            recurrent_buffers: None,
            load: Vec::new(),
            samples: vec![first],
            delta_ms: Vec::new(),
            token_ms: None,
        };
        Self {
            start,
            target,
            sampler,
            trace: RefCell::new(trace),
            before_prompt: std::cell::Cell::new(None),
        }
    }

    /// Run after launch timing and before HTTP timing, even on very fast models.
    pub fn loaded(&self) {
        self.before_prompt
            .set(Some(self.start.elapsed().as_millis() as u64));
        self.sampler.loaded();
    }

    pub fn event(&self, event: &Event) {
        match *event {
            Event::Load(fraction) => {
                let ms = self.start.elapsed().as_millis() as u64;
                let mut trace = self.trace.borrow_mut();
                if trace.load.len() == MAX_LOAD {
                    // Preserve both endpoints without manufacturing a fraction.
                    trace.load.pop();
                }
                trace.load.push(Load { ms, fraction });
            }
            Event::Placement {
                gpu_layers,
                total_layers,
            } => {
                let mut trace = self.trace.borrow_mut();
                trace.model_buffers = None;
                trace.kv_buffers = None;
                trace.recurrent_buffers = None;
                trace.placement = Some(Placement {
                    ms: self.start.elapsed().as_millis() as u64,
                    gpu_layers,
                    total_layers,
                });
            }
            Event::ModelBuffers {
                host_mib,
                device_mib,
            } => {
                let mut trace = self.trace.borrow_mut();
                if trace.dedicated() {
                    trace.model_buffers = Some(ModelBuffers {
                        host_mib,
                        device_mib,
                    });
                }
            }
            Event::CacheBuffers { kv, recurrent } => {
                let mut trace = self.trace.borrow_mut();
                if trace.dedicated()
                    && self
                        .target
                        .origin
                        .as_ref()
                        .is_some_and(|card| matches!(card.backend.as_str(), "cuda" | "vulkan"))
                {
                    trace.kv_buffers = kv.map(Into::into).filter(CacheBuffers::valid);
                    trace.recurrent_buffers = recurrent.map(Into::into).filter(CacheBuffers::valid);
                }
            }
            Event::Thinking(_) | Event::Token(_) => {}
        }
    }

    pub fn finish(mut self, arrivals: Arrivals, after: &Machine, apps: &[String]) -> Option<Trace> {
        let ms = |stamp: Instant| stamp.duration_since(self.start).as_millis() as u64;
        let mut trace = self.trace.into_inner();
        trace.done_ms = ms(Instant::now());
        trace.prompt_ms = ms(arrivals.request);
        trace.finished_ms = Some(ms(arrivals.finished));
        trace.delta_ms = arrivals.deltas.into_iter().map(ms).collect();
        trace.token_ms = arrivals
            .tokens
            .map(|tokens| tokens.into_iter().map(ms).collect());
        let samples = self.sampler.stop()?;
        trace
            .samples
            .extend(samples.into_iter().filter(|s| s.ms <= trace.done_ms));
        let mut last = self.target.read(after, trace.done_ms);
        last.observation = Some(Observation::read(after, apps, true));
        trace.samples.push(last);
        trace.energy = self
            .before_prompt
            .get()
            .and_then(|from| Energy::capture(&trace, from));
        for sample in &mut trace.samples {
            sample.counter = None;
        }
        trace.valid().then_some(trace)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Machine {
        serde_json::from_value(json!({
            "platform":"fixture","arch":"fixture","cpu":"redacted","threads":2,
            "ramTotal":4096,"ramAvailable":2048,"unified":false,"at":123456,
            "apps":["redacted"],"busy":false,"gpus":[
              {"name":"other","vendor":"test","backend":"cuda","index":0,"temperature":47.0},
              {"name":"redacted","vendor":"test","backend":"cuda","index":1,
               "total":2048,"free":1024,"used":960,"temperature":39.0,"thermalLimit":90.0,
               "fan":0.0,"utilization":0.0,"watts":7.0}
            ]
        }))
        .unwrap()
    }

    fn target() -> Target {
        Target {
            origin: Some(fixture().gpus.remove(1)),
            unified: false,
        }
    }

    #[test]
    fn a_changed_adapter_and_a_timed_out_sample_do_not_borrow_a_temperature() {
        let mut m = fixture();
        let name = m.gpus[1].name.clone();
        m.gpus[0].name = format!(" {name} ").to_uppercase();
        assert_eq!(target().read(&m, 1).temperature, None);
        m.gpus[0].backend = "vulkan".into();
        assert_eq!(target().read(&m, 2).temperature, Some(39.0));
        m.unavailable = true;
        let s = target().read(&m, 3);
        assert!(s.unavailable && !s.device_unverified && s.temperature.is_none());
    }

    #[test]
    fn changed_driver_hardware_or_capacity_breaks_the_gpu_series() {
        for change in [
            |g: &mut Gpu| g.index = 5,
            |g| g.driver = Some("different".into()),
            |g| g.total = Some(1024),
            |g| g.vendor = "other".into(),
        ] as [fn(&mut Gpu); 4]
        {
            let mut m = fixture();
            change(&mut m.gpus[1]);
            let s = target().read(&m, 3);
            assert!(s.temperature.is_none() && s.vram_used.is_none() && s.watts.is_none());
            assert!(s.device_unverified && s.ram_available.is_some() && !s.unavailable);
        }
    }

    #[test]
    fn returning_to_the_original_driver_cannot_restore_comparable_timing() {
        use crate::conditions::{Environment, Status};

        let mut before = fixture();
        before.apps.clear();
        before.apps_known = true;
        before.gpus[1].driver = Some("original".into());
        let mut setup = crate::plan::simulate("offline", &Default::default())
            .unwrap()
            .setup;
        setup.gpu = Some(before.gpus[1].name.clone());
        setup.backend = before.gpus[1].backend.clone();
        let card = Target {
            origin: Some(before.gpus[1].clone()),
            unified: before.unified,
        };
        let poll = |m: &Machine, ms| {
            let mut s = card.read(m, ms);
            s.observation = Some(Observation::read(m, &before.apps, ms != 0));
            s
        };
        let mut after = before.clone();
        after.apps.push("inference".into());
        after.gpus[1].used = Some(1100);
        after.gpus[1].free = Some(800);
        let mut loaded = after.clone();
        loaded.ram_available = Some(512);
        loaded.gpus[1].driver = Some("replacement".into());
        loaded.gpus[1].used = Some(1800);
        loaded.gpus[1].free = Some(200);
        let mut t: Trace = serde_json::from_value(json!({
            "startedAt":before.at,"promptMs":15,"doneMs":30,"unified":false,"load":[],
            "ramTotal":4096,"vramTotal":2048,"samples":[],"deltaMs":[26,29]
        }))
        .unwrap();
        t.samples = vec![poll(&before, 0), poll(&loaded, 10), poll(&after, 30)];
        assert!(t.valid());
        assert_eq!(t.samples[1].observation, Some(Observation::Running));
        assert_eq!(t.memory_change().ram_bytes, Some(1536));
        assert_eq!(t.memory_change().vram_bytes, Some(140));
        let env = Environment::capture(&before, &setup, Some(&t));
        let saved = serde_json::to_value(env).unwrap();
        assert_eq!(saved["status"], "device");
        let restored: Environment = serde_json::from_value(saved).unwrap();
        assert!(!restored.matches(&before, &setup));
        let sample = serde_json::to_value(&t.samples[1]).unwrap();
        assert!(sample.get("deviceUnverified").is_none());

        // Missing counters alone do not change the adapter's identity.
        loaded.gpus[1].driver.clone_from(&before.gpus[1].driver);
        loaded.gpus[1].used = None;
        loaded.gpus[1].temperature = None;
        t.samples[1] = poll(&loaded, 10);
        let stable = Environment::capture(&before, &setup, Some(&t));
        assert_eq!(stable.status, Status::Stable);
        assert!(stable.matches(&before, &setup));
    }

    #[test]
    fn chat_and_the_control_trial_never_record() {
        for value in [None, Some(OsStr::new("0")), Some(OsStr::new("1"))] {
            assert!(!enabled(Job::Chat, value));
        }
        assert!(!enabled(Job::Test, Some(OsStr::new("0"))));
        assert!(enabled(Job::Test, None));
        assert!(enabled(Job::Test, Some(OsStr::new("1"))));
    }

    #[test]
    fn missing_readings_are_distinct_from_measured_zero_increase() {
        let mut trace: Trace = serde_json::from_value(json!({
            "startedAt":1,"promptMs":15,"doneMs":30,"unified":false,"load":[],
            "samples":[
                {"ms":0,"busy":false,"ramAvailable":500,"vramUsed":80,"vramFree":110},
                {"ms":10,"busy":false,"vramFree":100},
                {"ms":30,"busy":false,"vramFree":90}
            ],"deltaMs":[26,29],
        }))
        .unwrap();
        assert!(trace.valid());
        assert!(trace.memory_change().measured().is_none());
        trace.samples[2].ram_available = Some(600);
        assert_eq!(
            serde_json::to_value(trace.memory_change()).unwrap(),
            json!({"ramBytes":0})
        );
        trace.samples[0].ram_available = None;
        trace.samples[1].ram_available = Some(400);
        trace.samples[1].vram_used = Some(100);
        assert_eq!(
            serde_json::to_value(trace.memory_change()).unwrap(),
            json!({"vramBytes":20})
        );
        trace.samples[0].vram_used = None;
        assert!(trace.memory_change().measured().is_none());
    }

    #[test]
    fn missing_or_ambiguous_sensors_do_not_borrow_another_cards_values() {
        let mut m = fixture();
        let card = target();
        let sample = card.read(&m, 0);
        assert_eq!(sample.temperature, Some(39.0));
        assert_eq!(sample.fan, Some(0.0));
        assert_eq!(
            (sample.vram_free, sample.vram_used),
            (Some(1024), Some(960))
        );
        m.unified = true;
        let changed = card.read(&m, 1);
        assert!(changed.vram_used.is_none() && changed.device_unverified);
        m.unified = false;
        m.gpus.push(m.gpus[1].clone());
        let ambiguous = card.read(&m, 2);
        assert!(ambiguous.temperature.is_none() && ambiguous.device_unverified);
        m.gpus.truncate(1);
        m.ram_available = None;
        let missing = card.read(&m, 3);
        assert!(missing.fan.is_none() && missing.ram_available.is_none());
        assert!(missing.temperature.is_none() && missing.device_unverified);
        let cpu = Target {
            origin: None,
            unified: false,
        };
        assert!(!cpu.read(&m, 3).device_unverified);
    }

    #[test]
    fn short_trials_get_three_real_readings_and_no_text() {
        let start = Instant::now() - Duration::from_secs(1);
        let before = fixture();
        let mut active = before.clone();
        active.gpus[1].utilization = Some(84.);
        active.gpus[1].fan = None;
        active.busy = true;
        let sampler = Sampler::start(Duration::from_secs(60), move |ready| {
            assert!(ready);
            target().read(&active, start.elapsed().as_millis() as u64)
        })
        .unwrap();
        let recorder = Recorder::new(start, &before, target(), sampler);
        recorder.event(&Event::Placement {
            gpu_layers: 5,
            total_layers: 9,
        });
        recorder.event(&Event::ModelBuffers {
            host_mib: 12.3,
            device_mib: 45.6,
        });
        recorder.event(&Event::CacheBuffers {
            kv: Some(gauge_runner::CacheBuffers {
                host: Some(6400),
                device: Some(6400),
            }),
            recurrent: Some(gauge_runner::CacheBuffers {
                host: Some(2722),
                device: Some(2303),
            }),
        });
        for i in 0..=MAX_LOAD {
            recorder.event(&Event::Load(0.8 * i as f64 / MAX_LOAD as f64));
        }
        recorder.loaded();
        let request = Instant::now();
        recorder.event(&Event::Token("redacted".into()));
        recorder.event(&Event::Thinking("redacted".into()));
        let times = Arrivals {
            request,
            deltas: vec![request, Instant::now()],
            finished: Instant::now(),
            tokens: None,
        };
        let mut after = before.clone();
        after.gpus[1].temperature = Some(55.);
        let trace = recorder.finish(times, &after, &before.apps).unwrap();
        assert_eq!(trace.started_at, before.at);
        assert_eq!(trace.samples.len(), 3);
        assert!(trace.samples[1].busy && trace.samples[1].fan.is_none());
        assert_eq!(trace.samples[1].utilization, Some(84.));
        assert_eq!(trace.samples[2].temperature, Some(55.));
        assert!(trace.samples[1].ms <= trace.prompt_ms && trace.prompt_ms >= 1000);
        assert_eq!(trace.load.len(), MAX_LOAD);
        assert_eq!(trace.load.last().unwrap().fraction, 0.8);
        let encoded = serde_json::to_string(&trace).unwrap();
        assert!(!encoded.contains("redacted"));
        let decoded: Trace = serde_json::from_str(&encoded).unwrap();
        assert!(decoded.valid() && decoded.token_ms.is_none());
        assert_eq!(decoded.placement.as_ref().unwrap().gpu_layers, 5);
        let wire = serde_json::to_value(&decoded).unwrap();
        assert_eq!(
            wire["modelBuffers"],
            json!({"hostMib":12.3,"deviceMib":45.6})
        );
        assert_eq!(wire["kvBuffers"], json!({"hostMib":64.0,"deviceMib":64.0}));
        assert_eq!(
            wire["recurrentBuffers"],
            json!({"hostMib":27.22,"deviceMib":23.03})
        );
        let mut bad = decoded.clone();
        bad.samples[1].fan = Some(105.);
        assert!(!bad.valid());
        bad.fan_target = true;
        assert!(bad.valid());
        bad.samples[1].fan = Some(-1.);
        assert!(!bad.valid());
        bad.samples[1].fan = None;
        bad.samples[0].vram_used = Some(u64::MAX);
        assert!(!bad.valid());
        bad = decoded;
        bad.samples[1].unavailable = true;
        assert!(!bad.valid(), "an unavailable sensor sent a reading");
        bad.clear_missing();
        assert!(bad.valid() && bad.samples[1].temperature.is_none());
        assert!(bad.samples[1].vram_used.is_none() && bad.samples[1].ram_available.is_none());
        assert!(bad.samples[1].unavailable);
        bad.delta_ms = vec![bad.done_ms + 1];
        assert!(!bad.valid());
    }

    #[test]
    fn cache_requires_one_known_dedicated_device_and_current_placement() {
        let placement = Event::Placement {
            gpu_layers: 3,
            total_layers: 9,
        };
        let report = Event::CacheBuffers {
            kv: Some(gauge_runner::CacheBuffers {
                host: None,
                device: Some(1234),
            }),
            recurrent: Some(gauge_runner::CacheBuffers::default()),
        };
        for (backend, shared, accepted) in [
            ("cuda", false, true),
            ("vulkan", false, true),
            ("cuda", true, false),
            ("metal", false, false),
            ("", false, false),
        ] {
            let mut before = fixture();
            before.unified = shared;
            before.gpus[1].backend = backend.to_owned();
            let target = Target {
                origin: (!backend.is_empty()).then(|| before.gpus[1].clone()),
                unified: shared,
            };
            let sampler = Sampler::start(Duration::from_secs(60), |_| unreachable!()).unwrap();
            let recorder = Recorder::new(Instant::now(), &before, target, sampler);
            recorder.event(&report);
            assert!(recorder.trace.borrow().kv_buffers.is_none());
            recorder.event(&placement);
            recorder.event(&report);
            assert_eq!(recorder.trace.borrow().kv_buffers.is_some(), accepted);
            assert!(recorder.trace.borrow().recurrent_buffers.is_none());
            recorder.event(&Event::CacheBuffers {
                kv: None,
                recurrent: None,
            });
            assert!(recorder.trace.borrow().kv_buffers.is_none());
            recorder.event(&report);
            recorder.event(&placement);
            assert!(recorder.trace.borrow().kv_buffers.is_none());
        }
    }

    #[test]
    fn old_recordings_stay_unknown_and_new_ones_validate_each_reported_side() {
        let mut wire = json!({
            "startedAt":1,"promptMs":15,"doneMs":30,"unified":false,"load":[],
            "placement":{"ms":7,"gpuLayers":1,"totalLayers":33},
            "samples":[{"ms":0,"busy":false},{"ms":10,"busy":false},{"ms":30,"busy":false}],
            "deltaMs":[26,29]
        });
        let decode =
            |wire: &serde_json::Value| serde_json::from_value::<Trace>(wire.clone()).unwrap();
        let old = decode(&wire);
        assert!(old.valid());
        let saved = serde_json::to_value(old).unwrap();
        assert!(saved.get("kvBuffers").is_none() && saved.get("recurrentBuffers").is_none());
        wire["kvBuffers"] = json!({"hostMib":128.0});
        let one = decode(&wire);
        assert!(one.valid());
        assert_eq!(
            serde_json::to_value(&one).unwrap()["kvBuffers"],
            wire["kvBuffers"]
        );
        wire["recurrentBuffers"] = json!({"deviceMib":19.27});
        assert!(decode(&wire).valid());
        for field in ["kvBuffers", "recurrentBuffers"] {
            for invalid in [
                json!({}),
                json!({"hostMib":-1}),
                json!({"deviceMib":0}),
                json!({"hostMib":0.123}),
                json!({"deviceMib":42949672.96}),
                json!({"deviceMib":64.0,"hostMib":0}),
            ] {
                let mut corrupted = wire.clone();
                corrupted[field] = invalid;
                assert!(!decode(&corrupted).valid());
            }
            let mut log = wire.clone();
            log[field]["line"] = json!("redacted");
            assert!(serde_json::from_value::<Trace>(log).is_err());
        }
        let mut ambiguous = decode(&wire);
        ambiguous.unified = true;
        assert!(!ambiguous.valid());
        ambiguous.unified = false;
        ambiguous.placement.as_mut().unwrap().gpu_layers = 0;
        assert!(!ambiguous.valid());
        ambiguous.placement = None;
        assert!(!ambiguous.valid());
    }

    #[test]
    fn periodic_sampling_stops_on_drop_and_failure_does_not_unwind_the_trial() {
        let (signal, first) = mpsc::sync_channel(1);
        let sampler = Sampler::start(Duration::from_millis(1), move |ready| {
            assert!(!ready);
            let _ = signal.try_send(());
            target().read(&fixture(), 100)
        })
        .unwrap();
        first.recv_timeout(Duration::from_secs(2)).unwrap();
        drop(sampler);
        assert!(first.into_iter().count() <= 1);

        let mut failed = Sampler::start(Duration::from_secs(60), |_| panic!("fixture")).unwrap();
        failed.loaded();
        assert!(failed.stop().is_none());
    }
}
