//! Emit how each catalog model divides on this computer, for the browser demo.
use anyhow::{Context, Result};
use gauge_local::plan::{Choices, recommend};

fn main() -> Result<()> {
    let root = std::env::args_os()
        .nth(1)
        .context("Pass the app's data folder.")?;
    let quote = |id| {
        let choices = Choices {
            selected: id,
            ..Default::default()
        };
        recommend(root.as_ref(), &choices, false)
    };
    let mut splits = std::collections::BTreeMap::new();
    for file in quote(None)?.projection.files {
        let home = quote(Some(file.id.clone()))?;
        splits.insert(file.id, home.projection);
    }
    serde_json::to_writer(std::io::stdout().lock(), &splits)?;
    Ok(())
}
