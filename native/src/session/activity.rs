use super::{Interruption, Progress};
use anyhow::{Context, Result};
use std::{
    sync::{Arc, mpsc},
    thread::{self, JoinHandle},
    time::Duration,
};

impl Progress {
    pub(super) fn check_game(&self, detected: Option<bool>) -> Result<()> {
        if detected == Some(true) {
            self.stop(Some(Interruption::Game));
        }
        self.check()
    }
}

// The GPU can be busy with our own work. Only a positive game observation
// stops a running session. This check also covers idle chat and untimed X-ray.
pub(super) struct Watch {
    done: mpsc::Sender<()>,
    worker: Option<JoinHandle<()>>,
}

impl Watch {
    pub(super) fn start(progress: &Arc<Progress>) -> Result<Self> {
        Self::with_probe(
            progress.clone(),
            Duration::from_secs(1),
            gauge_sensors::game_running,
        )
    }

    fn with_probe(
        progress: Arc<Progress>,
        delay: Duration,
        mut sample: impl FnMut() -> Option<bool> + Send + 'static,
    ) -> Result<Self> {
        let (done, stop) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("gauge-activity".into())
            .spawn(move || {
                while let Err(mpsc::RecvTimeoutError::Timeout) = stop.recv_timeout(delay) {
                    if progress.stopped() || progress.check_game(sample()).is_err() {
                        return;
                    }
                }
            })
            .context("Couldn’t watch for a game. Start the test again.")?;
        Ok(Self {
            done,
            worker: Some(worker),
        })
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        let _ = self.done.send(());
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::{Job, Outcome, Stage};
    use std::time::Instant;

    fn active(job: Job, stage: Stage) -> Arc<Progress> {
        let progress = Arc::new(Progress::default());
        progress.lock().job = Some(job);
        progress.stage(stage, None);
        progress
    }

    #[test]
    fn a_game_stops_each_active_phase_without_grading_it() {
        for (job, stage) in [
            (Job::Test, Stage::File),
            (Job::Test, Stage::Verify),
            (Job::Test, Stage::Load),
            (Job::Test, Stage::Prompt),
            (Job::Test, Stage::Generate),
            (Job::Test, Stage::Check),
            (Job::Chat, Stage::Ready),
            (Job::Chat, Stage::Reply),
            (Job::Xray, Stage::Load),
        ] {
            let p = active(job, stage);
            p.lock().output = "in progress".into();
            p.check_game(None).unwrap();
            p.check_game(Some(false)).unwrap();
            assert_eq!(p.lock().stage, stage);
            assert!(p.check_game(Some(true)).is_err());
            assert!(p.stopped());
            p.stage(Stage::Saving, None);
            assert_eq!(p.lock().stage, Stage::Stopping);
            assert!(p.lock().output.is_empty());
            p.finish(Err(anyhow::anyhow!(
                gauge_acquire::TransferError::Interrupted
            )));
            let s = p.lock();
            assert_eq!(s.stage, Stage::Failed);
            assert_eq!(s.interruption, Some(Interruption::Game));
            assert!(s.error.as_ref().unwrap().contains("game"));
            assert!(!s.retry_download && s.run.is_none() && s.graph.is_none());
        }
    }

    #[test]
    fn the_first_stop_wins_and_a_late_observation_cannot_undo_a_save() {
        let p = active(Job::Chat, Stage::Ready);
        p.stop(None);
        assert!(p.check_game(Some(true)).is_err());
        p.finish(Ok(Outcome::Closed));
        assert_eq!(p.lock().stage, Stage::Cancelled);
        assert!(p.lock().interruption.is_none());
        let p = active(Job::Test, Stage::Saving);
        p.check_game(Some(true)).unwrap();
        assert!(!p.stopped());
        assert_eq!(p.lock().stage, Stage::Saving);
    }

    #[test]
    fn the_watch_polls_without_a_window_and_wakes_on_drop() {
        let p = active(Job::Chat, Stage::Ready);
        let mut readings = [None, Some(false), Some(true)].into_iter();
        let mut watch = Watch::with_probe(p.clone(), Duration::from_millis(1), move || {
            readings.next().unwrap()
        })
        .unwrap();
        watch.worker.take().unwrap().join().unwrap();
        assert_eq!(p.lock().interruption, Some(Interruption::Game));
        let p = active(Job::Test, Stage::Load);
        let began = Instant::now();
        drop(Watch::with_probe(p.clone(), Duration::from_secs(30), || Some(true)).unwrap());
        assert!(began.elapsed() < Duration::from_secs(3));
        assert!(!p.stopped());
    }
}
