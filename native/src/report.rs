use crate::{machine::Snapshot, model::basename};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs::File, io::Read, path::Path};

pub const LIMIT: usize = 2_000_000;

pub fn read_json(path: &Path) -> Result<Value> {
    ensure!(path.is_file(), "expected a regular JSON file");
    let mut bytes = Vec::new();
    File::open(path)?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= LIMIT, "input exceeds Gauge's 2 MB limit");
    Ok(serde_json::from_slice(
        bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes),
    )?)
}

// Keep a fixed set of fields. Arbitrary metadata and path-like command lines stay local.
#[derive(Debug, Deserialize, Serialize, PartialEq)]
struct Configuration {
    model_filename: String,
    build_number: u64,
    build_commit: String,
    backends: String,
    cpu_info: String,
    gpu_info: String,
    n_threads: u32,
    n_gpu_layers: i32,
    #[serde(default)]
    n_cpu_moe: Option<u32>,
    type_k: String,
    type_v: String,
    n_batch: u32,
    n_ubatch: u32,
    #[serde(default)]
    flash_attn: Option<u32>,
    #[serde(default)]
    model_size: Option<u64>,
    #[serde(default)]
    model_n_params: Option<u64>,
    #[serde(default)]
    main_gpu: Option<u32>,
    #[serde(default)]
    split_mode: Option<String>,
    #[serde(default)]
    tensor_split: Option<String>,
    #[serde(default)]
    no_kv_offload: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Row {
    #[serde(flatten)]
    config: Configuration,
    test_time: String,
    n_prompt: u32,
    n_gen: u32,
    n_depth: u32,
    avg_ns: u64,
    avg_ts: f64,
    stddev_ts: f64,
    samples_ns: Vec<u64>,
    samples_ts: Vec<f64>,
}

fn check_text(text: &str) -> Result<()> {
    ensure!(
        text.len() <= 512 && !text.contains(['\\', '/']) && !text.chars().any(char::is_control),
        "unexpected path or control character in benchmark metadata"
    );
    Ok(())
}

fn near(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-6_f64.max(b.abs() * 1e-5)
}

impl Row {
    fn check(&self) -> Result<()> {
        let c = &self.config;
        for text in [
            &c.build_commit,
            &c.backends,
            &c.cpu_info,
            &c.gpu_info,
            &c.type_k,
            &c.type_v,
            &self.test_time,
        ] {
            check_text(text)?;
        }
        for text in [&c.split_mode, &c.tensor_split].into_iter().flatten() {
            check_text(text)?;
        }
        ensure!(
            self.test_time.contains('T') && self.test_time.len() >= 19,
            "missing benchmark timestamp"
        );
        ensure!(
            matches!((self.n_prompt, self.n_gen), (512, 0) | (0, 128)),
            "expected separate -p 512 and -n 128 rows"
        );
        let count = self.samples_ns.len();
        ensure!(
            (1..=100).contains(&count) && count == self.samples_ts.len(),
            "unequal or unsupported sample counts"
        );
        let tokens = self.n_prompt + self.n_gen;
        let mut rates = Vec::with_capacity(count);
        for (&ns, &rate) in self.samples_ns.iter().zip(&self.samples_ts) {
            ensure!(
                ns > 0 && ns < (1 << 53) && rate > 0.0,
                "nonpositive timing or unsafe integer"
            );
            let expected = f64::from(tokens) * 1e9 / ns as f64;
            ensure!(
                near(rate, expected),
                "sample speed disagrees with nanoseconds"
            );
            rates.push(expected);
        }
        let mean_ns = self.samples_ns.iter().sum::<u64>() / count as u64;
        ensure!(
            self.avg_ns > 0 && self.avg_ns.abs_diff(mean_ns) <= 1,
            "mean duration disagrees with trials"
        );
        let mean = rates.iter().sum::<f64>() / count as f64;
        let variance =
            rates.iter().map(|rate| (rate - mean).powi(2)).sum::<f64>() / (count - 1).max(1) as f64;
        ensure!(
            self.avg_ts >= 0.0001 && near(self.avg_ts, mean),
            "mean speed disagrees with trials"
        );
        ensure!(
            self.stddev_ts >= 0.0 && near(self.stddev_ts, variance.sqrt()),
            "standard deviation disagrees with trials"
        );
        Ok(())
    }
}

pub struct Measurements {
    rows: Vec<Row>,
    pub depths: Vec<u32>,
    pub repeats: usize,
}

impl Measurements {
    pub fn parse(value: Value) -> Result<Self> {
        let mut rows: Vec<Row> = serde_json::from_value(value)
            .context("expected llama-bench JSON with per-trial timings and n_depth")?;
        ensure!((2..=128).contains(&rows.len()), "expected 2–128 rows");
        let repeats = rows[0].samples_ns.len();
        let mut seen = BTreeMap::new();
        for (index, row) in rows.iter().enumerate() {
            row.check()
                .with_context(|| format!("invalid row {}", index + 1))?;
            ensure!(
                row.config == rows[0].config,
                "mixed models, builds or benchmark settings"
            );
            ensure!(row.samples_ns.len() == repeats, "unequal repetition counts");
            let mask = seen.entry(row.n_depth).or_insert(0u8);
            let phase = if row.n_gen == 0 { 1 } else { 2 };
            ensure!(
                *mask & phase == 0,
                "duplicate measurement at depth {}",
                row.n_depth
            );
            *mask |= phase;
        }
        ensure!(
            seen.contains_key(&0) && seen.values().all(|&mask| mask == 3),
            "missing baseline or unpaired depth"
        );
        for row in &mut rows {
            row.config.model_filename = basename(&row.config.model_filename)?;
        }
        rows.sort_by_key(|r| (r.n_depth, r.n_gen));
        Ok(Self {
            rows,
            depths: seen.into_keys().collect(),
            repeats,
        })
    }

    pub fn verify_model(&self, name: &str) -> Result<()> {
        ensure!(
            self.rows[0].config.model_filename == name,
            "model filename differs from the captured configuration"
        );
        Ok(())
    }

    pub fn verify_request(&self, name: &str, depths: &[u32], repeats: u32) -> Result<()> {
        self.verify_model(name)?;
        ensure!(
            self.depths == depths && self.repeats == repeats as usize,
            "runtime returned different depths or repetitions"
        );
        Ok(())
    }

    pub fn summary(&self) -> Value {
        let baseline = self.rows[1].avg_ts;
        let (pairs, _) = self.rows.as_chunks::<2>();
        let times = pairs
            .iter()
            .map(|[read, write]| {
                json!({
                    "depth": read.n_depth,
                    "read512Ms": read.avg_ns as f64 / 1e6,
                    "write128Ms": write.avg_ns as f64 / 1e6,
                    "writeSpeedKeptPct": (write.avg_ts / baseline) * 100.0
                })
            })
            .collect::<Vec<_>>();
        json!({
           "model": self.rows[0].config.model_filename,
           "trialsPerPhase": self.repeats,
           "times": times
        })
    }

    pub fn report(
        &self,
        snapshot: &Snapshot,
        profile: &str,
        args: &[String],
        hashes: &[String],
    ) -> Value {
        let suite = match self.depths.as_slice() {
            [0] => "Quick",
            [0, 4096, 8192, 16384] => "Full",
            _ => "Custom",
        };
        let gpu = snapshot
            .nvidia
            .iter()
            .flatten()
            .map(|device| device.csv())
            .collect::<Vec<_>>();
        json!({
            "meta": {
                "schema": 1,
                "profile": profile,
                "suite": suite,
                "os": if snapshot.wsl { "Linux (WSL)" } else { &snapshot.platform },
                "args": args,
                "gpu": gpu,
                "totalKiB": snapshot.total_kib,
                "freeKiB": snapshot.available_kib,
                "sha256": hashes.first(),
                "shardSha256": hashes,
                "machine": snapshot,
                "source": if args.is_empty() { "import" } else { "native" }
            },
            "rows": self.rows
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows() -> Value {
        let baseline: Value = serde_json::from_str(include_str!("../../Baseline.json")).unwrap();
        baseline["rows"].clone()
    }

    #[test]
    fn order_independent_and_accepts_raw_rounded_samples() {
        let mut v = rows();
        v.as_array_mut().unwrap().reverse();
        let m = Measurements::parse(v).unwrap();
        assert_eq!(m.depths, [0, 4096, 8192, 16384]);
        assert_eq!(m.repeats, 3);
        assert_eq!(m.summary()["times"][0]["writeSpeedKeptPct"], 100.0);
    }

    #[test]
    fn bad_data_never_produces_results() {
        for (key, value) in [
            ("n_depth", json!(8192)),
            ("n_gen", json!(128)),
            ("avg_ts", json!(1.0)),
            ("samples_ns", json!([0])),
            ("samples_ts", json!([1, 2, 3])),
            ("gpu_info", json!("/Users/hidden")),
            ("type_k", json!("q8_0")),
            ("stddev_ts", json!(0.0)),
        ] {
            let mut v = rows();
            v[0][key] = value;
            assert!(Measurements::parse(v).is_err(), "{key}");
        }
        let mut missing = rows();
        missing.as_array_mut().unwrap().pop();
        assert!(Measurements::parse(missing).is_err());
    }

    #[test]
    fn sanitizes_imported_paths() {
        let mut v = rows();
        for row in v.as_array_mut().unwrap() {
            row["model_filename"] = json!(r"C:\private\sample.gguf");
            row["private_field"] = json!("secret");
        }
        let m = Measurements::parse(v).unwrap();
        let output = serde_json::to_string(&m.rows).unwrap();
        assert!(!output.contains("private"));
        assert!(!output.contains("secret"));
    }
}
