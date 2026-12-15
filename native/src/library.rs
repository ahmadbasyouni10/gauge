//! Only catalogued data files are discoverable. Code must pass separate runtime verification.
use crate::catalog::{Catalog, Variant};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
};

pub fn app_dir() -> Result<PathBuf> {
    let path = match env::var_os("GAUGE_HOME").filter(|p| !p.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => dirs::data_local_dir()
            .context("Cannot find local application data.")?
            .join("Gauge"),
    };
    ensure!(path.is_absolute(), "Use an absolute Gauge data directory.");
    fs::create_dir_all(&path).context("Cannot create the local Gauge folder.")?;
    Ok(path)
}

#[derive(Debug, Clone)]
pub struct Library {
    pub root: PathBuf,
    pub locations: Vec<PathBuf>,
    found: HashMap<String, PathBuf>,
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
    pub fn scan(root: &Path, linked: &[PathBuf], catalog: &Catalog) -> Self {
        let mut dirs = vec![root.join("models")];
        dirs.extend(linked.iter().cloned());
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
        Self::from_dirs(root, dirs, &bases, catalog)
    }

    pub(crate) fn from_dirs(
        root: &Path,
        mut dirs: Vec<PathBuf>,
        caches: &[PathBuf],
        catalog: &Catalog,
    ) -> Self {
        let locations = dirs.clone();
        for dir in &locations {
            dirs.extend(children(dir, 128));
        }
        let mut seen = HashSet::new();
        dirs.retain(|p| p.is_dir() && seen.insert(p.to_path_buf()));
        let mut found = HashMap::new();
        for m in &catalog.models {
            let mut candidates = dirs.clone();
            for base in caches {
                candidates.push(base.join(&m.repo));
                let hf = base.join(format!("models--{}", m.repo.replace('/', "--")));
                candidates.push(hf.join("snapshots").join(&m.revision));
                candidates.push(hf.join("blobs"));
                candidates.push(base.clone());
            }
            let first = &m.files[0];
            for dir in candidates {
                let mut path = dir.join(&first.name);
                if m.files.len() == 1 {
                    if let Some(file) = [
                        path.clone(),
                        dir.join(&first.sha256),
                        dir.join(format!("sha256-{}", first.sha256)),
                    ]
                    .into_iter()
                    .find(|p| exact_file(p, first.bytes))
                    {
                        path = file;
                    } else {
                        continue;
                    }
                } else if !m
                    .files
                    .iter()
                    .all(|part| exact_file(&dir.join(&part.name), part.bytes))
                {
                    continue;
                }
                found.insert(m.id.clone(), path);
                break;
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
        Self::from_dirs(root, vec![folder.to_path_buf()], &[], catalog)
            .found
            .len()
    }

    pub fn installed(&self, m: &Variant) -> bool {
        self.found.contains_key(&m.id)
    }

    pub fn paths(&self, m: &Variant) -> Vec<PathBuf> {
        let first = self
            .found
            .get(&m.id)
            .cloned()
            .unwrap_or_else(|| self.root.join("models").join(&m.id).join(&m.files[0].name));
        let mut files = vec![first.clone()];
        files.extend(
            m.files
                .iter()
                .skip(1)
                .map(|f| first.with_file_name(&f.name)),
        );
        files
    }
}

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
