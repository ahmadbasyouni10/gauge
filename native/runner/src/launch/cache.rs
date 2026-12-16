//! b13171 can build several cache groups in one context. Each group prints
//! one row per backing device, followed by its independently rounded total.
use super::{CacheBuffers, Notice, hundredths, is_device};

#[derive(Default, PartialEq)]
enum Stage {
    #[default]
    Before,
    Placed,
    Constructing,
    Loading,
    Sent,
    Invalid,
}

#[derive(Default)]
pub(super) struct Capture {
    stage: Stage,
    layers: u32,
    kv: Groups,
    recurrent: Groups,
}

#[derive(Default)]
struct Groups {
    open: CacheBuffers,
    sum: CacheBuffers,
    declared: bool,
    invalid: bool,
}

impl Capture {
    pub(super) fn discard(&mut self) -> Option<Notice> {
        // The model's metadata before placement can contain long lines.
        let clear = self.stage == Stage::Sent;
        if self.stage != Stage::Before {
            self.stage = Stage::Invalid;
        }
        clear.then_some(Notice::CacheBuffers(None, None))
    }

    pub(super) fn observe(
        &mut self,
        line: &str,
        selected: &str,
        event: Option<&Notice>,
    ) -> Option<Notice> {
        if line.starts_with("load_tensors: offloaded ") {
            if self.stage != Stage::Before {
                return self.discard();
            }
            self.stage = Stage::Invalid;
            if let Some(Notice::Placement(gpu, total)) = event
                && *gpu > 0
                && (is_device(selected, "CUDA") || is_device(selected, "Vulkan"))
            {
                self.stage = Stage::Placed;
                self.layers = *total;
            }
            return None;
        }
        if matches!(self.stage, Stage::Before | Stage::Invalid) {
            return None;
        }
        if line == "llama_context: constructing llama_context" {
            if self.stage != Stage::Placed {
                return self.discard();
            }
            self.stage = Stage::Constructing;
            return None;
        }
        if line.starts_with("llama_context:") && line.contains("output buffer size") {
            if !matches!(self.stage, Stage::Placed | Stage::Constructing) {
                return self.discard();
            }
            self.stage = Stage::Loading;
            return None;
        }
        if let Some(row) = line.strip_prefix("sched_reserve:")
            && row.contains("compute buffer size")
        {
            if !compute(row, selected) {
                return self.discard();
            }
            if self.stage == Stage::Sent {
                return None;
            }
            let kv = self.kv.finish();
            let recurrent = self.recurrent.finish();
            if kv.is_none() && recurrent.is_none() {
                return self.discard();
            }
            self.stage = Stage::Sent;
            return Some(Notice::CacheBuffers(kv, recurrent));
        }
        if line.starts_with("llama_kv_cache_iswa: creating ") {
            if self.stage == Stage::Sent {
                return self.discard();
            }
            self.stage = Stage::Loading;
            self.kv.invalid |= self.kv.pending();
            self.kv.declared = true;
            return None;
        }
        let (groups, kind, row) = if let Some(row) = line.strip_prefix("llama_kv_cache:") {
            (&mut self.kv, "KV", row.trim())
        } else {
            let row = line.strip_prefix("llama_memory_recurrent:")?;
            (&mut self.recurrent, "RS", row.trim())
        };
        if !row.starts_with("size") && !row.contains("buffer") {
            return None;
        }
        if self.stage == Stage::Sent {
            return self.discard();
        }
        self.stage = Stage::Loading;
        if !groups.invalid && groups.read(row, kind, selected, self.layers).is_none() {
            groups.invalid = true;
        }
        None
    }
}

fn compute(row: &str, selected: &str) -> bool {
    let Some((name, size)) = row.trim().split_once(" compute buffer size =") else {
        return false;
    };
    (name == selected
        || name == "CPU"
        || name == "CUDA_Host" && selected.starts_with("CUDA")
        || name == "Vulkan_Host" && selected.starts_with("Vulkan"))
        && size
            .trim()
            .strip_suffix(" MiB")
            .and_then(hundredths)
            .is_some()
}

impl Groups {
    fn pending(&self) -> bool {
        self.declared || self.open != CacheBuffers::default()
    }

    fn finish(&self) -> Option<CacheBuffers> {
        (!self.invalid && !self.pending() && self.sum != CacheBuffers::default())
            .then_some(self.sum)
    }

    fn read(&mut self, row: &str, kind: &str, selected: &str, layers: u32) -> Option<()> {
        if let Some(summary) = row.strip_prefix("size =") {
            let total = aggregate(summary, kind, layers)?;
            let sum = self
                .open
                .host
                .unwrap_or(0)
                .checked_add(self.open.device.unwrap_or(0))?;
            // Two rounded rows can differ by one hundredth from their
            // rounded combined size. A single row must match exactly.
            let split = self.open.host.is_some() && self.open.device.is_some();
            if sum == 0 || sum.abs_diff(total) > u32::from(split) {
                return None;
            }
            for (side, row) in [
                (&mut self.sum.host, self.open.host),
                (&mut self.sum.device, self.open.device),
            ] {
                if let Some(n) = row {
                    *side = Some(side.unwrap_or(0).checked_add(n)?);
                }
            }
            self.open = CacheBuffers::default();
            self.declared = false;
            return Some(());
        }
        let fields: Vec<_> = row.split_ascii_whitespace().collect();
        let [name, label, "buffer", "size", "=", amount, "MiB"] = fields.as_slice() else {
            return None;
        };
        let side = match *name {
            "CPU" => &mut self.open.host,
            id if id == selected => &mut self.open.device,
            _ => return None,
        };
        let n = u32::try_from(hundredths(amount)?).ok()?;
        if *label != kind || n == 0 || side.is_some() {
            return None;
        }
        *side = Some(n);
        Some(())
    }
}

fn aggregate(summary: &str, kind: &str, layers: u32) -> Option<u32> {
    let (total, detail) = summary.trim().split_once(" MiB (")?;
    let total = u32::try_from(hundredths(total)?).ok()?;
    let (shape, parts) = detail.split_once("), ")?;
    let shape: Vec<_> = shape.split_ascii_whitespace().collect();
    let [cells, "cells,", count, "layers,", slots @ ..] = shape.as_slice() else {
        return None;
    };
    if !cells
        .bytes()
        .chain(count.bytes())
        .all(|b| b.is_ascii_digit())
        || !(1..=1_048_576).contains(&cells.parse::<u32>().ok()?)
        || !(1..=layers).contains(&count.parse::<u32>().ok()?)
    {
        return None;
    }
    let parts: Vec<_> = parts.split_ascii_whitespace().collect();
    let sum = match (kind, slots, parts.as_slice()) {
        ("KV", ["1/1", "seqs"], ["K", k, a, "MiB,", "V", v, b, "MiB"])
            if k == v && matches!(*k, "(f16):" | "(bf16):" | "(q8_0):" | "(q4_0):") =>
        {
            hundredths(a)? + hundredths(b)?
        }
        (
            "RS",
            ["1", "seqs", "0", "rs_seq"],
            [
                "R",
                "(f32):",
                a,
                "MiB,",
                "S",
                "(f32):",
                b,
                "MiB,",
                "P",
                "(f32):",
                c,
                "MiB",
            ],
        ) if *cells == "1" => hundredths(a)? + hundredths(b)? + hundredths(c)?,
        _ => return None,
    };
    (total > 0 && sum > 0 && sum.abs_diff(u64::from(total)) <= 1).then_some(total)
}

#[cfg(test)]
mod tests {
    use super::super::{Diagnostics, Event};
    use super::CacheBuffers;
    use std::{cell::Cell, sync::mpsc};

    // Selected b13171 rows, 4,096 tokens, 16/33 layers on the card.
    const START: &str = "load_tensors: offloaded 16/33 layers to GPU";
    const CONTEXT: &str = "llama_context: constructing llama_context";
    const HOST: &str = "llama_kv_cache:        CPU KV buffer size =    64.00 MiB";
    const GPU: &str = "llama_kv_cache:      CUDA0 KV buffer size =    64.00 MiB";
    const KV: &str = "llama_kv_cache: size =  128.00 MiB (  4096 cells,   8 layers,  1/1 seqs), K (f16):   64.00 MiB, V (f16):   64.00 MiB";
    const RS_HOST: &str = "llama_memory_recurrent:        CPU RS buffer size =    27.22 MiB";
    const RS_GPU: &str = "llama_memory_recurrent:      CUDA0 RS buffer size =    23.03 MiB";
    const RS: &str = "llama_memory_recurrent: size =   50.25 MiB (     1 cells,  32 layers,  1 seqs  0 rs_seq), R (f32):    2.25 MiB, S (f32):   48.00 MiB, P (f32):    0.00 MiB";
    const END: &str = "sched_reserve:      CUDA0 compute buffer size =   132.01 MiB";
    const SPLIT: Option<CacheBuffers> = Some(CacheBuffers {
        host: Some(6400),
        device: Some(6400),
    });
    const STATE: Option<CacheBuffers> = Some(CacheBuffers {
        host: Some(2722),
        device: Some(2303),
    });

    fn read(selected: &str, rows: &[&str]) -> (Option<CacheBuffers>, Option<CacheBuffers>) {
        let (tx, rx) = mpsc::sync_channel(32);
        Diagnostics::drain(rows.join("\r\n").as_bytes(), selected, tx);
        let saved = Cell::new((None, None));
        Diagnostics(rx)
            .poll(&|event| match event {
                Event::Placement { .. } => saved.set((None, None)),
                Event::CacheBuffers { kv, recurrent } => saved.set((kv, recurrent)),
                _ => (),
            })
            .unwrap();
        saved.get()
    }

    #[test]
    fn captures_separate_buffers_on_the_exact_selected_device() {
        for selected in ["CUDA0", "CUDA3", "Vulkan2"] {
            let gpu = GPU.replace("CUDA0", selected);
            let rs_gpu = RS_GPU.replace("CUDA0", selected);
            let end = END.replace("CUDA0", selected);
            let rows = [START, CONTEXT, HOST, &gpu, KV, RS_HOST, &rs_gpu, RS, &end];
            assert_eq!(read(selected, &rows), (SPLIT, STATE));
            for other in ["none", "MTL0", "CUDA2", "Vulkan0"] {
                assert_eq!(read(other, &rows), (None, None));
            }
        }
        for (side, row) in [("host", HOST), ("device", GPU)] {
            let only = row.replace("64.00", "128.00");
            let measured = read("CUDA0", &[START, CONTEXT, &only, KV, END]);
            assert_eq!(
                measured,
                (
                    Some(CacheBuffers {
                        host: (side == "host").then_some(12800),
                        device: (side == "device").then_some(12800),
                    }),
                    None
                )
            );
        }
    }

    #[test]
    fn sums_all_groups_without_substituting_a_partial_total() {
        // Gemma 4 E4B at step 20. The sliding group has only a CPU row.
        let rows = [
            "load_tensors: offloaded 20/43 layers to GPU",
            CONTEXT,
            "llama_kv_cache_iswa: creating non-SWA KV cache, size = 4096 cells",
            "llama_kv_cache:        CPU KV buffer size =    48.00 MiB",
            "llama_kv_cache:      CUDA0 KV buffer size =    16.00 MiB",
            "llama_kv_cache: size =   64.00 MiB (  4096 cells,   4 layers,  1/1 seqs), K (f16):   32.00 MiB, V (f16):   32.00 MiB",
            "llama_kv_cache_iswa: creating     SWA KV cache, size = 1024 cells",
            "llama_kv_cache:        CPU KV buffer size =    40.00 MiB",
            "llama_kv_cache: size =   40.00 MiB (  1024 cells,  20 layers,  1/1 seqs), K (f16):   20.00 MiB, V (f16):   20.00 MiB",
            END,
        ];
        assert_eq!(
            read("CUDA0", &rows),
            (
                Some(CacheBuffers {
                    host: Some(8800),
                    device: Some(1600)
                }),
                None
            )
        );
        for i in [3, 4, 5, 7, 8, 9] {
            let mut missing = rows;
            missing[i] = "";
            assert_eq!(read("CUDA0", &missing), (None, None));
        }
    }

    #[test]
    fn conflicting_or_malformed_rows_invalidate_their_kind() {
        for bad in [
            GPU.replace("CUDA0", "CUDA1"),
            GPU.replace("CUDA0", "redacted"),
            GPU.replace("CUDA0", "CPU"),
            GPU.replace("MiB", "MB"),
            GPU.replace("64.00", "NaN"),
            GPU.replace("64.00", "+64.00"),
            GPU.replace("64.00", "64.0"),
            GPU.replace("64.00", "64.02"),
            GPU.replace("64.00", "42949672.96"),
        ] {
            assert_eq!(
                read("CUDA0", &[START, HOST, &bad, KV, RS_HOST, RS_GPU, RS, END]),
                (None, STATE)
            );
        }
        for bad in [
            KV.replace("128.00", "128.02"),
            KV.replace("64.00", "63.98"),
            KV.replace("1/1", "1/2"),
            KV.replace("8 layers", "0 layers"),
            KV.replace("MiB", "MB"),
        ] {
            assert_eq!(read("CUDA0", &[START, HOST, GPU, &bad, END]), (None, None));
        }
        assert_eq!(
            read("CUDA0", &[START, HOST, GPU, KV, RS_HOST, RS, END]),
            (SPLIT, None)
        );
    }

    #[test]
    fn keeps_rounded_rows_even_when_their_sum_is_one_hundredth_short() {
        // Qwen3.5 2B at step 12. The total rounds to 19.27 MiB.
        let rows = [
            "load_tensors: offloaded 12/25 layers to GPU",
            CONTEXT,
            "llama_memory_recurrent:        CPU RS buffer size =    10.70 MiB",
            "llama_memory_recurrent:      CUDA0 RS buffer size =     8.56 MiB",
            "llama_memory_recurrent: size =   19.27 MiB (     1 cells,  24 layers,  1 seqs  0 rs_seq), R (f32):    1.27 MiB, S (f32):   18.00 MiB, P (f32):    0.00 MiB",
            END,
        ];
        let actual = read("CUDA0", &rows).1.unwrap();
        assert_eq!(actual.host, Some(1070));
        assert_eq!(actual.device, Some(856));
    }

    #[test]
    fn a_second_context_or_interrupted_report_never_survives() {
        let long = "x".repeat(4096);
        let cpu = START.replace("16/33", "0/33");
        let malformed = START.replace("16/33", "+16/33");
        let unknown = END.replace("CUDA0", "CUDA1");
        let output = "llama_context:  CUDA_Host  output buffer size =     0.95 MiB";
        for rows in [
            vec![HOST, GPU, KV, END],
            vec![&cpu, HOST, GPU, KV, END],
            vec![&malformed, HOST, GPU, KV, END],
            vec![START, HOST, GPU, KV],
            vec![START, HOST, GPU, END],
            vec![START, HOST, HOST, GPU, KV, END],
            vec![START, HOST, GPU, &long, KV, END],
            vec![START, CONTEXT, CONTEXT, HOST, GPU, KV, END],
            vec![START, output, HOST, GPU, KV, output, HOST, GPU, KV, END],
            vec![START, HOST, GPU, KV, CONTEXT, END],
            vec![START, HOST, GPU, KV, END, CONTEXT, HOST, GPU, KV, END],
            vec![START, HOST, GPU, KV, END, START, HOST, GPU, KV, END],
            vec![START, HOST, GPU, KV, END, HOST],
            vec![START, HOST, GPU, KV, END, &unknown],
        ] {
            assert_eq!(read("CUDA0", &rows), (None, None));
        }
    }
}
