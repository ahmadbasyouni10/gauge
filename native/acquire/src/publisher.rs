use super::{Metadata, Origin, agent, header, interruptible};
use crate::check_cancel;
use anyhow::{Context, Result, bail, ensure};
use std::{
    fmt::{self, Write},
    sync::atomic::AtomicBool,
};
use time::{UtcDateTime, macros::format_description, parsing::Parsed};
use ureq::http::HeaderMap;

/// Public metadata only. Repository IDs have the form owner/name.
#[derive(Clone, Copy)]
pub enum Listing<'a> {
    HubTrending,
    /// Public GGUF repositories ordered by repository creation time.
    HubRecent,
    /// Send a public search of 2 to 80 Unicode characters to Hugging Face.
    HubSearch(&'a str),
    HubFiles(&'a str),
    /// Public repository and exact commit. The desktop requires an existing review.
    HubRevision(&'a str, &'a str),
    /// Access flags, revision and parameter counts for a base model.
    HubBase(&'a str),
    /// Only config.json at the supplied full commit ID.
    HubConfig(&'a str, &'a str),
    GitHubRelease(&'a str),
}

/// A quota response. The caller can retain this delay without retrying here.
#[derive(Debug)]
pub struct PublisherLimited {
    pub retry_seconds: u32,
}

impl PublisherLimited {
    pub fn message(&self, service: &str) -> String {
        let (wait, unit) = if self.retry_seconds < 60 {
            (self.retry_seconds, "second")
        } else {
            (self.retry_seconds.div_ceil(60), "minute")
        };
        let plural = if wait == 1 { "" } else { "s" };
        format!("{service} limited requests. Try again in {wait} {unit}{plural}.")
    }
}

impl fmt::Display for PublisherLimited {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message("The publisher"))
    }
}

impl std::error::Error for PublisherLimited {}

/// Fetch one explicitly requested listing. Base metadata and config.json are
/// limited to 64 KiB each, other listings to 1 MiB. Validate the returned text
/// before use. No returned link, template or executable is acted upon.
pub fn publisher_data(cancel: &AtomicBool, query: Listing<'_>) -> Result<String> {
    check_cancel(cancel)?;
    let (request, url) = query.endpoint()?;
    interruptible(&agent()?, cancel, &url, request)
}

// Expanding "gguf" would include publisher-supplied chat templates.
const FIELDS: &str = "&direction=-1&limit=48\
    &expand[]=sha&expand[]=createdAt&expand[]=private&expand[]=gated&expand[]=pipeline_tag\
    &expand[]=disabled&expand[]=lastModified&expand[]=tags";

impl Listing<'_> {
    /// Qwen Code publishes its CLI, desktop app and SDK from the same repo.
    /// Inspect one bounded page instead of accepting the repo's latest tag.
    pub fn qwen_code_window(self) -> Option<usize> {
        match self {
            Self::GitHubRelease(repo) if repo.eq_ignore_ascii_case("QwenLM/qwen-code") => Some(12),
            _ => None,
        }
    }

    /// Apply the same public-input rules before reading a cache or going online.
    pub fn validate(self) -> Result<()> {
        match self {
            Self::HubTrending | Self::HubRecent => Ok(()),
            Self::HubFiles(repo) | Self::HubBase(repo) | Self::GitHubRelease(repo) => {
                check_repo(repo)
            }
            Self::HubRevision(repo, commit) | Self::HubConfig(repo, commit) => {
                check_repo(repo)?;
                ensure!(
                    commit.len() == 40
                        && commit
                            .bytes()
                            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
                    "Expected a full lowercase commit ID."
                );
                Ok(())
            }
            Self::HubSearch(text) => {
                ensure!(
                    text.chars().take(81).count() <= 80 && text.trim().chars().count() >= 2,
                    "Enter a model search of 2 to 80 characters."
                );
                ensure!(
                    !text.contains([':', '/', '\\', '@', '#', '?', '=', '%'])
                        && !text.chars().any(|c| c.is_control()
                            || matches!(c,
                            '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
                            | '\u{2060}'..='\u{206f}' | '\u{feff}'))
                        && !looks_private(text),
                    "Enter a public model name without a path, link or access token."
                );
                Ok(())
            }
        }
    }

    fn endpoint(self) -> Result<(Metadata, String)> {
        self.validate()?;
        let hub = Metadata::Publisher(Origin::HuggingFace);
        let models = |sort: &str| {
            format!("https://huggingface.co/api/models?filter=gguf&sort={sort}{FIELDS}")
        };
        match self {
            Self::HubTrending => Ok((hub, models("trendingScore"))),
            Self::HubRecent => Ok((hub, models("createdAt"))),
            Self::HubSearch(text) => {
                let mut url = models("trendingScore");
                url.push_str("&search=");
                for b in text.trim().bytes() {
                    if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                        url.push(b as char);
                    } else {
                        write!(url, "%{b:02X}")?;
                    }
                }
                Ok((hub, url))
            }
            Self::HubFiles(repo) => Ok((
                hub,
                format!("https://huggingface.co/api/models/{repo}?blobs=true"),
            )),
            Self::HubRevision(repo, commit) => Ok((
                hub,
                format!("https://huggingface.co/api/models/{repo}/revision/{commit}?blobs=true"),
            )),
            Self::HubBase(repo) => Ok((
                Metadata::HubBase,
                format!(
                    "https://huggingface.co/api/models/{repo}?expand[]=sha&expand[]=safetensors\
                     &expand[]=private&expand[]=disabled&expand[]=gated&expand[]=pipeline_tag"
                ),
            )),
            Self::HubConfig(repo, commit) => Ok((
                Metadata::HubConfig(commit.to_owned()),
                format!("https://huggingface.co/{repo}/raw/{commit}/config.json"),
            )),
            Self::GitHubRelease(repo) => {
                let url = format!("https://api.github.com/repos/{repo}/releases");
                let url = match self.qwen_code_window() {
                    Some(n) => format!("{url}?per_page={n}"),
                    None => format!("{url}/latest"),
                };
                Ok((Metadata::Publisher(Origin::GitHub), url))
            }
        }
    }
}

// Guard against accidental pastes in either field, including a token where
// the form expected a publisher name. Short model names can share a prefix.
fn looks_private(text: &str) -> bool {
    const PREFIXES: [&str; 8] = [
        "hf_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "sk-",
    ];
    let lower = text.to_ascii_lowercase();
    if lower.split_whitespace().any(|word| {
        matches!(
            word,
            "bearer" | "authorization" | "password" | "access_token" | "api_key"
        )
    }) {
        return true;
    }
    PREFIXES.iter().any(|prefix| {
        lower.match_indices(prefix).any(|(start, key)| {
            if lower[..start].ends_with(|c: char| c.is_ascii_alphanumeric()) {
                return false;
            }
            let tail = &lower[start + key.len()..];
            if key == "sk-" && !tail.starts_with("proj-") && !tail.starts_with("ant-") {
                return tail
                    .as_bytes()
                    .get(..16)
                    .is_some_and(|s| s.iter().all(u8::is_ascii_alphanumeric));
            }
            tail.as_bytes().get(..10).is_some_and(|s| {
                s.iter()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(b))
            })
        })
    })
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
                && !looks_private(part)
        }),
        "Expected a public repository ID."
    );
    Ok(())
}

pub(super) fn check_status(origin: Origin, status: u16, headers: &HeaderMap) -> Result<()> {
    match status {
        200 => return Ok(()),
        403 | 429 => {}
        301 | 302 | 307 | 308 if matches!(origin, Origin::HuggingFace) => bail!(
            "Hugging Face redirected this request. Check the repository spelling and capitalization, or search by model name."
        ),
        404 if matches!(origin, Origin::GitHub) => bail!(
            "GitHub returned no stable release. This project may have none or may be unavailable."
        ),
        401 | 404 => bail!("The publisher listing is unavailable or private."),
        407 => bail!("The proxy needs sign-in. Check your network settings."),
        _ => bail!("{} did not return the requested data.", origin.name()),
    }
    let now = UtcDateTime::now().unix_timestamp().max(0) as u64;
    if let Some(delay) = cooldown(origin, status, headers, now) {
        let message = delay.message(origin.name());
        return Err(anyhow::Error::new(delay).context(message));
    }
    bail!("{} denied access to this request.", origin.name())
}

fn seconds(value: &str) -> Option<u64> {
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

// HTTP-date accepts IMF-fixdate and the two legacy wire formats. Keep the
// parser strict so a malformed Retry-After cannot turn a plain 403 into a wait.
fn http_date(value: &str, now: u64) -> Option<u64> {
    let format = if value.contains('-') {
        format_description!(
            "[weekday repr:long], [day]-[month repr:short]-[year repr:last_two] [hour]:[minute]:[second] GMT"
        )
    } else if value.contains(',') {
        format_description!(
            "[weekday repr:short], [day] [month repr:short] [year] [hour]:[minute]:[second] GMT"
        )
    } else {
        format_description!(
            "[weekday repr:short] [month repr:short] [day padding:space] [hour]:[minute]:[second] [year]"
        )
    };
    let mut parsed = Parsed::new();
    if !parsed
        .parse_items(value.as_bytes(), format)
        .ok()?
        .is_empty()
    {
        return None;
    }
    if let Some(short) = parsed.year_last_two() {
        // A two-digit year must not resolve more than 50 years ahead.
        let upper = UtcDateTime::from_unix_timestamp(now.try_into().ok()?)
            .ok()?
            .year()
            + 50;
        parsed.set_year(upper - (upper - i32::from(short)).rem_euclid(100))?;
    }
    let date = UtcDateTime::try_from(parsed).ok()?;
    if date.weekday() != parsed.weekday()? {
        return None;
    }
    date.unix_timestamp().try_into().ok()
}

fn cooldown(
    origin: Origin,
    status: u16,
    headers: &HeaderMap,
    now: u64,
) -> Option<PublisherLimited> {
    // Malformed or duplicate hints cannot invalidate an otherwise clear 429.
    let value = |key| header(headers, key).ok().flatten().map(str::trim);
    // Use the publisher's clock for absolute hints if available.
    let now = value("date").and_then(|s| http_date(s, now)).unwrap_or(now);
    let retry = value("retry-after")
        .and_then(|s| seconds(s).or_else(|| http_date(s, now)?.checked_sub(now)));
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
