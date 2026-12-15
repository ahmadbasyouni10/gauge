#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![forbid(unsafe_code)]

use gauge_local::{
    library::app_dir,
    plan::{self, Choices, Home},
    sensors::{self, Machine},
    session::{Controller, Offer, Status},
};
use std::{path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager, State};

struct Desktop {
    profile: Result<PathBuf, String>,
    worker: Controller,
    smoke: bool,
}

#[tauri::command]
async fn home(app: State<'_, Desktop>, choices: Choices) -> Result<Home, String> {
    let dir = app.profile.clone()?;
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
fn rendered(handle: AppHandle, app: State<'_, Desktop>, ready: bool) {
    if app.smoke {
        handle.exit(if ready { 0 } else { 2 });
    }
}

fn main() {
    let smoke = std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--smoke");
    let state = Desktop {
        profile: app_dir().map_err(|e| e.to_string()),
        worker: Controller::default(),
        smoke,
    };
    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            home, sample, start, status, stop, send, rendered
        ])
        .setup(move |app| {
            if smoke {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(59));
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
                window.state::<Desktop>().worker.stop();
            }
        })
        .run(tauri::generate_context!())
        .expect("could not start Gauge")
}
