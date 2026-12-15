use super::{Interruption, Progress};
use anyhow::{Context, Result, ensure};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);

impl Progress {
    pub(super) fn check_game(&self, detected: Option<bool>) -> Result<()> {
        if detected == Some(true) {
            self.stop(Some(Interruption::Game));
        }
        self.check()
    }
}

// The GPU can be busy with our own work. Only a positive game observation
// stops a running session. A faster cancel poll must not increase sensor use.
fn wait_for_game(
    stop: mpsc::Receiver<()>,
    cancel: &AtomicBool,
    interval: Duration,
    tick: Duration,
    mut sample: impl FnMut() -> Option<bool>,
) -> bool {
    let mut next = Instant::now() + interval;
    while let Err(mpsc::RecvTimeoutError::Timeout) = stop.recv_timeout(tick) {
        if cancel.load(Ordering::Relaxed) {
            return false;
        }
        if Instant::now() >= next {
            if sample() == Some(true) {
                return true;
            }
            next = Instant::now() + interval;
        }
    }
    false
}

// The CLI owns a process-wide Ctrl+C flag. Desktop uses its flag to distinguish
// a deliberate Cancel from a worker error. Neither flag belongs to the probe.
pub(crate) fn guard_coding<T>(
    cancel: &AtomicBool,
    game_message: &'static str,
    work: impl FnOnce(&AtomicBool) -> Result<T>,
) -> Result<T> {
    guard_with_probe(
        cancel,
        game_message,
        work,
        SAMPLE_INTERVAL,
        gauge_sensors::game_running,
    )
}

fn guard_with_probe<T>(
    cancel: &AtomicBool,
    game_message: &'static str,
    work: impl FnOnce(&AtomicBool) -> Result<T>,
    interval: Duration,
    sample: impl FnMut() -> Option<bool> + Send,
) -> Result<T> {
    ensure!(!cancel.load(Ordering::Relaxed), "Cancelled.");
    let stopped = &AtomicBool::new(false);
    thread::scope(|scope| {
        let (done, stop) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("gauge-activity".into())
            .spawn_scoped(scope, move || {
                let tick = interval.min(Duration::from_millis(40));
                let game = wait_for_game(stop, cancel, interval, tick, sample);
                if game || cancel.load(Ordering::Relaxed) {
                    stopped.store(true, Ordering::Relaxed);
                }
                game
            })
            .context("Couldn’t watch for a game. Start the coding task again.")?;
        let result = work(stopped);
        drop(done);
        let game = worker
            .join()
            .map_err(|_| anyhow::anyhow!("The activity check stopped."))?;
        ensure!(!cancel.load(Ordering::Relaxed), "Cancelled.");
        ensure!(!game, game_message);
        result
    })
}

pub(super) struct Watch {
    done: mpsc::Sender<()>,
    worker: Option<JoinHandle<()>>,
}

impl Watch {
    pub(super) fn start(progress: &Arc<Progress>) -> Result<Self> {
        Self::with_probe(
            progress.clone(),
            SAMPLE_INTERVAL,
            gauge_sensors::game_running,
        )
    }

    fn with_probe(
        progress: Arc<Progress>,
        delay: Duration,
        sample: impl FnMut() -> Option<bool> + Send + 'static,
    ) -> Result<Self> {
        let (done, stop) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("gauge-activity".into())
            .spawn(move || {
                if wait_for_game(stop, &progress.cancelled, delay, delay, sample) {
                    progress.stop(Some(Interruption::Game));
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

    fn active(job: Job, stage: Stage) -> Arc<Progress> {
        let progress = Arc::new(Progress::default());
        progress.lock().job = Some(job);
        progress.stage(stage, None);
        progress
    }

    fn wait_for_stop(stopped: &AtomicBool) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while !stopped.load(Ordering::Relaxed) {
            assert!(Instant::now() < deadline, "worker never received the stop");
            thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn a_game_stops_only_this_coding_job_and_discards_even_a_late_reply() {
        let caller = AtomicBool::new(false);
        for reply in [
            Ok("late suggestion"),
            Err(anyhow::anyhow!("client stopped")),
        ] {
            let mut samples = [None, Some(false), Some(true)].into_iter();
            let result = guard_with_probe(
                &caller,
                "Game detected.",
                |stopped| {
                    wait_for_stop(stopped);
                    reply
                },
                Duration::from_millis(1),
                || samples.next().unwrap(),
            );
            assert!(samples.next().is_none());
            assert_eq!(result.unwrap_err().to_string(), "Game detected.");
            assert!(!caller.load(Ordering::Relaxed));
        }
        assert_eq!(
            guard_coding(&caller, "Game detected.", |_| Ok(7)).unwrap(),
            7
        );
    }

    #[test]
    fn coding_cancel_wakes_a_silent_client_and_cannot_start_another_one() {
        let caller = AtomicBool::new(false);
        let result = guard_with_probe(
            &caller,
            "Game detected.",
            |stopped| {
                caller.store(true, Ordering::Relaxed);
                wait_for_stop(stopped);
                Ok(())
            },
            Duration::from_secs(30),
            || panic!("cancellation must not wait for the next game probe"),
        );
        assert_eq!(result.unwrap_err().to_string(), "Cancelled.");
        assert!(guard_coding::<()>(&caller, "Game detected.", |_| panic!("started")).is_err());
    }

    #[test]
    fn a_coding_error_releases_the_watch_without_waiting_for_a_reading() {
        let began = Instant::now();
        let result = guard_with_probe::<()>(
            &AtomicBool::new(false),
            "Game detected.",
            |_| anyhow::bail!("client failed"),
            Duration::from_secs(30),
            || panic!("watch did not stop"),
        );
        assert_eq!(result.unwrap_err().to_string(), "client failed");
        assert!(began.elapsed() < Duration::from_secs(3));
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
