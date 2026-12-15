//! Clients are an opt-in for this invocation only. A normal installation
//! never uses Node, WSL or an executable chosen through the webview.
use crate::Desktop;
use gauge_local::compare::edit::{Clients, Proposal, Snippet, Target};
use gauge_local::session::Controller;
use std::{
    path::Path,
    sync::{
        Arc, Mutex, MutexGuard, Weak,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::State;

const RESERVATION: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(super) struct Access {
    clients: Option<Arc<Clients>>,
    edits: Mutex<Edits>,
}

#[derive(Default)]
struct Edits {
    generation: u64,
    phase: Phase,
}

#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Reserved(Instant),
    Running(Weak<AtomicBool>),
    Closed,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EditStatus {
    edit_id: String,
    stopping: bool,
}

impl Edits {
    // IDs only distinguish requests in this desktop process. They carry no
    // machine identifiers, credentials or information about the snippet.
    fn id(&self) -> String {
        format!("edit-{:x}", self.generation)
    }

    fn stop(&mut self) {
        match &self.phase {
            Phase::Reserved(_) => self.phase = Phase::Idle,
            Phase::Running(cancel) => {
                if let Some(cancel) = cancel.upgrade() {
                    cancel.store(true, Ordering::Relaxed);
                }
            }
            Phase::Idle | Phase::Closed => (),
        }
    }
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

    fn lock(&self) -> MutexGuard<'_, Edits> {
        let mut edits = self.edits.lock().unwrap_or_else(|e| e.into_inner());
        // A reload can abandon either command. Only reservations have a
        // deadline. A detached worker keeps its own strong reference.
        let abandoned = match &edits.phase {
            Phase::Reserved(until) => Instant::now() >= *until,
            Phase::Running(cancel) => cancel.strong_count() == 0,
            _ => false,
        };
        if abandoned {
            edits.phase = Phase::Idle;
        }
        edits
    }

    fn idle(&self) -> Result<MutexGuard<'_, Edits>, String> {
        let edits = self.lock();
        match edits.phase {
            Phase::Idle => Ok(edits),
            Phase::Closed => Err("Gauge is closing.".into()),
            _ => Err("An edit is already running.".into()),
        }
    }

    // Publish the ordinary job or the edit reservation under the same lock.
    // The native inference lease still covers other processes in this profile.
    pub(super) fn start(&self, launch: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let _guard = self.idle()?;
        launch()
    }

    fn reserve(&self, worker: &Controller) -> Result<String, String> {
        let mut edits = self.idle()?;
        if !worker.status().stage.done() {
            return Err("Stop the current local session first.".into());
        }
        edits.generation = edits.generation.checked_add(1).ok_or("Restart Gauge.")?;
        edits.phase = Phase::Reserved(Instant::now() + RESERVATION);
        Ok(edits.id())
    }

    fn begin(&self, id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut edits = self.lock();
        if !matches!(edits.phase, Phase::Reserved(_)) || edits.id() != id {
            return Err("This edit is no longer pending.".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        edits.phase = Phase::Running(Arc::downgrade(&cancel));
        Ok(cancel)
    }

    fn finish(&self, id: &str, cancel: &AtomicBool) -> Result<(), String> {
        // Accept the answer and release the slot in one step with respect
        // to stop_edit. A stop that arrived first always discards the answer.
        let mut edits = self.lock();
        if matches!(edits.phase, Phase::Running(_)) && edits.id() == id {
            edits.phase = Phase::Idle;
            if !cancel.load(Ordering::Relaxed) {
                return Ok(());
            }
        }
        Err("Edit cancelled.".into())
    }

    fn stop(&self, id: &str) {
        let mut edits = self.lock();
        if edits.id() == id {
            edits.stop();
        }
    }

    fn status(&self) -> Option<EditStatus> {
        let edits = self.lock();
        let stopping = match &edits.phase {
            Phase::Reserved(_) => false,
            Phase::Running(cancel) => cancel.upgrade()?.load(Ordering::Relaxed),
            _ => return None,
        };
        Some(EditStatus {
            edit_id: edits.id(),
            stopping,
        })
    }

    pub(super) fn close(&self) {
        let mut edits = self.lock();
        edits.stop();
        edits.phase = Phase::Closed;
    }
}

#[tauri::command]
pub(super) fn reserve_edit(app: State<'_, Desktop>) -> Result<String, String> {
    app.profile.as_ref().map_err(Clone::clone)?;
    if !app.access.enabled() {
        return Err("Open Gauge with trusted local coding tools.".into());
    }
    app.access.reserve(&app.worker)
}

#[tauri::command]
pub(super) fn stop_edit(app: State<'_, Desktop>, edit_id: String) {
    app.access.stop(&edit_id);
}

#[tauri::command]
pub(super) fn edit_status(app: State<'_, Desktop>) -> Option<EditStatus> {
    app.access.status()
}

#[tauri::command]
pub(super) async fn suggest(
    app: State<'_, Desktop>,
    edit_id: String,
    target: Target,
    snippet: Snippet,
) -> Result<Proposal, String> {
    let cancel = app.access.begin(&edit_id)?;
    let root = app.profile.clone()?;
    let clients = app
        .access
        .clients
        .clone()
        .ok_or("Open Gauge with trusted local coding tools.")?;
    if target.pair.is_none() {
        return Err("Select a measured setup.".into());
    }
    let worker = cancel.clone();
    let reply = tauri::async_runtime::spawn_blocking(move || {
        clients
            .suggest(&root, &target, &snippet, &worker)
            .map_err(|e| e.to_string())
    })
    .await;
    app.access.finish(&edit_id, &cancel)?;
    reply.map_err(|_| "The local editor stopped unexpectedly.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ordinary_start_holds_the_gate_until_the_job_is_published() {
        let access = Access::default();
        let result = access.start(|| {
            assert!(access.edits.try_lock().is_err());
            Err("Startup failed.".into())
        });
        assert!(result.is_err());
        assert!(access.reserve(&Controller::default()).is_ok());
    }

    #[test]
    fn stop_before_dispatch_invalidates_the_reservation() {
        let access = Access::default();
        let worker = Controller::default();
        assert!(!access.enabled());
        let first = access.reserve(&worker).unwrap();
        assert_eq!(
            json!(access.status()),
            json!({"editId": first, "stopping": false})
        );
        assert!(access.reserve(&worker).is_err());
        assert!(access.start(|| panic!("reserved")).is_err());
        access.stop(&first);
        assert!(access.status().is_none());
        assert!(access.begin(&first).is_err());
        access.start(|| Ok(())).unwrap();

        let next = access.reserve(&worker).unwrap();
        assert_ne!(first, next);
        access.stop(&first);
        assert!(access.begin(&first).is_err());
        assert!(access.begin(&next).is_ok());
    }

    #[test]
    fn stop_during_work_holds_the_slot_and_discards_the_reply() {
        let access = Access::default();
        let worker = Controller::default();
        let id = access.reserve(&worker).unwrap();
        let cancel = access.begin(&id).unwrap();
        assert!(access.begin(&id).is_err());
        assert!(!access.status().unwrap().stopping);
        access.stop(&id);
        access.stop(&id);
        assert!(cancel.load(Ordering::Relaxed));
        assert_eq!(
            json!(access.status()),
            json!({"editId": id, "stopping": true})
        );
        assert!(access.reserve(&worker).is_err());
        assert!(access.start(|| panic!("still stopping")).is_err());
        assert!(access.finish(&id, &cancel).is_err());
        assert!(access.status().is_none());
        access.start(|| Ok(())).unwrap();
    }

    #[test]
    fn late_stop_and_reply_cannot_affect_the_next_edit() {
        let access = Access::default();
        let worker = Controller::default();
        let first = access.reserve(&worker).unwrap();
        let old = access.begin(&first).unwrap();
        access.finish(&first, &old).unwrap();
        let next = access.reserve(&worker).unwrap();
        let cancel = access.begin(&next).unwrap();
        access.stop(&first);
        assert!(access.finish(&first, &old).is_err());
        assert!(!cancel.load(Ordering::Relaxed));
        assert_eq!(access.status().unwrap().edit_id, next);
        access.finish(&next, &cancel).unwrap();
    }

    #[test]
    fn expired_reservations_and_dropped_workers_release_the_slot() {
        let access = Access::default();
        let worker = Controller::default();
        let expired = access.reserve(&worker).unwrap();
        access.lock().phase = Phase::Reserved(Instant::now());
        assert!(access.begin(&expired).is_err());
        let id = access.reserve(&worker).unwrap();
        let caller = access.begin(&id).unwrap();
        let detached = caller.clone();
        drop(caller);
        assert!(access.start(|| panic!("worker still alive")).is_err());
        access.stop(&id);
        assert!(detached.load(Ordering::Relaxed));
        drop(detached);
        assert!(access.status().is_none());
        access.start(|| Ok(())).unwrap();
    }

    #[test]
    fn close_stops_owned_work_and_refuses_delayed_starts() {
        let worker = Controller::default();
        for running in [false, true] {
            let access = Access::default();
            let id = access.reserve(&worker).unwrap();
            let cancel = running.then(|| access.begin(&id).unwrap());
            access.close();
            if let Some(flag) = cancel {
                assert!(flag.load(Ordering::Relaxed));
                assert!(access.finish(&id, &flag).is_err());
            }
            assert!(access.begin(&id).is_err());
            assert!(access.reserve(&worker).is_err());
            assert!(access.start(|| panic!("closing")).is_err());
        }
    }
}
