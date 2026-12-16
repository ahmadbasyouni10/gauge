//! One b13171 context. A GPU layer count includes the output, which has no KV.
//! Each block keeps both its attention cache and recurrent state on its device.
//! See docs/research/cache-sources.md for the conversion and slot assumptions.
use super::{Catalog, Variant};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Debug, Default, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheBytes {
    pub host_kv: u64,
    pub device_kv: u64,
    pub host_state: u64,
    pub device_state: u64,
}

impl CacheBytes {
    pub fn device(self) -> u64 {
        self.device_kv + self.device_state
    }

    pub fn host(self) -> u64 {
        self.host_kv + self.host_state
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Index {
    as_of: String,
    profiles: Vec<Profile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Profile {
    anchors: Vec<String>,
    /// Excludes a prediction block or a suffix sharing earlier caches.
    active: Option<u32>,
    /// Sorted zero-based owners of the full-length cache.
    attention: Vec<u32>,
    bytes_per_token: Option<u64>,
    /// The remaining active blocks hold a fixed-size window or recurrent state.
    #[serde(default)]
    window_bytes: u64,
    #[serde(default)]
    state_bytes: u64,
    extra_state: Option<ExtraState>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExtraState {
    block: u32,
    bytes: u64,
}

struct Reviewed {
    index: Index,
    catalog: Catalog,
}

impl Reviewed {
    fn read() -> Option<Self> {
        let index: Index = serde_json::from_str(include_str!("../../data/cache.json")).ok()?;
        let catalog = Catalog::bundled().ok()?;
        time::OffsetDateTime::parse(&index.as_of, &time::format_description::well_known::Rfc3339)
            .ok()?;
        let mut revisions = HashSet::new();
        for p in &index.profiles {
            if p.anchors.is_empty()
                || p.bytes_per_token
                    .is_some_and(|n| !(1..=8_388_608).contains(&n))
                || (p.state_bytes != 0 && p.window_bytes != 0)
                || u32::try_from(p.state_bytes.max(p.window_bytes)).is_err()
                || p.extra_state
                    .as_ref()
                    .is_some_and(|x| p.state_bytes == 0 || u32::try_from(x.bytes).is_err())
            {
                return None;
            }
            for id in &p.anchors {
                let v = catalog.get(id).ok()?;
                let end = p.active.unwrap_or(v.layers);
                if !revisions.insert((&v.repo, &v.revision))
                    || !(1..=v.layers).contains(&end)
                    || p.attention.is_empty()
                    || !p.attention.windows(2).all(|w| w[0] < w[1])
                    || p.attention.iter().any(|b| *b >= end)
                    || p.extra_state
                        .as_ref()
                        .is_some_and(|x| x.block >= end || p.attention.contains(&x.block))
                {
                    return None;
                }
            }
        }
        Some(Self { index, catalog })
    }

    fn profile(&self, v: &Variant) -> Option<&Profile> {
        // A refreshed catalog may point at the identical bytes in a newer
        // revision. Unknown files can share geometry only at the pinned revision.
        let original = self.catalog.models.iter().find(|m| {
            m.quant == v.quant
                && m.files
                    .iter()
                    .map(|f| (&f.sha256, f.bytes))
                    .eq(v.files.iter().map(|f| (&f.sha256, f.bytes)))
        });
        self.index.profiles.iter().find(|p| {
            p.anchors.iter().any(|id| {
                self.catalog.get(id).is_ok_and(|base| {
                    let same_conversion =
                        |m: &Variant| m.repo == base.repo && m.revision == base.revision;
                    base.source == v.source
                        && base.layers == v.layers
                        && base.architecture == v.architecture
                        && base.experts == v.experts
                        && (p.bytes_per_token.is_none_or(|k| k == v.kv_bytes)
                            || base.kv_bytes == v.kv_bytes)
                        && (same_conversion(v) || original.is_some_and(same_conversion))
                })
            })
        })
    }
}

pub(super) struct Cache {
    layers: u32,
    full: u64,
    profile: Option<&'static Profile>,
    pub as_of: Option<&'static str>,
}

impl Cache {
    pub fn new(v: &Variant, context: u32) -> Self {
        static REVIEWED: OnceLock<Option<Reviewed>> = OnceLock::new();
        let index = REVIEWED.get_or_init(Reviewed::read).as_ref();
        let profile = index.and_then(|i| i.profile(v));
        let per_token = profile
            .and_then(|p| p.bytes_per_token)
            .unwrap_or(v.kv_bytes);
        Self {
            layers: v.layers,
            full: u64::from(context).next_multiple_of(256) * per_token,
            profile,
            as_of: index
                .filter(|_| profile.is_some())
                .map(|i| i.index.as_of.as_str()),
        }
    }

    pub fn split(&self, gpu_layers: u32) -> CacheBytes {
        let first = (self.layers + 1)
            .saturating_sub(gpu_layers)
            .min(self.layers);
        let mut owners = self.layers;
        let mut host = first;
        let mut bytes = CacheBytes::default();
        if let Some(p) = self.profile {
            owners = p.attention.len() as u32;
            host = p.attention.partition_point(|&i| i < first) as u32;
            let end = p.active.unwrap_or(self.layers);
            let other_host = u64::from(first.min(end) - host);
            let other_device = u64::from(end - owners) - other_host;
            bytes.host_kv = other_host * p.window_bytes;
            bytes.device_kv = other_device * p.window_bytes;
            bytes.host_state = other_host * p.state_bytes;
            bytes.device_state = other_device * p.state_bytes;
            if let Some(extra) = &p.extra_state {
                if extra.block < first {
                    bytes.host_state += extra.bytes;
                } else {
                    bytes.device_state += extra.bytes;
                }
            }
        }
        let device =
            (u128::from(self.full) * u128::from(owners - host) / u128::from(owners)) as u64;
        bytes.device_kv += device;
        bytes.host_kv += self.full - device;
        bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_are_limited_to_known_conversions() {
        let data = Reviewed::read().unwrap();
        let mut file = data.catalog.get("q35-9").unwrap().clone();
        file.id = "another-precision".into();
        file.files[0].sha256 = "c".repeat(64);
        assert!(data.profile(&file).is_some());
        let edits: [fn(&mut Variant); 5] = [
            |v| v.revision = "d".repeat(40),
            |v| v.source.push('x'),
            |v| v.repo.push('x'),
            |v| v.layers += 1,
            |v| v.architecture.push('x'),
        ];
        for alter in edits {
            let mut other = file.clone();
            alter(&mut other);
            assert!(data.profile(&other).is_none());
        }
        let mut gemma = data.catalog.get("gemma4-e4").unwrap().clone();
        gemma.kv_bytes += 1;
        assert!(data.profile(&gemma).is_none());
        gemma.kv_bytes = 16_384;
        assert!(data.profile(&gemma).is_some());
    }

    #[test]
    fn unchanged_files_keep_their_profile_across_a_refresh() {
        let data = Reviewed::read().unwrap();
        for id in ["q35-9", "q35-9-q5_k_m", "q35-9-q8_0", "gemma4-e4", "q4-35"] {
            let mut file = data.catalog.get(id).unwrap().clone();
            let before = Cache::new(&file, 32768).split(2);
            file.revision = "e".repeat(40);
            assert!(data.profile(&file).is_some());
            assert_eq!(before, Cache::new(&file, 32768).split(2));
            file.files.reverse();
            if file.files.len() > 1 {
                assert!(data.profile(&file).is_none());
                file.files.reverse();
            }
            file.files[0].bytes += 1;
            assert!(data.profile(&file).is_none());
        }
    }

    #[test]
    fn the_prediction_block_and_extra_state_move_independently() {
        let catalog = Catalog::bundled().unwrap();
        let model = catalog.get("q4-35").unwrap();
        let cache = Cache::new(model, 4096);
        assert_eq!(cache.split(2).device(), 0);
        assert_eq!(cache.split(3).device(), 10 * crate::plan::MIB);
        assert_eq!(cache.split(42).device_state, 30 * 2_195_456 + 294_912);
        assert_eq!(cache.split(41).host_state, 2_195_456);
        assert_eq!(cache.split(40).host_state, 2 * 2_195_456 + 294_912);
    }
}
