//! A study spans multiple child processes. Detect a changed adapter, task or
//! editable file list before starting a block and again before accepting it.
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, fs, io::Read, path::Path};

const SCRIPTS: &[&str] = &[
    "coding/adapter.mjs",
    "coding/runner.mjs",
    "coding/bootstrap.py",
    "coding/pack.mjs",
    "coding/study.mjs",
    "coding/client.mjs",
    "coding/isolate.sh",
    "web/coding-data.mjs",
];

fn regular(path: &Path) -> Result<Vec<u8>> {
    ensure!(
        path.symlink_metadata()?.is_file(),
        "Use regular files for study inputs."
    );
    let mut data = Vec::new();
    fs::File::open(path)?
        .take(1_048_577)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= 1_048_576, "A study input is too large.");
    Ok(data)
}

fn hash(chain: &mut Sha256, name: &str, data: &[u8]) {
    chain.update((name.len() as u64).to_be_bytes());
    chain.update(name.as_bytes());
    chain.update((data.len() as u64).to_be_bytes());
    chain.update(data);
}

fn fixture(root: &Path, id: &str, chain: &mut Sha256) -> Result<()> {
    let dir = root.join(id);
    let def = regular(&dir.join("task.json"))?;
    hash(chain, &format!("{id}/task.json"), &def);
    hash(
        chain,
        &format!("{id}/hidden.mjs"),
        &regular(&dir.join("hidden.mjs"))?,
    );
    let task: serde_json::Value = serde_json::from_slice(&def)?;
    let mut declared = BTreeSet::from(["public.mjs"]);
    for name in task["editable"]
        .as_array()
        .context("Missing editable files.")?
    {
        let name = name.as_str().context("Invalid editable file name.")?;
        ensure!(
            name.ends_with(".mjs")
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
                && declared.insert(name),
            "Invalid editable file name."
        );
    }
    let fixture = dir.join("fixture");
    ensure!(
        fixture.symlink_metadata()?.is_dir() && fixture.read_dir()?.count() == declared.len(),
        "Unexpected fixture contents."
    );
    for file in declared {
        hash(
            chain,
            &format!("{id}/{file}"),
            &regular(&fixture.join(file))?,
        );
    }
    Ok(())
}

pub(super) fn fingerprint(script: &Path, tasks: &[String]) -> Result<String> {
    let root = script
        .parent()
        .and_then(Path::parent)
        .context("Use coding/adapter.mjs.")?;
    ensure!(script == root.join(SCRIPTS[0]), "Use coding/adapter.mjs.");
    let mut chain = Sha256::new();
    for name in SCRIPTS {
        hash(&mut chain, name, &regular(&root.join(name))?);
    }
    // Task IDs can only come from the validated recipe.
    for task in tasks {
        fixture(&root.join("coding/tasks"), task, &mut chain)?;
    }
    Ok(format!("{:x}", chain.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_includes_the_exact_fixtures() {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../coding/adapter.mjs");
        let single = fingerprint(&script, &["csv".into()]).unwrap();
        let all = fingerprint(&script, &["csv".into(), "pages".into()]).unwrap();
        assert_ne!(single, all);
        assert_eq!(single, fingerprint(&script, &["csv".into()]).unwrap());
    }
}
