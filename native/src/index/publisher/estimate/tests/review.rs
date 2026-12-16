use super::super::review::inspect;
use super::*;
use crate::catalog::{Catalog, Variant};

const SHA: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

#[test]
fn invalid_review_inputs_cannot_start_a_lookup() {
    for (repo, revision, quant) in [
        ("https://example.org/m", SHA, "Q4_K_M"),
        (REPO, "main", "Q4_K_M"),
        (REPO, SHA, "Unknown"),
    ] {
        assert!(
            inspect(repo, revision, quant, at(0), |_| panic!(
                "unexpected request"
            ))
            .is_err()
        );
    }
}

#[test]
fn the_exact_precision_uses_its_own_file_size_and_cannot_authorize_a_launch() -> Result<()> {
    let mut list = listing("b");
    list["gguf"]["totalFileSize"] = json!(9_000_000_000u64);
    let second = json!({"rfilename":"Qwen2.5-1.5B-Instruct-Q8_0.gguf","size":1712345678,
        "lfs":{"size":1712345678,"sha256":"f".repeat(64)}});
    list["siblings"].as_array_mut().unwrap().push(second);
    let mut step = 0;
    let draft = inspect(REPO, SHA, "Q8_0", at(0), |item| {
        step += 1;
        match (step, item) {
            (1, Listing::HubRevision(REPO, SHA)) => Ok(list.to_string()),
            (2, Listing::HubBase(SOURCE)) => {
                let mut source = base();
                source["safetensors"]["parameters"] = json!({"F16":PARAMETERS-5,"F32":5});
                Ok(source.to_string())
            }
            (3, Listing::HubConfig(SOURCE, BASE)) => respond(item),
            _ => panic!("unexpected request"),
        }
    })?;
    assert_eq!(step, 3);
    let candidate = &draft["listing"];
    assert_eq!(candidate["files"][0]["bytes"], 1712345678);
    assert_eq!(candidate["files"][0]["sha256"], "f".repeat(64));
    assert_eq!(candidate["revision"], SHA);
    assert_eq!(draft["settings"]["checkedRevision"], BASE);
    assert_eq!(draft["settings"]["cacheBytesPerTokenF16"], 28_672);
    assert_eq!(draft["settings"]["layers"], 28);
    assert!(serde_json::from_value::<Variant>(candidate.clone()).is_err());
    assert!(serde_json::from_value::<Catalog>(draft).is_err());
    Ok(())
}

#[test]
fn a_changed_or_ambiguous_conversion_does_not_trigger_base_requests() {
    for case in 0..8 {
        let mut list = listing("b");
        match case {
            0 => list["sha"] = json!("c".repeat(40)),
            1 => list["lastModified"] = json!("2027-01-01T00:00:00Z"),
            2 => list["tags"] = json!(["gguf", "lora"]),
            3 => list["siblings"][0]["lfs"]["size"] = json!(987654321),
            4 => {
                list["siblings"][0]["rfilename"] =
                    json!("Qwen2.5-1.5B-Instruct-Q4_K_M-00001-of-00002.gguf")
            }
            5 | 6 => {
                let mut other = list["siblings"][0].clone();
                other["rfilename"] = json!(if case == 5 {
                    "qwen2.5-1.5b-instruct.Q4_K_M.gguf"
                } else {
                    "Different-Q8_0.gguf"
                });
                other["lfs"]["sha256"] = json!("d".repeat(64));
                list["siblings"].as_array_mut().unwrap().push(other);
            }
            _ => list["siblings"][0]["rfilename"] = json!("Qwen2.5-1.5B-Instruct-Q8_0.gguf"),
        }
        let result = inspect(REPO, SHA, "Q4_K_M", at(0), |item| {
            assert!(
                matches!(item, Listing::HubRevision(REPO, SHA)),
                "case {case}"
            );
            Ok(list.to_string())
        });
        assert!(result.is_err(), "case {case}");
    }
}

#[test]
fn even_equal_totals_require_consistent_original_counts_and_context() {
    for case in 0..4 {
        let result = inspect(REPO, SHA, "Q4_K_M", at(0), |item| match item {
            Listing::HubRevision(REPO, SHA) => Ok(listing("b").to_string()),
            Listing::HubBase(SOURCE) => {
                let mut source = base();
                match case {
                    0 => source["safetensors"]["parameters"] = json!({"I8":PARAMETERS}),
                    1 => source["safetensors"]["parameters"] = json!({"BF16":PARAMETERS-1}),
                    2 => source["id"] = json!("Different/Model"),
                    _ => {}
                }
                Ok(source.to_string())
            }
            Listing::HubConfig(SOURCE, BASE) if case == 3 => {
                let mut config = qwen2();
                config["max_position_embeddings"] = json!(8192);
                Ok(config.to_string())
            }
            _ => panic!("unexpected request in case {case}"),
        });
        assert!(result.is_err(), "case {case}");
    }
}
