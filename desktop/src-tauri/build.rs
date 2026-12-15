fn main() {
    let commands = &[
        "home", "sample", "start", "status", "stop", "send", "rendered",
    ];
    let manifest = tauri_build::AppManifest::new().commands(commands);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("could not prepare Gauge")
}
