use super::cache_layout;
use serde_json::{Value, json};

// Public config.json dimensions checked 2026-12-16 UTC. Keep the totals
// independent of the parser so a missed norm or bias breaks these checks.
// Qwen/Qwen2.5-1.5B-Instruct @ 989aa7980e4cf806f80c7fef2b1adb7bc71aa306
pub(in crate::index::publisher) fn qwen2() -> Value {
    json!({
        "architectures": ["Qwen2ForCausalLM"], "model_type": "qwen2",
        "hidden_size": 1536, "intermediate_size": 8960, "num_hidden_layers": 28,
        "num_attention_heads": 12, "num_key_value_heads": 2, "hidden_act": "silu",
        "max_position_embeddings": 32768, "max_window_layers": 21,
        "sliding_window": 32768, "use_sliding_window": false, "use_cache": true,
        "vocab_size": 151936, "tie_word_embeddings": true, "rope_theta": 1000000.0,
        "attention_dropout": 0.0, "bos_token_id": 151643, "eos_token_id": 151645,
        "initializer_range": 0.02, "rms_norm_eps": 1e-6,
        "torch_dtype": "bfloat16", "transformers_version": "4.43.1"
    })
}

fn estimate(config: &Value) -> Option<(u16, u64)> {
    cache_layout(&config.to_string(), "qwen2", 1_543_714_304, 32_768, None)
}

#[test]
fn qwen2_counts_qkv_bias_and_requires_the_exact_gguf_summary() {
    let c = qwen2();
    assert_eq!(estimate(&c), Some((28, 28_672)));
    for (arch, count, limit) in [
        ("qwen3", 1_543_714_304, 32_768),
        ("qwen2", 1_543_714_304, 65_536),
        ("qwen2", 1_543_714_303, 32_768),
        ("qwen2", 1_543_714_304 - 28 * 2048, 32_768),
    ] {
        assert_eq!(cache_layout(&c.to_string(), arch, count, limit, None), None);
    }
}

#[test]
fn qwen3_uses_published_width_even_when_hidden_per_head_is_smaller() {
    // Qwen/Qwen3-4B-Instruct-2507 @ cdbee75f17c01a7cc42f958dc650907174af0554
    // unsloth/Qwen3-4B-Instruct-2507-GGUF @ a06e946bb6b655725eafa393f4a9745d460374c9
    let mut c = json!({
        "architectures": ["Qwen3ForCausalLM"], "model_type": "qwen3",
        "hidden_size": 2560, "intermediate_size": 9728, "num_hidden_layers": 36,
        "num_attention_heads": 32, "num_key_value_heads": 8, "head_dim": 128,
        "hidden_act": "silu", "attention_bias": false, "max_position_embeddings": 262144,
        "max_window_layers": 36, "sliding_window": null, "use_sliding_window": false,
        "use_cache": true, "vocab_size": 151936, "tie_word_embeddings": true,
        "rope_scaling": null, "rope_theta": 5000000
    });
    let check = |c: &Value| cache_layout(&c.to_string(), "qwen3", 4_022_468_096, 262_144, None);
    assert_eq!(check(&c), Some((36, 147_456)));
    c["head_dim"] = json!(80);
    assert_eq!(check(&c), None);
    c.as_object_mut().unwrap().remove("head_dim");
    assert_eq!(check(&c), None);
}

#[test]
fn llama_counts_both_embeddings_when_untied() {
    // TinyLlama/TinyLlama-1.1B-Chat-v1.0 @ fe8a4ea1ffedaf415f4da2f062534de366a451e6
    // TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF @ 52e7645ba7c309695bec7ac98f4f005b139cf465
    let mut c = json!({
        "architectures": ["LlamaForCausalLM"], "model_type": "llama",
        "hidden_size": 2048, "intermediate_size": 5632, "num_hidden_layers": 22,
        "num_attention_heads": 32, "num_key_value_heads": 4, "hidden_act": "silu",
        "attention_bias": false, "max_position_embeddings": 2048, "pretraining_tp": 1,
        "rope_scaling": null, "use_cache": true, "vocab_size": 32000,
        "tie_word_embeddings": false
    });
    let check = |c: &Value| cache_layout(&c.to_string(), "llama", 1_100_048_384, 2048, None);
    assert_eq!(check(&c), Some((22, 22_528)));
    c["tie_word_embeddings"] = json!(true);
    assert_eq!(check(&c), None);
    c["tie_word_embeddings"] = json!(false);
    c["head_dim"] = json!(128);
    assert_eq!(check(&c), None);
}

#[test]
fn no_unrecognized_projections_loops_or_windows_even_under_a_known_label() {
    let mut c = qwen2();
    c["layer_types"] = json!(vec!["full_attention"; 28]);
    assert_eq!(estimate(&c), Some((28, 28_672)));
    c["layer_types"][27] = json!("linear_attention");
    assert_eq!(estimate(&c), None);
    for (key, value) in [
        ("architectures", json!(["NanbeigeForCausalLM"])),
        ("architectures", json!(["Qwen2ForCausalLM", "Other"])),
        ("model_type", json!("qwen2_moe")),
        ("num_experts", json!(4)),
        ("num_loops", json!(2)),
        ("auto_map", json!({"AutoConfig": "custom.Config"})),
        ("kv_channels", json!(128)),
        ("v_head_dim", json!(64)),
        ("vision_config", json!({})),
        ("layer_types", json!(["full_attention"])),
        ("use_sliding_window", json!(true)),
        ("use_sliding_window", Value::Null),
        ("rope_scaling", json!({"factor": 2.0})),
        ("use_cache", json!(false)),
        ("mlp_bias", json!(true)),
        ("attention_bias", json!(false)),
        ("head_dim", json!(64)),
        ("head_dim", Value::Null),
        ("attention_bias", Value::Null),
        ("layer_types", Value::Null),
    ] {
        let mut c = qwen2();
        c[key] = value;
        assert_eq!(estimate(&c), None, "{key}");
    }
    let mut c = qwen2();
    c.as_object_mut().unwrap().remove("use_sliding_window");
    assert_eq!(estimate(&c), None);
}

#[test]
fn required_evidence_cannot_be_missing_duplicated_or_malformed() {
    for key in [
        "architectures",
        "model_type",
        "hidden_size",
        "intermediate_size",
        "num_attention_heads",
        "num_key_value_heads",
        "num_hidden_layers",
        "vocab_size",
        "tie_word_embeddings",
        "max_position_embeddings",
        "use_cache",
    ] {
        let mut c = qwen2();
        c.as_object_mut().unwrap().remove(key);
        assert_eq!(estimate(&c), None, "{key}");
    }
    for value in [
        json!(0),
        json!(-2),
        json!(2.0),
        json!("2"),
        json!(5),
        json!(u64::MAX),
    ] {
        let mut c = qwen2();
        c["num_key_value_heads"] = value;
        assert_eq!(estimate(&c), None);
    }
    let c = qwen2().to_string();
    let duplicate = c.replacen('{', r#"{"hidden_size":1536,"#, 1);
    for bad in [
        duplicate,
        format!("{c}[]"),
        format!("{c}{}", " ".repeat(65536)),
    ] {
        assert_eq!(
            cache_layout(&bad, "qwen2", 1_543_714_304, 32_768, None),
            None
        );
    }
}

#[test]
fn matched_synthetic_totals_still_require_valid_groups_and_catalog_limits() {
    // Same untied model with full multi-head (32) or grouped KV heads.
    for (layers, heads, parameters, bytes) in [
        (512, 32, 86_165_688_320, Some((512, 8_388_608))),
        (513, 32, 86_333_468_672, None),
        (998, 8, 142_591_447_040, Some((998, 4_087_808))),
        (999, 8, 142_734_061_568, None),
        (512, 7, 72_743_915_520, None),
    ] {
        let c = json!({
            "architectures": ["LlamaForCausalLM"], "model_type": "llama",
            "hidden_size": 4096, "intermediate_size": 8192, "num_hidden_layers": layers,
            "num_attention_heads": 32, "num_key_value_heads": heads, "hidden_act": "silu",
            "max_position_embeddings": 4096, "use_cache": true,
            "vocab_size": 32000, "tie_word_embeddings": false
        });
        assert_eq!(
            cache_layout(&c.to_string(), "llama", parameters, 4096, None),
            bytes
        );
    }
}

#[test]
fn extreme_projections_do_not_wrap_the_parameter_count() {
    let c = json!({
        "architectures": ["Qwen3ForCausalLM"], "model_type": "qwen3",
        "hidden_size": u32::MAX, "intermediate_size": u32::MAX, "num_hidden_layers": 998,
        "num_attention_heads": u16::MAX, "num_key_value_heads": 1, "head_dim": 128,
        "hidden_act": "silu", "attention_bias": false, "max_position_embeddings": 4096,
        "use_cache": true, "vocab_size": u32::MAX, "tie_word_embeddings": false
    });
    // The actual total is 55,338,358,706,508,530,969,063. Reject its low 64 bits.
    let wrapped = 16_573_229_453_585_672_679;
    assert_eq!(
        cache_layout(&c.to_string(), "qwen3", wrapped, 4096, None),
        None
    );
}
