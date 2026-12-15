#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![forbid(unsafe_code)]

use gauge_local::{
    catalog::Catalog,
    history::{History, Imported},
    library::{Library, app_dir},
    plan::{self, Choices, Home},
    sensors::{self, Machine},
    session::{Controller, Offer, Status},
};
use std::{path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Smoke {
    Off,
    Home,
    Trial,
}

struct Desktop {
    profile: Result<PathBuf, String>,
    worker: Controller,
    smoke: Smoke,
}

#[tauri::command]
async fn home(app: State<'_, Desktop>, choices: Choices) -> Result<Home, String> {
    let dir = app.profile.clone()?;
    let choices = if app.smoke == Smoke::Trial {
        Choices {
            selected: Some("q25-05".into()),
            layers: Some(0),
            ..Default::default()
        }
    } else {
        choices
    };
    tauri::async_runtime::spawn_blocking(move || {
        plan::build(&dir, &choices)
            .map(|(home, _)| home)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "The hardware check was interrupted.".to_string())?
}

#[tauri::command]
async fn sample(app: State<'_, Desktop>) -> Result<Machine, String> {
    let dir = app.profile.clone()?;
    tauri::async_runtime::spawn_blocking(move || sensors::sample(&dir))
        .await
        .map_err(|_| "Sensor unavailable.".to_string())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Folder {
    Models,
    Results,
}

#[tauri::command]
async fn choose_folder(
    handle: AppHandle,
    app: State<'_, Desktop>,
    source: Folder,
) -> Result<Option<Imported>, String> {
    let profile = app.profile.clone()?;
    let title = match source {
        Folder::Models => "Choose a folder with GGUF model files",
        Folder::Results => "Choose a folder with previous Gauge results",
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = handle
            .dialog()
            .file()
            .set_title(title)
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|_| "Choose a local folder.")?;
        let mut db = History::open(&profile).map_err(|e| e.to_string())?;
        let catalog = Catalog::bundled().map_err(|e| e.to_string())?;
        match source {
            Folder::Results => db
                .import(&path, &catalog)
                .map(Some)
                .map_err(|e| e.to_string()),
            Folder::Models => {
                let added = Library::count_folder(&profile, &path, &catalog);
                if added > 0 {
                    db.link(&path).map_err(|e| e.to_string())?;
                }
                Ok(Some(Imported {
                    added,
                    ..Default::default()
                }))
            }
        }
    })
    .await
    .map_err(|_| "The folder check was interrupted.".to_string())?
}

#[tauri::command]
fn start(app: State<'_, Desktop>, offer: Offer) -> Result<(), String> {
    app.worker
        .start(app.profile.clone()?, offer)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn status(app: State<'_, Desktop>) -> Status {
    app.worker.status()
}

#[tauri::command]
fn stop(app: State<'_, Desktop>) {
    app.worker.stop()
}

#[tauri::command]
fn send(app: State<'_, Desktop>, text: String) -> Result<(), String> {
    app.worker.send(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn rendered(
    handle: AppHandle,
    app: State<'_, Desktop>,
    ready: bool,
    completed: bool,
    reason: Option<String>,
) -> bool {
    match app.smoke {
        Smoke::Off => (),
        _ if !ready => {
            let status = app.worker.status();
            let code = match reason.as_deref() {
                Some("profile") => 10,
                Some("busy") => 11,
                Some("blocked") => 12,
                Some("click") => 13,
                Some("result") => 14,
                Some("test") if status.error.is_none() => 15,
                Some("test") => 16,
                _ => 2,
            };
            if app.smoke == Smoke::Trial
                && let Ok(root) = &app.profile
            {
                use std::io::Write;
                if let Ok(mut f) = std::fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(root.join("trial-error.txt"))
                {
                    let _ = writeln!(
                        f,
                        "Step {code} · {:?} · {}",
                        status.stage,
                        status.error.as_deref().unwrap_or("No worker error")
                    );
                }
            }
            handle.exit(code)
        }
        Smoke::Home => handle.exit(0),
        Smoke::Trial if !completed => return true,
        Smoke::Trial => {
            let ok = app
                .worker
                .status()
                .run
                .is_some_and(|r| r.backend == "cpu" && r.decode > 0.);
            handle.exit(if ok { 0 } else { 5 });
        }
    }
    false
}

fn main() {
    let smoke = match std::env::args().nth(1).as_deref() {
        Some("--smoke") => Smoke::Home,
        Some("--smoke-test") if std::env::var_os("GAUGE_HOME").is_some_and(|s| !s.is_empty()) => {
            Smoke::Trial
        }
        Some("--smoke-test") => std::process::exit(6),
        _ => Smoke::Off,
    };
    let state = Desktop {
        profile: app_dir().map_err(|e| e.to_string()),
        worker: Controller::default(),
        smoke,
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            home,
            sample,
            start,
            status,
            stop,
            send,
            rendered,
            choose_folder
        ])
        .setup(move |app| {
            if smoke != Smoke::Off {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(if smoke == Smoke::Trial {
                        700
                    } else {
                        59
                    }));
                    handle.exit(3);
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                let state = window.state::<Desktop>();
                state.worker.stop();
                if state.smoke != Smoke::Off
                    && let tauri::WindowEvent::CloseRequested { api, .. } = event
                {
                    api.prevent_close();
                    window.app_handle().exit(4);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("could not start Gauge")
}
