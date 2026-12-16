use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path};
use std::sync::LazyLock;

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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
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
    fn packaged() -> Result<&'static Self> {
        static DATA: LazyLock<serde_json::Result<Catalog>> =
            LazyLock::new(|| serde_json::from_str(include_str!("../data/models.json")));
        DATA.as_ref()
            .map_err(|err| anyhow::anyhow!(err.to_string()))
    }

    pub fn bundled() -> Result<Self> {
        let cat = Self::packaged()?;
        cat.validate_published()?;
        Ok(cat.clone())
    }

    pub fn parse(json: &str) -> Result<Self> {
        let cat: Self = serde_json::from_str(json)?;
        cat.validate_published()?;
        Ok(cat)
    }

    // A local catalog can describe staged files. Accepting a published
    // catalog also grants authority to map remote paths to loader slots.
    pub(crate) fn validate_published(&self) -> Result<()> {
        self.validate()?;
        for model in &self.models {
            model.validate_origins()?;
        }
        Ok(())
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
    // Every reviewed part keeps its full digest here even if a later
    // review removes its ID. Only reviews seen by this profile are known.
    pub(crate) fn has_reviewed_part(&self, files: &[Part]) -> bool {
        files.iter().any(|part| self.0.contains_key(&part.sha256))
    }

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
            for (index, part) in model.files.iter().enumerate() {
                // The first loader name fixes the other local paths. Changing
                // it would hide a complete download under the previous name.
                if index == 0 {
                    self.pin(format!("loader/{}", model.id), part.name.clone())?;
                }
                self.pin(
                    format!("slot/{}", part.sha256),
                    format!("{index}/{}", model.files.len()),
                )?;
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
    fn validate_origins(&self) -> Result<()> {
        let expected = crate::model::parts(Path::new(&self.files[0].source))?;
        ensure!(
            expected.len() == self.files.len(),
            "The publisher’s first file does not match the shard count."
        );
        if expected
            .iter()
            .zip(&self.files)
            .all(|(path, part)| path == Path::new(&part.source))
        {
            return Ok(());
        }
        // Some publishers store an auxiliary shard under a separate name.
        // Accept that mapping only for the exact bytes and order we ship.
        ensure!(
            Catalog::packaged()?
                .models
                .iter()
                .any(|m| m.repo == self.repo && m.files == self.files),
            "The publisher’s files do not form a reviewed split."
        );
        Ok(())
    }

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

    #[test]
    fn a_new_id_cannot_reverse_shards_under_the_correct_local_names() -> Result<()> {
        let mut catalog = Catalog::bundled()?;
        let split = catalog.models.iter_mut().find(|v| v.id == "q4-35").unwrap();
        split.id = "reordered".into();
        let names: Vec<_> = split.files.iter().map(|f| f.name.clone()).collect();
        split.files.reverse();
        for (part, name) in split.files.iter_mut().zip(names) {
            part.name = name;
        }
        assert!(catalog.validate_published().is_err());
        Ok(())
    }

    #[test]
    fn split_origins_need_a_complete_layout_or_an_exact_packaged_exception() -> Result<()> {
        let mut catalog = Catalog::bundled()?;
        let model = catalog.models.iter_mut().find(|m| m.id == "q4-35").unwrap();
        model.revision = "4".repeat(40);
        let mut regular = model.clone();
        for (i, part) in regular.files.iter_mut().enumerate() {
            part.source = format!("weights/file-{:05}-of-00002.gguf", i + 1);
        }
        catalog.validate_published()?;
        catalog.models = vec![regular.clone()];
        catalog.validate_published()?;
        for origin in [
            "weights/file-00002-of-00003.gguf",
            "weights/file-00001-of-00002.gguf",
            "weights/other-00002-of-00002.gguf",
            "other/file-00002-of-00002.gguf",
            "weights/other.gguf",
        ] {
            catalog.models[0].files[1].source = origin.into();
            assert!(catalog.validate_published().is_err(), "{origin}");
        }
        catalog.models[0].files.truncate(1);
        catalog.models[0].files[0].name = "single.gguf".into();
        assert!(catalog.validate_published().is_err());
        Ok(())
    }

    #[test]
    fn the_same_id_must_keep_its_local_name_and_digests_keep_their_positions() -> Result<()> {
        let before = Catalog::bundled()?;
        let mut renamed = before.get("q35-9")?.clone();
        renamed.files[0].name = "replacement.gguf".into();
        let mut reordered = before.get("q4-35")?.clone();
        reordered.id = "changed".into();
        reordered.revision = "2".repeat(40);
        reordered.files.reverse();
        for (i, part) in reordered.files.iter_mut().enumerate() {
            part.name = format!("model-{:05}-of-00002.gguf", i + 1);
            part.source = part.name.clone();
        }
        for variant in [renamed, reordered] {
            let next = Catalog {
                as_of: before.as_of.clone(),
                models: vec![variant],
            };
            next.validate_published()?;
            let mut bindings = Bindings::default();
            bindings.record(&before)?;
            assert!(bindings.record(&next).is_err());
        }
        Ok(())
    }
}
