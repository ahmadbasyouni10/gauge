//! An edit reuses one observed placement. A new quote, every launch check
//! and the actual loader must agree with that same selection.
use super::{Block, Catalog, Home, Pick, Receipt, Recipe, conditions};
use crate::{
    coding::Row,
    coding_advice,
    history::studies::Report,
    plan::{self, MIB},
};
use anyhow::{Context, Result, ensure};

#[derive(Clone, Copy)]
pub(super) struct Measured<'a> {
    pub report: &'a Report,
    pub receipt: &'a Receipt,
    pub row: &'a Row,
}

impl Measured<'_> {
    pub fn recipe(self) -> Recipe {
        Recipe {
            context: self.report.study.context,
            threads: self.receipt.threads,
            models: vec![Pick {
                id: self.row.model_id.clone(),
                gpu_layers: self.row.layers,
                cpu_experts: self.row.cpu_experts,
            }],
            rounds: 1,
            tasks: vec![],
            clients: vec![self.row.client.id.clone()],
        }
    }

    pub fn verify(self, h: &Home, catalog: &Catalog) -> Result<()> {
        let advice = coding_advice::advise(self.report, &h.machine, catalog);
        ensure!(
            advice
                .pick
                .is_some_and(|i| std::ptr::eq(self.row, &self.report.study.rows[i])),
            "The recommendation changed. Check the comparison again."
        );
        let s = &h.setup;
        ensure!(
            s.model.identity() == self.row.identity
                && s.model.id == self.row.model_id
                && s.runtime_id == self.receipt.build
                && s.backend == self.receipt.backend
                && s.gpu == self.receipt.gpu
                && s.threads == self.receipt.threads
                && s.context == self.report.study.context
                && s.cache == self.report.study.cache
                && s.layers == self.row.layers
                && s.cpu_experts == self.row.cpu_experts,
            "The measured file, runtime or graphics device is unavailable."
        );
        if conditions::mapped(h) {
            self.mapped_memory(h)?;
        }
        Ok(())
    }

    fn mapped_memory(self, h: &Home) -> Result<()> {
        let s = &h.setup;
        let device = s
            .gpu
            .as_deref()
            .and_then(|name| plan::reading(&h.machine, name, &s.backend));
        let free = device
            .and_then(|g| g.free.zip(g.total))
            .filter(|(free, total)| free <= total)
            .context("Could not read the graphics memory available for this edit.")?
            .0;
        let kv = u64::from(s.context) * s.model.kv_bytes;
        let mut required = 0;
        let mut host = 0;
        for b in self.receipt.blocks.iter().filter(|b| b.id == s.model.id) {
            required = required.max(device_budget(b, kv, s.reserve_gpu)?);
            host = host.max(b.start_ram_available.saturating_sub(b.min_ram_available));
        }
        ensure!(
            required > 0 && free >= required,
            "This setup needs about {:.1} GiB of free graphics memory including headroom.",
            required as f64 / (1024 * MIB) as f64
        );
        // A process working set already holds part of the observed growth.
        // Keep the larger bound, never add the same allocation twice.
        ensure!(
            h.machine
                .ram_available
                .is_some_and(|n| n >= host.saturating_add(s.reserve_ram)),
            "Free more system memory. The previous run used about {:.1} GiB above its starting level.",
            host as f64 / (1024 * MIB) as f64
        );
        Ok(())
    }

    pub fn placement(self, current: &Block) -> Result<()> {
        for prior in self.receipt.blocks.iter().filter(|b| b.id == current.id) {
            ensure!(
                observed_same(prior, current),
                "The loader reported a different placement. No snippet was sent."
            );
        }
        Ok(())
    }
}

fn observed_same(a: &Block, b: &Block) -> bool {
    a.layers == b.layers && a.total_layers == b.total_layers && a.gpu_buffer_mib == b.gpu_buffer_mib
}

// The process limit covers host pages. GPU buffers live outside that limit.
// Round up the loader's MiB and also honor any larger observed peak delta.
fn device_budget(b: &Block, kv: u64, reserve: u64) -> Result<u64> {
    let weights = b
        .gpu_buffer_mib
        .filter(|n| n.is_finite() && *n > 0.0)
        .context("No measured device buffer size is available for this placement.")?;
    let observed = b
        .peak_vram_used
        .zip(b.start_vram_used)
        .map_or(0, |(peak, start)| peak.saturating_sub(start));
    let workspace = (weights.ceil() as u64)
        .saturating_mul(MIB)
        .saturating_add(kv)
        .saturating_add(768 * MIB);
    Ok(observed.max(workspace).saturating_add(reserve))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn observation() -> Block {
        Block {
            id: "moe".into(),
            round: 1,
            started_at: 1,
            ended_at: 2,
            startup_ms: 1,
            layers: Some(42),
            total_layers: Some(42),
            host_buffer_mib: None,
            gpu_buffer_mib: Some(5311.4),
            samples: 1,
            missed: 0,
            start_ram_available: 0,
            min_ram_available: 0,
            start_vram_used: Some(1200 * MIB),
            peak_vram_used: Some(7200 * MIB),
            max_temperature: None,
        }
    }

    #[test]
    fn a_mapped_model_still_needs_its_gpu_buffers() {
        let mut b = observation();
        let budget = |b: &Block| device_budget(b, 352 * MIB, 768 * MIB);
        assert_eq!(budget(&b).unwrap(), (5312 + 352 + 768 + 768) * MIB);
        b.peak_vram_used = Some(9400 * MIB);
        assert_eq!(budget(&b).unwrap(), (9400 - 1200 + 768) * MIB);
        for n in [None, Some(0.0), Some(f64::NAN)] {
            b.gpu_buffer_mib = n;
            assert!(budget(&b).is_err());
        }
    }

    #[test]
    fn a_different_layer_count_or_device_allocation_cancels_the_edit() {
        let old = observation();
        let mut new = observation();
        assert!(observed_same(&old, &new));
        new.layers = Some(41);
        new.total_layers = Some(41);
        assert!(!observed_same(&old, &new));
        new = observation();
        new.gpu_buffer_mib = None;
        assert!(!observed_same(&old, &new));
    }
}
