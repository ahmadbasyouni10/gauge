//! Lifetime management for a single verified executable. Never look up or
//! terminate a process by name or by a (possibly recycled) pid.
use anyhow::{Context, Result, ensure};
use std::{
    cell::Cell,
    process::{Child, Command, Stdio},
    time::{Duration, Instant, SystemTime},
};

pub struct Owned {
    pub child: Child,
    _guard: platform::Guard,
}

impl Owned {
    pub fn launch(cmd: &mut Command) -> Result<Self> {
        Self::spawn(cmd.stdin(Stdio::null()), None)
    }

    /// Send a single private request through a pipe. Do not put credentials on
    /// the command line or in an environment inherited by tools.
    pub fn with_input(cmd: &mut Command, request: &[u8]) -> Result<Self> {
        use std::io::Write;
        ensure!(
            request.len() <= 32 * 1024,
            "The study request is too large."
        );
        let mut handle = Self::spawn(cmd.stdin(Stdio::piped()), None)?;
        let mut pipe = handle
            .child
            .stdin
            .take()
            .context("Cannot open the study pipe.")?;
        let data = request.to_vec();
        std::thread::Builder::new().spawn(move || {
            // Closing an incomplete request makes the adapter reject it.
            let _ = pipe.write_all(&data);
        })?;
        Ok(handle)
    }

    fn spawn(cmd: &mut Command, resident: Option<usize>) -> Result<Self> {
        let (child, guard) =
            platform::launch(cmd, resident).context("Cannot start the local runtime.")?;
        Ok(Self {
            child,
            _guard: guard,
        })
    }

    pub(super) fn server(cmd: &mut Command, resident: Option<usize>) -> Result<Self> {
        Self::spawn(cmd.stdin(Stdio::null()), resident)
    }

    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        self.stop();
    }
}

// Wall time can include sleep on platforms where the monotonic clock pauses.
// Reject suspended measurements instead of diluting a rate with time asleep.
pub struct Deadline {
    start: Instant,
    last_poll: Cell<Instant>,
    wall: SystemTime,
    limit: Duration,
}

impl Deadline {
    pub fn seconds(limit: u64) -> Self {
        Self {
            start: Instant::now(),
            last_poll: Cell::new(Instant::now()),
            wall: SystemTime::now(),
            limit: Duration::from_secs(limit),
        }
    }

    pub fn check(&self) -> Result<()> {
        let now = Instant::now();
        // On some systems *both* clocks advance through suspend. A long
        // gap in the monitor's 40 ms poll loop also invalidates a sample.
        let gap = now.saturating_duration_since(self.last_poll.replace(now));
        let elapsed = now.saturating_duration_since(self.start);
        let wall = self
            .wall
            .elapsed()
            .context("The system clock changed during the test.")?;
        ensure!(
            elapsed.abs_diff(wall) < Duration::from_secs(3) && gap < Duration::from_secs(5),
            "The test paused or the clock changed. Run the test again."
        );
        ensure!(elapsed < self.limit, "The local runtime timed out.");
        Ok(())
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::os::unix::process::CommandExt;

    // A pipe closes on SIGKILL and crashes as well as clean exits. Start the
    // guard first, making it the leader of a *new* process group. Its kill(0)
    // can only reach this group, even if the server has already exited. There
    // is no shell interpolation of paths, args, credentials or prompt text.
    pub struct Guard(Child);

    impl Drop for Guard {
        fn drop(&mut self) {
            drop(self.0.stdin.take());
            let _ = self.0.wait();
        }
    }

    pub fn launch(cmd: &mut Command, resident: Option<usize>) -> std::io::Result<(Child, Guard)> {
        if resident.is_some() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "Working set controls require Windows.",
            ));
        }
        let guard = Guard(
            Command::new("/bin/sh")
                .env_clear()
                .args(["-c", "read -r line; kill -KILL 0"])
                .process_group(0)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?,
        );
        Ok((cmd.process_group(guard.0.id() as i32).spawn()?, guard))
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        io, mem,
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::{ChildExt, CommandExt},
        },
        ptr,
    };
    use windows_sys::Win32::System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        },
        Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED, ResumeThread},
    };

    pub type Guard = OwnedHandle;

    fn limit(child: &Child, bytes: usize) -> io::Result<()> {
        use windows_sys::Win32::System::Memory::{
            GetProcessWorkingSetSizeEx, QUOTA_LIMITS_HARDWS_MAX_ENABLE, SetProcessWorkingSetSizeEx,
        };
        let mut min = 0;
        let mut max = 0;
        let mut flags = 0;
        // SAFETY: this is our own suspended process. Keep its current minimum.
        // All output pointers are valid until both synchronous reads finish.
        let handle = child.as_raw_handle();
        if unsafe {
            GetProcessWorkingSetSizeEx(handle, &mut min, &mut max, &mut flags) == 0
                || SetProcessWorkingSetSizeEx(handle, min, bytes, QUOTA_LIMITS_HARDWS_MAX_ENABLE)
                    == 0
                || GetProcessWorkingSetSizeEx(handle, &mut min, &mut max, &mut flags) == 0
        } {
            return Err(io::Error::last_os_error());
        }
        if max != bytes || flags & QUOTA_LIMITS_HARDWS_MAX_ENABLE == 0 {
            return Err(io::Error::other(
                "Cannot verify the server working set limit.",
            ));
        }
        Ok(())
    }

    pub fn launch(cmd: &mut Command, resident: Option<usize>) -> io::Result<(Child, Guard)> {
        // SAFETY: unnamed, non-inheritable job. The non-null handle returned
        // by CreateJobObjectW is transferred to OwnedHandle exactly once.
        let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let guard = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: info is the documented structure for this class and lives
        // through the call. The job stays owned until after its child exits.
        if unsafe {
            SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                mem::size_of_val(&info) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }

        // No runtime instruction executes before ownership is established.
        let mut child = cmd
            .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
            .spawn()?;
        // SAFETY: borrowed handles for our own suspended child. If job nesting
        // is refused, fail closed and reap the still-suspended process.
        let assigned = unsafe { AssignProcessToJobObject(raw, child.as_raw_handle()) } != 0;
        let ready = if !assigned {
            Err(io::Error::last_os_error())
        } else {
            resident
                .map_or(Ok(()), |bytes| limit(&child, bytes))
                .and_then(|()| {
                    // SAFETY: the borrowed main thread belongs to this suspended child.
                    if unsafe { ResumeThread(child.main_thread_handle().as_raw_handle()) }
                        == u32::MAX
                    {
                        Err(io::Error::last_os_error())
                    } else {
                        Ok(())
                    }
                })
        };
        if let Err(err) = ready {
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
        Ok((child, guard))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_deadlines_clock_jumps_and_suspended_monitors() {
        assert!(Deadline::seconds(0).check().is_err());
        let mut deadline = Deadline::seconds(60);
        assert!(deadline.check().is_ok());
        deadline.wall -= Duration::from_secs(8);
        assert!(deadline.check().is_err());
        let deadline = Deadline::seconds(60);
        deadline
            .last_poll
            .set(Instant::now() - Duration::from_secs(8));
        assert!(deadline.check().is_err());
    }
}
