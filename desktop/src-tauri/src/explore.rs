use crate::{Desktop, Smoke};
use gauge_local::{
    history::History,
    index,
    plan::{Choices, Explore, explore},
};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::State;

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
    result.map_err(|_| "The catalog check was interrupted.".to_string())?
}

#[tauri::command]
pub(crate) async fn open_source(app: State<'_, Desktop>, url: String) -> Result<(), String> {
    let dir = app.profile.clone()?;
    if app.smoke != Smoke::Off || url.len() > 640 {
        return Err("This link is unavailable.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = History::open(&dir)
            .and_then(|db| index::current(&db))
            .map_err(|e| e.to_string())?;
        if !snapshot.reviewed.contains_link(&url) {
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
