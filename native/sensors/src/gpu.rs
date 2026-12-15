use crate::Gpu;

impl Gpu {
    pub(crate) fn new(name: String, vendor: &str, backend: &str, index: u32) -> Self {
        Self {
            name,
            index,
            vendor: vendor.into(),
            backend: backend.into(),
            total: None,
            free: None,
            used: None,
            utilization: None,
            temperature: None,
            thermal_limit: None,
            fan: None,
            watts: None,
            driver: None,
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    pub(crate) fn dedicated(&mut self, total: Option<u64>, used: Option<u64>) {
        self.total = total.filter(|&bytes| bytes > 0);
        self.used = used;
        self.free = self
            .total
            .zip(used)
            .and_then(|(all, used)| all.checked_sub(used));
    }

    pub(crate) fn checked(mut self) -> Self {
        self.total = self.total.filter(|&bytes| bytes > 0);
        if let Some(total) = self.total {
            self.free = self.free.filter(|&free| free <= total);
            self.used = self.used.filter(|&used| used <= total);
            if self
                .free
                .zip(self.used)
                .is_some_and(|(free, used)| free > total - used)
            {
                self.free = None;
                self.used = None;
            }
        }
        let percent = |value: &f64| (0.0..=100.0).contains(value);
        self.utilization = self.utilization.filter(percent);
        // NVML reports the requested percent of a noise-limited speed.
        // Values above 100 are valid, unlike utilization percentages.
        self.fan = self.fan.filter(|v| {
            if self.vendor == "nvidia" && self.backend == "cuda" {
                v.is_finite() && *v >= 0. && *v < f64::from(u32::MAX)
            } else {
                percent(v)
            }
        });
        self.temperature = self.temperature.filter(|t| (-50.0..=200.0).contains(t));
        self.thermal_limit = self.thermal_limit.filter(|t| (1.0..=200.0).contains(t));
        self.watts = self.watts.filter(|w| w.is_finite() && *w >= 0.0);
        self
    }
}

#[cfg(any(windows, target_os = "linux"))]
pub(crate) struct Adapter {
    pub gpu: Gpu,
    /// PCI product code for reconciling sources, never a unique identifier.
    pub product: Option<u16>,
}

#[cfg(any(windows, target_os = "linux"))]
pub(super) fn combine(primary: Vec<Adapter>, others: Vec<Adapter>) -> Vec<Gpu> {
    // NVML and the OS can both list an NVIDIA board. Match one-to-one
    // across sources only, preserving identical boards within one source.
    let mut matched = vec![false; primary.len()];
    let mut extra = Vec::new();
    for adapter in others {
        let position = primary.iter().enumerate().position(|(i, nvidia)| {
            !matched[i]
                && adapter.gpu.vendor == nvidia.gpu.vendor
                && match (adapter.product, nvidia.product) {
                    (Some(left), Some(right)) => left == right,
                    _ => adapter.gpu.name.eq_ignore_ascii_case(&nvidia.gpu.name),
                }
        });
        if let Some(i) = position {
            matched[i] = true;
        } else {
            extra.push(adapter);
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    primary
        .into_iter()
        .chain(extra)
        .map(|mut item| {
            while !seen.insert(item.gpu.index) {
                item.gpu.index = item.gpu.index.wrapping_add(1);
            }
            item.gpu.checked()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn reconciles_sources_without_pooling_or_collapsing_identical_cards() {
        let card = |vendor: &str, idx: u32, code: u16, total: u64| {
            let mut gpu = Gpu::new(format!("GPU {idx}"), vendor, "vulkan", idx);
            gpu.total = Some(total);
            Adapter {
                gpu,
                product: Some(code),
            }
        };
        let gpus = combine(
            vec![card("nvidia", 0, 1, 12), card("nvidia", 1, 2, 8)],
            vec![
                card("nvidia", 4, 2, 8),
                card("nvidia", 5, 1, 12),
                card("nvidia", 6, 1, 12),
                card("amd", 0, 1, 16),
            ],
        );
        assert_eq!(
            gpus.iter().map(|g| g.total.unwrap()).collect::<Vec<_>>(),
            [12, 8, 12, 16]
        );
        assert_eq!(
            gpus.iter().map(|g| g.index).collect::<Vec<_>>(),
            [0, 1, 6, 2]
        );
        assert!(combine(vec![], vec![]).is_empty());
    }

    #[test]
    fn nvml_can_request_more_than_the_noise_limit() {
        let mut gpu = Gpu::new("GPU".into(), "nvidia", "cuda", 0);
        gpu.fan = Some(105.);
        gpu.utilization = Some(105.);
        let card = gpu.checked();
        assert_eq!(card.fan, Some(105.));
        assert!(card.utilization.is_none());
    }

    #[test]
    fn missing_and_zero_have_distinct_json_representations() {
        let mut gpu = Gpu::new("GPU".into(), "intel", "vulkan", 0);
        gpu.utilization = Some(0.0);
        gpu.fan = Some(f64::NAN);
        gpu.total = Some(8192);
        gpu.used = Some(8193);
        gpu.thermal_limit = Some(0.0);
        let json = serde_json::to_value(gpu.checked()).unwrap();
        assert!(json["used"].is_null() && json["fan"].is_null() && json["free"].is_null());
        assert!(json.get("thermalLimit").unwrap().is_null());
        assert_eq!(json["utilization"], 0.0);
        let mut gpu: Gpu = serde_json::from_value(json).unwrap();
        assert!(!crate::host::busy(&[], &[gpu.clone()]));
        gpu.utilization = Some(70.0);
        assert!(crate::host::busy(&[], &[gpu]));
    }
}
