use super::*;
use crate::http::{Agent, read_metadata, repository_get};
use std::{
    io::{BufRead, BufReader, Write as _},
    net::TcpListener,
    thread,
    time::Duration,
};

const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

#[test]
fn only_github_rest_metadata_requests_pin_the_api_version_and_media_type() -> Result<()> {
    use ureq::{
        Body, SendBody,
        http::{Request, Response},
        middleware::MiddlewareNext,
    };

    // Inspect the actual request before transport. Never resolve the public hosts.
    let client = |github: bool| {
        Agent::config_builder()
            .proxy(None)
            .middleware(move |req: Request<SendBody>, _: MiddlewareNext| {
                assert_eq!(req.method(), "GET");
                let field = |name| header(req.headers(), name).unwrap();
                assert_eq!(
                    field("x-github-api-version"),
                    github.then_some("2026-03-10")
                );
                assert_eq!(
                    field("accept"),
                    github.then_some("application/vnd.github+json")
                );
                for key in ["authorization", "proxy-authorization", "cookie"] {
                    assert_eq!(field(key), None);
                }
                Ok(Response::builder()
                    .header("X-Repo-Commit", COMMIT)
                    .header("Content-Length", "2")
                    .body(Body::builder().data(b"{}".to_vec()))?)
            })
            .build()
            .new_agent()
    };
    let api = client(true);
    let plain = client(false);
    let head = "https://api.github.com/repos/owner/project/git/ref/heads/main";
    for limit in [0, 2_097_153] {
        let err = repository_get(&api, &AtomicBool::new(false), head, limit).unwrap_err();
        assert_eq!(err.to_string(), "Invalid index source.");
    }
    assert_eq!(read_metadata(&api, head, Metadata::Index(2))?, "{}");
    let err = read_metadata(&api, head, Metadata::Index(1)).unwrap_err();
    assert_eq!(err.to_string(), "The metadata exceeds the size limit.");
    for (agent, listing) in [
        (&api, Listing::GitHubRelease("ggml-org/llama.cpp")),
        (&api, Listing::GitHubRelease("QwenLM/qwen-code")),
        (&plain, Listing::HubTrending),
        (&plain, Listing::HubFiles("owner/model")),
        (&plain, Listing::HubBase("owner/model")),
        (&plain, Listing::HubConfig("owner/model", COMMIT)),
    ] {
        let (request, url) = listing.endpoint()?;
        assert_eq!(read_metadata(agent, &url, request)?, "{}");
    }
    // Probe the header rule directly even for URLs rejected by the public entry points.
    for url in [
        "https://raw.githubusercontent.com/owner/project/main/index.json",
        "https://github.com/ggml-org/llama.cpp/releases/download/tag/file",
        "http://api.github.com/repos/owner/project",
        "https://api.github.com.example/repos/owner/project",
        "https://api.github.com:8443/repos/owner/project",
        "https://api.github.com/graphql",
    ] {
        assert_eq!(read_metadata(&plain, url, Metadata::Index(2))?, "{}");
    }
    Ok(())
}

#[test]
fn search_stays_in_one_parameter_and_omits_templates() -> Result<()> {
    let (_, trending) = Listing::HubTrending.endpoint()?;
    assert_eq!(
        trending,
        "https://huggingface.co/api/models?filter=gguf&sort=trendingScore&direction=-1&limit=48&expand[]=sha&expand[]=createdAt&expand[]=private&expand[]=gated&expand[]=pipeline_tag&expand[]=disabled&expand[]=lastModified&expand[]=tags"
    );
    let (request, recent) = Listing::HubRecent.endpoint()?;
    assert!(matches!(request, Metadata::Publisher(Origin::HuggingFace)));
    assert_eq!(recent, trending.replace("trendingScore", "createdAt"));
    let _: ureq::http::Uri = recent.parse()?;
    let (_, search) = Listing::HubSearch("  Qwen3.5 中文 +a&limit  ").endpoint()?;
    assert_eq!(
        search,
        format!("{trending}&search=Qwen3.5%20%E4%B8%AD%E6%96%87%20%2Ba%26limit")
    );
    let _: ureq::http::Uri = search.parse()?;
    for text in ["", "   ", " a ", "a\nb", "汉", "ab\u{0}", &"a".repeat(81)] {
        assert!(Listing::HubSearch(text).endpoint().is_err());
    }
    Listing::HubSearch(&"🌏".repeat(80)).endpoint()?;
    Ok(())
}

#[test]
fn paths_and_likely_credentials_cannot_enter_public_requests() -> Result<()> {
    for text in [
        "  Qwen3.5 中文 +/a&limit=99#%  ",
        "C:secret",
        r"folder\secret",
        "user@host",
        "group/model",
        "query?secret",
        "file#secret",
        "folder%2Fsecret",
        "token=secret",
        "Bearer secret",
        "hf_\u{200b}secret12345",
        "password secret",
    ] {
        let listing = Listing::HubSearch(text);
        assert!(listing.validate().is_err());
        let err = listing.endpoint().err().expect("private search");
        assert!(!format!("{err:#}").contains("secret"));
    }
    for token in [
        "hF_secret12345",
        "gHp_secret12345",
        "ghs_secret12345",
        "github_pat_secret12345_abc",
        "sk-proj-secret12345",
        "sk-secret1234567890ab",
    ] {
        let owner = format!("{token}/public");
        let name = format!("public/{token}");
        for listing in [
            Listing::HubSearch(&format!("test +{token}")),
            Listing::HubFiles(&owner),
            Listing::HubFiles(&name),
            Listing::HubRevision(&owner, COMMIT),
            Listing::HubRevision(&name, COMMIT),
            Listing::HubBase(&owner),
            Listing::HubBase(&name),
            Listing::HubConfig(&owner, COMMIT),
            Listing::HubConfig(&name, COMMIT),
            Listing::GitHubRelease(&owner),
            Listing::GitHubRelease(&name),
        ] {
            assert!(listing.validate().is_err());
            let err = listing.endpoint().err().expect("credential in metadata");
            assert!(!format!("{err:#}").contains("secret"));
        }
    }
    Listing::HubSearch("Mask-Classification & Qwen3.5").validate()?;
    Listing::HubFiles("Sk-model/Public_GGUF").validate()?;
    Listing::HubFiles("Sk-model-lab/Sk-translation-2B").validate()?;
    Ok(())
}

#[test]
fn missing_public_release_is_not_evidence_of_a_private_project() {
    let message = |origin| {
        check_status(origin, 404, &HeaderMap::new())
            .unwrap_err()
            .to_string()
    };
    let github = message(Origin::GitHub);
    assert!(github.contains("no stable release") && github.contains("unavailable"));
    assert!(!github.contains("private"));
    assert!(!message(Origin::HuggingFace).contains("release"));
    let redirect = check_status(Origin::HuggingFace, 307, &HeaderMap::new()).unwrap_err();
    assert!(redirect.to_string().contains("capitalization"));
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
    for repo in ["QwenLM/qwen-code", "qwenlm/QWEN-CODE"] {
        let (request, page) = Listing::GitHubRelease(repo).endpoint()?;
        assert!(matches!(request, Metadata::Publisher(Origin::GitHub)));
        assert_eq!(
            page,
            format!("https://api.github.com/repos/{repo}/releases?per_page=12")
        );
    }
    for repo in ["other/qwen-code", "QwenLM/qwen-code-tools"] {
        assert!(
            Listing::GitHubRelease(repo)
                .endpoint()?
                .1
                .ends_with("/releases/latest")
        );
    }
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
        for listing in [
            Listing::HubFiles(id),
            Listing::HubRevision(id, COMMIT),
            Listing::HubBase(id),
            Listing::HubConfig(id, COMMIT),
            Listing::GitHubRelease(id),
        ] {
            assert!(listing.validate().is_err());
            let err = listing.endpoint().err().expect("unsafe repository ID");
            assert!(!format!("{err:#}").contains("secret"));
        }
    }
    let client = Agent::config_builder().proxy(None).build().new_agent();
    let cancel = AtomicBool::new(true);
    let err = repository_get(&client, &cancel, &files, 123).unwrap_err();
    assert_eq!(err.to_string(), "Invalid index source.");
    for query in [
        Listing::HubTrending,
        Listing::HubRecent,
        Listing::HubBase("owner/model"),
        Listing::HubConfig("owner/model", COMMIT),
    ] {
        assert_eq!(
            publisher_data(&cancel, query).unwrap_err().to_string(),
            "Cancelled."
        );
    }
    let error =
        crate::repository_data::<()>(&cancel, |_| panic!("cancelled before update")).unwrap_err();
    assert_eq!(error.to_string(), "Cancelled.");
    Ok(())
}

#[test]
fn revision_requires_a_full_lowercase_commit_before_connecting() -> Result<()> {
    let repo = "owner/Qwen3.5_2B-GGUF";
    let query = Listing::HubRevision(repo, COMMIT);
    let (request, url) = query.endpoint()?;
    assert!(matches!(request, Metadata::Publisher(Origin::HuggingFace)));
    assert_eq!(
        url,
        format!("https://huggingface.co/api/models/{repo}/revision/{COMMIT}?blobs=true")
    );
    let err = publisher_data(&AtomicBool::new(true), query).unwrap_err();
    assert_eq!(err.to_string(), "Cancelled.");

    for commit in [
        "",
        "main",
        &COMMIT[..39],
        &format!("{COMMIT}f"),
        &COMMIT.to_ascii_uppercase(),
        &format!("{}g", &COMMIT[..39]),
        &format!("{} ", &COMMIT[..39]),
        &format!("{}\n", &COMMIT[..39]),
        &format!("{}é", &COMMIT[..38]),
        &format!("hf_{}", &COMMIT[..37]),
        "../secret",
        "user:secret@host",
        "abc?token=secret",
        "abc%2Fsecret",
    ] {
        for query in [
            Listing::HubRevision(repo, commit),
            Listing::HubConfig(repo, commit),
        ] {
            assert!(query.validate().is_err());
            let err = query.endpoint().err().expect("unsafe commit");
            assert_eq!(format!("{err:#}"), "Expected a full lowercase commit ID.");
        }
    }
    Ok(())
}

#[test]
fn base_requests_only_the_selected_fields_and_fixed_config_path() -> Result<()> {
    let repo = "Qwen/Qwen2.5-1.5B-Instruct";
    let (base, url) = Listing::HubBase(repo).endpoint()?;
    assert!(matches!(base, Metadata::HubBase));
    assert_eq!(
        url,
        format!(
            "https://huggingface.co/api/models/{repo}?expand[]=sha&expand[]=safetensors&expand[]=private&expand[]=disabled&expand[]=gated&expand[]=pipeline_tag"
        )
    );
    let (config, url) = Listing::HubConfig(repo, COMMIT).endpoint()?;
    assert!(matches!(config, Metadata::HubConfig(sha) if sha == COMMIT));
    assert_eq!(
        url,
        format!("https://huggingface.co/{repo}/raw/{COMMIT}/config.json")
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

#[test]
fn absolute_retry_hints_use_the_server_clock_and_reject_malformed_dates() -> Result<()> {
    let mut headers = HeaderMap::new();
    headers.insert("date", "Sun, 06 Nov 1994 08:49:00 GMT".parse()?);
    let delay = |provider, status, headers: &HeaderMap| {
        cooldown(provider, status, headers, 784_111_700).map(|limit| limit.retry_seconds)
    };
    for date in [
        "Sun, 06 Nov 1994 08:49:37 GMT",
        "Sunday, 06-Nov-94 08:49:37 GMT",
        "Sun Nov  6 08:49:37 1994",
    ] {
        headers.insert("retry-after", date.parse()?);
        assert_eq!(delay(Origin::HuggingFace, 429, &headers), Some(37));
        assert_eq!(delay(Origin::GitHub, 403, &headers), Some(37));
    }
    for invalid in [
        "Sun, 06 Nov 1994 08:49:37 UTC",
        "Sun, 06 Nov 1994 08:49:37 GMT +1",
        "Mon, 06 Nov 1994 08:49:37 GMT",
        "Sun, 31 Nov 1994 08:49:37 GMT",
        "Sun, 06 Nov 1994 08:48:00 GMT",
    ] {
        headers.insert("retry-after", invalid.parse()?);
        assert_eq!(delay(Origin::GitHub, 403, &headers), None);
        assert_eq!(delay(Origin::HuggingFace, 429, &headers), Some(300));
    }
    headers.insert("retry-after", "Sun, 06 Nov 1994 08:49:37 GMT".parse()?);
    headers.insert("x-ratelimit-remaining", "0".parse()?);
    headers.insert("x-ratelimit-reset", "784111810".parse()?);
    assert_eq!(delay(Origin::GitHub, 403, &headers), Some(70));
    headers.remove("date");
    assert_eq!(delay(Origin::HuggingFace, 429, &headers), Some(77));
    Ok(())
}

// Exercise the real HTTP parser and streaming limit without external requests.
fn fixture(response: &[u8]) -> Result<String> {
    fixture_for(Metadata::Publisher(Origin::HuggingFace), response)
}

fn fixture_for(request: Metadata, response: &[u8]) -> Result<String> {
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
        let reader = scope.spawn(|| read_metadata(&client, &url, request));
        let (mut socket, _) = listener.accept()?;
        socket.set_read_timeout(Some(Duration::from_secs(2)))?;
        let mut lines = BufReader::new(&socket).lines();
        assert_eq!(lines.next().unwrap()?, "GET / HTTP/1.1");
        for line in lines {
            let line = line?.to_ascii_lowercase();
            if line.is_empty() {
                break;
            }
            for field in ["authorization:", "proxy-authorization:", "cookie:"] {
                assert!(!line.starts_with(field));
            }
        }
        // The reader may close immediately on a rejected status or length.
        let _ = socket.write_all(response);
        drop(socket);
        reader.join().unwrap()
    })
}

#[test]
fn index_and_release_report_the_same_typed_quota_and_access_errors() {
    for request in [Metadata::Index(128), Metadata::Publisher(Origin::GitHub)] {
        let err = fixture_for(
            request,
            b"HTTP/1.1 403 Forbidden\r\nDate: Sun, 06 Nov 1994 08:49:00 GMT\r\n\
              Retry-After: Sun, 06 Nov 1994 08:49:37 GMT\r\n\r\n",
        )
        .unwrap_err();
        assert_eq!(
            err.downcast_ref::<PublisherLimited>()
                .unwrap()
                .retry_seconds,
            37
        );
        assert_eq!(
            err.to_string(),
            "GitHub limited requests. Try again in 37 seconds."
        );
    }
    let index = |response| fixture_for(Metadata::Index(128), response).unwrap_err();
    let err = index(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 75\r\n\r\n");
    assert_eq!(
        err.downcast_ref::<PublisherLimited>()
            .unwrap()
            .retry_seconds,
        75
    );
    assert_eq!(
        err.to_string(),
        "GitHub limited requests. Try again in 2 minutes."
    );
    let err = index(b"HTTP/1.1 403 Forbidden\r\nX-RateLimit-Reset: 123\r\n\r\nsecret");
    assert!(!err.is::<PublisherLimited>());
    assert_eq!(err.to_string(), "GitHub denied access to this request.");
    let err = index(b"HTTP/1.1 404 Not Found\r\n\r\n");
    assert_eq!(err.to_string(), "The published index is unavailable.");
    for (delay, text) in [(1, "1 second."), (59, "59 seconds."), (60, "1 minute.")] {
        let err = fixture(
            format!("HTTP/1.1 429 Too Many Requests\r\nRetry-After: {delay}\r\n\r\n").as_bytes(),
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            format!("Hugging Face limited requests. Try again in {text}")
        );
    }
}

#[test]
fn metadata_deadlines_cover_stalled_headers_and_body_without_cancellation() -> Result<()> {
    use std::{io::Read, sync::mpsc};
    let short = Duration::from_millis(250);
    let long = Duration::from_secs(5);
    let body = b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n[".as_slice();
    for (global, read, response) in [
        (short, long, b"".as_slice()),
        (short, long, body),
        (long, short, body),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let url = format!("http://{}/secret", listener.local_addr()?);
        let client = Agent::config_builder()
            .proxy(None)
            .timeout_global(Some(global))
            .timeout_per_read(Some(read))
            .build()
            .new_agent();
        thread::scope(|scope| -> Result<()> {
            let (tx, rx) = mpsc::channel();
            let worker = scope.spawn(move || {
                let _ = tx.send(read_metadata(
                    &client,
                    &url,
                    Metadata::Publisher(Origin::HuggingFace),
                ));
            });
            let (mut socket, _) = listener.accept()?;
            socket.set_read_timeout(Some(Duration::from_secs(2)))?;
            let mut method = [0; 4];
            socket.read_exact(&mut method)?;
            assert_eq!(&method, b"GET ");
            socket.write_all(response)?;
            // Neither a cancellation flag nor an EOF can end this read.
            let result = rx.recv_timeout(Duration::from_secs(2));
            drop(socket);
            worker.join().unwrap();
            let err = result?.unwrap_err();
            assert_eq!(
                err.to_string(),
                "Hugging Face timed out. Check your connection or proxy."
            );
            assert!(!format!("{err:#}").contains("secret"));
            Ok(())
        })?;
    }
    Ok(())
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
    check_streaming_limit(Listing::HubTrending, 1024 * 1024, "")?;
    check_streaming_limit(Listing::GitHubRelease("QwenLM/qwen-code"), 1024 * 1024, "")
}

#[test]
fn base_and_config_each_accept_at_most_64_kib() -> Result<()> {
    check_streaming_limit(Listing::HubBase("owner/model"), 64 * 1024, "")?;
    check_streaming_limit(
        Listing::HubConfig("owner/model", COMMIT),
        64 * 1024,
        &format!("X-Repo-Commit: {COMMIT}\r\n"),
    )
}

fn check_streaming_limit(query: Listing<'_>, limit: usize, headers: &str) -> Result<()> {
    let read = |response: &str| fixture_for(query.endpoint()?.0, response.as_bytes());
    let fixed = format!(
        "HTTP/1.1 200 OK\r\n{headers}Content-Length: {limit}\r\n\r\n{}",
        "z".repeat(limit)
    );
    assert_eq!(read(&fixed)?.len(), limit);
    let oversized = format!(
        "HTTP/1.1 200 OK\r\n{headers}Content-Length: {}\r\n\r\n",
        limit + 1
    );
    assert_eq!(
        read(&oversized).unwrap_err().to_string(),
        "The metadata exceeds the size limit."
    );
    let chunked = |n| {
        format!(
            "HTTP/1.1 200 OK\r\n{headers}Transfer-Encoding: chunked\r\n\r\n{n:x}\r\n{}\r\n0\r\n\r\n",
            "z".repeat(n)
        )
    };
    assert_eq!(read(&chunked(limit))?.len(), limit);
    assert!(read(&chunked(limit + 1)).is_err());
    let unframed = format!(
        "HTTP/1.1 200 OK\r\n{headers}Connection: close\r\n\r\n{}",
        "z".repeat(limit + 1)
    );
    assert!(read(&unframed).is_err());
    Ok(())
}

#[test]
fn config_requires_one_exact_commit_header() -> Result<()> {
    let read = |headers: &str| {
        let response = format!("HTTP/1.1 200 OK\r\n{headers}Content-Length: 2\r\n\r\n{{}}");
        fixture_for(
            Listing::HubConfig("owner/model", COMMIT).endpoint()?.0,
            response.as_bytes(),
        )
    };
    let valid = format!("X-Repo-Commit: {COMMIT}\r\n");
    assert_eq!(read(&valid)?, "{}");
    for headers in [
        "",
        "X-Repo-Commit: secret\r\n",
        &format!("X-Repo-Commit: {}\r\n", "f".repeat(40)),
        &format!("X-Repo-Commit: {}\r\n", COMMIT.to_ascii_uppercase()),
        &format!("X-Repo-Commit: {COMMIT}, {COMMIT}\r\n"),
        &format!("{valid}x-repo-commit: {COMMIT}\r\n"),
        &format!("{valid}X-Repo-Commit: secret\r\n"),
    ] {
        let err = read(headers).unwrap_err();
        assert!(!format!("{err:#}").contains("secret"));
    }
    Ok(())
}

#[test]
fn base_and_config_reject_redirects_and_preserve_quota_delays() -> Result<()> {
    for query in [
        Listing::HubBase("owner/model"),
        Listing::HubConfig("owner/model", COMMIT),
    ] {
        let redirect = fixture_for(
            query.endpoint()?.0,
            b"HTTP/1.1 307 Redirect\r\nLocation: /other\r\n\r\n",
        )
        .unwrap_err();
        assert!(redirect.to_string().contains("redirected"));
        let limited = fixture_for(
            query.endpoint()?.0,
            b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 37\r\n\r\n",
        )
        .unwrap_err();
        assert_eq!(limited.downcast::<PublisherLimited>()?.retry_seconds, 37);
    }
    Ok(())
}

#[test]
#[ignore = "requests public Qwen base metadata and pinned config.json from Hugging Face"]
fn live_hub_base_and_config() -> Result<()> {
    let repo = "Qwen/Qwen2.5-1.5B-Instruct";
    let commit = "989aa7980e4cf806f80c7fef2b1adb7bc71aa306";
    let cancel = AtomicBool::new(false);
    let base = publisher_data(&cancel, Listing::HubBase(repo))?;
    eprintln!("{repo} base metadata received {} bytes", base.len());
    assert!(base.len() <= 64 * 1024 && base.contains(repo));
    for key in [
        "\"sha\"",
        "\"safetensors\"",
        "\"private\"",
        "\"disabled\"",
        "\"gated\"",
        "\"pipeline_tag\"",
    ] {
        assert!(base.contains(key), "Missing {key}");
    }
    let config = publisher_data(&cancel, Listing::HubConfig(repo, commit))?;
    eprintln!(
        "{repo} config.json at {commit} received {} bytes",
        config.len()
    );
    assert!(config.len() <= 64 * 1024 && config.contains("\"model_type\""));
    assert!(config.contains("\"qwen2\"") && config.contains("\"num_hidden_layers\""));
    Ok(())
}

#[test]
#[ignore = "requests public metadata from Hugging Face and GitHub"]
fn live_publisher_metadata() -> Result<()> {
    for (name, query, key) in [
        ("trending", Listing::HubTrending, "\"sha\""),
        ("recent", Listing::HubRecent, "\"createdAt\""),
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
        (
            "CLI releases",
            Listing::GitHubRelease("QwenLM/qwen-code"),
            "\"published_at\"",
        ),
    ] {
        let data = publisher_data(&AtomicBool::new(false), query).context(name)?;
        eprintln!("{name} received {} bytes", data.len());
        assert!(data.len() <= 1024 * 1024 && data.contains(key));
    }
    Ok(())
}
