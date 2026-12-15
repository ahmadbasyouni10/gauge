//! Only catalogued data files are discoverable. Code must pass separate runtime verification.
use crate::{
    catalog::{Catalog, Part, Variant},
    history::LinkedFolders,
};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{HashMap, HashSet},
    env,
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
};

mod staging;
mod workspace;
pub(crate) use staging::{Prepared, VerifiedParts};
pub(crate) use workspace::recover;

#[derive(Debug)]
pub(crate) struct ModelMismatch;

impl std::fmt::Display for ModelMismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(
            "This copy failed the file size or published hash check. Gauge kept the file and stopped. \
             Choose another model folder in Setup details or run gauge link FOLDER.",
        )
    }
}

impl std::error::Error for ModelMismatch {}

pub fn app_dir() -> Result<PathBuf> {
    let path = match env::var_os("GAUGE_HOME").filter(|p| !p.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => dirs::data_local_dir()
            .context("Cannot find local application data.")?
            .join("Gauge"),
    };
    ensure!(path.is_absolute(), "Use an absolute Gauge data directory.");
    fs::create_dir_all(&path).context("Cannot create the local Gauge folder.")?;
    recover(&path, None);
    Ok(path)
}

#[derive(Debug, Clone)]
pub struct Library {
    pub root: PathBuf,
    pub locations: Vec<PathBuf>,
    found: HashMap<String, Vec<Source>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Access {
    Direct,
    Link,
    Copy,
}

#[derive(Debug, Clone)]
struct Source {
    path: PathBuf,
    access: Access,
}

fn copy_bytes(parts: &[Source], model: &Variant) -> u64 {
    parts
        .iter()
        .zip(&model.files)
        .filter(|(file, _)| file.access == Access::Copy)
        .map(|(_, part)| part.bytes)
        .sum()
}

/// Recognize a complete set in one layout. Never fill a gap with a shard
/// from another snapshot, a loose file or an incomplete download.
fn discover(root: &Path, dir: &Path, model: &Variant) -> Option<Vec<Source>> {
    if dir
        .file_name()
        .is_some_and(|n| n.to_string_lossy().starts_with(workspace::PREFIX))
    {
        return None;
    }
    let find = |name: fn(&Part) -> String, stage: bool| {
        let mut parts = model
            .files
            .iter()
            .map(|part| {
                let path = dir.join(name(part));
                if !exact_file(&path, part.bytes) {
                    return None;
                }
                let access = if !stage {
                    Access::Direct
                } else if staging::link_candidate(root, &path) {
                    Access::Link
                } else {
                    Access::Copy
                };
                Some(Source { path, access })
            })
            .collect::<Option<Vec<_>>>()?;
        if stage
            && (staging::needs_copy(root, &parts.first()?.path)
                || env::var_os("GAUGE_COPY_SPLITS").as_deref() == Some(OsStr::new("1")))
        {
            for part in &mut parts {
                part.access = Access::Copy;
            }
        }
        Some(parts)
    };
    let split = model.files.len() > 1;
    find(|part| part.name.clone(), false)
        .or_else(|| {
            if split && model.files.iter().any(|p| p.source != p.name) {
                find(|part| part.source.clone(), true)
            } else {
                None
            }
        })
        .or_else(|| find(|part| part.sha256.clone(), split))
        .or_else(|| find(|part| format!("sha256-{}", part.sha256), split))
}

fn exact_file(path: &Path, bytes: u64) -> bool {
    path.metadata()
        .is_ok_and(|meta| meta.is_file() && meta.len() == bytes)
}

fn children(root: &Path, limit: usize) -> Vec<PathBuf> {
    let Ok(dir) = root.read_dir() else {
        return vec![];
    };
    dir.take(limit)
        .flatten()
        .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
        .map(|d| d.path())
        .collect()
}

impl Library {
    pub fn scan(root: &Path, linked: &LinkedFolders, catalog: &Catalog) -> Self {
        let mut dirs = vec![root.join("models")];
        if let Some(folder) = env::var_os("GAUGE_LIBRARY")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            dirs.push(folder);
        }
        if let Ok(exe) = env::current_exe() {
            for p in exe.ancestors().skip(1).take(2) {
                dirs.push(p.join("LocalAI"));
            }
        }
        let mut bases = Vec::new();
        if let Some(home) = dirs::home_dir() {
            dirs.push(home.join("Downloads").join("LocalAI"));
            bases.push(home.join(".lmstudio/models"));
            bases.push(home.join(".cache/lm-studio/models"));
            bases.push(home.join(".cache/huggingface/hub"));
            bases.push(home.join(".ollama/models/blobs"));
        }
        for (name, child) in [
            ("HF_HOME", "hub"),
            ("HF_HUB_CACHE", ""),
            ("OLLAMA_MODELS", "blobs"),
        ] {
            if let Some(dir) = env::var_os(name)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
            {
                bases.push(dir.join(child));
            }
        }
        Self::from_sources(root, linked, dirs, &bases, catalog)
    }

    pub(crate) fn from_dirs(
        root: &Path,
        dirs: Vec<PathBuf>,
        caches: &[PathBuf],
        catalog: &Catalog,
    ) -> Self {
        Self::from_sources(root, &LinkedFolders::default(), dirs, caches, catalog)
    }

    fn from_sources(
        root: &Path,
        links: &LinkedFolders,
        mut dirs: Vec<PathBuf>,
        caches: &[PathBuf],
        catalog: &Catalog,
    ) -> Self {
        let owned = root.join("models");
        let mut found = HashMap::new();
        let mut seen = HashSet::new();
        let mut fresh = |p: &PathBuf| p.is_dir() && seen.insert(p.clone());

        // A chosen folder and its immediate children are one preference.
        // Keep the newest complete set even when it needs temporary staging.
        // The worker still verifies every hash before use.
        let linked = &links.models;
        for dir in linked {
            let mut group = vec![dir.clone()];
            group.extend(children(dir, 128));
            group.retain(&mut fresh);
            for m in &catalog.models {
                if found.contains_key(&m.id) {
                    continue;
                }
                let exact = (dir == &owned).then(|| owned.join(&m.id));
                if let Some(parts) = exact
                    .iter()
                    .chain(&group)
                    .find_map(|p| discover(root, p, m))
                {
                    found.insert(m.id.clone(), parts);
                }
            }
        }

        let mut locations = dirs.clone();
        let include_owned = locations.contains(&owned) && !linked.contains(&owned);
        for dir in &locations {
            if !linked.contains(dir) {
                dirs.extend(children(dir, 128));
            }
        }
        dirs.retain(fresh);
        // A model choice must not move a new runtime ahead of existing ones.
        for dir in &links.runtimes {
            if !locations.contains(dir) {
                locations.push(dir.clone());
            }
        }
        for m in &catalog.models {
            if found.contains_key(&m.id) {
                continue;
            }
            let mut candidates = Vec::new();
            if include_owned {
                // Gauge knows its own destinations, including those beyond
                // the bounded scan of unrelated user folders.
                candidates.push(owned.join(&m.id));
            }
            candidates.extend_from_slice(&dirs);
            for base in caches {
                candidates.push(base.join(&m.repo));
                let hf = base.join(format!("models--{}", m.repo.replace('/', "--")));
                candidates.push(hf.join("snapshots").join(&m.revision));
                candidates.push(hf.join("blobs"));
                candidates.push(base.clone());
            }
            let mut best = u64::MAX;
            for dir in candidates {
                let Some(parts) = discover(root, &dir, m) else {
                    continue;
                };
                if parts.iter().all(|p| p.access == Access::Direct) {
                    found.insert(m.id.clone(), parts);
                    break;
                }
                let cost = copy_bytes(&parts, m);
                if cost < best {
                    best = cost;
                    found.insert(m.id.clone(), parts);
                }
            }
        }
        Self {
            root: root.to_owned(),
            locations,
            found,
        }
    }

    /// Count complete, recognizable file sets without a full drive search.
    pub fn count_folder(root: &Path, folder: &Path, catalog: &Catalog) -> usize {
        Self::matching_sets(root, folder, catalog, None)
    }

    /// Match the requested variant before remembering a replacement folder.
    /// Presence here never bypasses the SHA-256 checks before loading.
    pub fn matching_sets(
        root: &Path,
        folder: &Path,
        catalog: &Catalog,
        identity: Option<&str>,
    ) -> usize {
        let candidates = Self::from_dirs(root, vec![folder.to_path_buf()], &[], catalog);
        match identity {
            None => candidates.found.len(),
            Some(wanted) => catalog
                .models
                .iter()
                .filter(|m| candidates.installed(m) && m.identity() == wanted)
                .count(),
        }
    }

    pub fn installed(&self, m: &Variant) -> bool {
        self.found.contains_key(&m.id)
    }

    pub(crate) fn local_copy_bytes(&self, m: &Variant) -> u64 {
        self.found
            .get(&m.id)
            .map_or(0, |parts| copy_bytes(parts, m))
    }

    pub fn paths(&self, m: &Variant) -> Vec<PathBuf> {
        if let Some(parts) = self.found.get(&m.id) {
            return parts.iter().map(|file| file.path.clone()).collect();
        }
        let dir = self.root.join("models").join(&m.id);
        m.files.iter().map(|part| dir.join(&part.name)).collect()
    }
}

#[cfg(test)]
mod split_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_blob_and_requires_every_split() {
        let tmp = tempfile::tempdir().unwrap();
        let cat = Catalog::bundled().unwrap();
        let mut small = cat.get("q35-9").unwrap().clone();
        let mut split = cat.get("q4-35").unwrap().clone();
        let cache = tmp.path().join("材料 library");
        fs::create_dir_all(&cache).unwrap();
        for f in small.files.iter_mut().chain(split.files.iter_mut()) {
            f.bytes = 24
        }
        fs::write(
            cache.join(format!("sha256-{}", small.files[0].sha256)),
            [0; 24],
        )
        .unwrap();
        fs::write(cache.join(&split.files[0].name), [0; 24]).unwrap();
        let cat = Catalog {
            as_of: cat.as_of,
            models: vec![small.clone(), split.clone()],
        };
        let scan = || Library::from_dirs(tmp.path(), vec![], std::slice::from_ref(&cache), &cat);
        assert!(scan().installed(&small));
        assert!(!scan().installed(&split));
        fs::write(cache.join(&split.files[1].name), [0; 24]).unwrap();
        assert!(scan().installed(&split));
        assert_eq!(scan().paths(&split).len(), 2);
    }
}
