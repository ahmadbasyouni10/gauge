use serde::{Deserialize, Serialize};

// Keep the IPC payload narrow. The report contains no profile, paths, model or sensor logs.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    metric: String,
    started_at_unix_ms: u64,
    settle_ms: f64,
    elapsed_ms: f64,
    intervals_ms: Vec<f64>,
    callbacks_per_second: f64,
    visible_throughout: bool,
    focused_throughout: bool,
    live: bool,
    readings_unix_ms: Vec<u64>,
    reduced_motion: bool,
    viewport_css_px: [u32; 2],
    device_pixel_ratio: f64,
    surfaces: Vec<Surface>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Surface {
    id: String,
    renderer: String,
    device: Option<String>,
    width_px: u32,
    height_px: u32,
}

impl Report {
    pub fn valid(&self) -> bool {
        let elapsed = self.intervals_ms.iter().sum::<f64>();
        let rate = 1000. * self.intervals_ms.len() as f64 / self.elapsed_ms;
        self.metric == "requestAnimationFrame"
            && self.visible_throughout
            && self.focused_throughout
            && self.live
            && self.settle_ms > 0.
            && self.device_pixel_ratio > 0.
            && !self.viewport_css_px.contains(&0)
            && self.elapsed_ms >= 10_000.
            && self.intervals_ms.iter().all(|ms| *ms > 0.)
            && (elapsed - self.elapsed_ms).abs() < 0.001
            && (rate - self.callbacks_per_second).abs() < 0.001
            && self.readings_unix_ms.len() >= 3
            && self.readings_unix_ms.windows(2).all(|w| w[0] < w[1])
            && self
                .readings_unix_ms
                .last()
                .is_some_and(|ms| *ms > self.started_at_unix_ms)
            && !self.surfaces.is_empty()
            && self.surfaces.iter().all(|s| {
                matches!(s.id.as_str(), "system" | "video")
                    && matches!(s.renderer.as_str(), "2d" | "webgl2")
                    && s.width_px > 0
                    && s.height_px > 0
            })
    }
}
