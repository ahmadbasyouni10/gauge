use super::*;
use crate::http::{Agent, read_metadata, repository_get};
use std::{
    io::{BufRead, BufReader, Write as _},
    net::TcpListener,
    thread,
    time::Duration,
};

#[test]
fn search_stays_in_one_parameter_and_omits_templates() -> Result<()> {
    let (_, trending) = Listing::HubTrending.endpoint()?;
    assert_eq!(
        trending,
        "https://huggingface.co/api/models?filter=gguf&sort=trendingScore&direction=-1&limit=48&expand[]=sha&expand[]=createdAt&expand[]=private&expand[]=gated&expand[]=pipeline_tag&expand[]=disabled&expand[]=lastModified&expand[]=tags"
    );
    let (_, search) = Listing::HubSearch("  Qwen3.5 中文 +/a&limit=99#%  ").endpoint()?;
    assert_eq!(
        search,
        format!("{trending}&search=Qwen3.5%20%E4%B8%AD%E6%96%87%20%2B%2Fa%26limit%3D99%23%25")
    );
    let _: ureq::http::Uri = search.parse()?;
    for text in ["", "   ", " a ", "a\nb", "汉", "ab\u{0}", &"a".repeat(81)] {
        assert!(Listing::HubSearch(text).endpoint().is_err());
    }
    Listing::HubSearch(&"🌏".repeat(80)).endpoint()?;
    Ok(())
}

#[test]
fn repository_ids_cannot_supply_an_origin_or_change_the_path() -> Result<()> {
    let (_, files) = Listing::HubFiles("owner/Qwen3.5_2B-GGUF").endpoint()?;
    assert_eq!(
        files,
        "https://huggingface.co/api/models/owner/Qwen3.5_2B-GGUF?blobs=true"
    );
    let (_, release) = Listing::GitHubRelease("ggml-org/llama.cpp").endpoint()?;
    assert_eq!(
        release,
        "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest"
    );
    for id in [
        "",
        "missing",
        "/name",
        "org/",
        "org/..",
        "./name",
        "org/name/file",
        "org/secret?query",
        "org/name#fragment",
        "org/name%2Frevision",
        "https://example.com/name",
        "user:secret@host/name",
        "org/name\\path",
        "org/name\r\n",
        &format!("org/{}", "a".repeat(171)),
    ] {
        for listing in [Listing::HubFiles(id), Listing::GitHubRelease(id)] {
            let err = listing.endpoint().err().expect("unsafe repository ID");
            assert!(!format!("{err:#}").contains("secret"));
        }
    }
    let client = Agent::config_builder().proxy(None).build().new_agent();
    let cancel = AtomicBool::new(true);
    let err = repository_get(&client, &cancel, &files, 123).unwrap_err();
    assert_eq!(err.to_string(), "Invalid index source.");
    assert_eq!(
        publisher_data(&cancel, Listing::HubTrending)
            .unwrap_err()
            .to_string(),
        "Cancelled."
    );
    Ok(())
}

#[test]
fn quota_delays_are_bounded_and_downcastable() -> Result<()> {
    let mut headers = HeaderMap::new();
    for (provider, fallback) in [(Origin::HuggingFace, 300), (Origin::GitHub, 3600)] {
        let err = check_status(provider, 429, &headers).unwrap_err();
        assert_eq!(
            err.downcast_ref::<PublisherLimited>()
                .unwrap()
                .retry_seconds,
            fallback
        );
        let err = check_status(provider, 403, &headers).unwrap_err();
        assert!(!err.is::<PublisherLimited>());
    }
    headers.insert("ratelimit", r#""api";r=0;t=23"#.parse()?);
    let delay = |h: &HeaderMap| {
        cooldown(Origin::HuggingFace, 429, h, 100)
            .unwrap()
            .retry_seconds
    };
    assert_eq!(delay(&headers), 23);
    headers.insert("retry-after", "18".parse()?);
    assert_eq!(delay(&headers), 18);
    assert!(cooldown(Origin::HuggingFace, 403, &headers, 100).is_none());
    headers.insert("retry-after", "4294967296".parse()?);
    assert_eq!(delay(&headers), 86_400);
    headers.insert("retry-after", "0".parse()?);
    assert_eq!(delay(&headers), 1);
    headers.insert("retry-after", "-5".parse()?);
    assert_eq!(delay(&headers), 23);
    headers.append("retry-after", "1".parse()?);
    assert_eq!(delay(&headers), 23);
    Ok(())
}

#[test]
fn github_denial_needs_evidence_of_primary_or_secondary_throttling() -> Result<()> {
    let mut headers = HeaderMap::new();
    let delay =
        |h: &HeaderMap| cooldown(Origin::GitHub, 403, h, 100).map(|limit| limit.retry_seconds);
    headers.insert("x-ratelimit-reset", "143".parse()?);
    headers.insert("x-ratelimit-remaining", "3".parse()?);
    assert_eq!(delay(&headers), None);
    headers.insert("retry-after", "5".parse()?);
    assert_eq!(delay(&headers), Some(5));
    headers.insert("x-ratelimit-remaining", "0".parse()?);
    assert_eq!(delay(&headers), Some(43));
    headers.remove("retry-after");
    assert_eq!(delay(&headers), Some(43));
    headers.insert("x-ratelimit-reset", "99".parse()?);
    assert_eq!(delay(&headers), Some(3600));
    let err = check_status(Origin::GitHub, 403, &headers).unwrap_err();
    assert!(err.is::<PublisherLimited>());
    Ok(())
}

// Exercise the real HTTP parser and streaming limit without external requests.
fn fixture(response: &[u8]) -> Result<String> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let url = format!("http://{}/", listener.local_addr()?);
    let client = Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .accept_encoding("identity")
        .build()
        .new_agent();
    thread::scope(|scope| {
        let reader =
            scope.spawn(|| read_metadata(&client, &url, Metadata::Publisher(Origin::HuggingFace)));
        let (mut socket, _) = listener.accept()?;
        socket.set_read_timeout(Some(Duration::from_secs(2)))?;
        let mut lines = BufReader::new(&socket).lines();
        assert_eq!(lines.next().unwrap()?, "GET / HTTP/1.1");
        for line in lines {
            let line = line?.to_ascii_lowercase();
            if line.is_empty() {
                break;
            }
            assert!(!line.starts_with("authorization:") && !line.starts_with("cookie:"));
        }
        // The reader may close immediately on a rejected status or length.
        let _ = socket.write_all(response);
        drop(socket);
        reader.join().unwrap()
    })
}

#[test]
fn refuse_redirects_encoded_partial_and_malformed_bodies() -> Result<()> {
    assert_eq!(
        fixture(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]")?,
        "[]"
    );
    for bytes in [
        b"HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\n\r\n".as_slice(),
        b"HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\n\r\n[]",
        b"HTTP/1.1 200 OK\r\nContent-Encoding: identity\r\nContent-Encoding: gzip\r\n\r\n[]",
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n2\r\n[]\r\n0\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 2\r\n\r\n2\r\n[]\r\n0\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nContent-Range: bytes 0-1/12\r\n\r\n[]",
        b"HTTP/1.1 200 OK\r\nContent-Length: 1048577\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n[]",
        b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n\xff",
    ] {
        assert!(fixture(bytes).is_err());
    }
    let err = fixture(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 37\r\n\r\n").unwrap_err();
    assert_eq!(
        err.downcast_ref::<PublisherLimited>()
            .unwrap()
            .retry_seconds,
        37
    );
    Ok(())
}

#[test]
fn streaming_limit_includes_exactly_one_mib() -> Result<()> {
    let limit = 1024 * 1024;
    let fixed = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {limit}\r\n\r\n{}",
        "z".repeat(limit)
    );
    assert_eq!(fixture(fixed.as_bytes())?.len(), limit);
    let chunked = |n| {
        format!(
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{n:x}\r\n{}\r\n0\r\n\r\n",
            "z".repeat(n)
        )
    };
    assert_eq!(fixture(chunked(limit).as_bytes())?.len(), limit);
    assert!(fixture(chunked(limit + 1).as_bytes()).is_err());
    Ok(())
}

#[test]
#[ignore = "requests public metadata from Hugging Face and GitHub"]
fn live_publisher_metadata() -> Result<()> {
    for (name, query, key) in [
        ("trending", Listing::HubTrending, "\"sha\""),
        ("search", Listing::HubSearch("Qwen3.5"), "\"createdAt\""),
        (
            "files",
            Listing::HubFiles("bartowski/Qwen2.5-0.5B-Instruct-GGUF"),
            "\"siblings\"",
        ),
        (
            "release",
            Listing::GitHubRelease("ggml-org/llama.cpp"),
            "\"tag_name\"",
        ),
    ] {
        let data = publisher_data(&AtomicBool::new(false), query).context(name)?;
        eprintln!("{name} received {} bytes", data.len());
        assert!(data.len() <= 1024 * 1024 && data.contains(key));
    }
    Ok(())
}
