//! The only place that handles raw coding report data.
use super::{Client, Outcome, Policy};
use crate::rigs::hardware;
use anyhow::{Context, Result, ensure};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{Error, MapAccess, SeqAccess, Visitor, value::MapAccessDeserializer},
};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::marker::PhantomData;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const POLICY: Policy = Policy {
    tokens: 2048,
    calls: 8,
    seconds: 180,
    temperature: 0,
    seed: 42,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Report {
    schema: String,
    hardware: String,
    pub environment: String,
    pub engine: String,
    #[serde(deserialize_with = "array::<_, _, 64>")]
    pub arguments: Vec<String>,
    #[serde(deserialize_with = "objects::<_, _, 12>")]
    pub models: Vec<Model>,
    #[serde(deserialize_with = "objects::<_, _, 2>")]
    pub clients: Vec<Client>,
    #[serde(deserialize_with = "objects::<_, _, 6>")]
    pub tasks: Vec<Task>,
    pub rounds: u32,
    #[serde(deserialize_with = "object")]
    pub policy: Policy,
    #[serde(deserialize_with = "objects::<_, _, 2000>")]
    pub attempts: Vec<Attempt>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Model {
    pub id: String,
    title: String,
    variant: String,
    #[serde(deserialize_with = "array::<_, _, 128>")]
    pub sha256: Vec<String>,
    #[serde(deserialize_with = "array::<_, _, 4>")]
    extra: Vec<String>,
}

// Field order matches pack.mjs. Re-encoding these typed fields removes
// insignificant object order and whitespace before checking the manifest.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Task {
    pub id: String,
    title: String,
    kind: String,
    description: String,
    #[serde(deserialize_with = "array::<_, _, 3>")]
    tags: Vec<String>,
    prompt: String,
    #[serde(deserialize_with = "array::<_, _, 2>")]
    editable: Vec<String>,
    #[serde(deserialize_with = "files")]
    before: BTreeMap<String, String>,
    #[serde(deserialize_with = "object")]
    tests: Tests,
    fingerprint: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tests {
    #[serde(deserialize_with = "array::<_, _, 3>")]
    public: Vec<String>,
    #[serde(deserialize_with = "array::<_, _, 8>")]
    hidden: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Attempt {
    pub model: String,
    pub client: String,
    pub task_id: String,
    pub round: u32,
    fingerprint: String,
    started: String,
    wall_ms: u64,
    #[serde(default, deserialize_with = "interrupted_ms")]
    interrupted_ms: Option<u64>,
    #[serde(deserialize_with = "objects::<_, _, 8>")]
    calls: Vec<Call>,
    status: String,
    #[serde(deserialize_with = "files")]
    edits: BTreeMap<String, String>,
    #[serde(deserialize_with = "array::<_, _, 3>")]
    public: Vec<Option<bool>>,
    #[serde(deserialize_with = "array::<_, _, 8>")]
    hidden: Vec<Option<bool>>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Call {
    input: u32,
    output: u32,
    cached: u32,
    ms: u64,
    read_ms: Option<f64>,
    write_ms: Option<f64>,
    #[serde(deserialize_with = "array::<_, _, 2048>")]
    tools: Vec<String>,
    finish: Option<String>,
}

// Old reports omit this field. An explicit null is not timing evidence.
fn interrupted_ms<'de, D: Deserializer<'de>>(d: D) -> Result<Option<u64>, D::Error> {
    u64::deserialize(d).map(Some)
}

// Serde structs normally accept positional arrays, too. Require named
// JSON object fields at every level, including members of a record array.
#[derive(Deserialize)]
#[serde(transparent, bound(deserialize = "T: Deserialize<'de>"))]
pub(super) struct Object<T>(#[serde(deserialize_with = "object")] pub T);

fn object<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    struct Record<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Record<T> {
        type Value = T;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a coding report object")
        }
        fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }
    d.deserialize_map(Record(PhantomData))
}

// Stop at the first excess element. A short JSON string can otherwise
// allocate a disproportionately large vector of empty strings.
fn array<'de, D: Deserializer<'de>, T: Deserialize<'de>, const N: usize>(
    d: D,
) -> Result<Vec<T>, D::Error> {
    struct Limited<T, const N: usize>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>, const N: usize> Visitor<'de> for Limited<T, N> {
        type Value = Vec<T>;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "at most {N} elements")
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Vec<T>, A::Error> {
            let mut items = Vec::new();
            while let Some(item) = seq.next_element()? {
                if items.len() == N {
                    return Err(A::Error::custom("Too many coding report entries."));
                }
                items.push(item);
            }
            Ok(items)
        }
    }
    d.deserialize_seq(Limited::<T, N>(PhantomData))
}

fn objects<'de, D: Deserializer<'de>, T: Deserialize<'de>, const N: usize>(
    d: D,
) -> Result<Vec<T>, D::Error> {
    Ok(array::<_, Object<T>, N>(d)?
        .into_iter()
        .map(|o| o.0)
        .collect())
}

// serde rejects duplicate struct fields. Map keys need their own check so
// a second edit cannot replace the first while decoding an untrusted file.
fn files<'de, D: Deserializer<'de>>(d: D) -> Result<BTreeMap<String, String>, D::Error> {
    struct Files;
    impl<'de> Visitor<'de> for Files {
        type Value = BTreeMap<String, String>;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a set of distinct editable files")
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut out = BTreeMap::new();
            while let Some((file, text)) = map.next_entry::<String, String>()? {
                if out.len() >= 2
                    || file.len() > 100
                    || text.len() > 65_536
                    || out.insert(file, text).is_some()
                {
                    return Err(A::Error::custom("Invalid coding file set."));
                }
            }
            Ok(out)
        }
    }
    d.deserialize_map(Files)
}

fn distinct<'a>(mut ids: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = HashSet::new();
    ids.all(|id| seen.insert(id))
}

impl Report {
    pub fn validate(&self) -> Result<Settings> {
        ensure!(
            self.schema == "gauge.coding.v1",
            "Unknown coding report format."
        );
        ensure!(
            !self.models.is_empty()
                && !self.clients.is_empty()
                && !self.tasks.is_empty()
                && (1..=10).contains(&self.rounds)
                && self.attempts.len()
                    == self.models.len()
                        * self.clients.len()
                        * self.tasks.len()
                        * self.rounds as usize,
            "Invalid or incomplete coding study."
        );
        ensure!(
            distinct(self.models.iter().map(|m| m.id.as_str()))
                && distinct(self.clients.iter().map(|c| c.id.as_str()))
                && distinct(self.tasks.iter().map(|t| t.id.as_str())),
            "Duplicate coding manifest entry."
        );
        ensure!(
            self.policy == POLICY,
            "Unsupported coding budget or sampling settings."
        );
        for c in &self.clients {
            ensure!(
                matches!(
                    (
                        c.id.as_str(),
                        c.title.as_str(),
                        c.version.as_str(),
                        c.mode.as_str()
                    ),
                    ("opencode", "OpenCode", "1.19.6", "Build agent · file tools")
                        | ("aider", "Aider", "0.86.2", "Whole-file edits")
                ),
                "Unsupported coding client, mode or version."
            );
        }
        ensure!(
            matches!(
                self.environment.as_str(),
                "Linux" | "Windows + WSL2" | "Windows 11 host · Ubuntu 26.04 WSL2 clients"
            ) && matches!(
                self.engine.as_str(),
                "llama.cpp b13171"
                    | "llama.cpp b13171 · CUDA 12.4"
                    | "llama.cpp 1.1.1-dev (build 13171, commit 88405c1af)"
            ),
            "Unsupported coding environment or runtime."
        );
        Settings::parse(&self.arguments)
    }

    pub fn hardware_label(&self) -> &str {
        // The controller accepts free text. Keep numeric readings and a GPU
        // name from the public list, never an arbitrary name.
        fn capacity(text: &str, suffix: &str, rounded: bool) -> bool {
            text.strip_suffix(suffix).is_some_and(|n| {
                n.len() <= 24
                    && n.parse::<f64>().is_ok_and(|v| {
                        (0.0..=1_048_576.0).contains(&v)
                            && if rounded {
                                format!("{v:.1}") == n
                            } else {
                                v.to_string() == n
                            }
                    })
            })
        }
        // The older study settings leave out the "GeForce" prefix.
        fn public(name: &str) -> bool {
            [name, &format!("GeForce {name}")]
                .iter()
                .any(|name| hardware::gpu(name) != "GPU")
        }
        let label = self.hardware.as_str();
        let (name, readings) = label.split_once(" · ").unwrap_or(("", label));
        let (vram, ram) = readings.split_once(" · ").unwrap_or(("", readings));
        // Those settings also give installed memory as a whole number of GB.
        if !capacity(ram, " GiB RAM", true) && !capacity(ram, " GB RAM", false) {
            "Local device"
        } else if !capacity(vram, " GiB VRAM", false) {
            ram
        } else if public(name) {
            label
        } else {
            readings
        }
    }
}

pub(super) struct Settings {
    pub context: u32,
    pub cache: String,
    pub layers: Option<u32>,
}

fn number(s: &str, low: u32, high: u32) -> Result<u32> {
    s.parse::<u32>()
        .ok()
        .filter(|n| (low..=high).contains(n) && n.to_string() == s)
        .context("Invalid coding runtime parameter.")
}

fn device(s: &str) -> bool {
    s == "none"
        || ["CUDA", "Vulkan", "MTL"].iter().any(|prefix| {
            s.strip_prefix(prefix)
                .is_some_and(|id| number(id, 0, 255).is_ok())
        })
}

impl Settings {
    fn parse(args: &[String]) -> Result<Self> {
        let mut flags = HashMap::new();
        let mut iter = args.iter().map(String::as_str);
        while let Some(flag) = iter.next() {
            let mut value = || iter.next().context("Missing coding runtime parameter.");
            let parameter = match flag {
                "--offline"
                | "--no-agent"
                | "--no-webui"
                | "--no-webui-mcp-proxy"
                | "--no-slots"
                | "--no-cors-credentials"
                | "--no-context-shift"
                | "--no-cache-prompt"
                | "--no-log-prefix"
                | "--no-log-timestamps"
                | "--no-kv-offload"
                | "--no-op-offload" => "",
                "-fa" if value()? == "on" => "on",
                "-np" if value()? == "1" => "1",
                "--cache-ram" if value()? == "0" => "0",
                "--reasoning" | "--fit" | "--log-colors" if value()? == "off" => "off",
                "--split-mode" if value()? == "none" => "none",
                "--verbosity" if value()? == "4" => "4",
                "--device" if device(value()?) => "",
                "--threads" if number(value()?, 1, 1024).is_ok() => "",
                "-ctk" | "-ctv" | "-ngl" | "-c" => value()?,
                _ => anyhow::bail!("Unsupported coding runtime option."),
            };
            ensure!(
                flags.insert(flag, parameter).is_none(),
                "Duplicate coding runtime option."
            );
        }
        ensure!(
            [
                "-fa",
                "-ctk",
                "-ctv",
                "-c",
                "-np",
                "--cache-ram",
                "--offline",
                "--reasoning",
                "--no-agent"
            ]
            .iter()
            .all(|f| flags.contains_key(f)),
            "Missing coding runtime option."
        );
        let cache = flags["-ctk"];
        ensure!(
            matches!(cache, "f16" | "q8_0" | "q4_0") && flags["-ctv"] == cache,
            "Invalid coding cache."
        );
        Ok(Self {
            context: number(flags["-c"], 8192, 131072)?,
            cache: cache.to_owned(),
            layers: flags.get("-ngl").map(|s| number(s, 0, 999)).transpose()?,
        })
    }
}

impl Model {
    pub fn placement(&self, shared_layers: Option<u32>) -> Result<(u32, u32)> {
        ensure!(
            self.id.len() <= 36
                && self
                    .id
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                && self.id.bytes().all(|b| b.is_ascii_lowercase()
                    || b.is_ascii_digit()
                    || b == b'-'
                    || b == b'_')
                && !matches!(self.id.as_str(), "constructor" | "prototype")
                && (1..=100).contains(&self.title.encode_utf16().count())
                && !self.title.trim().is_empty()
                && (1..=512).contains(&self.variant.len()),
            "Invalid coding model metadata."
        );
        // The historical deployment requested -ngl once. study.mjs supplies
        // it per model. Require exactly one of these sources.
        let (layers, extra) = match (shared_layers, self.extra.as_slice()) {
            (Some(n), extra) => (n, extra),
            (None, [flag, n, extra @ ..]) if flag == "-ngl" => (number(n, 0, 999)?, extra),
            _ => anyhow::bail!("Missing layer request for coding model."),
        };
        let cpu_experts = match extra {
            [] => 0,
            [flag, n] if flag == "--n-cpu-moe" => number(n, 1, 1024)?,
            _ => anyhow::bail!("Unsupported placement for coding model."),
        };
        Ok((layers, cpu_experts))
    }
}

impl Task {
    pub fn summary(&self) -> Result<super::Task> {
        // SHA-256 of each complete manifest returned by pack.mjs, including
        // its task fingerprint (which covers the external hidden test source).
        // This also binds the displayed test names, order and original files.
        let pin = match self.id.as_str() {
            "csv" => "34b7be766f6aaafa740ee675c2ae0cba57cb2f7193a7fa66f695a23daa4e7b08",
            "intervals" => "a9a62579714845d10e7520bc60495af8ef6782add87d5b367655b0596afc03cc",
            "lru" => "994b6d4615411e763e906d50e01a22af696b1d39528754a06c201ff599ab1bce",
            "pages" => "7a5eb94148abd78df062548b086140fa09aba25f27a419069a9cd9f6a97040b8",
            "pool" => "cd82ce769a3ee348f98c8189f6663117fe28e92f94b551e1e90ad1d6cd535665",
            "transfer" => "d63e03470deca08ffd058bdbde6dbe75e2749d2b724c7562efe38b78c53aade8",
            _ => anyhow::bail!("Unknown coding task."),
        };
        let digest = Sha256::digest(serde_json::to_vec(self)?);
        ensure!(
            format!("{digest:x}") == pin,
            "Coding task definition or fingerprint changed."
        );
        Ok(super::Task {
            id: self.id.clone(),
            title: self.title.clone(),
            kind: self.kind.clone(),
            fingerprint: self.fingerprint.clone(),
            public_total: self.tests.public.len() as u32,
            hidden_total: self.tests.hidden.len() as u32,
        })
    }
}

impl Attempt {
    fn usage(&self, context: u32) -> Result<u32> {
        let requests = self.calls.len() + usize::from(self.interrupted_ms.is_some());
        let deadline = u64::from(POLICY.seconds) * 1000;
        ensure!(
            (1..=POLICY.calls as usize).contains(&requests)
                && self.calls.first().is_none_or(|c| c.cached == 0)
                && (1..=deadline + 60_000).contains(&self.wall_ms)
                && (self.status != "timeout" || self.wall_ms >= deadline),
            "Invalid coding request count, cold start or wall time."
        );
        let mut ms = 0;
        let mut output = 0;
        for c in &self.calls {
            let read = c.read_ms.unwrap_or(0.0);
            let write = c.write_ms.unwrap_or(0.0);
            ensure!(
                c.ms <= self.wall_ms
                    && read >= 0.0
                    && write >= 0.0
                    && read + write <= c.ms as f64 + 1.0
                    && (1..=context).contains(&c.input)
                    && c.cached <= c.input
                    && output < POLICY.tokens
                    && c.output <= POLICY.tokens - output
                    && c.tools
                        .iter()
                        .all(|s| (1..=80).contains(&s.encode_utf16().count()))
                    && c.finish
                        .as_ref()
                        .is_none_or(|s| (1..=80).contains(&s.len())),
                "Invalid coding request telemetry."
            );
            output += c.output;
            ms += c.ms;
        }
        if let Some(interrupted) = self.interrupted_ms {
            ensure!(
                self.status == "timeout"
                    && (1..=self.wall_ms).contains(&interrupted)
                    && output < POLICY.tokens,
                "Invalid interrupted coding request."
            );
            ms += interrupted;
        }
        // Both clocks are rounded to nearest ms. Allow at most half a
        // millisecond per request and half for the outer timer.
        ensure!(
            ms <= self.wall_ms + (requests as u64).div_ceil(2),
            "Coding requests exceed wall time."
        );
        Ok(output)
    }

    pub fn score(&self, task: &Task, context: u32) -> Result<Outcome> {
        ensure!(
            self.fingerprint == task.fingerprint,
            "Mismatched coding task version."
        );
        ensure!(
            self.public.len() == task.tests.public.len()
                && self.hidden.len() == task.tests.hidden.len(),
            "Missing or extra coding test outcomes."
        );
        ensure!(
            self.edits
                .iter()
                .all(|(name, text)| task.before.get(name).is_some_and(|before| text != before)),
            "Invalid coding edits."
        );
        let started = OffsetDateTime::parse(&self.started, &Rfc3339)
            .ok()
            .filter(|d| {
                d.unix_timestamp() > 0
                    && self.started.len() == 24
                    && self.started.as_bytes()[10] == b'T'
                    && self.started.ends_with('Z')
            })
            .context("Invalid coding attempt time.")?;
        let output = self.usage(context)?;
        let mut checks = self.public.iter().chain(&self.hidden);
        let truncated = self.calls.last().and_then(|c| c.finish.as_deref()) == Some("length");
        ensure!(
            self.status != "truncated" || truncated,
            "A truncated answer is not a complete submission."
        );
        let status = match self.status.as_str() {
            "complete" => {
                ensure!(
                    self.wall_ms <= u64::from(POLICY.seconds) * 1000,
                    "Coding attempt exceeded its time limit."
                );
                let missing = checks.any(Option::is_none);
                if missing {
                    // A submitted syntax error can leave every TAP result
                    // missing. pack.mjs labels this complete and adds error.
                    ensure!(
                        self.error
                            .as_ref()
                            .is_some_and(|e| (1..=140).contains(&e.encode_utf16().count())),
                        "Incomplete coding test results."
                    );
                    "incomplete tests"
                } else {
                    ensure!(self.error.is_none(), "Unexpected coding test error.");
                    if truncated {
                        // Early pilots graded the unmodified starter when the last
                        // answer was cut off. Retain the counts, never a solve.
                        ensure!(
                            self.edits.is_empty(),
                            "A truncated reply cannot submit edits."
                        );
                        "truncated"
                    } else {
                        "complete"
                    }
                }
            }
            status => {
                // runner.mjs also records request failures using the thrown
                // error's message. Accept only closed, path-free forms.
                ensure!(
                    matches!(
                        status,
                        "budget"
                            | "truncated"
                            | "timeout"
                            | "client error"
                            | "out of scope"
                            | "missing file"
                            | "grader timeout"
                            | "failed"
                            | "fetch failed"
                    ) || status
                        .strip_prefix("HTTP ")
                        .is_some_and(|s| number(s, 400, 599).is_ok()),
                    "Unsupported coding attempt status or grader failure."
                );
                ensure!(
                    self.edits.is_empty() && self.error.is_none() && checks.all(Option::is_none),
                    "Failed coding attempt contains graded results."
                );
                ensure!(
                    status != "budget"
                        || output == POLICY.tokens
                        || self.calls.len() == POLICY.calls as usize,
                    "Coding budget was not exhausted."
                );
                status
            }
        };
        let passed =
            |results: &[Option<bool>]| results.iter().filter(|v| **v == Some(true)).count() as u32;
        let public_passed = passed(&self.public);
        let hidden_passed = passed(&self.hidden);
        let edited = !self.edits.is_empty();
        Ok(Outcome {
            task_id: task.id.clone(),
            status: status.to_owned(),
            at: (started.unix_timestamp_nanos() / 1_000_000) as u64,
            wall_ms: self.wall_ms,
            round: self.round,
            public_passed,
            hidden_passed,
            output,
            calls: self.calls.len() as u32,
            interrupted_ms: self.interrupted_ms,
            edited,
            solved: status == "complete"
                && edited
                && public_passed as usize == self.public.len()
                && hidden_passed as usize == self.hidden.len(),
        })
    }
}
