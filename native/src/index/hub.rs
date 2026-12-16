//! A Hub observation describes published files. It carries no download or runtime authority.
use crate::{
    catalog::{Part, digest, segment},
    model,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

const MAX_GROUPS: usize = 128;
const MAX_PARTS: usize = 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HubFiles {
    pub repo: String,
    pub revision: String,
    pub updated: String,
    pub source: Option<String>,
    pub architecture: Option<String>,
    pub license: Option<String>,
    pub files: Vec<HubFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HubFile {
    pub quant: String,
    pub files: Vec<Part>,
}

// Read only fields with a defined use. In particular, gguf.totalFileSize may
// describe another precision or a sidecar in the same repository.
#[derive(Deserialize)]
struct Response {
    id: String,
    #[serde(rename = "modelId")]
    model_id: Option<String>,
    sha: String,
    #[serde(rename = "lastModified")]
    last_modified: String,
    private: bool,
    disabled: bool,
    gated: bool,
    pipeline_tag: Option<String>,
    tags: Vec<String>,
    #[serde(rename = "cardData")]
    card: Option<Card>,
    gguf: Option<Gguf>,
    siblings: Vec<Blob>,
}

#[derive(Deserialize, Default)]
struct Card {
    base_model: Option<Labels>,
    license: Option<Labels>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Labels {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct Gguf {
    architecture: Option<String>,
}

#[derive(Deserialize)]
struct Blob {
    rfilename: String,
    size: Option<u64>,
    lfs: Option<Lfs>,
}

#[derive(Deserialize)]
struct Lfs {
    size: Option<u64>,
    sha256: Option<String>,
}

fn valid_repo(s: &str) -> bool {
    super::repo(s)
        && !s.contains("..")
        && !s.contains("--")
        && s.split('/')
            .all(|c| c.len() <= 96 && !c.ends_with('-') && segment(c))
}

fn license(s: &str) -> bool {
    (1..=60).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_+".contains(&b))
}

fn architecture(s: &str) -> bool {
    s.len() <= 64 && segment(s) && s.as_bytes()[0].is_ascii_alphanumeric()
}

fn agreed(card: Option<Labels>, tags: &[String], prefix: &str) -> Option<String> {
    let listed = match card {
        Some(Labels::One(value)) => vec![value],
        Some(Labels::Many(values)) => values,
        None => vec![],
    };
    let tagged = tags.iter().filter_map(|s| s.strip_prefix(prefix)).map(|s| {
        if prefix == "base_model:" {
            s.strip_prefix("quantized:").unwrap_or(s)
        } else {
            s
        }
    });
    let mut values = listed.iter().map(String::as_str).chain(tagged);
    let first = values.next()?;
    values.all(|v| v == first).then(|| first.to_owned())
}

fn text_task(s: &str) -> bool {
    matches!(
        s,
        "text-generation" | "image-text-to-text" | "conversational"
    )
}

fn sidecar(s: &str) -> bool {
    matches!(
        s,
        "PROJECTOR" | "PROJECTORS" | "ADAPTER" | "ADAPTERS" | "LORA" | "LORAS"
    ) || s.starts_with("MMPROJ")
}

fn sidecar_repo(repo: &str) -> bool {
    repo.split_once('/').is_some_and(|(_, name)| {
        name.to_ascii_uppercase()
            .split(['-', '_', '.'])
            .any(sidecar)
    })
}

fn auxiliary(path: &str) -> bool {
    path.split(['-', '_', '.', '/']).any(|s| {
        sidecar(s)
            || matches!(
                s,
                "VISION" | "ENCODER" | "VOCAB" | "TOKENIZER" | "IMATRIX" | "NGRAM" | "MTP"
            )
            || matches!(
                s,
                "DRAFT" | "CLIP" | "CONTROLNET" | "VAE" | "AUX" | "AUDIO" | "VOCODER"
            )
            || s.strip_prefix("EAGLE")
                .is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit()))
    })
}

fn known(s: &str) -> bool {
    const FORMATS: &[&str] = &[
        "F16", "F32", "F64", "BF16", "MXFP4", "MXFP6", "NVFP4", "TQ1_0", "TQ2_0", "IQ1_S", "IQ1_M",
        "IQ2_XXS", "IQ2_XS", "IQ2_S", "IQ2_M", "IQ3_XXS", "IQ3_XS", "IQ3_S", "IQ3_M", "IQ4_NL",
        "IQ4_XS", "Q1_0", "Q4_0", "Q4_1", "Q4_0_4_4", "Q4_0_4_8", "Q4_0_8_8", "Q5_0", "Q5_1",
        "Q8_0", "Q8_1",
    ];
    FORMATS.contains(&s)
        || matches!(
            s.split_once('_'),
            Some((
                "Q2" | "Q3" | "Q4" | "Q5" | "Q6" | "Q8",
                "K" | "K_XXS" | "K_XS" | "K_S" | "K_M" | "K_L" | "K_XL"
            ))
        )
}

fn quant(source: &str) -> Option<String> {
    if source.len() > 512 || !source.split('/').all(segment) {
        return None;
    }
    let name = source.strip_suffix(".gguf")?;
    let upper = name.to_ascii_uppercase();
    let stem = match upper.rsplit_once("-OF-") {
        Some((left, total)) if total.bytes().all(|b| b.is_ascii_digit()) => {
            let (prefix, index) = left.rsplit_once('-')?;
            if !name[left.len()..].starts_with("-of-")
                || index.len() != 5
                || total.len() != 5
                || !index.bytes().all(|b| b.is_ascii_digit())
                || !(1..=128).contains(&total.parse::<u32>().ok()?)
            {
                return None;
            }
            prefix
        }
        _ => upper.as_str(),
    };
    if auxiliary(stem) {
        return None;
    }
    // A directory can supply a missing label, but cannot overrule a
    // contradictory or unrecognized precision in the filename.
    let mut label: Option<&str> = None;
    for (depth, piece) in stem.rsplit('/').enumerate() {
        let starts =
            std::iter::once(0).chain(piece.match_indices(['.', '-', '_']).map(|(i, _)| i + 1));
        for i in starts {
            let suffix = &piece[i..];
            let plain = suffix
                .strip_prefix("UD-")
                .or_else(|| suffix.strip_prefix("UD_"))
                .unwrap_or(suffix);
            if known(plain) {
                if label.replace(suffix).is_some_and(|old| old != suffix) {
                    return None;
                }
                break;
            }
            if depth == 0 {
                let token = plain.split(['.', '-', '_']).next()?;
                if known(token)
                    || ["Q", "IQ", "TQ"].iter().any(|p| {
                        token
                            .strip_prefix(p)
                            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
                    })
                {
                    return None;
                }
            }
        }
    }
    label.map(|s| s.replace("UD_", "UD-"))
}

impl Blob {
    fn part(self) -> Option<Part> {
        let lfs = self.lfs?;
        let bytes = self.size?;
        (lfs.size == Some(bytes)).then_some(Part {
            name: self.rfilename.rsplit('/').next()?.to_owned(),
            source: self.rfilename,
            bytes,
            sha256: lfs.sha256?,
        })
    }
}

impl HubFile {
    fn valid(&self) -> bool {
        if !(1..=128).contains(&self.files.len()) {
            return false;
        }
        let first = &self.files[0];
        if quant(&first.source).as_ref() != Some(&self.quant) {
            return false;
        }
        let (_, leaf) = first.source.rsplit_once('/').unwrap_or(("", &first.source));
        let directory = &first.source[..first.source.len() - leaf.len()];
        let Ok(expected) = model::parts(Path::new(leaf)) else {
            return false;
        };
        expected.len() == self.files.len()
            && self.files.iter().zip(expected).all(|(part, path)| {
                path.to_str() == Some(&part.name)
                    && part.source.strip_prefix(directory) == Some(&part.name)
                    && (24..=2_000_000_000_000).contains(&part.bytes)
                    && digest(&part.sha256, 64)
            })
    }
}

// Keep every part distinct. As in catalog::Bindings, a local filename and
// size must also resolve to one digest during a cheap scan.
fn ambiguous(files: &[HubFile]) -> HashSet<String> {
    let mut hashes = HashMap::new();
    let mut names = HashMap::new();
    let mut conflicts = HashSet::new();
    for group in files {
        for part in &group.files {
            let key = (part.name.to_ascii_lowercase(), part.bytes);
            for prior in [
                hashes.insert(&part.sha256, &group.quant),
                names.insert(key, &group.quant),
            ]
            .into_iter()
            .flatten()
            {
                conflicts.insert(prior.clone());
                conflicts.insert(group.quant.clone());
            }
        }
    }
    conflicts
}

impl HubFiles {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            valid_repo(&self.repo) && digest(&self.revision, 40) && self.updated.len() <= 35,
            "Invalid model repository or revision."
        );
        super::date(&self.updated)?;
        ensure!(
            self.source
                .as_deref()
                .is_none_or(|id| valid_repo(id) && !id.eq_ignore_ascii_case(&self.repo))
                && self.architecture.as_deref().is_none_or(architecture)
                && self.license.as_deref().is_none_or(license),
            "Invalid model metadata."
        );
        let mut labels = HashSet::new();
        ensure!(
            (self.files.is_empty() || !sidecar_repo(&self.repo))
                && self.files.len() <= MAX_GROUPS
                && self
                    .files
                    .iter()
                    .all(|g| g.valid() && labels.insert(&g.quant))
                && self.files.iter().map(|g| g.files.len()).sum::<usize>() <= MAX_PARTS
                && ambiguous(&self.files).is_empty(),
            "Invalid or ambiguous model files."
        );
        Ok(())
    }
}

/// Read a public /api/models/{owner}/{name}?blobs=true response. An empty list
/// records a valid snapshot with no unambiguous, complete GGUF file sets.
pub fn parse(repo: &str, body: &str) -> Result<HubFiles> {
    ensure!(
        body.len() <= 2 * 1024 * 1024,
        "Model metadata exceeded the size limit."
    );
    let data: Response = serde_json::from_str(body).context("Unrecognized model metadata.")?;
    ensure!(
        data.id == repo
            && data.model_id.as_ref().is_none_or(|id| id == repo)
            && !data.private
            && !data.disabled
            && !data.gated,
        "Expected a public, ungated model repository."
    );
    ensure!(
        data.tags.len() <= 512 && data.siblings.len() <= 4096,
        "The model listing exceeded the size limit."
    );
    ensure!(
        data.pipeline_tag
            .as_deref()
            .map(text_task)
            .unwrap_or_else(|| data.tags.iter().any(|s| text_task(s))),
        "The repository does not list a supported text task."
    );

    let card = data.card.unwrap_or_default();
    let source = agreed(card.base_model, &data.tags, "base_model:")
        .filter(|s| valid_repo(s) && !s.eq_ignore_ascii_case(repo));
    let license = agreed(card.license, &data.tags, "license:").filter(|s| license(s));
    let architecture = data
        .gguf
        .and_then(|g| g.architecture)
        .filter(|s| architecture(s));

    let mut groups = BTreeMap::<String, Vec<Blob>>::new();
    let adapter = data.tags.iter().any(|tag| {
        matches!(tag.as_str(), "adapter" | "lora" | "peft")
            || tag.starts_with("base_model:adapter:")
    });
    if !adapter && !sidecar_repo(repo) {
        for blob in data.siblings {
            if let Some(quant) = quant(&blob.rfilename) {
                groups.entry(quant).or_default().push(blob);
            }
        }
    }
    let mut files = Vec::new();
    for (quant, blobs) in groups {
        if blobs.len() <= 128
            && let Some(mut parts) = blobs
                .into_iter()
                .map(Blob::part)
                .collect::<Option<Vec<_>>>()
        {
            parts.sort_unstable_by(|a, b| a.source.cmp(&b.source));
            let group = HubFile {
                quant,
                files: parts,
            };
            if group.valid() {
                files.push(group);
            }
        }
    }
    // Some publishers list one object under conflicting precision labels.
    // Don't infer the real precision from which alias happened to come first.
    let duplicates = ambiguous(&files);
    files.retain(|g| !duplicates.contains(&g.quant));

    let result = HubFiles {
        repo: data.id,
        revision: data.sha,
        updated: data.last_modified,
        source,
        architecture,
        license,
        files,
    };
    result.validate()?;
    Ok(result)
}

#[cfg(test)]
mod tests;
