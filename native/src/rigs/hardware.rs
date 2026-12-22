//! Only the pool used by this trial and a closed set of public names leave the machine.
use crate::{history::Run, plan, trace::Trace};
use anyhow::{Result, ensure};
use gauge_sensors::Machine;
use serde::{Deserialize, Serialize, Serializer};

const GIB: u64 = 1 << 30;
const MAX_GIB: u32 = 65_536;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Hardware {
    #[serde(serialize_with = "public_label")]
    pub family: String,
    #[serde(serialize_with = "public_label")]
    pub pool: String,
    #[serde(rename = "memoryGiB", deserialize_with = "Option::deserialize")]
    pub memory_gib: Option<u32>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Match {
    Model,
    Capacity,
    Other,
}

// Match a whole driver label. Assemble output from constants only, including
// the mobile suffix. A new or decorated name loses detail, never gains it.
pub(crate) fn gpu(name: &str) -> String {
    const RTX: &str = "2060|2060 SUPER|2070|2070 SUPER|2080|2080 SUPER|2080 Ti|\
        3050|3060|3060 Ti|3070|3070 Ti|3080|3080 Ti|3090|3090 Ti|\
        4060|4060 Ti|4070|4070 SUPER|4070 Ti|4070 Ti SUPER|4080|4080 SUPER|4090|\
        5050|5060|5060 Ti|5070|5070 Ti|5080|5090";
    const GTX: &str = "1050|1050 Ti|1060|1070|1070 Ti|1080|1080 Ti|\
        1630|1650|1650 SUPER|1650 Ti|1660|1660 SUPER|1660 Ti";
    const ARC: &str = "A310|A380|A580|A750|A770|B570|B580";
    const LAPTOP: &str = "2050|2060|2070|2070 SUPER|2080|2080 SUPER|3050|3050 Ti|3060|3070|\
        3070 Ti|3080|3080 Ti|4050|4060|4070|4080|4090|5050|5060|5070|5070 Ti|5080|5090";
    const RX: &str = "5700|5700 XT|6600|6600 XT|6600M|6650 XT|6700|6700 XT|6700M|6750 XT|\
        6800|6800 XT|6800M|6900 XT|6950 XT|7600|7600 XT|7600M|7600M XT|7600S|7700S|\
        7700 XT|7800 XT|7900 GRE|7900 XT|7900 XTX|7900M|9060 XT|9070|9070 XT";
    const APPLE: &str = "M1|M1 Pro|M1 Max|M1 Ultra|M2|M2 Pro|M2 Max|M2 Ultra|\
        M3|M3 Pro|M3 Max|M3 Ultra|M4|M4 Pro|M4 Max|M5|M5 Pro|M5 Max";
    let name = name.trim();
    let (series, models, label, suffix) = if let Some(label) = name
        .strip_prefix("NVIDIA ")
        .unwrap_or(name)
        .strip_prefix("GeForce RTX ")
    {
        match label.strip_suffix(" Laptop GPU") {
            Some(mobile) => ("GeForce RTX", LAPTOP, mobile, " Laptop GPU"),
            None => ("GeForce RTX", RTX, label, ""),
        }
    } else if let Some(label) = name
        .strip_prefix("NVIDIA ")
        .unwrap_or(name)
        .strip_prefix("GeForce GTX ")
    {
        ("GeForce GTX", GTX, label, "")
    } else if let Some(label) = name
        .strip_prefix("Intel(R) Arc(TM) ")
        .or_else(|| name.strip_prefix("Intel Arc "))
        .map(|label| label.strip_suffix(" Graphics").unwrap_or(label))
    {
        ("Intel Arc", ARC, label, "")
    } else if let Some(label) = name
        .strip_prefix("AMD ")
        .unwrap_or(name)
        .strip_prefix("Radeon RX ")
    {
        ("Radeon RX", RX, label, "")
    } else if let Some(label) = name.strip_prefix("Apple ") {
        ("Apple", APPLE, label, "")
    } else {
        return "GPU".into();
    };
    models
        .split('|')
        .find(|m| m.eq_ignore_ascii_case(label))
        .map_or_else(|| "GPU".into(), |m| format!("{series} {m}{suffix}"))
}

// Guard the wire even if a caller serializes an unvalidated submission.
fn public_label<S: Serializer>(label: &str, serializer: S) -> Result<S::Ok, S::Error> {
    if matches!(label, "graphics" | "shared" | "system" | "CPU") || gpu(label) == label {
        serializer.serialize_str(label)
    } else {
        Err(serde::ser::Error::custom("Unknown hardware label."))
    }
}

fn rounded(bytes: Option<u64>) -> Option<u32> {
    let gib = bytes?.checked_add(GIB / 2)? / GIB;
    (1..=u64::from(MAX_GIB))
        .contains(&gib)
        .then_some(gib as u32)
}

pub fn describe(run: &Run, trace: &Trace) -> Result<Hardware> {
    let cpu = run.backend == "cpu";
    let (pool, bytes) = if trace.unified {
        ("shared", trace.ram_total)
    } else if cpu {
        ("system", trace.ram_total)
    } else {
        ("graphics", trace.vram_total)
    };
    let hw = Hardware {
        family: if cpu { "CPU".into() } else { gpu(&run.gpu) },
        pool: pool.into(),
        memory_gib: rounded(bytes),
    };
    validate(&hw, &run.backend)?;
    Ok(hw)
}

fn valid(hw: &Hardware) -> bool {
    let known = match (hw.pool.as_str(), hw.family.as_str()) {
        ("system" | "shared", "CPU") | ("shared" | "graphics", "GPU") => true,
        ("shared", name) => name.starts_with("Apple ") && gpu(name) == name,
        ("graphics", name) => !name.starts_with("Apple ") && gpu(name) == name,
        _ => false,
    };
    known && hw.memory_gib.is_none_or(|n| (1..=MAX_GIB).contains(&n))
}

pub fn validate(hw: &Hardware, backend: &str) -> Result<()> {
    let allowed = match (backend, hw.pool.as_str()) {
        ("cpu", _) => hw.family == "CPU",
        ("metal", "shared") | ("vulkan", "graphics") => hw.family != "CPU",
        ("cuda", "graphics") => hw.family == "GPU" || hw.family.starts_with("GeForce "),
        _ => false,
    };
    ensure!(
        allowed && valid(hw),
        "Unrecognized hardware, memory pool or capacity."
    );
    Ok(())
}

// The difference may be at most one eighth of the smaller rounded total.
// No capacity estimate from the model, free memory or a sum across cards.
pub fn similarity(hw: &Hardware, machine: &Machine) -> Match {
    let Some(reported) = hw.memory_gib else {
        return Match::Other;
    };
    if machine.unavailable || machine.unified != (hw.pool == "shared") || !valid(hw) {
        return Match::Other;
    }
    let near = |local: u32| local.abs_diff(reported) <= local.min(reported) / 8;
    if hw.family == "CPU" {
        return if rounded(Some(machine.ram_total)).is_some_and(near) {
            Match::Capacity
        } else {
            Match::Other
        };
    }
    let mut best = Match::Other;
    for card in &machine.gpus {
        if !matches!(
            (machine.unified, card.backend.as_str()),
            (true, "metal") | (false, "cuda" | "vulkan")
        ) || plan::reading(machine, &card.name, &card.backend).is_none()
        {
            continue;
        }
        let total = if machine.unified {
            Some(machine.ram_total)
        } else {
            card.total
        };
        if let Some(local) = rounded(total).filter(|&n| near(n)) {
            if local == reported && hw.family != "GPU" && gpu(&card.name) == hw.family {
                return Match::Model;
            }
            best = Match::Capacity;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> (Run, Trace, Machine) {
        let name = "NVIDIA GeForce RTX 3060";
        let run = serde_json::from_value(json!({
            "id":"private-id","at":100,"identity":"private-file","title":"test","quant":"Q4",
            "method":"writing","build":"fixture","cpu":"private-host","gpu":name,"backend":"cuda",
            "threads":8,"layers":20,"cache":"f16","depth":0,"prompt":1,"output":1,"repeats":1,
            "prefill":1.0,"decode":1.0,"apps":["private-app"]
        }))
        .unwrap();
        let trace = serde_json::from_value(json!({
            "startedAt":1,"promptMs":2,"doneMs":3,"ramTotal":32*GIB,"vramTotal":12*GIB,
            "unified":false,"load":[],"deltaMs":[3],
            "samples":[{"ms":0,"busy":false},{"ms":1,"busy":false},{"ms":3,"busy":false}]
        }))
        .unwrap();
        let machine = serde_json::from_value(json!({
            "at":100,"platform":"fixture","arch":"x86_64","cpu":"private-host","threads":8,
            "ramTotal":32*GIB,"unified":false,"apps":[],"busy":false,
            "gpus":[{"name":name,"index":0,"vendor":"nvidia","backend":"cuda","total":12*GIB}]
        }))
        .unwrap();
        (run, trace, machine)
    }

    #[test]
    fn only_three_public_fields_and_a_required_nullable_total() {
        let (run, mut trace, machine) = fixture();
        let hw = describe(&run, &trace).unwrap();
        let mut json = json!({"family":"GeForce RTX 3060","pool":"graphics","memoryGiB":12});
        assert_eq!(serde_json::to_value(&hw).unwrap(), json);
        assert_eq!(similarity(&hw, &machine), Match::Model);
        assert_eq!(
            json!([Match::Model, Match::Capacity, Match::Other]),
            json!(["model", "capacity", "other"])
        );
        json["serial"] = json!("private");
        assert!(serde_json::from_value::<Hardware>(json).is_err());
        trace.vram_total = None;
        let unknown = describe(&run, &trace).unwrap();
        let mut json = serde_json::to_value(&unknown).unwrap();
        assert_eq!(json.get("memoryGiB"), Some(&json!(null)));
        assert_eq!(
            serde_json::from_value::<Hardware>(json.clone()).unwrap(),
            unknown
        );
        json.as_object_mut().unwrap().remove("memoryGiB");
        assert!(serde_json::from_value::<Hardware>(json).is_err());
        assert_eq!(similarity(&unknown, &machine), Match::Other);
    }

    #[test]
    fn never_copies_private_suffixes_or_accepts_them_in_submissions() {
        let (mut run, trace, machine) = fixture();
        for raw in [
            "GeForce RTX 3060 SN 0123456789",
            "GeForce RTX 3060\nprivate-host",
            "GeForce RTX 3060 Laptop GPU\u{0}serial",
            "GeForce RTX ３060",
            "Apple M3 Max /Users/private",
            r"Radeon RX 7900 XTX C:\Users\private",
            "NVIDIA GeForce RTX 3060 (private@example.org)",
            "GeForce RTX 9999",
            "",
        ] {
            run.gpu = raw.into();
            let mut hw = describe(&run, &trace).unwrap();
            assert_eq!(hw.family, "GPU");
            assert_eq!(similarity(&hw, &machine), Match::Capacity);
            hw.family = raw.into();
            assert!(validate(&hw, "vulkan").is_err());
            assert!(serde_json::to_string(&hw).is_err());
        }
        let mut hw = describe(&run, &trace).unwrap();
        hw.pool = "private-host".into();
        assert!(validate(&hw, "cuda").is_err());
        assert!(serde_json::to_string(&hw).is_err());
        hw.pool = "graphics".into();
        hw.family = "Apple M3 Max".into();
        assert!(validate(&hw, "vulkan").is_err());
        assert_eq!(similarity(&hw, &machine), Match::Other);
    }

    #[test]
    fn model_and_memory_must_come_from_the_same_unambiguous_card() {
        let (run, trace, mut machine) = fixture();
        let hw = describe(&run, &trace).unwrap();
        let mut other = machine.gpus[0].clone();
        other.index = 1;
        other.name = "NVIDIA GeForce RTX 3060 Laptop GPU".into();
        assert_eq!(gpu(&other.name), "GeForce RTX 3060 Laptop GPU");
        machine.gpus[0].total = Some(11 * GIB);
        assert_eq!(similarity(&hw, &machine), Match::Capacity);
        machine.gpus[0].total = Some(8 * GIB);
        assert_eq!(similarity(&hw, &machine), Match::Other);
        machine.gpus.insert(0, other);
        assert_eq!(similarity(&hw, &machine), Match::Capacity);
        machine.gpus[1].total = Some(12 * GIB - 1);
        assert_eq!(similarity(&hw, &machine), Match::Model);
        machine.gpus[0].name = run.gpu;
        assert_eq!(similarity(&hw, &machine), Match::Other);
        machine.gpus.pop();
        machine.gpus[0].total = None;
        assert_eq!(similarity(&hw, &machine), Match::Other);
        machine.gpus.clear();
        assert_eq!(similarity(&hw, &machine), Match::Other);
    }

    #[test]
    fn cpu_uses_system_memory_and_shared_memory_is_a_single_pool() {
        let (mut run, mut trace, mut machine) = fixture();
        run.backend = "cpu".into();
        run.layers = 0;
        let cpu = describe(&run, &trace).unwrap();
        assert_eq!(
            (cpu.family.as_str(), cpu.pool.as_str(), cpu.memory_gib),
            ("CPU", "system", Some(32))
        );
        assert_eq!(similarity(&cpu, &machine), Match::Capacity);
        machine.gpus.clear();
        assert_eq!(similarity(&cpu, &machine), Match::Capacity);
        machine.unified = true;
        trace.unified = true;
        trace.vram_total = None;
        assert_eq!(similarity(&cpu, &machine), Match::Other);
        let shared_cpu = describe(&run, &trace).unwrap();
        assert_eq!(similarity(&shared_cpu, &machine), Match::Capacity);
        run.gpu = "Apple M3 Max".into();
        run.backend = "metal".into();
        run.layers = 20;
        let apple = describe(&run, &trace).unwrap();
        assert_eq!(
            (apple.family.as_str(), apple.pool.as_str(), apple.memory_gib),
            ("Apple M3 Max", "shared", Some(32))
        );
        assert!(validate(&apple, "cpu").is_err());
        assert_eq!(similarity(&apple, &machine), Match::Other);
        machine.gpus.push(
            serde_json::from_value(json!({
                "name":"Apple M3 Max","vendor":"apple","backend":"metal","index":0
            }))
            .unwrap(),
        );
        assert_eq!(similarity(&apple, &machine), Match::Model);
        machine.unavailable = true;
        assert_eq!(similarity(&apple, &machine), Match::Other);
    }

    #[test]
    fn capacities_are_rounded_bounded_and_compared_symmetrically() {
        let (mut run, trace, mut machine) = fixture();
        run.backend = "vulkan".into();
        run.gpu = "AMD Radeon RX 7900 XTX".into();
        let mut hw = describe(&run, &trace).unwrap();
        assert_eq!(hw.family, "Radeon RX 7900 XTX");
        assert_eq!(gpu("AMD Radeon RX 7600M XT"), "Radeon RX 7600M XT");
        assert_eq!(
            gpu("NVIDIA GeForce GTX 1660 SUPER"),
            "GeForce GTX 1660 SUPER"
        );
        assert_eq!(gpu("Intel(R) Arc(TM) A770 Graphics"), "Intel Arc A770");
        // A published label has to survive a second reading unchanged.
        assert_eq!(gpu("Intel Arc A770"), "Intel Arc A770");
        assert_eq!(gpu("Intel(R) Arc(TM) Graphics"), "GPU");
        assert!(validate(&hw, "cuda").is_err());
        assert!(validate(&hw, "metal").is_err());
        assert!(validate(&hw, "other").is_err());
        assert_eq!(rounded(Some(GIB / 2)), Some(1));
        assert_eq!(rounded(Some(0)), None);
        assert_eq!(rounded(Some(u64::MAX)), None);
        for bad in [0, u32::MAX] {
            hw.memory_gib = Some(bad);
            assert!(validate(&hw, "vulkan").is_err());
        }
        for (a, b, rank) in [
            (4, 5, Match::Other),
            (8, 9, Match::Capacity),
            (8, 10, Match::Other),
            (128, 144, Match::Capacity),
            (128, 145, Match::Other),
        ] {
            for (reported, local) in [(a, b), (b, a)] {
                hw.memory_gib = Some(reported);
                machine.gpus[0].total = Some(u64::from(local) * GIB);
                assert_eq!(similarity(&hw, &machine), rank);
            }
        }
    }
}
