//! Reviewed metadata for Explore. Only a full, consistent revision can become
//! the local catalog. Repository popularity never participates in a plan.
use crate::catalog::{Catalog, Variant, display_text};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

mod activity;
mod hub;
pub mod publisher;
mod refresh;
pub use activity::{Change, Trends};
pub use refresh::{Cache, Snapshot, current, refresh};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Directory {
    schema: u32,
    as_of: String,
    tools: Vec<Tool>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Tool {
    id: String,
    kind: Kind,
    name: String,
    repo: Option<String>,
    summary: String,
    local: String,
    caveat: String,
    links: Vec<Link>,
}

#[derive(Serialize, Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Harness,
    Runtime,
    Bundle,
    Benchmark,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Link {
    title: String,
    url: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Families {
    schema: u32,
    as_of: String,
    families: Vec<Family>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Family {
    source: String,
    released: Option<String>,
    license: String,
    terms: String,
    purpose: String,
    tools: String,
    caveat: String,
    links: Vec<Link>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Reviewed {
    pub(crate) catalog: Catalog,
    pub(crate) families: Families,
    pub(crate) directory: Directory,
}

fn repo(value: &str) -> bool {
    value.split('/').count() == 2
        && value.split('/').all(|s| {
            !s.is_empty()
                && s.len() <= 170
                && !s.starts_with(['.', '-'])
                && !s.ends_with('.')
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
        })
}

pub(crate) fn date(value: &str) -> Result<OffsetDateTime> {
    let result = OffsetDateTime::parse(value, &Rfc3339)?;
    ensure!(
        result.year() >= 2000 && result.offset().is_utc(),
        "Invalid source date."
    );
    Ok(result)
}

fn source_link(url: &str) -> bool {
    let Some((host, path)) = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split_once('/'))
    else {
        return false;
    };
    if url.len() > 640 || path.starts_with('/') || path.contains("//") {
        return false;
    }
    // A source card opens documentation in a browser. Artifact downloads
    // belong to the separately quoted and verified acquisition path.
    let route = url
        .split('#')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let route = route.trim_end_matches('/');
    let download = route.contains("/raw/")
        || route.contains("/resolve/")
        || route.contains("/releases/download/")
        || route.contains("/releases/latest/download/")
        || route.contains("/user-attachments/files/")
        || [
            ".gguf",
            ".safetensors",
            ".exe",
            ".msi",
            ".dmg",
            ".zip",
            ".tar.gz",
        ]
        .into_iter()
        .any(|suffix| route.ends_with(suffix));
    !download
        && matches!(
            host,
            "huggingface.co"
                | "mistral.ai"
                | "arxiv.org"
                | "github.com"
                | "qwenlm.github.io"
                | "www.apache.org"
                | "blog.google"
                | "aider.chat"
                | "docs.cline.bot"
                | "docs.nvidia.com"
                | "docs.ollama.com"
                | "docs.openclaw.ai"
                | "docs.openhands.dev"
                | "docs.pi.dev"
                | "docs.vllm.ai"
                | "goose-docs.ai"
                | "gorilla.cs.berkeley.edu"
                | "learn.chatgpt.com"
                | "developers.openai.com"
                | "livebench.ai"
                | "lmstudio.ai"
                | "opencode.ai"
                | "hermesagent.com"
                | "www.swebench.com"
                | "www.tbench.ai"
        )
        && path.split('/').all(|s| !matches!(s, "." | ".."))
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/#._~-".contains(&b))
}

fn links(items: &[Link]) -> bool {
    let mut seen = HashSet::new();
    (1..=8).contains(&items.len())
        && items
            .iter()
            .all(|l| display_text(&l.title, 60) && source_link(&l.url) && seen.insert(&l.url))
}

fn file_link(model: &Variant) -> String {
    format!(
        "https://huggingface.co/{}/tree/{}",
        model.repo, model.revision
    )
}

impl Reviewed {
    fn bundled() -> Result<Self> {
        let data = Self {
            catalog: Catalog::bundled()?,
            families: serde_json::from_str(include_str!("../data/families.json"))?,
            directory: serde_json::from_str(include_str!("../data/directory.json"))?,
        };
        data.validate()?;
        Ok(data)
    }

    fn dates(&self) -> Result<[OffsetDateTime; 3]> {
        Ok([
            date(&self.catalog.as_of)?,
            date(&self.families.as_of)?,
            date(&self.directory.as_of)?,
        ])
    }

    fn validate(&self) -> Result<()> {
        self.catalog.validate_published()?;
        ensure!(
            self.catalog
                .models
                .iter()
                .all(|m| !m.id.starts_with("hub-")),
            "A reviewed ID cannot use the publisher prefix."
        );
        let [pinned, described, _] = self.dates()?;
        ensure!(
            self.families.schema == 1 && self.directory.schema == 1,
            "Unknown index format."
        );
        let mut titles = HashMap::new();
        let mut ids = HashSet::new();
        ensure!(
            (1..=512).contains(&self.directory.tools.len()),
            "Invalid tool count."
        );
        for item in &self.directory.tools {
            ensure!(
                !item.id.is_empty()
                    && item.id.len() <= 52
                    && item
                        .id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    && ids.insert(&item.id)
                    && display_text(&item.name, 64)
                    && display_text(&item.summary, 130)
                    && display_text(&item.local, 210)
                    && display_text(&item.caveat, 210)
                    && item.repo.as_deref().is_none_or(repo)
                    && links(&item.links),
                "Invalid tool entry."
            );
        }
        // These IDs carry local capabilities and measurements. Updating a
        // description must never transfer that evidence to another project.
        for (id, kind, name, project) in [
            (
                "llama-cpp",
                Kind::Runtime,
                "llama.cpp",
                "ggml-org/llama.cpp",
            ),
            ("aider", Kind::Harness, "Aider", "Aider-AI/aider"),
            ("opencode", Kind::Harness, "OpenCode", "anomalyco/opencode"),
        ] {
            ensure!(
                self.directory.tools.iter().any(|t| {
                    t.id == id
                        && t.kind == kind
                        && t.name == name
                        && t.repo.as_deref() == Some(project)
                }),
                "Missing or misidentified supported tool."
            );
        }
        for item in &self.families.families {
            ensure!(
                repo(&item.source)
                    && titles.insert(&item.source, &item.license).is_none()
                    && item
                        .released
                        .as_deref()
                        .map(date)
                        .transpose()?
                        .is_none_or(|d| d <= described)
                    && [&item.terms, &item.purpose, &item.tools, &item.caveat]
                        .iter()
                        .all(|s| display_text(s, 210))
                    && links(&item.links),
                "Invalid model description."
            );
        }
        let mut seen = HashSet::new();
        for m in &self.catalog.models {
            ensure!(
                !m.id.starts_with("hub-")
                    && titles.get(&m.source) == Some(&&m.license)
                    && date(&m.updated)? <= pinned
                    && source_link(&file_link(m)),
                "A file is missing its source, license or publication date."
            );
            seen.insert(&m.source);
        }
        ensure!(seen.len() == titles.len(), "Unlinked model description.");
        Ok(())
    }

    /// Accept only a link on a card in this exact revision. The webview may
    /// never pass a general-purpose URL, file, or command to the system opener.
    pub fn contains_link(&self, url: &str) -> bool {
        source_link(url)
            && (self
                .directory
                .tools
                .iter()
                .flat_map(|t| &t.links)
                .chain(self.families.families.iter().flat_map(|f| &f.links))
                .any(|l| l.url == url)
                || self.catalog.models.iter().any(|m| file_link(m) == url))
    }
}
