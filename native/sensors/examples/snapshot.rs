//! Read the local sensors once without loading a model.
fn main() {
    let root = std::env::args_os().nth(1).unwrap_or_else(|| ".".into());
    let sample = gauge_sensors::sample(std::path::Path::new(&root));
    println!("{}", serde_json::to_string_pretty(&sample).unwrap());
}
