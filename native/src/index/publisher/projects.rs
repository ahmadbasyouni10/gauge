use super::super::{date, repo};
use crate::catalog::{digest, display_text};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use time::OffsetDateTime;

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Project {
    pub repo: String,
    pub revision: String,
    pub updated: String,
}

impl Project {
    pub(super) fn valid(&self, until: OffsetDateTime) -> bool {
        repo(&self.repo)
            && digest(&self.revision, 40)
            && date(&self.updated).is_ok_and(|when| when <= until)
    }
}

// The search endpoint can mix image, embedding, voice and language files.
// Request only public fields and discard template text even if it appears.
#[derive(Deserialize)]
struct Hit {
    id: String,
    sha: String,
    private: bool,
    gated: serde_json::Value,
    disabled: bool,
    #[serde(rename = "lastModified")]
    updated: String,
    pipeline_tag: Option<String>,
    tags: Vec<String>,
}

impl Hit {
    fn text(&self) -> bool {
        let tag = |name| self.tags.iter().any(|s| s == name);
        !self.private
            && !self.disabled
            && self.gated == false
            && tag("gguf")
            && match self.pipeline_tag.as_deref() {
                Some("text-generation" | "image-text-to-text") => true,
                Some(_) => false,
                None => {
                    tag("text-generation") || tag("image-text-to-text") || tag("conversational")
                }
            }
    }
}

pub(super) fn projects(body: &str, until: OffsetDateTime) -> Result<Vec<Project>> {
    let rows: Vec<serde_json::Value> =
        serde_json::from_str(body).context("Hugging Face returned an unreadable list.")?;
    ensure!(
        rows.len() <= 48,
        "Hugging Face returned more results than requested."
    );
    let total = rows.len();
    let mut parsed = 0;
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for data in rows {
        let Ok(row) = serde_json::from_value::<Hit>(data) else {
            continue;
        };
        let supported = row.text();
        let item = Project {
            repo: row.id,
            revision: row.sha,
            updated: row.updated,
        };
        if !item.valid(until) {
            continue;
        }
        parsed += 1;
        if supported && seen.insert(item.repo.to_ascii_lowercase()) {
            results.push(item);
        }
    }
    ensure!(
        total == 0 || parsed > 0,
        "Couldn’t verify any repositories on this list."
    );
    Ok(results)
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Release {
    pub repo: String,
    pub tag: String,
    pub published: String,
    pub number: u64,
}

impl Release {
    pub(super) fn valid(&self, until: OffsetDateTime) -> bool {
        repo(&self.repo)
            && display_text(&self.tag, 100)
            && self.number > 0
            && self.number <= 9_007_199_254_740_991
            && date(&self.published).is_ok_and(|when| when <= until)
    }
}

pub(super) fn release(expected: &str, body: &str, until: OffsetDateTime) -> Result<Release> {
    #[derive(Deserialize)]
    struct Published {
        url: String,
        draft: bool,
        prerelease: bool,
        tag_name: String,
        published_at: String,
        id: u64,
    }
    let d: Published = serde_json::from_str(body).context("Couldn’t read this GitHub release.")?;
    let release = Release {
        repo: expected.to_owned(),
        tag: d.tag_name,
        published: d.published_at,
        number: d.id,
    };
    ensure!(
        !d.draft
            && !d.prerelease
            && release.valid(until)
            && d.url.eq_ignore_ascii_case(&format!(
                "https://api.github.com/repos/{expected}/releases/{}",
                d.id
            )),
        "GitHub did not return a published release for this project."
    );
    Ok(release)
}
