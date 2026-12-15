//! A single, ungraded suggestion. The operator supplies trusted tools at
//! launch. An imported report or a webview cannot supply executable paths.
use super::{Adapter, Catalog, History, Pick, Recipe, Study, admit, process, session};
use crate::coding_advice;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(clap::Args)]
pub struct Options {
    /// A native study ID from this profile. Only a measured recommendation can run.
    #[arg(long)]
    study: String,
    /// Path to a trusted Node 24 executable.
    #[arg(long)]
    node: PathBuf,
    /// Path to coding/adapter.mjs in a trusted checkout of this release.
    #[arg(long)]
    adapter: PathBuf,
    /// Accept a measured, memory-mapped expert placement above the resident estimate.
    #[arg(long)]
    allow_mapped: bool,
    /// Try a built-in JavaScript repair instead of reading JSON from stdin.
    #[arg(long)]
    example: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snippet {
    source: String,
    instruction: String,
}

impl Snippet {
    fn read(input: impl Read) -> Result<Self> {
        let mut data = Vec::new();
        input.take(32769).read_to_end(&mut data)?;
        ensure!(data.len() <= 32768, "The request is too large.");
        serde_json::from_slice(&data).map_err(|_| {
            anyhow::anyhow!(
                "Use --example or send a JSON object with source and instruction on standard input."
            )
        })
    }

    fn validate(&self) -> Result<()> {
        for (text, limit) in [(&self.source, 4096), (&self.instruction, 600)] {
            ensure!(
                !text.trim().is_empty() && !text.contains('\0') && text.len() <= limit,
                "Provide a snippet up to 4,096 bytes and a request up to 600 bytes."
            );
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Complete,
    Unchanged,
    Budget,
    Timeout,
    #[serde(rename = "out of scope")]
    OutOfScope,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Suggestion {
    status: Outcome,
    text: Option<String>,
    calls: u32,
    wall_ms: u64,
}

impl Suggestion {
    fn parse(bytes: &[u8], original: &str) -> Result<Self> {
        let reply: Self = serde_json::from_slice(bytes)
            .map_err(|_| anyhow::anyhow!("Invalid reply from the isolated client."))?;
        let complete = reply.status == Outcome::Complete;
        ensure!(
            complete == reply.text.is_some()
                && reply.text.as_ref().is_none_or(|s| s.len() <= 16384
                    && !s.trim().is_empty()
                    && s != original
                    && !s.contains('\0'))
                && reply.calls <= 8
                && (!complete || reply.calls >= 1)
                && reply.wall_ms > 0
                && (reply.status == Outcome::Timeout || reply.wall_ms <= 180_000),
            "The suggestion did not match the client protocol."
        );
        Ok(reply)
    }
}

/// Paths chosen outside the webview, never serialized, never saved. A source
/// update after the user opens the app requires relaunching with those tools.
pub struct Clients(Adapter);

impl Clients {
    pub fn open(node: &Path, adapter: &Path) -> Result<Self> {
        ensure!(
            cfg!(any(windows, target_os = "linux")),
            "These clients require Linux or Windows with WSL2."
        );
        Ok(Self(Adapter::new(node, adapter, &[])?))
    }

    pub fn suggest(
        &self,
        root: &Path,
        target: &Target,
        snippet: &Snippet,
        cancel: &AtomicBool,
    ) -> Result<Proposal> {
        snippet.validate()?;
        ensure!(!cancel.load(Ordering::Relaxed), "Cancelled.");
        let _lease = session::lease(root)?;
        let db = History::open(root)?;
        let report = db
            .study(&target.study)?
            .context("No matching coding study.")?;
        let receipt = report
            .local
            .as_ref()
            .context("This computer has no local receipt for the study.")?;
        let catalog = Catalog::bundled()?;
        let host = gauge_sensors::preflight(root);
        let advice = coding_advice::advise(&report, &host, &catalog);
        let row = advice
            .pick
            .and_then(|i| report.study.rows.get(i))
            .context("This study has no recommendation for the current computer.")?;
        if let Some(pair) = &target.pair {
            ensure!(
                pair.model == row.model_id && pair.client == row.client.id,
                "The suggested pairing changed. Check the comparison again."
            );
        }
        let pick = Pick {
            id: row.model_id.clone(),
            gpu_layers: row.layers,
            cpu_experts: row.cpu_experts,
        };
        let recipe = Recipe {
            context: report.study.context,
            threads: receipt.threads,
            models: vec![pick],
            rounds: 1,
            tasks: vec![],
            clients: vec![row.client.id.clone()],
        };
        let pick = &recipe.models[0];
        let (h, _) = recipe.settings(root, pick)?;
        let s = &h.setup;
        ensure!(
            s.model.identity() == row.identity
                && s.runtime_id == receipt.build
                && s.backend == receipt.backend
                && s.gpu == receipt.gpu
                && s.cache == report.study.cache
                && s.layers == row.layers,
            "The measured runtime or model is no longer available."
        );
        admit(&h, target.allow_mapped)?;
        let session = Study {
            recipe: &recipe,
            catalog: &catalog,
            root,
            allow_mapped: target.allow_mapped,
            working_set_mib: receipt.working_set_mib,
            cancel,
        };
        let request = json!({"action":"edit","client":row.client.id,"context":recipe.context,
            "source":snippet.source,"instruction":snippet.instruction});
        let (_, bytes) = session.block(&self.0, &h, &receipt.device, pick, 1, request)?;
        ensure!(!cancel.load(Ordering::Relaxed), "Cancelled.");
        Ok(Proposal {
            pair: Pair {
                model: row.model_id.clone(),
                client: row.client.id.clone(),
            },
            suggestion: Suggestion::parse(&bytes, &snippet.source)?,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pair {
    model: String,
    client: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    study: String,
    pub pair: Option<Pair>,
    allow_mapped: bool,
}

#[derive(Serialize)]
pub struct Proposal {
    pair: Pair,
    suggestion: Suggestion,
}

pub fn run(options: Options) -> Result<Value> {
    let clients = Clients::open(&options.node, &options.adapter)?;
    let root = crate::library::app_dir()?;
    let target = Target {
        study: options.study,
        pair: None,
        allow_mapped: options.allow_mapped,
    };
    let snippet = if options.example {
        Snippet{
            source:"export function present(values) {\n  return values.filter(Boolean)\n}\n".into(),
            instruction:"Remove only null and undefined. Keep zero, false and empty strings. Preserve the function signature.".into()
        }
    } else {
        Snippet::read(std::io::stdin().lock())?
    };
    let proposal = clients.suggest(&root, &target, &snippet, process::interruption())?;
    Ok(json!({"graded":false,"pair":proposal.pair,"suggestion":proposal.suggestion}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_files_or_unknown_fields() {
        for data in [
            r#"{"source":"x","instruction":"fix","path":"/home"}"#,
            r#"{"source":"x","source":"y","instruction":"fix"}"#,
            r#"{"source":"x","instruction":"fix","model":"anything"}"#,
        ] {
            assert!(Snippet::read(data.as_bytes()).is_err())
        }
        for text in ["\0", " ", &"π".repeat(2049)] {
            assert!(
                Snippet {
                    source: text.into(),
                    instruction: "fix".into()
                }
                .validate()
                .is_err()
            );
        }
    }

    #[test]
    fn only_accept_an_actual_edit_as_a_suggestion() {
        let mut value = json!({"status":"complete","calls":1,"wallMs":5,"text":"edited"});
        let parse = |v: &Value| Suggestion::parse(&serde_json::to_vec(v).unwrap(), "original");
        assert!(parse(&value).is_ok());
        for text in [
            json!("original"),
            json!("   "),
            json!(null),
            json!("x".repeat(16385)),
        ] {
            value["text"] = text;
            assert!(parse(&value).is_err());
        }
        value["status"] = json!("budget");
        assert!(parse(&value).is_err());
        value["text"] = Value::Null;
        assert!(parse(&value).is_ok());
        value["calls"] = json!(9);
        assert!(parse(&value).is_err());
    }
}
