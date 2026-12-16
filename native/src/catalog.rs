use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    pub as_of: String,
    pub models: Vec<Variant>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Variant {
    pub id: String,
    pub title: String,
    pub family: String,
    pub quant: String,
    pub repo: String,
    pub source: String,
    pub license: String,
    pub revision: String,
    pub updated: String,
    pub layers: u32,
    pub kv_bytes: u64,
    pub architecture: String,
    pub experts: u32,
    pub files: Vec<Part>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Part {
    pub source: String,
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}

pub(crate) fn segment(s: &str) -> bool {
    let stem = s.split('.').next().unwrap_or_default().to_ascii_uppercase();
    !s.is_empty()
        && s.len() <= 170
        && !s.starts_with(['.', '-'])
        && !s.ends_with('.')
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !(stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        && matches!(Path::new(s).components().next(), Some(Component::Normal(_)))
}

pub(crate) fn digest(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl Catalog {
    pub fn bundled() -> Result<Self> {
        Self::parse(include_str!("../data/models.json"))
    }

    pub fn parse(json: &str) -> Result<Self> {
        let cat: Self = serde_json::from_str(json)?;
        cat.validate()?;
        Ok(cat)
    }

    pub(crate) fn validate(&self) -> Result<()> {
        let cat = self;
        let mut ids = HashSet::new();
        let mut identities = HashSet::new();
        let date = &time::format_description::well_known::Rfc3339;
        time::OffsetDateTime::parse(&cat.as_of, date)?;
        ensure!(
            (1..=5000).contains(&cat.models.len()),
            "empty or oversized catalog"
        );
        for m in &cat.models {
            ensure!(
                segment(&m.id)
                    && m.id.len() <= 30
                    && !m.id.starts_with('_')
                    && m.id.bytes().all(|b| b.is_ascii_lowercase()
                        || b.is_ascii_digit()
                        || b"_-".contains(&b))
                    && ids.insert(&m.id),
                "invalid or duplicate ID"
            );
            time::OffsetDateTime::parse(&m.updated, date)?;
            for repo in [&m.repo, &m.source] {
                ensure!(
                    repo.split('/').count() == 2 && repo.split('/').all(segment),
                    "invalid publisher"
                );
            }
            ensure!(
                (1..=998).contains(&m.layers) && (1..=8_388_608).contains(&m.kv_bytes),
                "invalid memory layout"
            );
            ensure!(
                digest(&m.revision, 40)
                    && display_text(&m.title, 80)
                    && segment(&m.quant)
                    && m.quant.len() <= 30
                    && segment(&m.architecture)
                    && m.architecture.len() <= 64
                    && display_text(&m.license, 60)
                    && m.experts <= 65536,
                "incomplete model identity"
            );
            ensure!(
                matches!(m.family.as_str(), "chat" | "code"),
                "unsupported task"
            );
            ensure!((1..=128).contains(&m.files.len()), "missing shards");
            let expected = crate::model::parts(Path::new(&m.files[0].name))?;
            ensure!(
                expected
                    .iter()
                    .map(|p| p.as_path())
                    .eq(m.files.iter().map(|f| Path::new(&f.name))),
                "The ordered file list must cover every shard loaded by llama.cpp."
            );
            let mut names = HashSet::new();
            let mut parts = HashSet::new();
            for f in &m.files {
                ensure!(
                    segment(&f.name)
                        && f.name.ends_with(".gguf")
                        && names.insert(f.name.to_ascii_lowercase()),
                    "unsafe filename"
                );
                ensure!(
                    f.source.len() <= 512
                        && f.source.split('/').all(segment)
                        && f.source.ends_with(".gguf"),
                    "invalid origin"
                );
                ensure!(
                    digest(&f.sha256, 64)
                        && parts.insert(&f.sha256)
                        && (24..=2_000_000_000_000).contains(&f.bytes),
                    "invalid file identity"
                );
            }
            ensure!(identities.insert(m.identity()), "duplicate file set");
        }
        ensure!(
            cat.models.iter().any(|m| m.family == "chat"),
            "missing chat setup"
        );
        Bindings::default().record(self)
    }

    pub fn get(&self, id: &str) -> Result<&Variant> {
        self.models
            .iter()
            .find(|m| m.id == id)
            .ok_or_else(|| anyhow::anyhow!("This file is absent from the current catalog."))
    }
}

/// A filename and byte count can identify a file during a cheap folder
/// scan. A URL pins one object. Do not let either refer to conflicting
/// digests, even after a catalog entry has been retired.
#[derive(Serialize, Deserialize, Default)]
pub(crate) struct Bindings(HashMap<String, String>);

impl Bindings {
    fn pin(&mut self, key: String, value: String) -> Result<()> {
        ensure!(
            self.0.get(&key).is_none_or(|old| old == &value),
            "The catalog assigned a different file to a known name, source or ID."
        );
        self.0.insert(key, value);
        Ok(())
    }

    pub(crate) fn record(&mut self, catalog: &Catalog) -> Result<()> {
        for model in &catalog.models {
            self.pin(format!("identity/{}", model.identity()), model.id.clone())?;
            self.pin(
                format!("id/{}", model.id.to_ascii_lowercase()),
                format!(
                    "{}:{}:{}:{}",
                    model.id,
                    model.source,
                    model.quant,
                    model.identity()
                ),
            )?;
            for part in &model.files {
                self.pin(
                    format!("file/{}/{}", part.name.to_ascii_lowercase(), part.bytes),
                    part.sha256.clone(),
                )?;
                self.pin(model.url(part), part.sha256.clone())?;
                self.pin(part.sha256.clone(), part.bytes.to_string())?;
            }
        }
        Ok(())
    }
}

pub(crate) fn display_text(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.trim() == s
        && s.chars().count() <= max
        && !s.chars().any(|c| {
            c.is_control()
                || matches!(c,
            '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{feff}')
        })
}

impl Variant {
    pub fn identity(&self) -> String {
        self.files
            .iter()
            .map(|f| f.sha256.as_str())
            .collect::<Vec<_>>()
            .join(".")
    }

    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|p| p.bytes).sum()
    }

    pub fn url(&self, part: &Part) -> String {
        format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            self.repo, self.revision, part.source
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_catalog_is_valid_and_includes_both_real_artifacts() {
        let c = Catalog::bundled().unwrap();
        assert_eq!(c.get("q4-35").unwrap().bytes(), 37_298_401_760);
        assert_eq!(c.get("q35-9").unwrap().bytes(), 5_680_522_464);
    }
    #[test]
    fn only_safe_pinned_distinct_files_enter_the_picker() {
        let mut c = Catalog::bundled().unwrap();
        c.models.push(c.models[0].clone());
        assert!(Catalog::parse(&serde_json::to_string(&c).unwrap()).is_err());
        c.models.pop();
        c.models[0].files[0].name = "../model.gguf".into();
        assert!(Catalog::parse(&serde_json::to_string(&c).unwrap()).is_err());
    }
}
