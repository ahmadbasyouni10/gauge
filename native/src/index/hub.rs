//! A Hub observation describes published files. It carries no download or runtime authority.
use crate::{
    catalog::{Part, Variant, digest, segment},
    model,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

const MAX_GROUPS: usize = 128;
const MAX_PARTS: usize = 1024;
const MAX_SIBLINGS: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HubFiles {
    pub repo: String,
    pub revision: String,
    pub updated: String,
    pub source: Option<String>,
    pub architecture: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<Dimensions>,
    // Compare the original values when new conflicts block an estimate.
    // Never expose or save these as usable settings.
    #[serde(skip)]
    pub(super) ambiguous_dimensions: Option<Dimensions>,
    // Fingerprints of groups hidden by local-name or content collisions.
    // A later reader can learn of an alias at an unchanged revision. Keep
    // enough to retire a former offer, never to reconstruct a file from it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) conflicts: Vec<String>,
    pub license: Option<String>,
    // A publisher's name for a custom license is display metadata. Keep
    // the Hub's "other" marker separate from reviewed license identifiers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excluded: Option<Exclusion>,
    pub files: Vec<HubFile>,
    // Fully numbered sets excluded by conflicting local names or hashes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflicting_splits: Option<u16>,
    // Count numbered sets whose filenames alone cannot identify all parts.
    // A separate reviewed pairing can still cover one of these sets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unmatched_splits: Option<u16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unmatched_quants: Vec<String>,
}

// A repository-wide reason for skipping discovery. A tagged repository
// may also contain base weights, so this is not a claim about every file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Exclusion {
    Adapter,
    Component,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HubFile {
    pub quant: String,
    pub files: Vec<Part>,
    // An excluded alias used the same precision as this otherwise valid set.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) ambiguous_quant: bool,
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
    #[serde(default)]
    license_name: serde_json::Value,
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
    #[serde(default)]
    total: serde_json::Value,
    #[serde(default)]
    context_length: serde_json::Value,
    // The three hints must be named. Ignore other fields such as chat templates.
    #[serde(flatten)]
    _other: BTreeMap<String, serde::de::IgnoredAny>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Dimensions {
    pub parameters: u64,
    pub context_limit: u64,
}

impl Dimensions {
    // The Hub publishes one GGUF summary per repository. Don't apply it
    // to mixed stems, unusual splits or files outside the original series.
    fn covers(self, list: &HubFiles) -> bool {
        !list.files.is_empty()
            && list.unmatched_splits.is_none()
            && !list.ambiguous_series()
            && self.matches_visible_files(list)
    }

    fn matches_visible_files(self, list: &HubFiles) -> bool {
        let Some((_, name)) = list.source.as_deref().and_then(|s| s.split_once('/')) else {
            return false;
        };
        matches!(
            list.architecture.as_deref(),
            Some("qwen2" | "qwen3" | "llama")
        ) && (1..=1_000_000_000_000).contains(&self.parameters)
            && (256..=16_777_216).contains(&self.context_limit)
            && list.files.iter().all(|group| {
                let [part] = group.files.as_slice() else {
                    return false;
                };
                let path = part.source.to_ascii_uppercase();
                let stem = path
                    .strip_suffix(".GGUF")
                    .and_then(|s| s.strip_suffix(&group.quant));
                part.bytes >= self.parameters.div_ceil(8)
                    && part.bytes <= self.parameters * 9
                    && stem
                        .and_then(|s| s.strip_suffix(['-', '.']))
                        .is_some_and(|s| s.eq_ignore_ascii_case(name))
            })
    }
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

fn custom_license(id: Option<&str>, name: &str) -> bool {
    id == Some("other") && license(name) && !name.eq_ignore_ascii_case("other")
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

fn draft(s: &str) -> bool {
    ["DSPARK", "DRAFT", "EAGLE", "DFLASH"].iter().any(|prefix| {
        s.strip_prefix(prefix)
            .is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit()))
    })
}

pub(super) fn draft_parts(parts: &[Part]) -> bool {
    parts.iter().any(|p| {
        p.source
            .to_ascii_uppercase()
            .split(['-', '_', '.', '/'])
            .any(draft)
    })
}

fn sidecar(s: &str) -> bool {
    matches!(
        s,
        "PROJECTOR" | "PROJECTORS" | "ADAPTER" | "ADAPTERS" | "LORA" | "LORAS"
    ) || s.starts_with("MMPROJ")
        || draft(s)
}

pub(super) fn sidecar_repo(repo: &str) -> bool {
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
                "CLIP" | "CONTROLNET" | "VAE" | "AUX" | "AUDIO" | "VOCODER"
            )
    })
}

fn known(s: &str) -> bool {
    // Published GGUF labels only. model::file_type separately limits
    // which precisions can inherit a reviewed single-file layout.
    const FORMATS: &[&str] = &[
        "F16", "F32", "F64", "BF16", "F8_E4M3", "TQ1_0", "TQ2_0", "PTQ1_0", "IQ1_S", "IQ1_M",
        "IQ2_XXS", "IQ2_XS", "IQ2_S", "IQ2_M", "IQ3_XXS", "IQ3_XS", "IQ3_S", "IQ3_M", "IQ4_NL",
        "IQ4_XS", "Q1_0", "Q2_0", "Q4_0", "Q4_1", "Q4_0_4_4", "Q4_0_4_8", "Q4_0_8_8", "Q5_0",
        "Q5_1", "Q8_0", "Q8_1",
    ];
    FORMATS.contains(&s)
        || matches!(s, "MXFP4" | "MXFP4_MOE" | "MXFP6" | "NVFP4")
        || matches!(
            s.split_once('_'),
            Some((
                "Q2" | "Q3" | "Q4" | "Q5" | "Q6" | "Q8",
                "K" | "K_XXS" | "K_XS" | "K_S" | "K_M" | "K_L" | "K_XL"
            ))
        )
}

// Keep the original case and directories in the stem. Only the precision
// label is normalized. Shard numbers must never join different paths.
fn group_key(source: &str) -> Option<(String, &str)> {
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
                    || token == "F8"
                    || ["Q", "IQ", "TQ", "PTQ"].iter().any(|p| {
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
    label.map(|s| (s.replace("UD_", "UD-"), &name[..stem.len()]))
}

impl Blob {
    fn matches(&self, part: &Part) -> bool {
        self.size == Some(part.bytes)
            && self.lfs.as_ref().is_some_and(|lfs| {
                lfs.size == self.size && lfs.sha256.as_ref() == Some(&part.sha256)
            })
    }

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

fn valid_part(part: &Part) -> bool {
    (24..=2_000_000_000_000).contains(&part.bytes) && digest(&part.sha256, 64)
}

impl HubFile {
    fn checked_key(&self) -> Option<(String, &str)> {
        if !(1..=128).contains(&self.files.len()) {
            return None;
        }
        let first = &self.files[0];
        let key = group_key(&first.source)?;
        if key.0 != self.quant {
            return None;
        }
        let (_, leaf) = first.source.rsplit_once('/').unwrap_or(("", &first.source));
        let directory = &first.source[..first.source.len() - leaf.len()];
        let expected = model::parts(Path::new(leaf)).ok()?;
        (expected.len() == self.files.len()
            && self.files.iter().zip(expected).all(|(part, path)| {
                path.to_str() == Some(&part.name)
                    && part.source.strip_prefix(directory) == Some(&part.name)
                    && valid_part(part)
            }))
        .then_some(key)
    }

    // Called only on sorted parts grouped by exact directory and stem.
    // Require a first part and a strict ordered subset of its numbered paths.
    // Mixed totals, duplicate indices and invalid LFS data tell us nothing.
    fn unmatched_split(&self) -> bool {
        let Some(first) = self.files.first() else {
            return false;
        };
        let Ok(expected) = model::parts(Path::new(&first.name)) else {
            return false;
        };
        let mut paths = expected.into_iter();
        let mut digests = HashSet::new();
        self.files.len() < paths.len()
            && self.files.iter().all(|part| {
                valid_part(part)
                    && digests.insert(&part.sha256)
                    && paths.any(|path| path.to_str() == Some(&part.name))
            })
    }
}

fn same_tail(a: &[Part], b: &[Part]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| x.bytes == y.bytes && x.sha256 == y.sha256)
}

// A cheap scan must still identify each local file by name and size.
// Complete models can share trailing shards (e.g. Qwen4's table), but
// never a first shard, a reordered part or a digest with conflicting sizes.
fn ambiguous(files: &[HubFile]) -> HashSet<usize> {
    let mut hashes = HashMap::<_, Vec<_>>::new();
    let mut names = HashMap::<_, Vec<_>>::new();
    let mut conflicts = HashSet::new();
    for (row, group) in files.iter().enumerate() {
        for (position, part) in group.files.iter().enumerate() {
            let key = (part.name.to_ascii_lowercase(), part.bytes);
            names.entry(key).or_default().push((row, position));
            hashes
                .entry(&part.sha256)
                .or_default()
                .push((row, position));
        }
    }
    for uses in hashes
        .values()
        .chain(names.values())
        .filter(|uses| uses.len() > 1)
    {
        let (first, start) = uses[0];
        let tail = &files[first].files[start..];
        if start == 0
            || uses[1..].iter().any(|&(row, position)| {
                position != start || !same_tail(tail, &files[row].files[position..])
            })
        {
            conflicts.extend(uses.iter().map(|&(row, _)| row));
        }
    }
    conflicts
}

impl HubFiles {
    // A hidden alias and two visible sets with the same precision both
    // prevent a publisher choice, even when another reader saw just one.
    pub(super) fn ambiguous_quants(&self) -> HashSet<&str> {
        let mut seen = HashSet::new();
        let mut ambiguous = HashSet::new();
        for file in &self.files {
            let quant = file.quant.as_str();
            if !seen.insert(quant) || file.ambiguous_quant {
                ambiguous.insert(quant);
            }
        }
        ambiguous
    }

    // A partial API response or an older reader can miss a complete set.
    // New groups may sort before the old ones. Each previously observed
    // group still needs its own exact paths, lengths and ordered hashes.
    // A custom license name may be newly visible, but cannot change.
    pub(super) fn preserves_groups(&self, prior: &Self) -> bool {
        if prior.license_name.is_some() && self.license_name != prior.license_name {
            return false;
        }
        let ambiguous = self.ambiguous_quants();
        prior
            .conflicts
            .iter()
            .all(|id| self.conflicts.binary_search(id).is_ok())
            && prior.files.iter().all(|old| {
                self.hides_group(old)
                    || ((!old.ambiguous_quant || ambiguous.contains(old.quant.as_str()))
                        && self.contains_group(old))
            })
    }

    pub(super) fn hides_group(&self, old: &HubFile) -> bool {
        !self.conflicts.is_empty()
            && self
                .conflicts
                .binary_search(&group_fingerprint(&old.quant, &old.files))
                .is_ok()
    }

    pub(super) fn contains_group(&self, old: &HubFile) -> bool {
        self.files.iter().any(|new| {
            new.quant == old.quant
                && same_tail(&new.files, &old.files)
                && new
                    .files
                    .iter()
                    .zip(&old.files)
                    .all(|(a, b)| a.source == b.source && a.name == b.name)
        })
    }

    fn ambiguous_series(&self) -> bool {
        self.conflicting_splits.is_some() || self.files.iter().any(|f| f.ambiguous_quant)
    }

    fn preserves_dimensions(&self, prior: &Self) -> bool {
        let Some(old) = prior.dimensions else {
            return true;
        };
        if self.dimensions == Some(old) {
            return true;
        }
        if self.ambiguous_dimensions != Some(old) {
            return false;
        }
        if (self.conflicting_splits.is_some() && prior.conflicting_splits.is_none())
            || prior.files.iter().any(|f| self.hides_group(f))
        {
            return true;
        }
        let previously_ambiguous = prior.ambiguous_quants();
        self.files.iter().any(|f| {
            f.ambiguous_quant
                && !previously_ambiguous.contains(f.quant.as_str())
                && prior.contains_group(f)
        })
    }

    // Older observations have no split counts or hidden alias information.
    // Allow a refresh to add that evidence, never to erase it at the same pin.
    pub(super) fn preserves_files(&self, prior: &Self) -> bool {
        self.preserves_dimensions(prior)
            && (prior.excluded.is_none() || self.excluded == prior.excluded)
            && (prior.conflicting_splits.is_none()
                || self.conflicting_splits == prior.conflicting_splits)
            && (prior.unmatched_splits.is_none()
                || (self.unmatched_splits == prior.unmatched_splits
                    && self.unmatched_quants == prior.unmatched_quants))
            && self.preserves_groups(prior)
    }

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
                && self.license.as_deref().is_none_or(license)
                && self
                    .license_name
                    .as_deref()
                    .is_none_or(|name| custom_license(self.license.as_deref(), name))
                && self.dimensions.is_none_or(|d| d.covers(self)),
            "Invalid model metadata."
        );
        let mut keys = HashSet::new();
        let part_count = self.files.iter().map(|g| g.files.len()).sum::<usize>();
        let sidecar = sidecar_repo(&self.repo);
        let empty = self.files.is_empty()
            && self.unmatched_splits.is_none()
            && self.conflicting_splits.is_none()
            && self.conflicts.is_empty();
        ensure!(
            (empty || (self.excluded.is_none() && !sidecar))
                && (self.excluded != Some(Exclusion::Component) || sidecar)
                && self.files.len() <= MAX_GROUPS
                && self
                    .files
                    .iter()
                    .all(|g| g.checked_key().is_some_and(|key| keys.insert(key)))
                && part_count <= MAX_PARTS
                && ambiguous(&self.files).is_empty(),
            "Invalid or ambiguous model files."
        );
        // Each hidden group needs at least one part, each conflicting split
        // two. An older record may have a split count without fingerprints.
        let splits = usize::from(self.conflicting_splits.unwrap_or_default());
        let minimum_siblings = part_count
            + usize::from(self.unmatched_splits.unwrap_or_default())
            + splits
            + splits.max(self.conflicts.len());
        ensure!(
            self.conflicting_splits != Some(0)
                && minimum_siblings <= MAX_SIBLINGS
                && self.conflicts.windows(2).all(|w| w[0] < w[1])
                && self.conflicts.iter().all(|id| digest(id, 64)),
            "Invalid split file counts."
        );
        ensure!(
            match self.unmatched_splits {
                None => self.unmatched_quants.is_empty(),
                Some(n) => {
                    (1..=usize::from(n)).contains(&self.unmatched_quants.len())
                        && self.unmatched_quants.windows(2).all(|w| w[0] < w[1])
                        && self
                            .unmatched_quants
                            .iter()
                            .all(|q| known(q.strip_prefix("UD-").unwrap_or(q)))
                }
            },
            "Invalid split file summary."
        );
        Ok(())
    }
}

// A publisher can reuse one blob under two precision labels, or give a
// required second shard an unrelated name. These cannot form *new* choices.
// Match the original reviewed paths, byte counts and hashes independently.
fn confirmed<'a>(models: &'a [Variant], repo: &str, blobs: &[Blob]) -> Vec<&'a Variant> {
    let mut names = HashMap::new();
    for blob in blobs {
        names
            .entry(blob.rfilename.as_str())
            .and_modify(|v| *v = None)
            .or_insert(Some(blob));
    }
    models
        .iter()
        .filter(|m| {
            m.repo == repo
                && !draft_parts(&m.files)
                && m.files.iter().all(
                    |p| matches!(names.get(p.source.as_str()),Some(Some(blob)) if blob.matches(p)),
                )
        })
        .collect()
}

// A file can move without changing its digest. A prior observation covers
// only the ordered publisher paths and lengths seen at that time.
pub(super) fn confirmation(model: &Variant) -> String {
    group_fingerprint(&model.quant, &model.files)
}

pub(super) fn group_fingerprint(quant: &str, parts: &[Part]) -> String {
    let mut hash = Sha256::new();
    hash.update((quant.len() as u64).to_be_bytes());
    hash.update(quant);
    for part in parts {
        hash.update((part.source.len() as u64).to_be_bytes());
        hash.update(&part.source);
        hash.update(part.bytes.to_be_bytes());
        hash.update(&part.sha256);
    }
    format!("{:x}", hash.finalize())
}

// A confirmed path can also have been excluded for a broken split or an
// ambiguous local name. Only a complete single file with a second name for
// the very same bytes can still establish a layout for another precision.
fn identical_alias(model: &Variant, groups: &[HubFile]) -> bool {
    let [pin] = &model.files[..] else {
        return false;
    };
    let mut original = false;
    let mut alias = false;
    for group in groups {
        for part in &group.files {
            let same_name = part.name.eq_ignore_ascii_case(&pin.name);
            if !same_name && part.sha256 != pin.sha256 {
                continue;
            }
            if group.files.len() != 1 || part.sha256 != pin.sha256 || part.bytes != pin.bytes {
                return false;
            }
            if same_name {
                if part.source != pin.source || group.quant != model.quant {
                    return false;
                }
                original = true;
            } else {
                alias = true;
            }
        }
    }
    original && alias
}

#[cfg(test)]
fn parse(repo: &str, body: &str) -> Result<HubFiles> {
    Ok(observe(repo, body, &[])?.0)
}

pub(super) fn observe(
    repo: &str,
    body: &str,
    models: &[Variant],
) -> Result<(HubFiles, Vec<String>, bool)> {
    ensure!(
        body.len() <= 2 * 1024 * 1024,
        "Model metadata exceeded the size limit."
    );
    ensure!(
        body.trim_start().starts_with('{'),
        "Unrecognized model metadata."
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
        data.tags.len() <= 512 && data.siblings.len() <= MAX_SIBLINGS,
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
    let license_name = card
        .license_name
        .as_str()
        .filter(|name| custom_license(license.as_deref(), name))
        .map(str::to_owned);
    let dimensions = data.gguf.as_ref().and_then(|g| {
        Some(Dimensions {
            parameters: g.total.as_u64()?,
            context_limit: g.context_length.as_u64()?,
        })
    });
    let architecture = data
        .gguf
        .and_then(|g| g.architecture)
        .filter(|s| architecture(s));

    let mut groups = BTreeMap::<_, Vec<Blob>>::new();
    let excluded = if data.tags.iter().any(|tag| {
        matches!(tag.as_str(), "adapter" | "lora" | "peft")
            || tag.starts_with("base_model:adapter:")
    }) {
        Some(Exclusion::Adapter)
    } else if sidecar_repo(repo) {
        Some(Exclusion::Component)
    } else {
        None
    };
    let mut matched = vec![];
    if excluded.is_none() {
        matched = confirmed(models, repo, &data.siblings);
        for blob in data.siblings {
            if let Some((quant, stem)) = group_key(&blob.rfilename) {
                groups
                    .entry((quant, stem.to_owned()))
                    .or_default()
                    .push(blob);
            }
        }
    }
    let mut files = Vec::new();
    let mut unmatched_quants = Vec::new();
    for ((quant, _), blobs) in groups {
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
                ambiguous_quant: false,
            };
            if group.checked_key().is_some() {
                files.push(group);
            } else if group.unmatched_split() {
                unmatched_quants.push(group.quant);
            }
        }
    }
    // The BTreeMap visits sets in precision order. Count sets before
    // collapsing repeated precision labels, independent of reviewed files.
    let unmatched_splits = (!unmatched_quants.is_empty()).then_some(unmatched_quants.len() as u16);
    unmatched_quants.dedup();
    let duplicates = ambiguous(&files);
    let conflicting_splits = duplicates
        .iter()
        .filter(|&&i| files[i].files.len() > 1)
        .count() as u16;
    // Count only reviewed paths that need a separate proof. Reviewing an
    // ordinary file later must not invalidate a different file's alias.
    matched.retain(|model| {
        !files.iter().enumerate().any(|(i, f)| {
            !duplicates.contains(&i)
                && f.files
                    .iter()
                    .map(|p| &p.sha256)
                    .eq(model.files.iter().map(|p| &p.sha256))
        })
    });
    let aliased =
        matches!(&matched[..], [m] if m.revision == data.sha && identical_alias(m, &files));
    let hidden = duplicates
        .iter()
        .map(|&i| files[i].quant.clone())
        .collect::<HashSet<_>>();
    let mut conflicts = duplicates
        .iter()
        .map(|&i| group_fingerprint(&files[i].quant, &files[i].files))
        .collect::<Vec<_>>();
    conflicts.sort_unstable();
    let files: Vec<_> = files
        .into_iter()
        .enumerate()
        .filter_map(|(index, mut group)| {
            group.ambiguous_quant = hidden.contains(&group.quant);
            (!duplicates.contains(&index)).then_some(group)
        })
        .collect();
    let matched: Vec<_> = matched.into_iter().map(confirmation).collect();

    let mut result = HubFiles {
        repo: data.id,
        revision: data.sha,
        updated: data.last_modified,
        source,
        architecture,
        dimensions: None,
        ambiguous_dimensions: None,
        conflicts,
        license,
        license_name,
        excluded,
        files,
        conflicting_splits: (conflicting_splits > 0).then_some(conflicting_splits),
        unmatched_splits,
        unmatched_quants,
    };
    // Excluded aliases don't disqualify unrelated, unambiguous files.
    // Some converters list only the conversational tag. The original
    // must independently identify itself as a text generator.
    if data.pipeline_tag.as_deref() != Some("image-text-to-text")
        && !data
            .tags
            .iter()
            .any(|s| matches!(s.as_str(), "image-text-to-text" | "any-to-any"))
        && let Some(size) = dimensions
    {
        if matched.is_empty() && size.covers(&result) {
            result.dimensions = Some(size);
        } else if !result.conflicts.is_empty() && size.matches_visible_files(&result) {
            // All previously visible files may now have aliases. Another
            // incomplete split must not revive an estimate for those bytes.
            result.ambiguous_dimensions = Some(size);
        }
    }
    result.validate()?;
    Ok((result, matched, aliased))
}

#[cfg(test)]
mod tests;
