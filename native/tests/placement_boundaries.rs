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
    let roomy = desktop();
    for model in Catalog::bundled().unwrap().models {
        for opts in settings() {
            let quote = |pc: &Machine, n| placement(pc, &model, &opts, n);
            let mut prev = quote(&roomy, Some(0));
            for layers in 1..=model.layers + 1 {
                let case = format!("{} {layers} layers {opts:?}", model.id);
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
fn context_growth_counts_once_and_windows_loading_includes_the_host_share() {
    let pc = desktop();
    for model in Catalog::bundled().unwrap().models {
        for &context in &CONTEXTS[1..] {
            let added = u64::from(context - CONTEXTS[0]) * model.kv_bytes;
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
fn qwen35_9b_charges_only_offloaded_attention_blocks() {
    let pc = desktop();
    let catalog = Catalog::bundled().unwrap();
    // b13171 moves the output first. Adding 4096 tokens costs 16 MiB
    // per attention block. At 16 layers, four of eight are on the card.
    // Q4_K_M has reviewed weight spans. Q8_0 uses the same attention blocks.
    for (id, spans) in [("q35-9", true), ("q35-9-q8_0", false)] {
        let model = catalog.get(id).unwrap();
        for (layers, gpu_mib) in [(1, 0), (2, 16), (5, 16), (16, 64), (33, 128)] {
            let quote = |n| placement(&pc, model, &options(n), Some(layers));
            let short = quote(4096);
            let long = quote(8192);
            assert_eq!(short.layout.is_some(), spans, "{id}");
            let gpu = long.gpu_needed - short.gpu_needed;
            let ram = long.ram_needed - short.ram_needed;
            assert_eq!(gpu, gpu_mib * MIB, "{id} {layers} layers");
            assert_eq!(ram, (128 - gpu_mib) * MIB, "{id} {layers} layers");
        }
    }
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
    let mut absent = desktop();
    absent.gpus.clear();
    for pc in [unreadable, absent] {
        let quote = |n| placement(&pc, model, &Choices::default(), n);
        let auto = quote(None);
        assert_eq!((auto.layers, auto.gpu, auto.blocked), (0, None, None));
        assert_eq!((auto.gpu_needed, auto.reserve_gpu), (0, 0));
        assert_eq!(auto.ram_needed, quote(Some(0)).ram_needed);
        let manual = quote(Some(1));
        assert_eq!(manual.gpu, None);
        assert_eq!(manual.blocked.as_deref(), Some("gpuUnknown"));
    }
}
