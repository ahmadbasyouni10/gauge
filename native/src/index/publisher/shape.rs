//! Cross-check a text model's published dimensions against its GGUF summary.
//! This estimates F16 KV storage. It cannot establish what a file contains.
use serde::Deserialize;
use std::num::{NonZeroU16, NonZeroU32};

// Permit a family default only when the override is absent. An explicit
// null is ambiguous for these fields (unlike sliding_window on Qwen3).
pub(super) fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

// A custom layer schedule, recurrent pass or extra projection can change the
// cache without changing the family name. Admit only known config fields.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    architectures: [String; 1],
    model_type: String,
    hidden_act: String,
    hidden_size: NonZeroU32,
    intermediate_size: NonZeroU32,
    vocab_size: NonZeroU32,
    tie_word_embeddings: bool,
    num_hidden_layers: NonZeroU16,
    num_attention_heads: NonZeroU16,
    num_key_value_heads: NonZeroU16,
    #[serde(default, deserialize_with = "present")]
    head_dim: Option<NonZeroU32>,
    max_position_embeddings: NonZeroU32,
    use_cache: bool,
    #[serde(default, deserialize_with = "present")]
    attention_bias: Option<bool>,
    #[serde(default)]
    mlp_bias: bool,
    #[serde(default, deserialize_with = "present")]
    use_sliding_window: Option<bool>,
    sliding_window: Option<NonZeroU32>,
    #[serde(default, deserialize_with = "present")]
    layer_types: Option<Vec<String>>,
    #[serde(default, rename = "rope_scaling")]
    _rope_scaling: (),
    #[serde(rename = "max_window_layers")]
    _max_window_layers: Option<u32>,
    #[serde(rename = "pretraining_tp")]
    _pretraining_tp: Option<NonZeroU32>,
    #[serde(rename = "rope_theta")]
    _rope_theta: Option<f64>,
    #[serde(rename = "rms_norm_eps")]
    _rms_norm_eps: Option<f64>,
    #[serde(rename = "attention_dropout")]
    _attention_dropout: Option<f64>,
    #[serde(rename = "initializer_range")]
    _initializer_range: Option<f64>,
    #[serde(rename = "bos_token_id")]
    _bos: Option<u32>,
    #[serde(rename = "eos_token_id")]
    _eos: Option<u32>,
    #[serde(rename = "pad_token_id")]
    _pad: Option<u32>,
    #[serde(rename = "torch_dtype", alias = "dtype")]
    _dtype: Option<String>,
    #[serde(rename = "transformers_version")]
    _version: Option<String>,
}

/// Number of dense blocks and bytes per position for a 16-bit KV cache.
pub(super) fn cache_layout(
    config: &str,
    architecture: &str,
    parameters: u64,
    context_limit: u64,
    extra_parameters: Option<u64>,
) -> Option<(u16, u64)> {
    // Serde can deserialize a struct from a positional array as well.
    if config.len() > 64 * 1024 || !config.trim_start().starts_with('{') {
        return None;
    }
    let c: Config = serde_json::from_str(config).ok()?;
    let layers = c.num_hidden_layers.get();
    if c.model_type != architecture
        || u64::from(c.max_position_embeddings.get()) != context_limit
        || c.hidden_act != "silu"
        || !c.use_cache
        || c.mlp_bias
        || c.attention_bias == Some(true)
        || c.use_sliding_window == Some(true)
        // Qwen2 publishes a window size even when it is explicitly disabled.
        || (c.sliding_window.is_some()
            && (c.use_sliding_window != Some(false) || architecture == "llama"))
        || c.layer_types.as_ref().is_some_and(|types| {
            types.len() != usize::from(layers) || types.iter().any(|t| t != "full_attention")
        })
        || layers > 998
    {
        return None;
    }

    // Even the largest intermediate (layers × hidden × heads × head width)
    // fits in u128 with the u16/u32 inputs above. Keep exact integer counts.
    let h = u128::from(c.hidden_size.get());
    let heads = u128::from(c.num_attention_heads.get());
    let kv_heads = u128::from(c.num_key_value_heads.get());
    if !heads.is_multiple_of(kv_heads) || !h.is_multiple_of(heads) {
        return None;
    }
    let d = c.head_dim.map_or(h / heads, |w| u128::from(w.get()));
    if !d.is_multiple_of(2) {
        return None;
    }
    let q = heads * d;
    let k = kv_heads * d;
    let extra = match (architecture, c.architectures[0].as_str()) {
        // Qwen2 biases Q, K and V. Qwen3 normalizes Q and K per head and
        // can project to a wider space than the hidden state.
        ("qwen2", "Qwen2ForCausalLM") if q == h && c.attention_bias.is_none() => q + 2 * k,
        ("qwen3", "Qwen3ForCausalLM") if c.head_dim.is_some() => 2 * d,
        ("llama", "LlamaForCausalLM") if q == h => 0,
        _ => return None,
    };

    // Q and output, K and V, gated MLP, two norms, family-specific terms.
    let block = h * (2 * q + 2 * k + 3 * u128::from(c.intermediate_size.get()) + 2) + extra;
    let embeddings = h * u128::from(c.vocab_size.get()) * if c.tie_word_embeddings { 1 } else { 2 };
    let total = embeddings + h + u128::from(layers) * block;
    // Some Qwen3 sources count both the input matrix and the tied LM head.
    // The GGUF must still match every unique parameter, including Q/K norms.
    if let Some(extra) = extra_parameters
        && !(architecture == "qwen3"
            && c.attention_bias == Some(false)
            && c.tie_word_embeddings
            && c.vocab_size.get() > 1
            && u128::from(extra) == embeddings)
    {
        return None;
    }
    // Apply the catalog's layer and per-token limits. F16 uses two bytes
    // each for the key and the value at every KV head in every block.
    let bytes = u64::try_from(4 * k * u128::from(layers)).ok()?;
    (total == u128::from(parameters) && bytes <= 8_388_608).then_some((layers, bytes))
}

#[cfg(test)]
pub(super) mod tests;
