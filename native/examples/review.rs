use anyhow::{Result, ensure};
use clap::Parser;
use gauge_local::index::publisher::review_candidate;

/// Inspect one public GGUF precision for the catalog. Writes only to stdout.
#[derive(Parser)]
struct Request {
    /// Hugging Face owner/repository.
    repo: String,
    /// Exact 40-character commit ID of the GGUF conversion.
    revision: String,
    /// Exact file precision such as Q4_K_M or Q8_0.
    quant: String,
    /// Allow up to three public metadata requests. No weight download.
    #[arg(long)]
    online: bool,
}

fn main() -> Result<()> {
    let args = Request::parse();
    ensure!(
        args.online,
        "Add --online to check public metadata on Hugging Face."
    );
    let draft = review_candidate(&args.repo, &args.revision, &args.quant)?;
    println!("{}", serde_json::to_string_pretty(&draft)?);
    Ok(())
}
