//! Synthetic memory readings. No driver calls or model loads.
use gauge_local::{
    catalog::Catalog,
    plan::{Choices, MIB, placement},
    sensors::Machine,
};
use serde_json::json;

const CONTEXTS: [u32; 5] = [2048, 4096, 8192, 16384, 32768];
const ROOM: u64 = 64 * 1024 * MIB;

fn desktop() -> Machine {
    serde_json::from_value(json!({
        "platform":"windows", "arch":"x86_64", "at":0, "cpu":"Fixture", "threads":8,
        "apps":[], "busy":false, "unified":false, "ramTotal":ROOM, "ramAvailable":ROOM,
        "gpus":[{"name":"Card", "vendor":"Fixture", "index":0, "backend":"cuda",
                 "total":ROOM, "free":ROOM}]
    }))
    .unwrap()
}

fn options(context: u32) -> Choices {
    Choices {
        context,
        ..Choices::default()
    }
}

#[test]
fn compare_each_reported_cache_buffer_to_the_pinned_loader() {
    let readings: serde_json::Value =
        serde_json::from_str(include_str!("../../docs/research/cache-loads.json")).unwrap();
    assert_eq!(readings["unit"], "MiB");
    assert_eq!(readings["cache"], "f16");
    let catalog = Catalog::bundled().unwrap();
    let mut pc = desktop();
    pc.platform = "linux".into();
    for row in readings["loads"].as_array().unwrap() {
        let id = row["model"].as_str().unwrap();
        let model = catalog.get(id).unwrap();
        assert_eq!(model.identity(), readings["sha256"][id]);
        let context = row["context"].as_u64().unwrap() as u32;
        let layers = row["layers"].as_u64().unwrap() as u32;
        let estimate = placement(&pc, model, &options(context), Some(layers)).context_memory;
        assert!(row.get("hostKv").is_some() || row.get("deviceKv").is_some());
        for (field, bytes) in [
            ("hostKv", estimate.host_kv),
            ("deviceKv", estimate.device_kv),
            ("hostState", estimate.host_state),
            ("deviceState", estimate.device_state),
        ] {
            // The loader writes two decimal places. Missing rows cannot
            // substantiate a measurement, including a claim of zero bytes.
            if let Some(value) = row.get(field) {
                let difference = value.as_f64().unwrap() - bytes as f64 / MIB as f64;
                assert!(
                    difference.abs() <= 0.005,
                    "{field} off by {difference} MiB in {row}"
                );
            } else {
                assert_eq!(bytes, 0, "No loader row for expected {field} in {row}");
            }
        }
    }
}

fn settings() -> impl Iterator<Item = Choices> {
    CONTEXTS.into_iter().flat_map(|n| {
        [false, true].map(|reserve| Choices {
            reserve,
            ..options(n)
        })
    })
}

#[test]
fn auto_and_manual_agree_at_each_byte_boundary() {
    for backend in ["cuda", "vulkan"] {
        let mut roomy = desktop();
        roomy.gpus[0].backend = backend.into();
        check_boundaries(roomy);
    }
}

fn check_boundaries(roomy: Machine) {
    for model in Catalog::bundled().unwrap().models {
        for opts in settings() {
            let quote = |pc: &Machine, n| placement(pc, &model, &opts, n);
            let mut prev = quote(&roomy, Some(0));
            for layers in 1..=model.layers + 1 {
                let case = format!(
                    "{} {} {layers} layers {opts:?}",
                    roomy.gpus[0].backend, model.id
                );
                let point = quote(&roomy, Some(layers));
                assert!(point.gpu_needed > prev.gpu_needed, "{case}");
                assert!(point.ram_needed < prev.ram_needed, "{case}");
                if layers > 1 {
                    let moved = point.gpu_needed - prev.gpu_needed;
                    assert_eq!(prev.ram_needed - point.ram_needed, moved, "{case}");
                }
                if opts.reserve {
                    let normal = placement(&roomy, &model, &options(opts.context), Some(layers));
                    assert!(point.reserve_ram > normal.reserve_ram, "{case}");
                    assert!(point.reserve_gpu > normal.reserve_gpu, "{case}");
                }

                let mut pc = roomy.clone();
                let ram = point.ram_needed + point.reserve_ram;
                let gpu = point.gpu_needed + point.reserve_gpu;
                pc.gpus[0].free = Some(gpu);
                // At this GPU limit, every smaller split needs more RAM.
                for (free, reason) in [(ram, None), (ram - 1, Some("memory"))] {
                    pc.ram_available = Some(free);
                    for request in [Some(layers), None] {
                        let plan = quote(&pc, request);
                        let actual = (plan.layers, plan.blocked.as_deref());
                        assert_eq!(actual, (layers, reason), "{case}, request={request:?}");
                    }
                }
                pc.ram_available = Some(ROOM);
                pc.gpus[0].free = Some(gpu - 1);
                let manual = quote(&pc, Some(layers));
                assert_eq!(manual.blocked.as_deref(), Some("gpu"), "{case}");
                let auto = quote(&pc, None);
                assert_eq!((auto.layers, auto.blocked), (layers - 1, None), "{case}");
                prev = point;
            }
        }
    }
}

#[test]
fn vulkan_prices_the_output_before_any_block_or_conversation_memory() {
    let mut pc = desktop();
    pc.gpus[0].backend = "vulkan".into();
    let mut model = Catalog::bundled().unwrap().get("q35-9").unwrap().clone();
    let opts = options(4096);
    // File spans, not observed Vulkan allocations. The first step is much
    // larger than the proportional estimate for this exact Q4 file.
    let output = 834_371_584;
    let conversation = 128 * MIB + 24 * 2_195_456;
    let limit = output + 2 * 768 * MIB;
    pc.gpus[0].free = Some(limit - 1);
    let manual = placement(&pc, &model, &opts, Some(1));
    assert_eq!(manual.blocked.as_deref(), Some("gpu"));
    let cpu = placement(&pc, &model, &opts, None);
    assert_eq!((cpu.layers, cpu.gpu, cpu.gpu_needed), (0, None, 0));
    assert_eq!(cpu.ram_needed, model.bytes() + conversation + 512 * MIB);
    assert_eq!(cpu.loading_ram, None);

    pc.gpus[0].free = Some(limit);
    let first = placement(&pc, &model, &opts, None);
    assert_eq!(first.backend, "vulkan");
    assert_eq!((first.layers, first.blocked), (1, None));
    assert_eq!(first.gpu_needed, output + 768 * MIB);
    let loading = model.bytes() + conversation + 384 * MIB;
    assert_eq!(first.ram_needed, loading - output);
    assert_eq!(first.loading_ram, Some(loading));
    assert_eq!(first.context_memory.device(), 0);
    let next = placement(&pc, &model, &opts, Some(2));
    assert_eq!(next.gpu_needed - first.gpu_needed, 130_975_744 + 16 * MIB);
    assert_eq!(next.context_memory.device(), 16 * MIB);

    // Same size and architecture with a different fingerprint has no spans.
    model.files[0].sha256 = "0".repeat(64);
    let unknown = placement(&pc, &model, &opts, Some(1));
    assert!(unknown.layout.is_none());
    assert_eq!(unknown.gpu_needed, model.bytes() / 33 + 768 * MIB);
}

#[test]
fn context_growth_counts_once_and_windows_loading_includes_the_host_share() {
    let pc = desktop();
    for model in Catalog::bundled().unwrap().models {
        // See docs/research/cache-sources.md. At these lengths Gemma's sliding
        // windows are full. Qwen4's indexer keys grow with its attention cache.
        let per_token = match model.id.as_str() {
            "gemma4-e4" => 16_384,
            "q4-35" => 25_600,
            _ => model.kv_bytes,
        };
        for &context in &CONTEXTS[1..] {
            let added = u64::from(context - CONTEXTS[0]) * per_token;
            let mut previous_gpu = 0;
            for layers in 0..=model.layers + 1 {
                let case = format!("{} {context} tokens, {layers} layers", model.id);
                let quote = |n| placement(&pc, &model, &options(n), Some(layers));
                let short = quote(CONTEXTS[0]);
                let long = quote(context);
                let gpu = long.gpu_needed - short.gpu_needed;
                let ram = long.ram_needed - short.ram_needed;
                assert_eq!(gpu + ram, added, "{case}");
                assert!(gpu >= previous_gpu, "{case}");
                if layers == 0 {
                    assert_eq!((gpu, long.loading_ram), (0, None), "{case}");
                } else {
                    let loading = long.loading_ram.unwrap();
                    assert!(loading > long.ram_needed, "{case}");
                    assert_eq!(loading - short.loading_ram.unwrap(), ram, "{case}");
                }
                if layers == 1 {
                    assert!(ram > 0, "{case}");
                }
                previous_gpu = gpu;
            }
            assert_eq!(previous_gpu, added, "{}", model.id);
        }
    }
}

#[test]
fn context_growth_follows_the_blocks_that_store_attention_keys_and_values() {
    let pc = desktop();
    let catalog = Catalog::bundled().unwrap();
    let check = |id: &str, spans: bool, total_mib: u64, points: &[(u32, u64)]| {
        let model = catalog.get(id).unwrap();
        for &(layers, gpu_mib) in points {
            let quote = |n| placement(&pc, model, &options(n), Some(layers));
            let short = quote(4096);
            let long = quote(8192);
            assert_eq!(short.layout.is_some(), spans, "{id}");
            let gpu = long.gpu_needed - short.gpu_needed;
            let ram = long.ram_needed - short.ram_needed;
            assert_eq!(gpu, gpu_mib * MIB, "{id} {layers} layers");
            assert_eq!(ram, (total_mib - gpu_mib) * MIB, "{id} {layers} layers");
        }
    };
    // b13171 moves the output first. Adding 4096 tokens costs 16 MiB
    // per Qwen3.5 attention block, with or without reviewed weight spans.
    let qwen = &[(1, 0), (2, 16), (5, 16), (16, 64), (33, 128)];
    check("q35-9", true, 128, qwen);
    check("q35-9-q8_0", false, 128, qwen);
    // Skip Gemma's 18 sharing blocks and Qwen4's prediction block.
    check("gemma4-e4", false, 64, &[(19, 0), (20, 16)]);
    check("q4-35", true, 100, &[(2, 0), (3, 10)]);
}

#[test]
fn metal_and_processor_count_one_pool_at_every_split() {
    let mut pc = desktop();
    pc.platform = "macos".into();
    pc.arch = "aarch64".into();
    pc.unified = true;
    pc.gpus[0].backend = "metal".into();
    pc.gpus[0].free = None;
    pc.gpus[0].total = None;
    let catalog = Catalog::bundled().unwrap();
    let model = catalog.get("q35-9").unwrap();
    for layers in 0..=model.layers + 1 {
        let short = placement(&pc, model, &options(CONTEXTS[0]), Some(layers));
        for opts in settings() {
            let quote = |pc: &Machine, n| placement(pc, model, &opts, n);
            let point = quote(&pc, Some(layers));
            assert_eq!(point.layers, layers);
            assert!(point.layout.is_none());
            let added = u64::from(opts.context - CONTEXTS[0]) * model.kv_bytes;
            assert_eq!(point.ram_needed - short.ram_needed, added);
            assert_eq!((point.gpu_needed, point.reserve_gpu), (0, 0));
            assert_eq!(point.loading_ram, None);

            let mut pc = pc.clone();
            let limit = point.ram_needed + point.reserve_ram;
            pc.ram_available = Some(limit);
            assert_eq!(quote(&pc, Some(layers)).blocked, None);
            assert_eq!(quote(&pc, None).blocked, None);
            pc.ram_available = Some(limit - 1);
            assert_eq!(quote(&pc, Some(layers)).blocked.as_deref(), Some("memory"));
            let auto = quote(&pc, None);
            if layers == 0 {
                assert_eq!(auto.blocked.as_deref(), Some("memory"));
            } else {
                assert_eq!((auto.layers, auto.blocked), (0, None));
            }
        }
    }
}

#[test]
fn missing_card_or_free_reading_cannot_authorize_offload() {
    let catalog = Catalog::bundled().unwrap();
    let model = catalog.get("q35-9").unwrap();
    let mut unreadable = desktop();
    unreadable.gpus[0].free = None;
    let mut missing_total = desktop();
    missing_total.gpus[0].backend = "vulkan".into();
    missing_total.gpus[0].total = None;
    let mut absent = desktop();
    absent.gpus.clear();
    for pc in [unreadable, missing_total, absent] {
        let quote = |n| placement(&pc, model, &Choices::default(), n);
        let auto = quote(None);
        assert!(auto.layout.is_none());
        assert_eq!((auto.layers, auto.gpu, auto.blocked), (0, None, None));
        assert_eq!((auto.gpu_needed, auto.reserve_gpu), (0, 0));
        assert_eq!(auto.ram_needed, quote(Some(0)).ram_needed);
        let manual = quote(Some(1));
        assert_eq!(manual.gpu, None);
        assert_eq!(manual.blocked.as_deref(), Some("gpuUnknown"));
    }
}
