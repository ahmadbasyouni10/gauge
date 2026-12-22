#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![forbid(unsafe_code)]

use gauge_local::{
    catalog::Catalog,
    history::{History, HistoryPage, Imported},
    library::{Library, app_dir},
    plan::{self, Choices, Home},
    sensors::{self, Machine},
    session::{Controller, Job, Offer, Stage, Status},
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
mod startup;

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
async fn history_page(
    app: State<'_, Desktop>,
    after: Option<String>,
) -> Result<HistoryPage, String> {
    let dir = app.profile.clone()?;
    tauri::async_runtime::spawn_blocking(move || {
        History::open(&dir)
            .and_then(|db| db.page(after.as_deref()))
            .map_err(|_| "Couldn’t read these tests. Reopen Test history.".to_string())
    })
    .await
    .map_err(|_| "Reading Test history was interrupted.".to_string())?
}

#[tauri::command]
async fn board(app: State<'_, Desktop>) -> Result<gauge_local::board::Board, String> {
    let dir = app.profile.clone()?;
    tauri::async_runtime::spawn_blocking(move || {
        gauge_local::board::read(&dir, &sensors::preflight(&dir)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "Reading your saved tests was interrupted.".to_string())?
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
    } else if app.smoke == Smoke::Trial && choices != Choices::default() {
        // Keep the first recommendation untouched, including Metal on macOS.
        // The test harness targets the CPU only after an ordinary selection.
        if choices != explore::selection(Smoke::Explore) || repeat_of.is_some() {
            return Err("Unexpected settings for the installed CPU trial.".into());
        }
        explore::selection(Smoke::Trial)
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
    if matches!(
        app.smoke,
        Smoke::Explore | Smoke::Trial | Smoke::DefaultTrial
    ) && let Some(h) = &quote
    {
        app.walk.quote(h, app.smoke);
    }
    Ok(quote)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct HardwareSample {
    #[serde(flatten)]
    machine: Machine,
    // Position in this sample's array. Sensor indices need not be consecutive.
    preferred_gpu: Option<usize>,
}

impl From<Machine> for HardwareSample {
    fn from(machine: Machine) -> Self {
        let preferred_gpu = plan::adapter(&machine)
            .and_then(|card| machine.gpus.iter().position(|g| std::ptr::eq(g, card)));
        Self {
            machine,
            preferred_gpu,
        }
    }
}

#[tauri::command]
async fn sample(app: State<'_, Desktop>) -> Result<HardwareSample, String> {
    let dir = app.profile.clone()?;
    tauri::async_runtime::spawn_blocking(move || HardwareSample::from(sensors::sample(&dir)))
        .await
        .map_err(|_| "Sensor unavailable.".to_string())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Folder {
    Models,
    Results,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PublisherFile {
    id: String,
    identity: String,
}

fn model_folder_matches(
    profile: &Path,
    path: &Path,
    catalog: &Catalog,
    selected: Option<&PublisherFile>,
    replacing: Option<&str>,
) -> Result<usize, String> {
    // A publisher ID contains only a prefix of a hash. Check the whole
    // ordered set against the current local listing before linking a folder.
    if let Some(file) = selected
        && (!file.id.starts_with("hub-")
            || !catalog
                .get(&file.id)
                .is_ok_and(|model| model.identity() == file.identity)
            || replacing.is_some_and(|wanted| wanted != file.identity))
    {
        return Err("The selected file changed. Choose it again in Models.".into());
    }
    Ok(Library::matching_sets(profile, path, catalog, replacing))
}

fn check_model_folder(
    latest: &Mutex<u64>,
    profile: &Path,
    path: &Path,
    scan: impl FnOnce(&History) -> Result<usize, String>,
) -> Result<Option<Imported>, String> {
    // Order confirmed picks before any slow work. A cancelled dialog never gets here.
    let lock = || latest.lock().unwrap_or_else(|e| e.into_inner());
    let choice = {
        let mut current = lock();
        *current += 1;
        *current
    };
    let db = History::open(profile).map_err(|e| e.to_string())?;
    let added = scan(&db)?;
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
    selected: Option<PublisherFile>,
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
                let mut db = History::open(profile).map_err(|e| e.to_string())?;
                let catalog = db.catalog().map_err(|e| e.to_string())?;
                db.import(&path, &catalog)
                    .map(Some)
                    .map_err(|e| e.to_string())
            }
            Folder::Models => check_model_folder(&app.model_choice, profile, &path, |db| {
                let catalog = match &selected {
                    Some(file) if file.id.starts_with("hub-") => {
                        db.selected_catalog(Some(&file.id))
                    }
                    _ => db.catalog(),
                }
                .map_err(|e| e.to_string())?;
                model_folder_matches(
                    profile,
                    &path,
                    &catalog,
                    selected.as_ref(),
                    replacing.as_deref(),
                )
            }),
        }
    })
    .await
    .map_err(|_| "The folder check was interrupted.".to_string())?
}

#[tauri::command]
fn start(app: State<'_, Desktop>, offer: Offer) -> Result<(), String> {
    if matches!(app.smoke, Smoke::Home | Smoke::Explore | Smoke::Display) {
        return Err("Offline launch check.".into());
    }
    if let Some(m) = &app.measurement
        && m.model.as_ref().is_none_or(|id| !offer.installed_test(id))
    {
        return Err("The study needs a verified local model and runtime.".into());
    }
    if matches!(app.smoke, Smoke::Trial | Smoke::DefaultTrial) {
        let permitted = if app.smoke == Smoke::Trial {
            offer.small_cpu_trial()
        } else {
            offer.first_cpu_trial()
        };
        if !permitted || !app.walk.start(app.smoke) {
            return Err("The installed trial requires one fresh, bounded CPU offer.".into());
        }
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
fn typing(app: State<'_, Desktop>, session_id: String) {
    app.worker.typing(&session_id)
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
    #[cfg(windows)]
    {
        let root = std::env::var("SystemRoot").ok()?;
        let path = std::env::var("PATH").ok()?;
        if !path.eq_ignore_ascii_case(&format!(r"{root}\System32;{root}")) {
            return None;
        }
    }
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
    run_id: Option<String>,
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
        Smoke::Trial if !completed => return Some("smallTrial"),
        Smoke::Measure if !completed => return Some("trial"),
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
            let status = app.worker.status();
            let ok = reason.as_deref() == Some("result")
                && app.walk.started()
                && status.stage == Stage::Complete
                && status.job == Some(Job::Test)
                && status.run.is_some_and(|r| {
                    use gauge_local::{checks::Level, verdict};
                    let grade = verdict::assess(&r);
                    run_id.as_deref() == Some(&r.id)
                        && r.backend == "cpu"
                        && r.layers == 0
                        && r.output == 128
                        && r.decode > 0.
                        && r.check_level == Some(Level::Quick)
                        && r.check_ms.is_some_and(|ms| ms > 0)
                        && r.checks.iter().map(|c| c.name.as_str()).eq([
                            "Chat follow-up",
                            "Follow instructions",
                            "Extract JSON",
                        ])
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
    if matches!(smoke, Smoke::Explore | Smoke::Trial | Smoke::DefaultTrial) {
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
    #[cfg(windows)]
    startup::check_webview(smoke);
    let windows = startup::defer_windows(&mut context.config_mut().app.windows);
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
            typing,
            send,
            rendered,
            choose_folder,
            coding::reserve_edit,
            coding::suggest,
            coding::stop_edit,
            coding::edit_status,
            history_page,
            board,
            replay,
            compare_apps,
            preview_ticket,
            print::save_ticket,
            simulate
        ])
        .setup(move |app| {
            for config in &windows {
                if let Err(error) = tauri::WebviewWindowBuilder::from_config(app.handle(), config)
                    .and_then(|window| framed(window).build())
                {
                    startup::failed(smoke, &error);
                }
            }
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
        .unwrap_or_else(|error| startup::failed(smoke, &error))
}

/// The page draws its own title bar. macOS keeps its three buttons over it.
fn framed<R: tauri::Runtime, M: Manager<R>>(
    window: tauri::WebviewWindowBuilder<'_, R, M>,
) -> tauri::WebviewWindowBuilder<'_, R, M> {
    #[cfg(target_os = "macos")]
    return window
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(not(target_os = "macos"))]
    window.decorations(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_reports_the_planners_choice_in_the_current_array() {
        let mut machine = plan::simulate("amd", &Choices::default()).unwrap().machine;
        let mut other = machine.gpus[0].clone();
        other.index = 7;
        other.name = "Second card".into();
        other.used = Some(0);
        other.free = other.total;
        machine.gpus.push(other);

        let sample = serde_json::to_value(HardwareSample::from(machine.clone())).unwrap();
        assert_eq!(sample["preferredGpu"], 1);
        assert_eq!(sample["gpus"][1]["index"], 7);
        assert_eq!(sample["ramAvailable"], machine.ram_available.unwrap());

        machine.gpus.reverse();
        assert_eq!(HardwareSample::from(machine.clone()).preferred_gpu, Some(0));
        machine.gpus.clear();
        let sample = serde_json::to_value(HardwareSample::from(machine)).unwrap();
        assert_eq!(sample.get("preferredGpu"), Some(&serde_json::Value::Null));
    }

    #[test]
    fn publisher_folder_requires_the_whole_selected_identity_before_linking() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        let folder = tempfile::tempdir_in(root).unwrap();
        let path = folder.path();
        let db = History::open(root).unwrap();
        let mut catalog = db.catalog().unwrap();
        // Synthetic extra precision as resolved by selected_catalog. This is
        // a presence check. The worker still checks bytes before loading.
        let mut model = catalog.get("q35-08").unwrap().clone();
        model.quant = "Q4_K_S".into();
        let part = &mut model.files[0];
        part.name = "Qwen3.5-0.8B-Q4_K_S.gguf".into();
        part.source = part.name.clone();
        part.bytes = 24;
        part.sha256 = "9d908ecfb6b256def8b49a7c504e6c889c4b0e41fe6ce3e01863dd7b61a20aa0".into();
        model.id = format!("hub-{}", &part.sha256[..24]);
        std::fs::write(path.join(&part.name), [0; 24]).unwrap();
        let file = PublisherFile {
            id: model.id.clone(),
            identity: model.identity(),
        };
        assert_eq!(
            model_folder_matches(root, path, &catalog, None, None),
            Ok(0)
        );
        assert!(model_folder_matches(root, path, &catalog, Some(&file), None).is_err());
        catalog.models.push(model);
        let latest = Mutex::default();
        let pick = |selected: &PublisherFile, replacing: Option<&str>| {
            check_model_folder(&latest, root, path, |_| {
                model_folder_matches(root, path, &catalog, Some(selected), replacing)
            })
        };
        let changed = PublisherFile {
            id: file.id.clone(),
            identity: format!("{}1", &file.identity[..63]),
        };
        assert!(pick(&changed, None).is_err());
        assert!(pick(&file, Some(&changed.identity)).is_err());
        assert!(db.links().unwrap().models.is_empty());
        for replacing in [None, Some(file.identity.as_str())] {
            assert_eq!(pick(&file, replacing).unwrap().unwrap().added, 1);
            assert_eq!(db.links().unwrap().models, vec![path]);
        }
    }

    #[test]
    fn publisher_selection_accepts_no_file_metadata() {
        let selection = serde_json::json!({
            "id": "hub-aaaaaaaaaaaaaaaaaaaaaaaa",
            "identity": "a".repeat(64),
            "path": "other.gguf"
        });
        assert!(serde_json::from_value::<PublisherFile>(selection).is_err());
    }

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
                let new =
                    check_model_folder(&latest, root, second.path(), |_| Ok(matches)).unwrap();
                assert_eq!(new.unwrap().added, matches);
                Ok(1)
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
