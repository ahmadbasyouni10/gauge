use crate::plan::{self, Home, MIB, Setup};
use anyhow::{Result, ensure};
use gauge_sensors::Machine;
use serde::{Deserialize, Serialize};

/// A study or an explicitly approved edit can use mapped experts above the
/// conservative fully resident estimate. This says nothing about speed.
pub(super) fn mapped(h: &Home) -> bool {
    let s = &h.setup;
    s.model.experts > 0
        && s.cpu_experts > 0
        && s.layers > 0
        && matches!(s.blocked.as_deref(), Some("gpu" | "memory"))
}

/// The model and its engine are both on disk.
pub(super) fn ready(s: &Setup) -> bool {
    s.installed && !s.runtime_id.is_empty() && s.model_bytes + s.runtime_bytes == 0
}

pub(super) fn admit(h: &Home, allow_mapped: bool, working_set_mib: Option<u32>) -> Result<()> {
    let s = &h.setup;
    let m = &h.machine;
    ensure!(
        !m.unavailable && m.apps_known && !m.busy,
        "A game, high graphics use or a missing reading prevents a fair comparison."
    );
    ensure!(
        !m.apps
            .iter()
            .any(|v| matches!(v.as_str(), "inference" | "streaming" | "rendering")),
        "Another inference, streaming or rendering app is open. Wait for it to finish."
    );
    ensure!(
        s.threads <= m.threads,
        "The requested thread count exceeds this host."
    );
    ensure!(
        ready(s),
        "Test this model on Home first. That installs what Coding needs."
    );
    // Studies and edit requests have no separate local-copy consent.
    ensure!(
        s.local_copy_bytes == 0,
        "Coding needs the split model in one folder with numbered filenames. Link that folder to avoid a temporary copy."
    );
    let Some(available) = m.disk_available else {
        anyhow::bail!("Gauge couldn’t read the free space on the drive where it saves tests.");
    };
    ensure!(
        available >= 128 * MIB,
        "Keep at least 128 MiB free on the drive where Gauge saves tests."
    );
    if let Some(cap) = working_set_mib {
        let required = (u64::from(cap) + 2048) * MIB;
        ensure!(
            m.ram_available
                .is_some_and(|free| free <= m.ram_total && free >= required),
            "Free at least {:.1} GiB of RAM for the server and 2 GiB of headroom.",
            required as f64 / (1024 * MIB) as f64
        );
    }
    if let Some(reason) = s.blocked.as_deref() {
        ensure!(
            mapped(h) && allow_mapped,
            "This placement exceeds the normal admission limits ({reason})."
        );
        let free = s
            .gpu
            .as_deref()
            .and_then(|name| plan::reading(m, name, &s.backend))
            .and_then(|g| g.free);
        let workspace = s.context_memory.device() + 768 * MIB + s.reserve_gpu;
        ensure!(
            !m.unified
                && free.is_some_and(|n| n > workspace)
                && m.ram_available
                    .is_some_and(|n| n > s.reserve_ram + s.context_memory.host() + 512 * MIB
                        && n <= m.ram_total),
            "Insufficient known memory for the engine workspace."
        );
    }
    Ok(())
}

pub(super) fn match_host(first: &Machine, m: &Machine, setup: &Setup) -> Result<()> {
    ensure!(
        !m.unavailable
            && first.apps_known
            && m.apps_known
            && first.cpu == m.cpu
            && first.ram_total == m.ram_total
            && first.unified == m.unified
            && first.threads == m.threads
            && first.apps == m.apps,
        "The computer or foreground app categories changed. Discard this comparison."
    );
    if let Some(name) = &setup.gpu {
        let device = plan::reading(m, name, &setup.backend);
        let initial = plan::reading(first, name, &setup.backend);
        ensure!(
            device.is_some()
                && initial.is_some()
                && device.map(|g| (g.total, &g.driver)) == initial.map(|g| (g.total, &g.driver)),
            "The selected GPU or driver changed. Discard this comparison."
        );
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub id: String,
    pub round: u32,
    pub started_at: u64,
    pub ended_at: u64,
    pub startup_ms: u64,
    pub layers: Option<u32>,
    pub total_layers: Option<u32>,
    pub host_buffer_mib: Option<f64>,
    pub gpu_buffer_mib: Option<f64>,
    pub samples: u32,
    pub missed: u32,
    pub start_ram_available: u64,
    pub min_ram_available: u64,
    pub start_vram_used: Option<u64>,
    pub peak_vram_used: Option<u64>,
    pub max_temperature: Option<f64>,
}

impl Block {
    pub fn new(m: &Machine, s: &Setup, round: u32) -> Result<Self> {
        let ram = m
            .ram_available
            .ok_or_else(|| anyhow::anyhow!("No RAM reading."))?;
        let gpu = s
            .gpu
            .as_deref()
            .and_then(|name| plan::reading(m, name, &s.backend));
        let vram = gpu.and_then(|g| g.used);
        Ok(Self {
            id: s.model.id.clone(),
            round,
            started_at: m.at,
            ended_at: m.at,
            startup_ms: 0,
            layers: None,
            total_layers: None,
            host_buffer_mib: None,
            gpu_buffer_mib: None,
            samples: 1,
            missed: 0,
            start_ram_available: ram,
            min_ram_available: ram,
            start_vram_used: vram,
            peak_vram_used: vram,
            max_temperature: gpu.and_then(|g| g.temperature),
        })
    }

    pub fn observe(&mut self, first: &Machine, m: &Machine, s: &Setup) -> Result<()> {
        ensure!(
            m.unavailable || m.apps.iter().any(|app| app == "inference"),
            "The running server was absent from the process sample."
        );
        self.observe_loading(first, m, s)
    }

    /// Before readiness the owned process might not be visible yet. Ignore
    /// its category when present, retaining any second engine or other app.
    pub(super) fn observe_loading(
        &mut self,
        first: &Machine,
        m: &Machine,
        s: &Setup,
    ) -> Result<()> {
        if m.unavailable {
            self.missed += 1;
            ensure!(
                self.missed < 3,
                "Too many missing sensor readings during the coding study."
            );
            return Ok(());
        }
        let mut desktop = m.clone();
        desktop.apps.retain(|app| app != "inference");
        match_host(first, &desktop, s)?;
        ensure!(m.at >= self.ended_at, "The system clock changed.");
        self.ended_at = m.at;
        self.samples += 1;
        if let Some(ram) = m.ram_available {
            self.min_ram_available = self.min_ram_available.min(ram);
            ensure!(ram > 256 * MIB, "RAM is nearly exhausted.");
        }
        if let Some(g) = s
            .gpu
            .as_deref()
            .and_then(|name| plan::reading(m, name, &s.backend))
        {
            if let Some(used) = g.used {
                self.peak_vram_used = Some(self.peak_vram_used.unwrap_or(0).max(used))
            }
            if let Some(temp) = g.temperature {
                self.max_temperature = Some(self.max_temperature.map_or(temp, |n| n.max(temp)));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{catalog::Catalog, plan::Choices};

    fn fixture() -> (Machine, Setup) {
        let data: serde_json::Value =
            serde_json::from_str(include_str!("../../../desktop/spec/recorded-splits.json"))
                .unwrap();
        let mut host: Machine = serde_json::from_value(data["machine"].clone()).unwrap();
        host.apps = vec!["browser".into()];
        host.apps_known = true;
        let cat = Catalog::bundled().unwrap();
        let setup = plan::placement(&host, cat.get("q35-9").unwrap(), &Choices::default(), None);
        (host, setup)
    }

    #[test]
    fn missing_disk_readings_are_distinct_from_low_space() {
        let mut h = plan::simulate("cpu", &Choices::default()).unwrap();
        h.setup.model_bytes = 0;
        h.setup.installed = true;
        h.setup.blocked = None;
        h.machine.apps_known = true;
        h.machine.disk_available = None;
        let error = admit(&h, false, None).unwrap_err();
        assert!(error.to_string().contains("couldn’t read"));
        h.machine.disk_available = Some(128 * MIB - 1);
        let error = admit(&h, false, None).unwrap_err();
        assert!(error.to_string().contains("128 MiB"));
        h.machine.disk_available = Some(128 * MIB);
        assert!(admit(&h, false, None).is_ok());
    }

    #[test]
    fn coding_cannot_silently_copy_shards_across_volumes() {
        let mut h = plan::simulate("cpu", &Choices::default()).unwrap();
        h.setup.model_bytes = 0;
        h.setup.installed = true;
        h.setup.blocked = None;
        h.machine.disk_available = Some(1024 * MIB);
        h.machine.apps_known = true;
        assert!(admit(&h, false, None).is_ok());
        h.setup.local_copy_bytes = 256 * MIB;
        let error = admit(&h, true, None).unwrap_err();
        assert!(error.to_string().contains("temporary copy"));
    }

    #[test]
    fn loading_tracks_memory_and_competitors_even_before_process_discovery() {
        let (host, setup) = fixture();
        let mut block = Block::new(&host, &setup, 1).unwrap();
        let mut loading = host.clone();
        loading.at += 1;
        loading.ram_available = Some(512 * MIB);
        block.observe_loading(&host, &loading, &setup).unwrap();
        assert_eq!(block.samples, 2);
        assert_eq!(block.ended_at, loading.at);
        assert_eq!(block.min_ram_available, 512 * MIB);
        assert!(block.observe(&host, &loading, &setup).is_err());
        for app in ["game", "streaming", "rendering"] {
            let mut changed = loading.clone();
            changed.apps.push(app.into());
            assert!(block.observe_loading(&host, &changed, &setup).is_err());
        }
        loading.ram_available = Some(256 * MIB);
        assert!(block.observe_loading(&host, &loading, &setup).is_err());
        loading.ram_available = host.ram_available;
        loading.apps.push("inference".into());
        block.observe_loading(&host, &loading, &setup).unwrap();
        loading.apps.push("another inference app".into());
        assert!(block.observe_loading(&host, &loading, &setup).is_err());
    }

    #[test]
    fn admission_stops_for_a_new_game_second_engine_or_memory_pressure() {
        let (host, setup) = fixture();
        let mut live = host.clone();
        let mut b = Block::new(&host, &setup, 1).unwrap();
        assert!(b.observe(&host, &live, &setup).is_err());
        live.apps.push("inference".into());
        live.busy = true; // Our own server can saturate the GPU.
        live.at += 1;
        b.observe(&host, &live, &setup).unwrap();
        for app in ["game", "another inference app", "rendering"] {
            let mut changed = live.clone();
            changed.apps.push(app.into());
            assert!(b.observe(&host, &changed, &setup).is_err());
        }
        let mut missing = live.clone();
        missing.unavailable = true;
        b.observe(&host, &missing, &setup).unwrap();
        b.observe(&host, &missing, &setup).unwrap();
        assert!(b.observe(&host, &missing, &setup).is_err());
        live.ram_available = Some(256 * MIB);
        assert!(b.observe(&host, &live, &setup).is_err());
    }
}
