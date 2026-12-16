use super::super::{date, repo};
use crate::catalog::{digest, display_text};
use anyhow::{Context, Result, ensure};
use gauge_acquire::Listing;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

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
    #[serde(rename = "modelId")]
    model_id: Option<String>,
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
    const CONFLICT: &str = "Hugging Face returned conflicting details for one repository.";
    let rows: Vec<serde_json::Value> =
        serde_json::from_str(body).context("Hugging Face returned an unreadable list.")?;
    ensure!(
        rows.len() <= 48,
        "Hugging Face returned more results than requested."
    );
    let total = rows.len();
    let mut parsed = 0;
    let mut excluded = HashSet::new();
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
            excluded.insert(item.repo.to_ascii_lowercase());
            continue;
        }
        // Compare only claims in this reply. A later page can have a new
        // order, different repositories or a changed branch tip.
        let prior = results
            .iter()
            .find(|p| p.repo.eq_ignore_ascii_case(&item.repo));
        ensure!(
            row.model_id.is_none_or(|id| id == item.repo)
                && prior.is_none_or(|p| {
                    p.revision == item.revision
                        && p.created == item.created
                        && p.updated == item.updated
                }),
            CONFLICT
        );
        if prior.is_none() {
            results.push(item);
        }
    }
    // A duplicate cannot restore a listing marked private or ineligible
    // elsewhere on the same page. Unrelated filtered rows stay harmless.
    ensure!(
        results
            .iter()
            .all(|p| !excluded.contains(&p.repo.to_ascii_lowercase())),
        CONFLICT
    );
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

// The CLI uses vMAJOR.MINOR.PATCH. Desktop, SDK, preview and nightly
// releases have additional prefixes or suffixes, even on some stable tags.
fn cli_tag(tag: &str) -> bool {
    let Some(version) = tag.strip_prefix('v') else {
        return false;
    };
    let mut parts = version.split('.');
    tag.len() <= 96
        && (0..3).all(|_| {
            parts.next().is_some_and(|part| {
                !part.is_empty()
                    && (part == "0" || !part.starts_with('0'))
                    && part.bytes().all(|b| b.is_ascii_digit())
            })
        })
        && parts.next().is_none()
}

impl Release {
    // A validated CLI timestamp is UTC to whole seconds. Match the release
    // page's ID tie-break on both a fresh check and an offline cache read.
    pub(super) fn cli_order(&self) -> Option<(&str, u64)> {
        Listing::GitHubRelease(&self.repo).qwen_code_window()?;
        Some((&self.published, self.number))
    }

    fn in_scope(&self) -> bool {
        Listing::GitHubRelease(&self.repo)
            .qwen_code_window()
            .is_none()
            || cli_tag(&self.tag)
    }

    fn publication(&self, until: OffsetDateTime) -> Option<OffsetDateTime> {
        let when = timestamp(&self.published)?;
        // Use GitHub's UTC seconds for the same ordering as the daily check.
        if Listing::GitHubRelease(&self.repo)
            .qwen_code_window()
            .is_some()
            && (self.published.len() != 20 || when.format(&Rfc3339).ok()? != self.published)
        {
            return None;
        }
        (when <= until
            && repo(&self.repo)
            && display_text(&self.tag, 100)
            && (1..=9_007_199_254_740_991).contains(&self.number))
        .then_some(when)
    }

    pub(super) fn valid(&self, until: OffsetDateTime) -> bool {
        // Also applied to older caches populated from /releases/latest.
        self.in_scope() && self.publication(until).is_some()
    }
}

pub(super) fn release(expected: &str, body: &str, until: OffsetDateTime) -> Result<Release> {
    #[derive(Deserialize)]
    struct Published {
        url: String,
        draft: bool,
        prerelease: bool,
        tag_name: String,
        published_at: Option<String>,
        id: u64,
    }
    let window = Listing::GitHubRelease(expected).qwen_code_window();
    let rows = if let Some(limit) = window {
        let page: Vec<Published> =
            serde_json::from_str(body).context("Couldn’t read the Qwen Code releases.")?;
        ensure!(page.len() <= limit, "GitHub returned too many releases.");
        page
    } else {
        vec![serde_json::from_str(body).context("Couldn’t read this GitHub release.")?]
    };
    let mut seen = HashSet::new();
    let mut best = None;
    for d in rows {
        ensure!(
            seen.insert(d.id)
                && d.url.eq_ignore_ascii_case(&format!(
                    "https://api.github.com/repos/{expected}/releases/{}",
                    d.id
                )),
            "GitHub did not return distinct releases for this project."
        );
        if d.draft {
            continue;
        }
        let release = Release {
            repo: expected.to_owned(),
            tag: d.tag_name,
            published: d.published_at.context("Missing GitHub publication date.")?,
            number: d.id,
        };
        let when = release
            .publication(until)
            .context("Invalid GitHub release metadata.")?;
        if d.prerelease || !release.in_scope() {
            continue;
        }
        // GitHub's list is not necessarily ordered by publication time.
        let key = (when, d.id);
        if best.as_ref().is_none_or(|(prior, _)| key > *prior) {
            best = Some((key, release));
        }
    }
    best.map(|(_, release)| release)
        .context(if window.is_some() {
            "No stable Qwen Code CLI release appeared in the recent GitHub releases."
        } else {
            "GitHub did not return a published release for this project."
        })
}
