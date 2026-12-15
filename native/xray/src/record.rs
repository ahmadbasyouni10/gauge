use crate::abi::{Api, GGML_OP_GLU, GGML_OP_UNARY, ggml_backend_buffer_t, ggml_tensor};
use serde::{Deserialize, Serialize};
use std::ffi::{CStr, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};

const MAX_NODES: usize = 8192;
pub(crate) const MAX_PROMPT: usize = 64;

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trace {
    pub prompt_tokens: u32,
    pub prefill: Graph,
    pub decode: Graph,
}

#[derive(Default, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub omitted: u32,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub op: String,
    pub stage: Stage,
    /// GGML element counts, fastest-changing dimension first.
    pub shape: [i64; 4],
    /// Zero-based layer, only when the graph supplies an identifiable suffix.
    pub layer: Option<u32>,
    /// Output buffer location. A callback does not identify the executing backend.
    pub device: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Embedding,
    Attention,
    Recurrent,
    Experts,
    FeedForward,
    Normalization,
    Residual,
    Output,
    Layout,
    Other,
}

impl Graph {
    fn push(&mut self, read: impl FnOnce() -> Node) {
        if self.nodes.len() < MAX_NODES {
            self.nodes.push(read());
        } else {
            self.omitted = self.omitted.saturating_add(1);
        }
    }

    fn valid(&self) -> bool {
        (1..=MAX_NODES).contains(&self.nodes.len())
            && (self.omitted == 0 || self.nodes.len() == MAX_NODES)
            && self.nodes.iter().all(|n| {
                valid_op(&n.op)
                    && n.device.as_deref().is_none_or(valid_device)
                    && n.shape
                        .iter()
                        .all(|d| (0..=9_007_199_254_740_991).contains(d))
            })
    }
}

impl Trace {
    pub(crate) fn valid(&self) -> bool {
        (2..=MAX_PROMPT as u32).contains(&self.prompt_tokens)
            && self.prefill.valid()
            && self.decode.valid()
    }
}

fn valid_op(op: &str) -> bool {
    (1..=64).contains(&op.len())
        && op
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
}

pub(crate) fn matches_device(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix)
        .is_some_and(|index| index.len() <= 4 && index.bytes().all(|b| b.is_ascii_digit()))
}

fn valid_device(name: &str) -> bool {
    matches!(name, "CPU" | "Host")
        || ["CUDA", "Vulkan", "MTL"]
            .iter()
            .any(|p| matches_device(name, p))
}

// Names are hints from the pinned graph builders. Never guess the layer of
// an anonymous node from its neighbors, or return arbitrary tensor labels.
fn classify(name: &str, op: &str, layers: u32) -> (Stage, Option<u32>) {
    use Stage::*;
    // A view can inherit its source label, e.g. "Kcur-2 (view) (permuted)".
    let name = name.split_once(" (").map_or(name, |(label, _)| label);
    let (label, layer) = name
        .rsplit_once('-')
        .and_then(|(head, tail)| tail.parse::<u32>().ok().map(|i| (head, i)))
        .filter(|(_, i)| *i < layers)
        .map_or((name, None), |(head, i)| (head, Some(i)));
    let stage = match label {
        "embd" | "inp_embd" | "model.input_embed" => Embedding,
        "result_output" | "result_embd" | "result_embd_pooled" => Output,
        "attn_residual" | "ffn_inp" | "l_out" if op == "ADD" => Residual,
        "norm" | "norm_w" | "attn_norm" | "ffn_norm" | "result_norm" | "attn_post_norm" => {
            Normalization
        }
        s if s.starts_with("ffn_moe_") || s.starts_with("moe_") => Experts,
        s if s.starts_with("ffn_") => FeedForward,
        s if s.starts_with("linear_attn_")
            || s.starts_with("ssm_")
            || s.starts_with("conv_output_") =>
        {
            Recurrent
        }
        s if ["attn_", "Qcur", "Kcur", "Vcur", "kq", "fattn"]
            .iter()
            .any(|p| s.starts_with(p)) =>
        {
            Attention
        }
        _ => {
            return (
                match op {
                    "RMS_NORM" | "NORM" | "GROUP_NORM" => Normalization,
                    "FLASH_ATTN_EXT" | "ROPE" => Attention,
                    "SSM_CONV" | "SSM_SCAN" | "GATED_DELTA_NET" => Recurrent,
                    "VIEW" | "PERMUTE" | "TRANSPOSE" | "RESHAPE" | "CONT" | "CPY" | "DUP"
                    | "GET_ROWS" | "SET_ROWS" => Layout,
                    _ => Other,
                },
                None,
            );
        }
    };
    (stage, layer)
}

pub(crate) struct Recorder<'a> {
    pub api: &'a Api,
    pub layers: u32,
    pub active: Option<Graph>,
    pub failed: bool,
}

// SAFETY: the scheduler calls this synchronously. A single Recorder stays at
// the supplied address until the context is freed. Only metadata is copied.
pub(crate) unsafe extern "C" fn observe(t: *mut ggml_tensor, ask: bool, data: *mut c_void) -> bool {
    let recorder = unsafe { &mut *data.cast::<Recorder<'_>>() };
    let Some(graph) = recorder.active.as_mut() else {
        return !ask;
    };
    if ask {
        return true;
    }
    let api = recorder.api;
    let layers = recorder.layers;
    if t.is_null()
        || catch_unwind(AssertUnwindSafe(|| {
            graph.push(|| unsafe { read_node(api, &*t, layers) });
        }))
        .is_err()
    {
        recorder.failed = true;
        return false;
    }
    true
}

unsafe fn read_node(api: &Api, t: &ggml_tensor, layers: u32) -> Node {
    // Use only ggml's static name tables. A general op description may
    // expose a custom identifier. UNARY and GLU have static sub-op tables.
    // SAFETY: b13171 keeps the node alive until the callback returns.
    let op = unsafe {
        c_string(match t.op {
            GGML_OP_UNARY | GGML_OP_GLU => (api.ggml_op_desc)(t),
            _ => (api.ggml_op_name)(t.op),
        })
    };
    let name = unsafe { CStr::from_ptr(t.name.as_ptr()) }
        .to_str()
        .unwrap_or("");
    let (stage, layer) = classify(name, &op, layers);
    let device = unsafe { output_device(api, t.buffer) };
    Node {
        op,
        stage,
        layer,
        device,
        shape: t.ne,
    }
}

unsafe fn output_device(api: &Api, buffer: ggml_backend_buffer_t) -> Option<String> {
    if buffer.is_null() {
        return None;
    }
    // SAFETY: each handle belongs to the tensor whose callback is in progress.
    unsafe {
        let kind = (api.ggml_backend_buffer_get_type)(buffer);
        if kind.is_null() {
            return None;
        }
        if kind == (api.ggml_backend_cpu_buffer_type)() {
            return Some("CPU".into());
        }
        if (api.ggml_backend_buft_is_host)(kind) {
            return Some("Host".into());
        }
        let dev = (api.ggml_backend_buft_get_device)(kind);
        if dev.is_null() {
            return None;
        }
        let name = c_string((api.ggml_backend_dev_name)(dev));
        valid_device(&name).then_some(name)
    }
}

pub(crate) unsafe fn c_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    // SAFETY: callers pass only NUL-terminated strings from the bound library.
    unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_hints_and_anonymous_nodes_do_not_borrow_a_layer() {
        assert_eq!(classify("Qcur-0", "ROPE", 24), (Stage::Attention, Some(0)));
        assert_eq!(
            classify("Kcur-2 (view) (permuted)", "PERMUTE", 24),
            (Stage::Attention, Some(2))
        );
        assert_eq!(
            classify("ffn_moe_topk-23", "VIEW", 24),
            (Stage::Experts, Some(23))
        );
        assert_eq!(classify("l_out-1", "ADD", 24), (Stage::Residual, Some(1)));
        assert_eq!(
            classify("result_output", "MUL_MAT", 24),
            (Stage::Output, None)
        );
        assert_eq!(classify("node_23", "VIEW", 24), (Stage::Layout, None));
        assert_eq!(classify("unknown-5", "ADD", 24), (Stage::Other, None));
        assert_eq!(classify("Qcur-24", "ROPE", 24).1, None);
    }

    #[test]
    fn cap_is_per_graph_and_overflow_is_explicit() {
        let mut graph = Graph::default();
        for _ in 0..MAX_NODES {
            graph.push(|| Node {
                op: "ADD".into(),
                stage: Stage::Other,
                shape: [1; 4],
                layer: None,
                device: None,
            });
        }
        graph.push(|| panic!("must not read overflow tensors"));
        assert!(graph.valid());
        assert_eq!(graph.omitted, 1);
        assert_eq!(graph.nodes.len(), MAX_NODES);
        assert!(serde_json::to_vec(&graph).unwrap().len() < crate::MAX_BYTES / 2);
    }

    #[test]
    fn names_cannot_carry_paths_logs_or_device_details() {
        for invalid in [
            "/my/files",
            "GPU serial 123",
            "CUDA-1",
            "CUDA12345",
            "CPU\nCPU",
        ] {
            assert!(!valid_device(invalid));
        }
        assert!(valid_device("Vulkan1"));
        assert!(!valid_op("some text"));
        assert!(!valid_op("C:\\folder"));
        assert!(valid_op("FLASH_ATTN_EXT"));
    }
}
