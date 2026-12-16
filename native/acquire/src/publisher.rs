use super::{Metadata, Origin, agent, header, interruptible};
use crate::check_cancel;
use anyhow::{Context, Result, bail, ensure};
use std::{
    fmt::{self, Write},
    sync::atomic::AtomicBool,
    time::{SystemTime, UNIX_EPOCH},
};
use ureq::http::HeaderMap;

/// Public metadata only. Repository IDs have the form owner/name.
#[derive(Clone, Copy)]
pub enum Listing<'a> {
    HubTrending,
    /// Send a public search of 2 to 80 Unicode characters to Hugging Face.
    HubSearch(&'a str),
    HubFiles(&'a str),
    GitHubRelease(&'a str),
}

/// A quota response. The caller can retain this delay without retrying here.
#[derive(Debug)]
pub struct PublisherLimited {
    pub retry_seconds: u32,
}

impl fmt::Display for PublisherLimited {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("The publisher limited this request. Try again later.")
    }
}

impl std::error::Error for PublisherLimited {}

/// Fetch one explicitly requested listing, up to 1 MiB. Validate the returned
/// text before use. No returned link, template or executable is acted upon.
pub fn publisher_data(cancel: &AtomicBool, query: Listing<'_>) -> Result<String> {
    check_cancel(cancel)?;
    let (origin, url) = query.endpoint()?;
    interruptible(&agent()?, cancel, &url, Metadata::Publisher(origin))
}

// Expanding "gguf" would include publisher-supplied chat templates.
const MODELS: &str = "https://huggingface.co/api/models?filter=gguf&sort=trendingScore&direction=-1&limit=48\
    &expand[]=sha&expand[]=createdAt&expand[]=private&expand[]=gated&expand[]=pipeline_tag\
    &expand[]=disabled&expand[]=lastModified&expand[]=tags";

impl Listing<'_> {
    fn endpoint(self) -> Result<(Origin, String)> {
        match self {
            Self::HubTrending => Ok((Origin::HuggingFace, MODELS.to_owned())),
            Self::HubSearch(text) => {
                ensure!(
                    text.chars().take(81).count() <= 80
                        && !text.chars().any(char::is_control)
                        && text.trim().chars().count() >= 2,
                    "Enter a model search of 2 to 80 characters."
                );
                let mut url = format!("{MODELS}&search=");
                for b in text.trim().bytes() {
                    if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                        url.push(b as char);
                    } else {
                        write!(url, "%{b:02X}")?;
                    }
                }
                Ok((Origin::HuggingFace, url))
            }
            Self::HubFiles(repo) => {
                check_repo(repo)?;
                Ok((
                    Origin::HuggingFace,
                    format!("https://huggingface.co/api/models/{repo}?blobs=true"),
                ))
            }
            Self::GitHubRelease(repo) => {
                check_repo(repo)?;
                Ok((
                    Origin::GitHub,
                    format!("https://api.github.com/repos/{repo}/releases/latest"),
                ))
            }
        }
    }
}

fn check_repo(repo: &str) -> Result<()> {
    let (owner, name) = repo
        .split_once('/')
        .context("Expected a public repository ID.")?;
    ensure!(
        [owner, name].iter().all(|part| {
            (1..=170).contains(&part.len())
                && !part.starts_with(['.', '-'])
                && !part.ends_with('.')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
        }),
        "Expected a public repository ID."
    );
    Ok(())
}

pub(super) fn check_status(origin: Origin, status: u16, headers: &HeaderMap) -> Result<()> {
    match status {
        200 => return Ok(()),
        403 | 429 => {}
        401 | 404 => bail!("The publisher listing is unavailable or private."),
        407 => bail!("The proxy needs sign-in. Check your network settings."),
        _ => bail!("The publisher did not return the requested listing."),
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    if let Some(delay) = cooldown(origin, status, headers, now) {
        bail!(delay);
    }
    bail!("The publisher denied access to this listing.")
}

fn seconds(value: &str) -> Option<u64> {
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

fn cooldown(
    origin: Origin,
    status: u16,
    headers: &HeaderMap,
    now: u64,
) -> Option<PublisherLimited> {
    // Malformed or duplicate hints cannot invalidate an otherwise clear 429.
    let value = |key| header(headers, key).ok().flatten().map(str::trim);
    let retry = value("retry-after").and_then(seconds);
    let exhausted = value("x-ratelimit-remaining") == Some("0");
    match (origin, status) {
        (_, 429) => {}
        (Origin::GitHub, 403) if exhausted || retry.is_some() => {}
        _ => return None,
    }
    let delay = match origin {
        // The Hub's API bucket reports seconds left, e.g. "api";r=0;t=23.
        Origin::HuggingFace => retry
            .or_else(|| {
                value("ratelimit")?
                    .split(';')
                    .find_map(|field| seconds(field.trim().strip_prefix("t=")?))
            })
            .unwrap_or(300),
        // GitHub sends an absolute Unix timestamp, even on ordinary replies.
        Origin::GitHub => {
            let reset = value("x-ratelimit-reset")
                .and_then(seconds)
                .and_then(|epoch| epoch.checked_sub(now));
            if exhausted {
                retry.max(reset)
            } else {
                retry.or(reset)
            }
            .unwrap_or(3600)
        }
    };
    Some(PublisherLimited {
        retry_seconds: delay.clamp(1, 86_400) as u32,
    })
}

#[cfg(test)]
#[path = "publisher_tests.rs"]
mod tests;
