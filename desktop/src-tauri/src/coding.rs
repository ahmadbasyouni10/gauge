//! Clients are an opt-in for this invocation only. A normal installation
//! never uses Node, WSL or an executable chosen through the webview.
use crate::Desktop;
use gauge_local::compare::edit::{Clients, Proposal, Snippet, Target};
use std::{
    path::Path,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::State;

#[derive(Default)]
pub(super) struct Access {
    clients: Option<Arc<Clients>>,
    active: Mutex<Weak<AtomicBool>>,
}

impl Access {
    pub(super) fn from_launch() -> Self {
        let mut args = std::env::args_os().skip(1);
        if args.next().as_deref() != Some(std::ffi::OsStr::new("--with-clients")) {
            return Self::default();
        }
        let (Some(node), Some(script), None) = (args.next(), args.next(), args.next()) else {
            return Self::default();
        };
        let (node, script) = (Path::new(&node), Path::new(&script));
        if !node.is_absolute() || !script.is_absolute() {
            return Self::default();
        }
        Self {
            clients: Clients::open(node, script).ok().map(Arc::new),
            ..Self::default()
        }
    }

    pub(super) fn enabled(&self) -> bool {
        self.clients.is_some()
    }

    fn claim(&self) -> Result<Arc<AtomicBool>, String> {
        let mut slot = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if slot.upgrade().is_some() {
            return Err("An edit is already running.".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *slot = Arc::downgrade(&cancel);
        Ok(cancel)
    }

    pub(super) fn stop(&self) {
        if let Some(active) = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .upgrade()
        {
            active.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub(super) async fn suggest(
    app: State<'_, Desktop>,
    target: Target,
    snippet: Snippet,
) -> Result<Proposal, String> {
    let root = app.profile.clone()?;
    let clients = app
        .access
        .clients
        .clone()
        .ok_or("Open Gauge with trusted local coding tools.")?;
    if target.pair.is_none() {
        return Err("Select a measured setup.".into());
    }
    let cancel = app.access.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let response = clients.suggest(&root, &target, &snippet, &cancel);
        if cancel.load(Ordering::Relaxed) {
            return Err("Edit cancelled.".to_string());
        }
        response.map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "The local editor stopped unexpectedly.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_only_reaches_the_active_suggestion() {
        let access = Access::default();
        assert!(!access.enabled());
        let first = access.claim().unwrap();
        assert!(access.claim().is_err());
        access.stop();
        assert!(first.load(Ordering::Relaxed));
        drop(first);
        let second = access.claim().unwrap();
        assert!(!second.load(Ordering::Relaxed));
    }
}
