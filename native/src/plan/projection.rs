//! The slider previews the same memory limits the runner will enforce.
//! Picking a point doesn't authorize a download. Re-quote before launching.
use super::{Catalog, Choices, Machine, Setup, adapter, evidence::Archive, placement};
use serde::Serialize;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Projection {
    pub gpu: Option<String>,
    pub backend: Option<String>,
    pub auto: u32,
    pub points: Vec<Point>,
    pub files: Vec<FileChoice>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub gpu_needed: u64,
    pub ram_needed: u64,
    pub context_memory: super::CacheBytes,
    pub reserve_gpu: u64,
    pub reserve_ram: u64,
    pub blocked: Option<String>,
    pub measurement: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub previous: Vec<String>,
}

#[derive(Serialize, Debug)]
pub struct FileChoice {
    pub id: String,
    pub title: String,
    pub quant: String,
    pub bytes: u64,
    pub identity: String,
}

impl Projection {
    pub(super) fn new(
        m: &Machine,
        cat: &Catalog,
        c: &Choices,
        setup: &Setup,
        evidence: &Archive<'_>,
    ) -> Self {
        let file = &setup.model;
        // The sensor can report heat and memory even if the engine is
        // missing a driver. Preserve the readings without offering layers.
        let device = adapter(m).filter(|_| {
            setup.graphics_issue.is_some()
                || !setup.package.as_ref().is_some_and(|p| p.processor_only)
        });
        let max = if device.is_some() && (setup.graphics_issue.is_none() || setup.layers > 0) {
            file.layers + 1
        } else {
            0
        };
        let points = (0..=max)
            .map(|layers| {
                let mut s = placement(m, file, c, Some(layers));
                if layers > 0
                    && let Some(issue) = setup.graphics_issue
                {
                    s.blocked = Some(issue.into());
                }
                let mut runs = Vec::new();
                let runtime = if let Some(p) = setup.package.as_ref().filter(|_| layers == 0) {
                    p.id.as_deref()
                } else {
                    gauge_acquire::runtime_id(&s.backend).ok()
                };
                if let Some(id) = runtime {
                    s.runtime_id = id.into();
                    runs.extend(evidence.matches(&s, m));
                    if runs.is_empty() {
                        runs.extend(evidence.legacy(&s, m));
                    }
                    runs.sort_by_key(|r| r.at);
                }
                let measurement = runs.pop().map(|r| r.id.clone());
                Point {
                    gpu_needed: s.gpu_needed,
                    ram_needed: s.ram_needed,
                    context_memory: s.context_memory,
                    reserve_gpu: s.reserve_gpu,
                    reserve_ram: s.reserve_ram,
                    blocked: s.blocked,
                    measurement,
                    previous: runs.into_iter().map(|r| r.id.clone()).collect(),
                }
            })
            .collect();
        let mut files: Vec<_> = cat
            .models
            .iter()
            .map(|v| FileChoice {
                id: v.id.clone(),
                title: v.title.clone(),
                quant: v.quant.clone(),
                bytes: v.bytes(),
                identity: v.identity(),
            })
            .collect();
        files.sort_by_key(|f| f.bytes);
        Self {
            gpu: device.map(|g| g.name.clone()),
            backend: device.map(|g| g.backend.clone()),
            auto: if setup.graphics_issue.is_some() {
                0
            } else {
                placement(m, file, c, None).layers.min(max)
            },
            points,
            files,
        }
    }
}
