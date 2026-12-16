use crate::{Desktop, SMOKE_MODEL, Smoke};
use gauge_local::{
    history::History,
    index,
    plan::{Choices, Explore, Home, explore},
};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, Ordering},
};
use tauri::State;

// A renderer acknowledgement alone cannot prove the installed IPC path.
#[derive(Default)]
pub(super) struct Walk {
    listed: OnceLock<String>,
    selected: AtomicBool,
}

impl Walk {
    fn list(&self, page: &Explore) {
        if page.cache.revision.is_none()
            && !page.machine.busy
            && let Some(row) = page.rows.iter().find(|r| r.setup.model.id == SMOKE_MODEL)
            && row.setup.blocked.is_none()
        {
            let _ = self.listed.set(row.setup.model.identity());
        }
    }

    pub(super) fn quote(&self, home: &Home) {
        let exact = home.choices.selected.as_deref() == Some(SMOKE_MODEL)
            && home.choices.layers.is_none()
            && !home.machine.busy
            && home.setup.blocked.is_none()
            && home.setup.model.id == SMOKE_MODEL
            && self.listed.get() == Some(&home.setup.model.identity());
        self.selected.store(exact, Ordering::Release);
    }

    pub(super) fn complete(&self) -> bool {
        self.selected.load(Ordering::Acquire)
    }
}

#[derive(Default)]
pub(crate) struct Updates(Mutex<Gate>);

#[derive(Default)]
struct Gate {
    revision: u64,
    running: Option<Arc<AtomicBool>>,
    reserved: bool,
    closed: bool,
}

impl Gate {
    fn reserve(&mut self) -> Result<String, String> {
        if self.closed || self.running.is_some() {
            return Err("The index is already updating.".into());
        }
        self.revision += 1;
        self.reserved = true;
        Ok(self.revision.to_string())
    }

    fn start(&mut self, id: &str) -> Result<Arc<AtomicBool>, String> {
        if !self.reserved || self.revision.to_string() != id {
            return Err("Update cancelled.".into());
        }
        self.reserved = false;
        let token = Arc::new(AtomicBool::new(false));
        self.running = Some(token.clone());
        Ok(token)
    }

    fn stop(&mut self) {
        self.reserved = false;
        if let Some(cancel) = &self.running {
            cancel.store(true, Ordering::Release);
        }
    }
}

impl Updates {
    fn gate(&self) -> std::sync::MutexGuard<'_, Gate> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn close(&self) {
        let mut gate = self.gate();
        gate.closed = true;
        gate.stop();
    }
}

#[tauri::command]
pub(crate) fn reserve_refresh(
    state: State<'_, Updates>,
    app: State<'_, Desktop>,
) -> Result<String, String> {
    if app.smoke != Smoke::Off {
        return Err("Offline launch check.".into());
    }
    state.gate().reserve()
}

#[tauri::command]
pub(crate) fn cancel_refresh(state: State<'_, Updates>, id: String) {
    let mut gate = state.gate();
    if gate.revision.to_string() == id {
        gate.stop();
    }
}

#[tauri::command]
pub(crate) async fn browse(
    app: State<'_, Desktop>,
    state: State<'_, Updates>,
    choices: Choices,
    refresh_id: Option<String>,
) -> Result<Explore, String> {
    let dir = app.profile.clone()?;
    let clients = app.access.enabled();
    let cancel = refresh_id
        .as_deref()
        .map(|id| state.gate().start(id))
        .transpose()?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        explore(&dir, choices, clients, cancel.as_deref()).map_err(|e| e.to_string())
    })
    .await;
    if refresh_id.is_some() {
        state.gate().running = None;
    }
    let page = result.map_err(|_| "The catalog check was interrupted.".to_string())??;
    if app.smoke == Smoke::Explore {
        app.walk.list(&page);
    }
    Ok(page)
}

#[tauri::command]
pub(crate) async fn discover(
    app: State<'_, Desktop>,
    state: State<'_, Updates>,
    query: index::publisher::Query,
    refresh_id: Option<String>,
    memory: Option<index::publisher::MemoryRequest>,
) -> Result<Option<index::publisher::Report>, String> {
    let dir = app.profile.clone()?;
    let cancel = refresh_id
        .as_deref()
        .map(|id| state.gate().start(id))
        .transpose()?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let answer = match (memory, cancel.as_deref()) {
            (Some(expected), Some(token)) => {
                index::publisher::estimate(&dir, &query, &expected, token).map(Some)
            }
            (Some(_), None) => {
                return Err("Choose Estimate memory to check the original model.".into());
            }
            (None, token) => index::publisher::lookup(&dir, &query, token),
        };
        answer.map_err(|e| e.to_string())
    })
    .await;
    if refresh_id.is_some() {
        state.gate().running = None;
    }
    result.map_err(|_| "The publisher check was interrupted.".to_string())?
}

#[tauri::command]
pub(crate) async fn preview_rig(
    app: State<'_, Desktop>,
    id: String,
) -> Result<gauge_local::rigs::Preview, String> {
    let dir = app.profile.clone()?;
    if app.smoke != Smoke::Off {
        return Err("Test profiles cannot share results.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        gauge_local::rigs::preview(&dir, &id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "Could not read this test.".to_string())?
}

// Opening the form is a separate user action. Never put a report in the URL.
const FORM: &str = "https://github.com/ahmadbasyouni10/gauge/issues/new?template=rig.yml";

#[tauri::command]
pub(crate) async fn open_source(app: State<'_, Desktop>, url: String) -> Result<(), String> {
    let dir = app.profile.clone()?;
    if app.smoke != Smoke::Off || url.len() > 640 {
        return Err("This link is unavailable.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let db = History::open(&dir).map_err(|e| e.to_string())?;
        let snapshot = index::current(&db).map_err(|e| e.to_string())?;
        if url != FORM
            && !snapshot.reviewed.contains_link(&url)
            && !index::publisher::contains_link(&db, &url).unwrap_or(false)
        {
            return Err("The source list changed. Reopen Explore.".into());
        }
        open::that_detached(&url)
            .map_err(|_| "Could not open your browser. Copy the link instead.".to_string())
    })
    .await
    .map_err(|_| "Could not open the link.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_walk_requires_the_same_file_and_an_explicit_auto_quote_after_browsing() {
        let mut home = gauge_local::plan::simulate(
            "cpu",
            &Choices {
                selected: Some(SMOKE_MODEL.into()),
                ..Default::default()
            },
        )
        .unwrap();
        home.setup.blocked = None;
        let walk = Walk::default();
        walk.quote(&home);
        assert!(!walk.complete());
        walk.listed.set(home.setup.model.identity()).unwrap();
        assert!(!walk.complete());
        walk.quote(&home);
        assert!(walk.complete());
        home.choices.selected = None;
        walk.quote(&home);
        assert!(!walk.complete());
        home.choices.selected = Some(SMOKE_MODEL.into());
        home.choices.layers = Some(0);
        walk.quote(&home);
        assert!(!walk.complete());
        home.choices.layers = None;
        home.setup.model.files[0].sha256.clear();
        walk.quote(&home);
        assert!(!walk.complete());
    }

    #[test]
    fn leaving_or_stopping_before_dispatch_cannot_start_a_transfer() {
        let updates = Updates::default();
        let mut gate = updates.gate();
        let old = gate.reserve().unwrap();
        gate.stop();
        assert!(gate.start(&old).is_err());
        let new = gate.reserve().unwrap();
        assert!(gate.start(&old).is_err());
        let stopped = gate.start(&new).unwrap();
        assert!(gate.reserve().is_err());
        drop(gate);
        updates.close();
        assert!(stopped.load(Ordering::Acquire));
        assert!(updates.gate().reserve().is_err());
    }
}
