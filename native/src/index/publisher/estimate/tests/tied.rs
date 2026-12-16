use super::*;

// The GGUF and safetensors totals and base revisions are independent Hub
// observations from 2026-12-16 UTC. File listings use synthetic fixture hashes.
struct Sample {
    name: &'static str,
    revision: &'static str,
    gguf: u64,
    safetensors: u64,
    hidden: u64,
    intermediate: u64,
}

const SMALL: Sample = Sample {
    name: "Qwen3-0.6B",
    revision: "c1899de289a04d12100db370d81485cdf75e47ca",
    gguf: 596_049_920,
    safetensors: 751_632_384,
    hidden: 1024,
    intermediate: 3072,
};
const LARGE: Sample = Sample {
    name: "Qwen3-1.7B",
    revision: "70d244cc86ccca08cf5af4e1e306ecf908b1ad5e",
    gguf: 1_720_574_976,
    safetensors: 2_031_739_904,
    hidden: 2048,
    intermediate: 6144,
};

impl Sample {
    fn files(&self) -> Value {
        let mut files = listing("b");
        files["id"] = json!(format!("fixture/{}-GGUF", self.name));
        files["cardData"]["base_model"] = json!(format!("Qwen/{}", self.name));
        files["gguf"] = json!({"architecture":"qwen3","context_length":40960,"total":self.gguf});
        files["siblings"][0]["rfilename"] = json!(format!("{}-Q8_0.gguf", self.name));
        files
    }

    fn original(&self, total: u64) -> Value {
        let mut metadata = base();
        metadata["id"] = json!(format!("Qwen/{}", self.name));
        metadata["sha"] = json!(self.revision);
        metadata["safetensors"] = json!({"parameters":{"BF16":total},"total":total});
        metadata
    }

    fn config(&self) -> Value {
        json!({
            "architectures":["Qwen3ForCausalLM"],"model_type":"qwen3","attention_bias":false,
            "attention_dropout":0.0,"bos_token_id":151643,"eos_token_id":151645,"head_dim":128,
            "hidden_act":"silu","hidden_size":self.hidden,"initializer_range":0.02,
            "intermediate_size":self.intermediate,"max_position_embeddings":40960,
            "max_window_layers":28,"num_attention_heads":16,"num_hidden_layers":28,
            "num_key_value_heads":8,"rms_norm_eps":1e-6,"rope_scaling":null,"rope_theta":1000000,
            "sliding_window":null,"tie_word_embeddings":true,"torch_dtype":"bfloat16",
            "transformers_version":"4.51.0","use_cache":true,"use_sliding_window":false,
            "vocab_size":151936
        })
    }
}

fn run(f: &Fixture, metadata: &Value, config: &Value) -> Result<Value> {
    let report = f.run(1, |item| match item {
        Listing::HubBase(id) if metadata["id"] == id => Ok(metadata.to_string()),
        Listing::HubConfig(id, sha) if metadata["id"] == id && metadata["sha"] == sha => {
            Ok(config.to_string())
        }
        _ => panic!("unexpected source or revision"),
    })?;
    Ok(json!(report))
}

#[test]
fn a_candidate_needs_the_whole_shared_table_difference() -> Result<()> {
    use crate::index::publisher::estimate::review::inspect;
    let repo = "fixture/Qwen3-0.6B-GGUF";
    let revision = "b".repeat(40);
    let draft = |total| {
        inspect(repo, &revision, "Q8_0", at(0), |item| match item {
            Listing::HubRevision(name, id) if name == repo && id == revision => {
                Ok(SMALL.files().to_string())
            }
            Listing::HubBase("Qwen/Qwen3-0.6B") => Ok(SMALL.original(total).to_string()),
            Listing::HubConfig("Qwen/Qwen3-0.6B", id) if id == SMALL.revision => {
                Ok(SMALL.config().to_string())
            }
            _ => panic!("unexpected public metadata request"),
        })
    };
    let checked = draft(SMALL.safetensors)?;
    assert_eq!(checked["settings"]["sharedTableDifference"], 155_582_464);
    assert_eq!(checked["settings"]["cacheBytesPerTokenF16"], 114_688);
    assert!(draft(SMALL.safetensors + 1).is_err());
    Ok(())
}

#[test]
fn one_tied_matrix_explains_both_published_counts() -> Result<()> {
    for sample in [SMALL, LARGE] {
        let files = sample.files();
        let f = Fixture::with_files(&files)?;
        let mut expected = f.saved()?;
        let original = sample.original(sample.safetensors);
        let report = run(&f, &original, &sample.config())?;
        expected["settingsLink"] = json!(format!(
            "https://huggingface.co/Qwen/{}/blob/{}/config.json",
            sample.name, sample.revision
        ));
        expected["memory"] = json!({
            "baseRevision":sample.revision, "checkedAt":f.request.checked_at + 1000,
            "cacheBytesPerToken":114_688, "workspaceBytes":PROCESSOR_WORKSPACE,
            "tiedEmbeddingParameters":151_936 * sample.hidden
        });
        assert_eq!(report, expected);
        assert_eq!(f.saved()?, expected);
        expected["checkedAt"] = json!(f.request.checked_at + 2000);
        assert_eq!(json!(fetch(&f.db, &f.query, 2, &files)?), expected);
        assert_eq!(f.saved()?, expected);
    }
    Ok(())
}

#[test]
fn impossible_differences_never_request_the_config() -> Result<()> {
    let f = Fixture::with_files(&SMALL.files())?;
    let before = f.saved()?;
    for total in [SMALL.gguf - 1, SMALL.gguf + 1, 2 * SMALL.gguf, u64::MAX] {
        let result = f.run(1, |item| {
            assert!(matches!(item, Listing::HubBase(_)));
            Ok(SMALL.original(total).to_string())
        });
        assert_eq!(result.unwrap_err().to_string(), UNSUPPORTED);
    }
    assert_eq!(f.saved()?, before);
    Ok(())
}

#[test]
fn a_conflicting_safetensors_breakdown_cannot_justify_a_second_matrix() -> Result<()> {
    let f = Fixture::with_files(&SMALL.files())?;
    let mut metadata = SMALL.original(SMALL.safetensors);
    let reject = |body: &str| {
        let result = f.run(1, |item| {
            assert!(matches!(item, Listing::HubBase(_)));
            Ok(body.to_owned())
        });
        assert_eq!(result.unwrap_err().to_string(), UNSUPPORTED);
    };
    reject(
        &metadata
            .to_string()
            .replacen(r#""BF16":"#, r#""BF16":1,"BF16":"#, 1),
    );
    for invalid in [
        Value::Null,
        json!([SMALL.safetensors]),
        json!({"BF16": SMALL.gguf}),
        json!({"I8": SMALL.safetensors}),
        json!({"F16": u64::MAX, "F32": SMALL.safetensors + 1}),
    ] {
        metadata["safetensors"]["parameters"] = invalid;
        reject(&metadata.to_string());
    }
    metadata["safetensors"]["parameters"] = json!({"F16": SMALL.safetensors - 8, "F32": 8});
    let saved = run(&f, &metadata, &SMALL.config())?;
    metadata["safetensors"]
        .as_object_mut()
        .unwrap()
        .remove("parameters");
    assert_eq!(run(&f, &metadata, &SMALL.config())?, saved);
    Ok(())
}

#[test]
fn neither_a_near_miss_nor_the_right_gap_between_two_wrong_totals_works() -> Result<()> {
    for (gguf, safetensors) in [
        (SMALL.gguf, SMALL.safetensors - 1),
        (SMALL.gguf, SMALL.safetensors + 1),
        (SMALL.gguf, SMALL.safetensors + 151_936 * SMALL.hidden),
        (SMALL.gguf + 1, SMALL.safetensors + 1),
        // Leave out both Q/K norms on all layers. The difference is still exact.
        (SMALL.gguf - 2 * 128 * 28, SMALL.safetensors - 2 * 128 * 28),
    ] {
        let mut files = SMALL.files();
        files["gguf"]["total"] = json!(gguf);
        let f = Fixture::with_files(&files)?;
        let result = run(&f, &SMALL.original(safetensors), &SMALL.config());
        assert_eq!(result.unwrap_err().to_string(), UNSUPPORTED);
        assert!(f.saved()?.get("memory").is_none());
    }
    Ok(())
}

#[test]
fn only_an_explicit_plain_dense_layout_can_explain_the_difference() -> Result<()> {
    let f = Fixture::with_files(&SMALL.files())?;
    let original = SMALL.original(SMALL.safetensors);
    let saved = run(&f, &original, &SMALL.config())?;
    for key in [
        "tie_word_embeddings",
        "vocab_size",
        "head_dim",
        "attention_bias",
    ] {
        let mut config = SMALL.config();
        config.as_object_mut().unwrap().remove(key);
        assert_eq!(
            run(&f, &original, &config).unwrap_err().to_string(),
            UNSUPPORTED,
            "{key}"
        );
    }
    for (key, value) in [
        ("tie_word_embeddings", json!(false)),
        ("tie_word_embeddings", json!("true")),
        ("vocab_size", json!(151_935)),
        ("attention_bias", json!(true)),
        ("num_experts", json!(1)),
        ("auto_map", json!({})),
        ("architectures", json!(["Qwen3MoeForCausalLM"])),
        ("model_type", json!("qwen3_moe")),
    ] {
        let mut config = SMALL.config();
        config[key] = value;
        assert_eq!(
            run(&f, &original, &config).unwrap_err().to_string(),
            UNSUPPORTED,
            "{key}"
        );
    }
    assert_eq!(f.saved()?, saved);
    Ok(())
}

#[test]
fn two_untied_matrices_must_not_count_as_a_shared_embedding() -> Result<()> {
    let mut files = SMALL.files();
    files["gguf"]["total"] = json!(SMALL.safetensors);
    let mut config = SMALL.config();
    config["tie_word_embeddings"] = json!(false);
    let f = Fixture::with_files(&files)?;
    let plain = run(&f, &SMALL.original(SMALL.safetensors), &config)?;
    assert!(plain["memory"].get("tiedEmbeddingParameters").is_none());
    for copies in [1, 2] {
        let metadata = SMALL.original(SMALL.safetensors + copies * 151_936 * SMALL.hidden);
        assert_eq!(
            run(&f, &metadata, &config).unwrap_err().to_string(),
            UNSUPPORTED
        );
    }
    assert_eq!(f.saved()?, plain);
    Ok(())
}

#[test]
fn a_changed_receipt_needs_a_new_original_revision_even_with_identical_cache_bytes() -> Result<()> {
    let f = Fixture::with_files(&SMALL.files())?;
    let config = SMALL.config();
    let saved = run(&f, &SMALL.original(SMALL.safetensors), &config)?;
    let exact = SMALL.original(SMALL.gguf);
    let conflict = run(&f, &exact, &config).unwrap_err();
    assert!(conflict.to_string().contains("same revision"));
    // Trading one intermediate column for three tokens per layer preserves
    // the unique count and KV storage but changes the duplicated matrix.
    let mut other = config.clone();
    other["intermediate_size"] = json!(SMALL.intermediate - 1);
    other["vocab_size"] = json!(151_936 + 3 * 28);
    let mut changed = SMALL.original(SMALL.safetensors + 3 * 28 * SMALL.hidden);
    let conflict = run(&f, &changed, &other).unwrap_err();
    assert!(conflict.to_string().contains("same revision"));
    assert_eq!(f.saved()?, saved);
    changed["sha"] = json!("c".repeat(40));
    let next = run(&f, &changed, &other)?;
    assert_eq!(
        next["memory"]["tiedEmbeddingParameters"],
        (151_936 + 3 * 28) * SMALL.hidden
    );
    assert_eq!(f.saved()?, next);
    let plain = run(&f, &exact, &config)?;
    assert!(plain["memory"].get("tiedEmbeddingParameters").is_none());
    assert_eq!(f.saved()?, plain);
    Ok(())
}

#[test]
fn a_damaged_or_detached_receipt_loses_only_the_estimate() -> Result<()> {
    let f = Fixture::with_files(&SMALL.files())?;
    run(&f, &SMALL.original(SMALL.safetensors), &SMALL.config())?;
    let cache: Value = serde_json::from_str(&f.db.read_index("publishers-v1")?.unwrap())?;
    for (path, value) in [
        (
            "/memory/tiedEmbeddingParameters",
            json!(151_936 * SMALL.hidden + 1),
        ),
        ("/memory/tiedEmbeddingParameters", Value::Null),
        ("/memory/tiedListing", Value::Null),
        ("/memory/baseRevision", json!("f".repeat(40))),
        ("/memory/cacheBytesPerToken", json!(114_692)),
        ("/data/value/architecture", json!("qwen2")),
        ("/data/value/source", json!("another/Qwen3-0.6B")),
        ("/data/value/revision", json!("d".repeat(40))),
        ("/data/value/dimensions/parameters", json!(SMALL.gguf + 1)),
        ("/data/value/dimensions/contextLimit", json!(8192)),
    ] {
        let mut damaged = cache.clone();
        *damaged["records"][0].pointer_mut(path).unwrap() = value;
        f.db.write_index("publishers-v1", &damaged.to_string(), || Ok(()))?;
        assert!(f.saved()?.get("memory").is_none(), "{path}");
    }
    Ok(())
}
