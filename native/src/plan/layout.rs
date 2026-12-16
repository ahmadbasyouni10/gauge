//! Weight placement for reviewed GGUF files. The loader puts token embeddings
//! on the host and offloads the output first, then blocks in reverse order.
//! These are bytes on disk. Workspace, paging and allocator overhead are separate.
use crate::catalog::Variant;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    #[serde(rename = "asOf")]
    date: String,
    layouts: Vec<Layout>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Layout {
    identity: String,
    header: u64,
    host: u64,
    mapped: u64,
    output: u64,
    blocks: Vec<u64>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LayoutNote {
    as_of: String,
    host_bytes: u64,
    mapped_bytes: u64,
}

fn index() -> Option<&'static Index> {
    static INDEX: OnceLock<Option<Index>> = OnceLock::new();
    INDEX
        .get_or_init(|| serde_json::from_str(include_str!("../../data/layouts.json")).ok())
        .as_ref()
}

pub(super) fn reviewed(model: &Variant) -> Option<&'static Layout> {
    let identity = model.identity();
    index()?.layouts.iter().find(|r| {
        r.identity == identity
            && r.blocks.len() == model.layers as usize
            && r.output != 0
            && !r.blocks.contains(&0)
            && r.blocks
                .iter()
                .copied()
                .chain([r.header, r.host, r.mapped, r.output])
                .try_fold(0_u64, u64::checked_add)
                == Some(model.bytes())
    })
}

impl Layout {
    pub(super) fn note(&self) -> LayoutNote {
        LayoutNote {
            as_of: index().map(|i| i.date.clone()).unwrap_or_default(),
            host_bytes: self.host,
            mapped_bytes: self.mapped,
        }
    }

    fn placement_order(&self) -> impl Iterator<Item = u64> + '_ {
        std::iter::once(self.output).chain(self.blocks.iter().rev().copied())
    }

    pub(super) fn bytes(&self, layers: u32) -> u64 {
        self.placement_order().take(layers as usize).sum()
    }
}

// Find the last affordable slider position using the same rounded costs
// as a manual quote. Hybrid caches grow in steps, not a straight line.
pub(super) fn fit(max: u32, budget: u64, cost: impl Fn(u32) -> u64) -> u32 {
    let (mut lo, mut hi) = (0, max + 1);
    while lo + 1 < hi {
        let mid = lo.midpoint(hi);
        if cost(mid) <= budget {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    lo
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::Catalog;
    use std::collections::HashSet;

    #[test]
    fn every_entry_accounts_for_each_file_byte_and_every_slider_position() {
        let cat = Catalog::bundled().unwrap();
        let idx = index().unwrap();
        let mut seen = HashSet::new();
        assert!(
            time::OffsetDateTime::parse(&idx.date, &time::format_description::well_known::Rfc3339)
                .is_ok()
        );
        for item in &idx.layouts {
            assert!(seen.insert(&item.identity));
            let m = cat
                .models
                .iter()
                .find(|m| m.identity() == item.identity)
                .unwrap();
            let layout = reviewed(m).unwrap();
            let max = m.layers + 1;
            assert_eq!(layout.bytes(0), 0);
            assert_eq!(layout.bytes(1), item.output);
            assert_eq!(
                layout.bytes(max) + item.header + item.host + item.mapped,
                m.bytes()
            );
            for n in 1..=max {
                let boundary = layout.bytes(n);
                assert_eq!(fit(max, boundary, |g| layout.bytes(g)), n);
                assert_eq!(fit(max, boundary - 1, |g| layout.bytes(g)), n - 1);
            }
        }
    }

    #[test]
    fn the_lookup_shard_does_not_move_onto_the_graphics_card() {
        let mut m = Catalog::bundled().unwrap().get("q4-35").unwrap().clone();
        let layout = reviewed(&m).unwrap();
        assert_eq!(layout.mapped, 21_760_487_424);
        assert_eq!(layout.host, 1_017_118_720);
        assert!(layout.bytes(m.layers + 1) < m.files[0].bytes);
        m.files.swap(0, 1);
        assert!(reviewed(&m).is_none());
        m.files.swap(0, 1);
        m.files[0].bytes -= 1;
        assert!(reviewed(&m).is_none());
    }
}
