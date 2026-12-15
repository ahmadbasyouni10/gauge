//! One shared reader per probe isolates potentially blocking OS and driver calls.
//! Only one request can wait behind an active probe. A wedged driver costs
//! one worker, regardless of how often the monitor asks for fresh readings.
use super::{Machine, probe, unavailable};
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        mpsc::{self, SyncSender},
    },
    thread,
    time::Instant,
};

struct Request<I, T> {
    input: I,
    deadline: Instant,
    reply: SyncSender<T>,
}

#[derive(Clone)]
struct Reader<I, T>(SyncSender<Request<I, T>>);

impl<I: Send + Clone + 'static, T: Send + Clone + 'static> Reader<I, T> {
    fn start(mut sample: impl FnMut(I) -> T + Send + 'static) -> Option<Self> {
        let (tx, rx) = mpsc::sync_channel::<Request<I, T>>(1);
        thread::Builder::new()
            .name("gauge-sensors".into())
            .spawn(move || {
                while let Ok(request) = rx.recv() {
                    if Instant::now() >= request.deadline {
                        continue;
                    }
                    // Dropping this reply on panic or a timeout wakes only
                    // this caller. A later poll always gets its own channel.
                    if let Ok(snapshot) = catch_unwind(AssertUnwindSafe(|| sample(request.input)))
                        && Instant::now() < request.deadline
                    {
                        let _ = request.reply.try_send(snapshot);
                    }
                }
            })
            .ok()?;
        Some(Self(tx))
    }

    fn read(&self, input: impl Into<I>, deadline: Instant) -> Option<T> {
        if Instant::now() >= deadline {
            return None;
        }
        let (reply, result) = mpsc::sync_channel(1);
        self.0
            .try_send(Request {
                input: input.into(),
                deadline,
                reply,
            })
            .ok()?;
        let remaining = deadline.checked_duration_since(Instant::now())?;
        let snapshot = result.recv_timeout(remaining).ok()?;
        (Instant::now() < deadline).then_some(snapshot)
    }

    fn shared(slot: &Mutex<Option<Self>>, probe: fn(I) -> T) -> Option<Self> {
        // Only the sender is shared. No sensor or reply wait holds this lock.
        let mut slot = slot.lock().unwrap_or_else(|poison| poison.into_inner());
        if slot.is_none() {
            *slot = Self::start(probe);
        }
        slot.clone()
    }
}

pub(super) fn read(root: &Path, deadline: Instant) -> Machine {
    static READER: Mutex<Option<Reader<PathBuf, Machine>>> = Mutex::new(None);
    Reader::shared(&READER, |path| probe(&path))
        .and_then(|reader| reader.read(root, deadline))
        .unwrap_or_else(unavailable)
}

// A driver stall must not prevent Gauge from noticing a game. This probe
// reads process categories only and never submits work to a graphics card.
pub(super) fn game(deadline: Instant) -> Option<bool> {
    static APPS: Mutex<Option<Reader<(), Option<bool>>>> = Mutex::new(None);
    Reader::shared(&APPS, |()| {
        let (apps, known) = super::host::apps();
        match (super::host::has_game(&apps), known) {
            (true, _) => Some(true),
            (false, true) => Some(false),
            _ => None,
        }
    })?
    .read((), deadline)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn fixture(disk: u64) -> Machine {
        Machine {
            unavailable: false,
            disk_available: Some(disk),
            ..unavailable()
        }
    }

    #[test]
    fn a_stalled_probe_cannot_block_callers_or_publish_a_late_or_cross_folder_result() {
        let (release, gate) = mpsc::sync_channel(1);
        let (calls, seen) = mpsc::channel();
        let reader = Reader::start(move |root: PathBuf| {
            calls
                .send((root.to_owned(), thread::current().id()))
                .unwrap();
            if root == Path::new("stalled") {
                gate.recv_timeout(Duration::from_secs(5)).unwrap();
                return fixture(100);
            }
            fixture(900)
        })
        .unwrap();

        let began = Instant::now();
        let poll = || Instant::now() + Duration::from_millis(250);
        assert!(reader.read(Path::new("stalled"), poll()).is_none());
        let (first, worker) = seen.try_recv().unwrap();
        assert_eq!(first, Path::new("stalled"));

        // A second caller can queue once. Further polls must fail immediately,
        // without spawning more probes or building a backlog of expired work.
        assert!(reader.read(Path::new("expired"), poll()).is_none());
        for _ in 0..16 {
            assert!(reader.read(Path::new("overflow"), poll()).is_none());
        }
        assert!(began.elapsed() < Duration::from_secs(2));
        assert!(seen.try_recv().is_err());

        release.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        let fresh = loop {
            if let Some(value) = reader.read(Path::new("new"), deadline) {
                break value;
            }
            assert!(Instant::now() < deadline, "reader did not recover");
            thread::yield_now();
        };
        assert_eq!(fresh.disk_available, Some(900));
        assert_eq!(seen.try_recv().unwrap(), (PathBuf::from("new"), worker));
        assert!(seen.try_recv().is_err());
    }

    #[test]
    fn a_panicking_probe_does_not_take_down_the_reader() {
        let reader = Reader::start(|root: PathBuf| {
            if root == Path::new("fault") {
                panic!("simulated sensor fault");
            }
            fixture(42)
        })
        .unwrap();
        let limit = || Instant::now() + Duration::from_secs(2);
        assert!(reader.read(Path::new("fault"), limit()).is_none());
        assert_eq!(
            reader
                .read(Path::new("ready"), limit())
                .unwrap()
                .disk_available,
            Some(42)
        );
    }
}
