use crate::{Artifact, check_cancel};
use anyhow::{Context, Result, anyhow, bail, ensure};
use std::{env, io::Read, sync::atomic::AtomicBool, time::Duration};
use ureq::{
    Agent, Proxy, ProxyProtocol,
    http::{HeaderMap, Uri},
    tls::{RootCerts, TlsConfig},
};

#[derive(Clone, Copy)]
pub(crate) enum Origin {
    GitHub,
    HuggingFace,
}

fn parse(url: &str) -> Result<Uri> {
    let uri = url
        .parse::<Uri>()
        .map_err(|_| anyhow!("Invalid download URL."))?;
    ensure!(
        uri.scheme_str() == Some("https")
            && uri.host().is_some()
            && uri.authority().map(|a| a.as_str()) == uri.host()
            && !url.contains(['#', '\\']),
        "Use a public HTTPS download without credentials or a custom port."
    );
    Ok(uri)
}

/// Catalog entries are public canonical URLs. Expiring signed queries are only
/// accepted from the corresponding provider's own redirect, never persisted.
pub(crate) fn source(url: &str) -> Result<Origin> {
    let uri = parse(url)?;
    match uri.host() {
        Some("github.com")
            if uri
                .path()
                .starts_with("/ggml-org/llama.cpp/releases/download/")
                && uri.query().is_none() =>
        {
            Ok(Origin::GitHub)
        }
        Some("huggingface.co")
            if uri.path().contains("/resolve/")
                && matches!(uri.query(), None | Some("download=true")) =>
        {
            Ok(Origin::HuggingFace)
        }
        _ => bail!("The catalog download source is unsupported."),
    }
}

fn redirect(origin: Origin, prev: &str, location: &str) -> Result<String> {
    let next = if location.starts_with('/') && !location.starts_with("//") {
        format!(
            "https://{}{location}",
            parse(prev)?.host().unwrap_or_default()
        )
    } else {
        location.to_owned()
    };
    let uri = parse(&next)?;
    let host = uri.host().unwrap_or_default();
    let allowed = match origin {
        Origin::GitHub => matches!(
            host,
            "github.com" | "release-assets.githubusercontent.com" | "objects.githubusercontent.com"
        ),
        Origin::HuggingFace => {
            matches!(
                host,
                "huggingface.co"
                    | "cdn-lfs.huggingface.co"
                    | "cdn-lfs.hf.co"
                    | "cdn-lfs-us-1.hf.co"
                    | "cdn-lfs-eu-1.hf.co"
                    | "cas-bridge.xethub.hf.co"
                    | "cas-bridge.xethub-eu.hf.co"
                    | "cas-server.xethub.hf.co"
                    | "cas-server.xethub-eu.hf.co"
                    | "transfer.xethub.hf.co"
                    | "transfer.xethub-eu.hf.co"
            ) || host.ends_with(".cdn.hf.co")
        }
    };
    ensure!(allowed, "The download redirected outside its provider.");
    Ok(next)
}

fn agent() -> Result<Agent> {
    let proxy = Proxy::try_from_env();
    if let Some(p) = &proxy {
        ensure!(
            p.username().is_none()
                && p.password().is_none()
                && matches!(p.protocol(), ProxyProtocol::Http | ProxyProtocol::Https),
            "Use an HTTP or HTTPS proxy without embedded credentials."
        );
    } else {
        let configured = [
            "ALL_PROXY",
            "all_proxy",
            "HTTPS_PROXY",
            "https_proxy",
            "HTTP_PROXY",
            "http_proxy",
        ]
        .iter()
        .any(|key| env::var_os(key).is_some_and(|value| !value.is_empty()));
        ensure!(!configured, "Check the proxy settings before downloading.");
    }
    // These public artifacts need authenticated transport and pinned content.
    // Ring supports the portable Windows GNU build without an AWS-LC toolchain.
    #[expect(deprecated, reason = "Ring has no post-quantum key exchange")]
    let crypto = rustls::crypto::ring::default_provider();
    let tls = TlsConfig::builder()
        .root_certs(RootCerts::PlatformVerifier)
        .unversioned_rustls_crypto_provider(crypto.into())
        .build();
    Ok(Agent::config_builder()
        .tls_config(tls)
        .proxy(proxy)
        .https_only(true)
        .max_redirects(0)
        .http_status_as_error(false)
        .accept_encoding("identity")
        .user_agent("Gauge/0.1")
        .timeout_resolve(Some(Duration::from_secs(8)))
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(20)))
        .timeout_per_read(Some(Duration::from_secs(10)))
        .timeout_per_write(Some(Duration::from_secs(10)))
        .build()
        .new_agent())
}

/// Catalog updates use public, byte-limited GETs. Never follow redirects or
/// accept an alternate origin, even if the local cache has been modified.
pub fn repository_data(url: &str, limit: u64) -> Result<String> {
    let uri = parse(url)?;
    ensure!(
        matches!(
            uri.host(),
            Some("raw.githubusercontent.com" | "api.github.com")
        ) && (1..=2_097_152).contains(&limit),
        "Invalid index source."
    );
    let mut response = agent()?
        .get(url)
        .config()
        .timeout_global(Some(Duration::from_secs(15)))
        .build()
        .call()
        .map_err(|_| anyhow!("Could not reach GitHub. Check your connection or proxy."))?;
    match response.status().as_u16() {
        200 => {}
        403 | 429 => bail!("GitHub limited this request. Try again later."),
        404 => bail!("The published index is unavailable."),
        _ => bail!("GitHub did not return the requested data."),
    }
    ensure!(
        header(response.headers(), "content-encoding")?
            .is_none_or(|s| s.eq_ignore_ascii_case("identity")),
        "Unexpected index encoding."
    );
    let bytes = response
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(|_| anyhow!("The index was too large or the connection was interrupted."))?;
    String::from_utf8(bytes).map_err(|_| anyhow!("The index wasn't valid text."))
}

fn header<'a>(headers: &'a HeaderMap, key: &str) -> Result<Option<&'a str>> {
    let mut values = headers.get_all(key).iter();
    let first = values
        .next()
        .map(|s| s.to_str())
        .transpose()
        .context("Invalid download header.")?;
    ensure!(values.next().is_none(), "Ambiguous download headers.");
    Ok(first)
}

fn start_offset(status: u16, headers: &HeaderMap, offset: u64, total: u64) -> Result<u64> {
    let start = match status {
        200 => {
            ensure!(
                header(headers, "content-range")?.is_none(),
                "Unexpected download range."
            );
            0
        }
        206 => {
            let expected = format!("bytes {offset}-{}/{total}", total - 1);
            ensure!(
                header(headers, "content-range")? == Some(&expected),
                "The server returned a different file range. Retry later."
            );
            offset
        }
        401 | 403 => bail!("The file needs access or its link expired. Check the model source."),
        404 => bail!("The catalog file is unavailable. Check for a catalog update."),
        407 => bail!("The proxy needs sign-in. Check your network settings."),
        429 => bail!("The provider is rate limiting downloads. Retry later."),
        _ => bail!("Download failed with HTTP {status}. Retry later."),
    };
    if let Some(length) = header(headers, "content-length")? {
        ensure!(
            length.parse::<u64>().ok() == Some(total - start),
            "The download size doesn't match the catalog."
        );
    }
    ensure!(
        header(headers, "content-encoding")?.is_none_or(|s| s.eq_ignore_ascii_case("identity")),
        "The server changed the file encoding."
    );
    Ok(start)
}

pub(crate) fn request(
    artifact: &Artifact,
    offset: u64,
    cancel: &AtomicBool,
) -> Result<(u64, Box<dyn Read>)> {
    let origin = source(&artifact.url)?;
    let agent = agent()?;
    let mut url = artifact.url.clone();
    for _ in 0..=5 {
        check_cancel(cancel)?;
        let mut get = agent.get(&url);
        if offset != 0 {
            get = get.header("Range", format!("bytes={offset}-"));
        }
        let result = get.call();
        check_cancel(cancel)?;
        // Transport errors can contain credentials, signed URLs or proxy hosts.
        let response = result.map_err(|e| match e {
            ureq::Error::Timeout(_) => anyhow!(crate::TransferError::TimedOut),
            ureq::Error::Tls(_) | ureq::Error::Rustls(_) => {
                anyhow!("TLS verification failed. Check the system clock and trusted certificates.")
            }
            ureq::Error::ConnectProxyFailed(_) => {
                anyhow!("Could not connect through the proxy. Check your network settings.")
            }
            _ => anyhow!("Could not connect. Check the network or proxy and retry."),
        })?;
        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            let location =
                header(response.headers(), "location")?.context("Missing redirect location.")?;
            url = redirect(origin, &url, location)?;
            continue;
        }
        let start = start_offset(status, response.headers(), offset, artifact.bytes)?;
        return Ok((start, Box::new(response.into_body().into_reader())));
    }
    bail!("Too many download redirects.")
}

#[cfg(test)]
#[path = "http_tests.rs"]
mod tests;
