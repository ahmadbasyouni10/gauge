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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
}

fn timestamp(value: &str) -> Option<OffsetDateTime> {
    // Bound fractional seconds before parsing or keeping publisher text.
    if value.len() > "2000-01-01T00:00:00.000000000+00:00".len() {
        return None;
    }
    date(value).ok()
}

impl Project {
    pub(super) fn valid(&self, until: OffsetDateTime) -> bool {
        let Some(updated) = timestamp(&self.updated) else {
            return false;
        };
        repo(&self.repo)
            && digest(&self.revision, 40)
            && updated <= until
            && self
                .created
                .as_deref()
                .is_none_or(|s| timestamp(s).is_some_and(|created| created <= updated))
    }
}

// If the Hub stops honoring the sort, sorting that arbitrary page locally
// would still label an unrelated sample as the newest repositories.
pub(super) fn creation_order(items: &[Project]) -> bool {
    let mut previous = None;
    let mut seen = HashSet::new();
    for item in items {
        let Some(created) = item.created.as_deref().and_then(timestamp) else {
            return false;
        };
        if previous.is_some_and(|t| created > t) || !seen.insert(item.repo.to_ascii_lowercase()) {
            return false;
        }
        previous = Some(created);
    }
    !items.is_empty()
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
    #[serde(default, rename = "createdAt")]
    created: serde_json::Value,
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

pub(super) fn projects(body: &str, until: OffsetDateTime, recent: bool) -> Result<Vec<Project>> {
    let rows: Vec<serde_json::Value> =
        serde_json::from_str(body).context("Hugging Face returned an unreadable list.")?;
    ensure!(
        rows.len() <= 48,
        "Hugging Face returned more results than requested."
    );
    let total = rows.len();
    let mut parsed = 0;
    let mut results: Vec<Project> = Vec::new();
    for data in rows {
        let Ok(row) = serde_json::from_value::<Hit>(data) else {
            continue;
        };
        let supported = row.text();
        let item = Project {
            repo: row.id,
            revision: row.sha,
            updated: row.updated,
            created: match (recent, row.created) {
                (true, serde_json::Value::String(s)) => Some(s),
                (true, _) => continue,
                (false, _) => None,
            },
        };
        if !item.valid(until) {
            continue;
        }
        parsed += 1;
        if !supported || super::hub::sidecar_repo(&item.repo) {
            continue;
        }
        if let Some(prior) = results
            .iter()
            .find(|p| p.repo.eq_ignore_ascii_case(&item.repo))
        {
            ensure!(
                !recent
                    || (prior.revision == item.revision
                        && prior.created == item.created
                        && prior.updated == item.updated),
                "Hugging Face returned conflicting details for one repository."
            );
        } else {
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
