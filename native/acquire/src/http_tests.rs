use super::*;

#[test]
fn catalog_sources_cannot_supply_userinfo_queries_or_untrusted_origins() {
    let hf = "https://huggingface.co/org/model/resolve/revision/file.gguf?download=true";
    assert!(source(hf).is_ok());
    for url in [
        "http://huggingface.co/a/b/resolve/main/a",
        "https://127.0.0.1/a/b/resolve/main/a",
        "https://huggingface.co.bad/a/b/resolve/main/a",
        "https://huggingface.co:8443/a/b/resolve/main/a",
        "https://secret@huggingface.co/a/b/resolve/main/a",
        "https://huggingface.co/a/b/resolve/main/a?token=secret",
        "https://github.com/someone/llama.cpp/releases/download/tag/file",
        "file:///a/b/resolve/main/a",
    ] {
        let error = source(url).err().expect("unexpected public origin");
        assert!(!format!("{error:#}").contains("secret"));
    }
}

#[test]
fn redirect_is_https_and_stays_with_its_own_provider() -> Result<()> {
    let hf = "https://huggingface.co/org/model/resolve/revision/file.gguf";
    let github = "https://github.com/ggml-org/llama.cpp/releases/download/tag/file";
    let xet = "https://cas-bridge.xethub.hf.co/hash?opaque=temporary";
    let cdn = "https://release-assets.githubusercontent.com/file?opaque=temporary";
    assert_eq!(redirect(source(hf)?, hf, xet)?, xet);
    for host in [
        "us.aws.cdn.hf.co",
        "us.gcp.cdn.hf.co",
        "eu-west-3.aws.cdn.hf.co",
        "transfer.xethub-eu.hf.co",
        "cdn-lfs-us-1.hf.co",
    ] {
        let signed = format!("https://{host}/file?opaque=temporary");
        assert_eq!(redirect(source(hf)?, hf, &signed)?, signed);
    }
    assert_eq!(redirect(source(github)?, github, cdn)?, cdn);
    assert_eq!(
        redirect(source(hf)?, hf, "/api/resolve-cache/model")?,
        "https://huggingface.co/api/resolve-cache/model"
    );
    assert!(redirect(source(hf)?, hf, cdn).is_err());
    assert!(redirect(source(github)?, github, xet).is_err());
    for url in [
        "http://huggingface.co/file",
        "https://secret@huggingface.co/file",
        "https://cdn-lfs.hf.co.bad/file",
        "https://unexpected.hf.co/file",
        "https://notcdn.hf.co/file",
        "https://127.0.0.1/file",
        "//untrusted.org/file",
        "file:///file",
    ] {
        assert!(redirect(source(hf)?, hf, url).is_err());
    }
    Ok(())
}

#[test]
fn strict_content_range_length_and_encoding() -> Result<()> {
    let mut headers = HeaderMap::new();
    assert_eq!(start_offset(200, &headers, 3, 10)?, 0);
    assert!(start_offset(206, &headers, 3, 10).is_err());
    for range in [
        "bytes 0-9/10",
        "bytes 3-7/10",
        "bytes 3-9/11",
        "bytes 3-9/*",
    ] {
        headers.insert("content-range", range.parse()?);
        assert!(start_offset(206, &headers, 3, 10).is_err());
    }
    headers.insert("content-range", "bytes 3-9/10".parse()?);
    assert_eq!(start_offset(206, &headers, 3, 10)?, 3);
    assert!(start_offset(200, &headers, 3, 10).is_err());
    headers.insert("content-length", "8".parse()?);
    assert!(start_offset(206, &headers, 3, 10).is_err());
    headers.insert("content-length", "7".parse()?);
    assert_eq!(start_offset(206, &headers, 3, 10)?, 3);
    headers.insert("content-encoding", "gzip".parse()?);
    assert!(start_offset(206, &headers, 3, 10).is_err());
    headers.remove("content-encoding");
    headers.append("content-length", "7".parse()?);
    assert!(start_offset(206, &headers, 3, 10).is_err());
    Ok(())
}

#[test]
fn rate_limits_and_proxy_errors_have_actionable_messages() {
    let headers = HeaderMap::new();
    assert!(
        start_offset(429, &headers, 0, 10)
            .unwrap_err()
            .to_string()
            .contains("Retry later")
    );
    assert!(
        start_offset(407, &headers, 0, 10)
            .unwrap_err()
            .to_string()
            .contains("proxy")
    );
    for status in [204, 400, 401, 403, 404, 416, 503] {
        assert!(start_offset(status, &headers, 0, 10).is_err());
    }
}
