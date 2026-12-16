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
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

mod coding;
mod display;
mod explore;
mod print;

const SMOKE_MODEL: &str = "q25-05";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Smoke {
    Off,
    Home,
    Explore,
    Trial,
    DefaultTrial,
    Measure,
    Display,
}

struct Desktop {
    profile: Result<PathBuf, String>,
    model_choice: Mutex<u64>,
    worker: Controller,
    access: coding::Access,
    smoke: Smoke,
    walk: explore::Walk,
    measurement: Option<Measurement>,
}

struct Measurement {
    model: Option<String>,
    output: PathBuf,
}

impl Measurement {
    fn request(smoke: Smoke) -> Option<Self> {
        let profile = PathBuf::from(std::env::var_os("GAUGE_HOME")?);
        let output = PathBuf::from(std::env::var_os("GAUGE_REPORT")?);
        if !profile.is_absolute()
            || !profile.is_dir()
            || !output.is_absolute()
            || !output.parent()?.is_dir()
            || output.extension()? != "json"
            || output.try_exists().ok()?
        {
            return None;
        }
        let model = if smoke == Smoke::Measure {
            let model = std::env::args().nth(2)?;
            Catalog::bundled().ok()?.get(&model).ok()?;
            Some(model)
        } else {
            None
        };
        Some(Self { model, output })
    }

    fn write(&self, report: &impl serde::Serialize) -> Option<()> {
        let file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&self.output)
            .ok()?;
        serde_json::to_writer(&file, report).ok()?;
        file.sync_all().ok()
    }
}

#[tauri::command]
fn simulate(profile: String, choices: Choices) -> Result<Home, String> {
    plan::simulate(&profile, &choices).map_err(|e| e.to_string())
}

#[tauri::command]
async fn preview_ticket(
    app: State<'_, Desktop>,
    source: gauge_local::ticket::Source,
) -> Result<gauge_local::ticket::Ticket, String> {
    let dir = app.profile.clone()?;
    tauri::async_runtime::spawn_blocking(move || {
        gauge_local::ticket::preview(&dir, source)
            .map_err(|_| "Couldn’t verify this result.".to_string())
    })
    .await
    .map_err(|_| "Ticket preview was interrupted.".to_string())?
}

#[tauri::command]
async fn compare_apps(
    app: State<'_, Desktop>,
    id: String,
) -> Result<gauge_local::conditions::Comparison, String> {
    let dir = app.profile.clone()?;
    tauri::async_runtime::spawn_blocking(move || {
        gauge_local::conditions::compare_apps(&dir, &id)
            .map_err(|_| "Couldn’t read this pair of tests. Reopen Test history.".to_string())
    })
    .await
    .map_err(|_| "Comparison was interrupted.".to_string())?
}

#[tauri::command]
async fn replay(
    app: State<'_, Desktop>,
    id: String,
) -> Result<Option<gauge_local::trace::Trace>, String> {
    let dir = app.profile.clone()?;
    tauri::async_runtime::spawn_blocking(move || {
        History::open(&dir)
            .and_then(|db| db.trace(&id))
            .map_err(|_| "This recording could not be read.".to_string())
    })
    .await
    .map_err(|_| "Replay was interrupted.".to_string())?
}

#[tauri::command]
async fn home(
    app: State<'_, Desktop>,
    choices: Choices,
    repeat_of: Option<String>,
) -> Result<Option<Home>, String> {
    let dir = app.profile.clone()?;
    let choices = if let Some(model) = app.measurement.as_ref().and_then(|m| m.model.as_ref()) {
        Choices {
            selected: Some(model.clone()),
            ..Default::default()
        }
    } else if app.smoke == Smoke::Trial {
        Choices {
            selected: Some(SMOKE_MODEL.into()),
            layers: Some(0),
            ..Default::default()
        }
    } else {
        choices
    };
    let clients = app.access.enabled();
    let quote = tauri::async_runtime::spawn_blocking(move || {
        let home = plan::recommend(&dir, &choices, clients).map_err(|e| e.to_string())?;
        if let Some(id) = repeat_of {
            use gauge_local::conditions::{RepeatStep, can_repeat};
            if home.setup.blocked.is_none()
                && !can_repeat(&dir, &id, &home, RepeatStep::Review)
                    .map_err(|_| "Couldn’t verify the selected test.".to_owned())?
            {
                return Ok::<_, String>(None);
            }
        }
        Ok(Some(home))
    })
    .await
    .map_err(|_| "The hardware check was interrupted.".to_string())??;
    if app.smoke == Smoke::Explore
        && let Some(h) = &quote
    {
        app.walk.quote(h);
    }
    Ok(quote)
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

fn folder_catalog(profile: &Path) -> Result<(History, Catalog), String> {
    let db = History::open(profile).map_err(|e| e.to_string())?;
    let catalog = db.catalog().map_err(|e| e.to_string())?;
    Ok((db, catalog))
}

fn check_model_folder(
    latest: &Mutex<u64>,
    profile: &Path,
    path: &Path,
    scan: impl FnOnce(&Catalog) -> usize,
) -> Result<Option<Imported>, String> {
    // Order confirmed picks before any slow work. A cancelled dialog never gets here.
    let lock = || latest.lock().unwrap_or_else(|e| e.into_inner());
    let choice = {
        let mut current = lock();
        *current += 1;
        *current
    };
    let (db, catalog) = folder_catalog(profile)?;
    let added = scan(&catalog);
    // Keep the check and the write together so another pick cannot slip between them.
    let current = lock();
    if *current != choice {
        return Ok(None);
    }
    if added > 0 {
        db.link(path).map_err(|e| e.to_string())?;
    }
    Ok(Some(Imported {
        added,
        ..Default::default()
    }))
}

#[tauri::command]
async fn choose_folder(
    handle: AppHandle,
    source: Folder,
    replacing: Option<String>,
) -> Result<Option<Imported>, String> {
    let title = match source {
        Folder::Models => "Choose a folder with GGUF model files",
        Folder::Results => "Choose a folder with previous Gauge results",
    };
    tauri::async_runtime::spawn_blocking(move || {
        let app = handle.state::<Desktop>();
        let profile = app.profile.as_deref().map_err(Clone::clone)?;
        let Some(folder) = handle
            .dialog()
            .file()
            .set_title(title)
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|_| "Choose a local folder.")?;
        match source {
            Folder::Results => {
                let (mut db, catalog) = folder_catalog(profile)?;
                db.import(&path, &catalog)
                    .map(Some)
                    .map_err(|e| e.to_string())
            }
            Folder::Models => check_model_folder(&app.model_choice, profile, &path, |catalog| {
                Library::matching_sets(profile, &path, catalog, replacing.as_deref())
            }),
        }
    })
    .await
    .map_err(|_| "The folder check was interrupted.".to_string())?
}

#[tauri::command]
fn start(app: State<'_, Desktop>, offer: Offer) -> Result<(), String> {
    if app.smoke == Smoke::Explore {
        return Err("Offline launch check.".into());
    }
    if let Some(m) = &app.measurement
        && m.model.as_ref().is_none_or(|id| !offer.installed_test(id))
    {
        return Err("The study needs a verified local model and runtime.".into());
    }
    if app.smoke == Smoke::DefaultTrial && !offer.first_cpu_trial() {
        return Err("This is not a fresh default CPU quote within the transfer limit.".into());
    }
    let offer = if app.smoke == Smoke::Measure {
        offer.speed_only()
    } else {
        offer
    };
    app.access.start(|| {
        app.worker
            .start(app.profile.clone()?, offer)
            .map_err(|e| e.to_string())
    })
}

#[tauri::command]
fn status(app: State<'_, Desktop>) -> Status {
    app.worker.status()
}

#[tauri::command]
fn stop(app: State<'_, Desktop>, session_id: String) {
    app.worker.stop_session(&session_id)
}

#[tauri::command]
fn send(
    app: State<'_, Desktop>,
    session_id: String,
    text: String,
    reply_id: u32,
) -> Result<(), String> {
    app.worker
        .send(&session_id, text, reply_id)
        .map_err(|e| e.to_string())
}

// Only the package harness requests this marker in a separate profile.
fn recording_requested(mode: &str) -> bool {
    std::env::var_os("GAUGE_RECORD_FIRST_OFFER").is_some_and(|v| v == mode)
        && std::env::var_os("GAUGE_HOME").is_some_and(|v| !v.is_empty())
}

fn mark_ready(app: &Desktop) -> Option<()> {
    use std::{io::Write, time::SystemTime};
    let dir = app.profile.as_ref().ok()?;
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()?;
    let mut file = std::fs::File::create_new(dir.join("first-offer-ms")).ok()?;
    write!(&mut file, "{}", stamp.as_millis()).ok()
}

#[tauri::command]
fn rendered(
    handle: AppHandle,
    app: State<'_, Desktop>,
    ready: bool,
    completed: bool,
    reason: Option<String>,
    display: Option<display::Report>,
) -> Option<&'static str> {
    match app.smoke {
        Smoke::Off => {
            // A normal Start menu launch stays open. Never click or exit here.
            if ready
                && !completed
                && recording_requested("shortcut")
                && std::env::args_os().len() == 1
            {
                let _ = mark_ready(&app);
            }
        }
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
                Some("display") => 17,
                Some("explore") => 18,
                _ => 2,
            };
            if matches!(app.smoke, Smoke::Trial | Smoke::DefaultTrial)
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
        Smoke::Home | Smoke::Explore | Smoke::Trial | Smoke::DefaultTrial
            if !completed && recording_requested("1") && mark_ready(&app).is_none() =>
        {
            handle.exit(20)
        }
        Smoke::Home => handle.exit(0),
        Smoke::Explore if !completed => return Some("explore"),
        Smoke::Explore => {
            let ok = reason.as_deref() == Some("explore") && app.walk.complete();
            handle.exit(if ok { 0 } else { 18 });
        }
        Smoke::Trial | Smoke::Measure if !completed => return Some("trial"),
        Smoke::DefaultTrial if !completed => return Some("defaultTrial"),
        Smoke::Display if !completed => return Some("display"),
        Smoke::Display => {
            let saved = app
                .measurement
                .as_ref()
                .and_then(|m| m.write(&display.filter(display::Report::valid)?));
            handle.exit(if saved.is_some() { 0 } else { 7 })
        }
        Smoke::Measure => {
            let saved = app
                .measurement
                .as_ref()
                .and_then(|m| m.write(&app.worker.status().run?));
            handle.exit(if saved.is_some() { 0 } else { 7 })
        }
        Smoke::Trial | Smoke::DefaultTrial => {
            let ok = app.worker.status().run.is_some_and(|r| {
                use gauge_local::{checks::Level, verdict};
                let grade = verdict::assess(&r);
                r.backend == "cpu"
                    && r.layers == 0
                    && r.decode > 0.
                    && r.check_level == Some(Level::Quick)
                    && r.check_ms.is_some_and(|ms| ms > 0)
                    && r.checks.len() == 3
                    && grade.expected == 3
                    && grade.grade != verdict::Grade::Ungraded
                    && r.verdict == Some(grade)
            });
            handle.exit(if ok { 0 } else { 5 });
        }
    }
    None
}

fn main() {
    gauge_local::plan::check_cpu_package_if_requested();
    gauge_local::xray::worker_if_requested();
    let smoke = match std::env::args().nth(1).as_deref() {
        Some("--smoke") => Smoke::Home,
        Some("--smoke-explore") => Smoke::Explore,
        Some("--measure-installed") => Smoke::Measure,
        Some("--measure-display") => Smoke::Display,
        Some("--smoke-test") if std::env::var_os("GAUGE_HOME").is_some_and(|s| !s.is_empty()) => {
            Smoke::Trial
        }
        Some("--smoke-default")
            if std::env::var_os("GAUGE_HOME").is_some_and(|s| !s.is_empty())
                && std::env::var_os("GAUGE_USE_BUNDLED_CPU").is_some_and(|v| v == "1") =>
        {
            Smoke::DefaultTrial
        }
        Some("--smoke-test" | "--smoke-default") => std::process::exit(6),
        _ => Smoke::Off,
    };
    let mut context = tauri::generate_context!();
    if smoke == Smoke::Explore {
        use tauri::utils::config::AppDirectoriesOverride;
        let profile = PathBuf::from(std::env::var_os("GAUGE_HOME").unwrap_or_default());
        if !profile.is_absolute() || !profile.read_dir().is_ok_and(|mut dir| dir.next().is_none()) {
            std::process::exit(6);
        }
        let config = &mut context.config_mut().app;
        config.app_directories_override =
            Some(AppDirectoriesOverride::Root(profile.join("WebView")));
        for window in &mut config.windows {
            window.incognito = true;
        }
    }
    let measurement = matches!(smoke, Smoke::Measure | Smoke::Display)
        .then(|| Measurement::request(smoke).unwrap_or_else(|| std::process::exit(6)));
    let state = Desktop {
        profile: app_dir().map_err(|e| e.to_string()),
        model_choice: Mutex::default(),
        worker: Controller::default(),
        access: coding::Access::from_launch(),
        walk: explore::Walk::default(),
        measurement,
        smoke,
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .manage(explore::Updates::default())
        .invoke_handler(tauri::generate_handler![
            home,
            explore::browse,
            explore::discover,
            explore::reserve_refresh,
            explore::cancel_refresh,
            explore::open_source,
            explore::preview_rig,
            sample,
            start,
            status,
            stop,
            send,
            rendered,
            choose_folder,
            coding::reserve_edit,
            coding::suggest,
            coding::stop_edit,
            coding::edit_status,
            replay,
            compare_apps,
            preview_ticket,
            print::save_ticket,
            simulate
        ])
        .setup(move |app| {
            if smoke != Smoke::Off {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(
                        if matches!(smoke, Smoke::Trial | Smoke::DefaultTrial | Smoke::Measure) {
                            700
                        } else {
                            59
                        },
                    ));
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
                state.access.close();
                window.state::<explore::Updates>().close();
                state.worker.stop();
                if state.smoke != Smoke::Off
                    && let tauri::WindowEvent::CloseRequested { api, .. } = event
                {
                    api.prevent_close();
                    window.app_handle().exit(4);
                }
            }
        })
        .run(context)
        .expect("could not start Gauge")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slow_model_folder_scan_cannot_override_a_later_pick() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        let saved = tempfile::tempdir_in(root).unwrap();
        let first = tempfile::tempdir_in(root).unwrap();
        let second = tempfile::tempdir_in(root).unwrap();
        let latest = Mutex::default();
        let db = History::open(root).unwrap();
        db.link(saved.path()).unwrap();

        for matches in [0, 1] {
            let late = check_model_folder(&latest, root, first.path(), |_| {
                // Finish the second scan while the first is still looking for files.
                assert!(latest.try_lock().is_ok());
                let new = check_model_folder(&latest, root, second.path(), |_| matches).unwrap();
                assert_eq!(new.unwrap().added, matches);
                1
            })
            .unwrap();
            assert!(late.is_none());
            let expected = if matches == 0 {
                vec![saved.path()]
            } else {
                vec![second.path(), saved.path()]
            };
            let linked = db.links().unwrap();
            assert_eq!(linked.models, expected);
            let runtimes: Vec<_> = expected.into_iter().rev().collect();
            assert_eq!(linked.runtimes, runtimes);
        }
    }
}
