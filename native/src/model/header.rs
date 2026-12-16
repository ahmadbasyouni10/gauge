//! Check the declared layout of an additional precision after SHA-256 verification.
//! Tensor contents and whether the model loads remain the engine's responsibility.
use crate::catalog::Variant;
use anyhow::{Context, Result, bail, ensure};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufRead, BufReader, Read, Take},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

// general.file_type uses llama_ftype. A tensor's ggml_type has different codes.
// https://github.com/ggml-org/llama.cpp/blob/b13171/include/llama.h#L108-L141
pub fn file_type(quant: &str) -> Option<u32> {
    Some(match quant {
        "F16" => 1,
        "Q4_0" => 2,
        "Q4_1" => 3,
        "Q8_0" => 7,
        "Q5_0" => 8,
        "Q5_1" => 9,
        "Q2_K" => 10,
        "Q3_K_S" => 11,
        "Q3_K_M" => 12,
        "Q3_K_L" => 13,
        "Q4_K_S" => 14,
        "Q4_K_M" => 15,
        "Q5_K_S" => 16,
        "Q5_K_M" => 17,
        "Q6_K" => 18,
        "BF16" => 32,
        _ => return None,
    })
}

// Keep the same scan and array limits as tools/catalog/layout.mjs. Bound the
// duplicate-key set and its backing storage independently of the file's counts.
const MAX_HEADER: u64 = 32 * 1024 * 1024;
const MAX_KEYS: usize = 1024;
const INVALID: &str = "The GGUF metadata is incomplete or exceeds the scan limit.";
const SPLIT: &str = "Choose a complete GGUF model in one file.";
const PRECISION: &str = "The GGUF precision does not match the selected file.";
const MODEL: &str = "Choose a GGUF model file. Adapters and projectors cannot run alone.";
const ARCH: &str = "The GGUF file cannot confirm the reviewed architecture.";
const LAYERS: &str = "The GGUF file cannot confirm the reviewed layer count.";
const EXPERTS: &str = "The GGUF file cannot confirm the reviewed expert count.";
const WINDOW: &str = "The GGUF file cannot confirm the requested context length.";

struct Header<'a, R> {
    input: Take<R>,
    cancel: &'a AtomicBool,
}

impl<R: BufRead> Header<'_, R> {
    fn read<const N: usize>(&mut self) -> Result<[u8; N]> {
        ensure!(!self.cancel.load(Ordering::Acquire), "Cancelled.");
        let mut bytes = [0; N];
        self.input.read_exact(&mut bytes).context(INVALID)?;
        Ok(bytes)
    }

    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.read()?))
    }

    fn u64(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.read()?))
    }

    fn label<'a>(&mut self, storage: &mut &'a mut [u8]) -> Result<&'a str> {
        let n = self.u64()?;
        ensure!((1..=256).contains(&n), "Invalid GGUF label length.");
        let bytes = storage.split_off_mut(..n as usize).context(INVALID)?;
        self.input.read_exact(bytes).context(INVALID)?;
        ensure!(
            bytes.iter().all(u8::is_ascii_graphic),
            "Invalid GGUF label."
        );
        Ok(std::str::from_utf8(bytes)?)
    }

    fn skip(&mut self, mut bytes: u64) -> Result<()> {
        ensure!(bytes <= self.input.limit(), INVALID);
        while bytes > 0 {
            ensure!(!self.cancel.load(Ordering::Acquire), "Cancelled.");
            let buffer = self.input.fill_buf().context(INVALID)?;
            let n = buffer.len().min(bytes as usize);
            ensure!(n > 0, INVALID);
            self.input.consume(n);
            bytes -= n as u64;
        }
        Ok(())
    }

    // https://github.com/ggml-org/llama.cpp/blob/b13171/ggml/include/gguf.h#L1-L65
    fn skip_value(&mut self, kind: u32) -> Result<()> {
        let (kind, count) = if kind == 9 {
            (self.u32()?, self.u64()?)
        } else {
            (kind, 1)
        };
        ensure!(count <= 2_000_000, "The GGUF metadata array is too large.");
        let width = match kind {
            0 | 1 | 7 => 1,
            2 | 3 => 2,
            4..=6 => 4,
            10..=12 => 8,
            8 => {
                for _ in 0..count {
                    let bytes = self.u64()?;
                    self.skip(bytes)?;
                }
                return Ok(());
            }
            _ => bail!("Unsupported GGUF metadata type."),
        };
        self.skip(count * width)
    }
}

pub fn check_layout(path: &Path, model: &Variant, context: u32, cancel: &AtomicBool) -> Result<()> {
    ensure!(!cancel.load(Ordering::Acquire), "Cancelled.");
    ensure!(model.files.len() == 1, SPLIT);
    let precision = file_type(&model.quant).context("Unsupported GGUF precision.")?;
    let file = File::open(path).context("Cannot open the verified model file.")?;
    let meta = file
        .metadata()
        .context("Cannot check the model file size.")?;
    ensure!(
        meta.is_file() && meta.len() == model.bytes(),
        "The verified model file changed."
    );
    let mut h = Header {
        input: BufReader::new(file.take(MAX_HEADER)).take(meta.len()),
        cancel,
    };
    ensure!(
        h.read::<4>()? == *b"GGUF" && matches!(h.u32()?, 2 | 3),
        "Choose a little-endian GGUF v2 or v3 file."
    );
    let tensors = h.u64()?;
    let keys = h.u64()?;
    ensure!(
        (1..=100_000).contains(&tensors) && (1..=MAX_KEYS as u64).contains(&keys),
        "Invalid GGUF tensor or metadata count."
    );
    // Reserve at least the fixed fields of every tensor descriptor and some data.
    let available = meta.len().saturating_sub(24 + 24 * tensors + 1);
    ensure!(keys * 14 <= available, INVALID);
    h.input.set_limit(available.min(MAX_HEADER - 24));

    let blocks = format!("{}.block_count", model.architecture);
    let experts = format!("{}.expert_count", model.architecture);
    let window = format!("{}.context_length", model.architecture);
    let mut labels = &mut vec![0; 64 * 1024][..];
    let mut seen = HashSet::with_capacity(MAX_KEYS);
    // Match the scalar types used by the pinned writer, including UINT32
    // for context length and block count and UINT16 for the split index.
    // https://github.com/ggml-org/llama.cpp/blob/b13171/gguf-py/gguf/gguf_writer.py
    for _ in 0..keys {
        let key = h.label(&mut labels)?;
        ensure!(seen.insert(key), "Repeated GGUF metadata key.");
        let kind = h.u32()?;
        match key {
            "general.type" => ensure!(kind == 8 && h.label(&mut labels)? == "model", MODEL),
            "general.architecture" => ensure!(
                kind == 8 && h.label(&mut labels)? == model.architecture,
                ARCH
            ),
            "general.file_type" => ensure!(kind == 4 && h.u32()? == precision, PRECISION),
            "general.alignment" => {
                let alignment = h.u32()?;
                ensure!(
                    kind == 4 && (8..=4096).contains(&alignment) && alignment.is_power_of_two(),
                    "Unsupported GGUF tensor alignment."
                );
            }
            k if k == blocks => ensure!(kind == 4 && h.u32()? == model.layers, LAYERS),
            k if k == experts => ensure!(kind == 4 && h.u32()? == model.experts, EXPERTS),
            k if k == window => ensure!(kind == 4 && h.u32()? >= context.max(1), WINDOW),
            "split.no" => ensure!(kind == 2 && u16::from_le_bytes(h.read()?) == 0, SPLIT),
            // llama-gguf-split writes zero on merge, retaining the tensor total.
            // https://github.com/ggml-org/llama.cpp/blob/b13171/tools/gguf-split/gguf-split.cpp#L469-L487
            "split.count" => ensure!(kind == 2 && u16::from_le_bytes(h.read()?) <= 1, SPLIT),
            "split.tensors.count" => ensure!(
                kind == 5 && i32::from_le_bytes(h.read()?) == tensors as i32,
                SPLIT
            ),
            k if k.starts_with("split.") => bail!(SPLIT),
            k if k.starts_with("adapter.") || k.starts_with("clip.") => bail!(MODEL),
            _ => h.skip_value(kind)?,
        }
    }
    let split = seen.contains("split.count");
    ensure!(
        seen.contains("split.no") == split && seen.contains("split.tensors.count") == split,
        SPLIT
    );
    ensure!(seen.contains("general.type"), MODEL);
    ensure!(seen.contains("general.file_type"), PRECISION);
    ensure!(seen.contains("general.architecture"), ARCH);
    ensure!(seen.contains(blocks.as_str()), LAYERS);
    ensure!(seen.contains(window.as_str()), WINDOW);
    ensure!(
        model.experts == 0 || seen.contains(experts.as_str()),
        EXPERTS
    );
    ensure!(!cancel.load(Ordering::Acquire), "Cancelled.");
    Ok(())
}

#[cfg(test)]
mod tests;
