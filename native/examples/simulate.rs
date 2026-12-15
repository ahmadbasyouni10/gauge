//! Emit the developer panel's exact display state for a browser capture.
use anyhow::{Result, ensure};
use gauge_local::plan::{Choices, simulate};

fn main() -> Result<()> {
    let names = std::env::args().skip(1);
    ensure!(
        names.len() > 0,
        "Pass one or more simulated computer names."
    );
    let mut profiles = std::collections::BTreeMap::new();
    for name in names {
        let home = simulate(&name, &Choices::default())?;
        profiles.insert(name, home);
    }
    serde_json::to_writer(std::io::stdout().lock(), &profiles)?;
    Ok(())
}
