use crate::process;
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

mod header;
pub(crate) use header::{check_layout, file_type};

#[derive(Debug, Serialize)]
pub struct Model {
    pub name: String,
    pub bytes: u64,
    pub shards: usize,
    pub version: u32,
    #[serde(skip)]
    pub files: Vec<PathBuf>,
}

pub fn basename(value: &str) -> Result<String> {
    let leaf = value.rsplit(['/', '\\']).next().unwrap_or_default();
    ensure!(
        leaf.len() <= 512
            && leaf.len() > 5
            && leaf.to_ascii_lowercase().ends_with(".gguf")
            && !leaf.contains([':', '\0'])
            && !leaf.chars().any(char::is_control),
        "expected a GGUF filename"
    );
    Ok(leaf.to_owned())
}

pub(crate) fn parts(path: &Path) -> Result<Vec<PathBuf>> {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .context("model name must be UTF-8")?;
    if let Some((base, count)) = stem.rsplit_once("-of-")
        && let Some((prefix, index)) = base.rsplit_once('-')
        && !index.is_empty()
        && index.bytes().all(|c| c.is_ascii_digit())
        && !count.is_empty()
        && count.bytes().all(|c| c.is_ascii_digit())
    {
        ensure!(
            index == "00001" && count.len() == 5,
            "select shard 00001 and use standard five-digit GGUF shard names"
        );
        let n: usize = count.parse()?;
        ensure!((1..=1024).contains(&n), "unsupported GGUF shard count");
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .context("missing GGUF extension")?;
        return Ok((1..=n)
            .map(|i| path.with_file_name(format!("{prefix}-{i:05}-of-{count}.{ext}")))
            .collect());
    }
    Ok(vec![path.to_owned()])
}

pub fn inspect(path: &Path) -> Result<Model> {
    let leaf = path
        .file_name()
        .and_then(|s| s.to_str())
        .context("missing model filename")?;
    let name = basename(leaf)?;
    ensure!(name == leaf, "unsupported model filename");
    let files = parts(path)?;
    let mut bytes = 0u64;
    let mut version = 0;
    for (i, file) in files.iter().enumerate() {
        check_header(file, &mut bytes, &mut version).with_context(|| {
            format!("invalid or missing GGUF shard {} of {}", i + 1, files.len())
        })?;
    }
    Ok(Model {
        name,
        bytes,
        shards: files.len(),
        version,
        files,
    })
}

fn check_header(path: &Path, bytes: &mut u64, version: &mut u32) -> Result<()> {
    ensure!(path.is_file(), "expected a regular file");
    let mut file = File::open(path)?;
    let mut h = [0u8; 24];
    file.read_exact(&mut h)?;
    ensure!(&h[..4] == b"GGUF", "expected GGUF magic header");
    let v = u32::from_le_bytes(h[4..8].try_into()?);
    ensure!(
        matches!(v, 2 | 3) && (*version == 0 || *version == v),
        "unsupported or mixed GGUF versions (expected little-endian v2/v3)"
    );
    let tensors = u64::from_le_bytes(h[8..16].try_into()?);
    let keys = u64::from_le_bytes(h[16..24].try_into()?);
    let len = file.metadata()?.len();
    ensure!(
        tensors > 0 && tensors <= (len - 24) / 24 && keys <= (len - 24) / 13,
        "implausible tensor or metadata counts"
    );
    *version = v;
    *bytes = bytes
        .checked_add(len)
        .context("aggregate GGUF size overflow")?;
    Ok(())
}

impl Model {
    pub fn hashes(&self) -> Result<Vec<String>> {
        let mut block = vec![0; 1024 * 1024];
        self.files
            .iter()
            .map(|file| {
                let mut input = File::open(file)?;
                let mut digest = Sha256::new();
                loop {
                    process::check_cancel()?;
                    let count = input.read(&mut block)?;
                    if count == 0 {
                        break;
                    }
                    digest.update(&block[..count]);
                }
                Ok(format!("{:x}", digest.finalize()))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_layout() {
        let paths = parts(Path::new("a-b-00001-of-00002.gguf")).unwrap();
        assert_eq!(paths[1], Path::new("a-b-00002-of-00002.gguf"));
        assert!(parts(Path::new("a-00002-of-00002.gguf")).is_err());
        assert!(parts(Path::new("a-00001-of-99999.gguf")).is_err());
        assert_eq!(parts(Path::new("a-of-many.gguf")).unwrap().len(), 1);
    }
    #[test]
    fn removes_both_path_styles() {
        assert_eq!(basename(r"C:\Users\private\foo.gguf").unwrap(), "foo.gguf");
        assert_eq!(basename("/tmp/private/foo.gguf").unwrap(), "foo.gguf");
        assert!(basename("artifact.bin").is_err());
    }
}
