//! Only the picks and execution budget are configurable here. Executable paths,
//! server flags, file identities and test credentials never come from a recipe.
use crate::{
    catalog::Catalog,
    library::Library,
    plan::{self, Choices, Home, Setup},
};
use anyhow::{Context, Result, ensure};
use gauge_sensors::Machine;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, fs::File, io::Read, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Pick {
    pub id: String,
    pub gpu_layers: u32,
    #[serde(default)]
    pub cpu_experts: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Recipe {
    pub models: Vec<Pick>,
    pub tasks: Vec<String>,
    pub clients: Vec<String>,
    pub rounds: u32,
    pub context: u32,
    pub threads: u32,
}

fn subset(values: &[String], options: &[&str]) -> bool {
    let mut seen = HashSet::new();
    !values.is_empty()
        && values
            .iter()
            .all(|v| options.contains(&v.as_str()) && seen.insert(v))
}

impl Recipe {
    pub fn load(path: &Path, catalog: &Catalog) -> Result<Self> {
        let mut bytes = Vec::new();
        File::open(path)?.take(32_769).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= 32_768, "The recipe exceeds 32 KiB.");
        let recipe: Self = serde_json::from_slice(&bytes).context("Invalid study recipe.")?;
        recipe.validate(catalog)?;
        Ok(recipe)
    }

    fn validate(&self, catalog: &Catalog) -> Result<()> {
        ensure!(
            (1..=12).contains(&self.models.len()) && (1..=10).contains(&self.rounds),
            "Select 1–12 files and 1–10 rounds."
        );
        ensure!(
            [8192, 16384, 32768].contains(&self.context) && (1..=128).contains(&self.threads),
            "Unsupported context or thread count."
        );
        ensure!(
            subset(&self.clients, &["aider", "opencode"]),
            "Choose the coding clients once each."
        );
        ensure!(
            subset(
                &self.tasks,
                &["intervals", "lru", "pages", "pool", "csv", "transfer"]
            ),
            "Use distinct tasks from this release."
        );
        let mut seen = HashSet::new();
        for pick in &self.models {
            let file = catalog.get(&pick.id)?;
            ensure!(seen.insert(&pick.id), "A file occurs more than once.");
            ensure!(
                pick.gpu_layers <= file.layers + 1,
                "The GPU layer count exceeds this model."
            );
            ensure!(
                pick.cpu_experts == 0
                    || (file.experts > 0 && pick.cpu_experts <= file.layers && pick.gpu_layers > 0),
                "Invalid expert placement."
            );
            ensure!(
                (pick.gpu_layers == 0) == (self.models[0].gpu_layers == 0),
                "Compare processor-only and GPU runs in separate studies."
            );
        }
        Ok(())
    }

    pub fn attempts(&self) -> usize {
        self.tasks.len() * self.clients.len() * self.models.len() * self.rounds as usize
    }

    pub fn order(&self) -> impl Iterator<Item = (u32, &Pick)> {
        (1..=self.rounds).flat_map(move |round| {
            (0..self.models.len()).map(move |i| {
                let j = if round % 2 == 1 {
                    i
                } else {
                    self.models.len() - 1 - i
                };
                (round, &self.models[j])
            })
        })
    }

    fn choices(&self, pick: &Pick) -> Choices {
        Choices {
            context: self.context,
            selected: Some(pick.id.clone()),
            layers: Some(pick.gpu_layers),
            ..Choices::default()
        }
    }

    fn apply(&self, h: &mut Home, pick: &Pick) {
        h.setup.cpu_experts = pick.cpu_experts;
        h.setup.threads = self.threads;
        h.setup.cache = "q8_0".into();
    }

    pub fn settings(&self, root: &Path, pick: &Pick) -> Result<(Home, Library)> {
        let (mut h, lib) = plan::build(root, &self.choices(pick))?;
        self.apply(&mut h, pick);
        Ok((h, lib))
    }

    pub fn quote(
        &self,
        machine: &Machine,
        catalog: &Catalog,
        library: &Library,
        pick: &Pick,
    ) -> Result<Home> {
        let mut h = plan::choose(
            machine.clone(),
            catalog,
            library,
            Vec::new(),
            &self.choices(pick),
        )?;
        self.apply(&mut h, pick);
        Ok(h)
    }

    /// The final report must account for this controller's exact sessions.
    /// A different internally valid study cannot inherit the local receipt.
    pub fn confirm(
        &self,
        study: &crate::coding::Study,
        blocks: &[super::Block],
        device: &str,
    ) -> Result<()> {
        ensure!(
            study.context == self.context
                && study.arguments == self.flags(device)
                && study.tasks.iter().map(|t| &t.id).eq(&self.tasks)
                && study.rounds == self.rounds
                && study.rows.len() == self.models.len() * self.clients.len()
                && blocks.len() == self.models.len() * self.rounds as usize,
            "The coding report describes a different study."
        );
        for ((round, pick), block) in self.order().zip(blocks) {
            ensure!(
                round == block.round && pick.id == block.id && block.samples >= 2,
                "Incomplete machine readings."
            );
            for client in &self.clients {
                let row = study
                    .rows
                    .iter()
                    .find(|r| r.model_id == pick.id && r.client.id == *client)
                    .context("Missing study setup.")?;
                ensure!(
                    row.layers == pick.gpu_layers && row.cpu_experts == pick.cpu_experts,
                    "The recorded setup differs from the verified launch."
                );
                for outcome in row.outcomes.iter().filter(|o| o.round == round) {
                    ensure!(
                        outcome.at >= block.started_at
                            && outcome.at.saturating_add(outcome.wall_ms) <= block.ended_at,
                        "An attempt is outside its recorded server session."
                    );
                }
            }
        }
        Ok(())
    }

    pub fn flags(&self, device: &str) -> Vec<String> {
        let mut values: Vec<String> = vec![
            "-fa",
            "on",
            "-ctk",
            "q8_0",
            "-ctv",
            "q8_0",
            "-c",
            &self.context.to_string(),
            "-np",
            "1",
            "--cache-ram",
            "0",
            "--offline",
            "--reasoning",
            "off",
            "--no-agent",
            "--no-webui",
            "--no-webui-mcp-proxy",
            "--no-slots",
            "--no-cors-credentials",
            "--no-cache-prompt",
            "--no-context-shift",
            "--split-mode",
            "none",
            "--fit",
            "off",
            "--threads",
            &self.threads.to_string(),
            "--device",
            device,
            "--verbosity",
            "4",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        if device == "none" {
            values.extend(["--no-kv-offload".into(), "--no-op-offload".into()])
        }
        values
    }

    pub fn config(
        &self,
        catalog: &Catalog,
        host: &Machine,
        setup: &Setup,
        device: &str,
    ) -> Result<Value> {
        let models = self
            .models
            .iter()
            .map(|pick| {
                let m = catalog.get(&pick.id)?;
                Ok(json!({"id":pick.id,"title":m.title,"variant":m.quant,
                "sha256":m.files.iter().map(|part| &part.sha256).collect::<Vec<_>>(),
                "gpuLayers":pick.gpu_layers,"cpuExperts":pick.cpu_experts}))
            })
            .collect::<Result<Vec<_>>>()?;
        let gib = (1u64 << 30) as f64;
        let hardware = setup
            .gpu
            .as_deref()
            .and_then(|name| plan::reading(host, name, &setup.backend))
            .and_then(|gpu| {
                gpu.total
                    .map(|total| format!("{} · {} GiB VRAM · ", gpu.name, total as f64 / gib))
            })
            .unwrap_or_default();
        let engine = setup
            .runtime_id
            .split('-')
            .next()
            .context("Missing runtime build.")?;
        Ok(json!({
            "hardware":format!("{hardware}{:.1} GiB RAM",host.ram_total as f64/gib),
            "environment":if cfg!(windows) {"Windows + WSL2"} else {"Linux"},
            "engine":format!("llama.cpp {engine}"),
            "arguments":self.flags(device),"models":models,"tasks":self.tasks,
            "clients":self.clients,"rounds":self.rounds,"context":self.context
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_picks_and_balanced_reversals() {
        let cat = Catalog::bundled().unwrap();
        let mut study: Recipe =
            serde_json::from_str(include_str!("../../../coding/compare.example.json")).unwrap();
        study.validate(&cat).unwrap();
        assert_eq!(study.attempts(), 60);
        assert_eq!(
            study
                .order()
                .map(|(_, p)| p.id.as_str())
                .collect::<Vec<_>>(),
            ["q35-9", "q25-coder", "q4-35", "q4-35", "q25-coder", "q35-9"]
        );
        study.models[0].cpu_experts = 1;
        assert!(study.validate(&cat).is_err());
        study.models[0].cpu_experts = 0;
        study.tasks.push("csv".into());
        assert!(study.validate(&cat).is_err());
        study.tasks = vec!["../../custom".into()];
        assert!(study.validate(&cat).is_err());
        study.tasks = vec!["pool".into()];
        study.models[2].id = "q35-9".into();
        assert!(study.validate(&cat).is_err());
    }
}
