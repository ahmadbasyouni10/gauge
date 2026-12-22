fn main() {
    let commands = &[
        "home",
        "browse",
        "discover",
        "reserve_refresh",
        "cancel_refresh",
        "open_source",
        "preview_rig",
        "sample",
        "start",
        "status",
        "stop",
        "typing",
        "send",
        "rendered",
        "choose_folder",
        "history_page",
        "board",
        "replay",
        "compare_apps",
        "preview_ticket",
        "save_ticket",
        "simulate",
        "reserve_edit",
        "suggest",
        "stop_edit",
        "edit_status",
    ];
    let manifest = tauri_build::AppManifest::new().commands(commands);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("could not prepare Gauge")
}
