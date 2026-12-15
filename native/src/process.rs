use anyhow::{Context, Result, bail, ensure};
use std::{
    ffi::OsString,
    io::Read,
    path::Path,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

static INTERRUPTED: AtomicBool = AtomicBool::new(false);

pub fn listen() -> Result<()> {
    ctrlc::set_handler(|| INTERRUPTED.store(true, Ordering::Relaxed))?;
    Ok(())
}

pub(crate) fn interruption() -> &'static AtomicBool {
    &INTERRUPTED
}

pub fn check_cancel() -> Result<()> {
    ensure!(!INTERRUPTED.load(Ordering::Relaxed), "cancelled");
    Ok(())
}

// Drain after the limit too. A child blocked on a full pipe cannot exit normally.
pub(crate) fn collect(mut stdout: impl Read, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    stdout
        .by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    std::io::copy(&mut stdout, &mut std::io::sink())?;
    Ok(bytes)
}

pub fn invoke(exe: &Path, args: &[OsString], timeout: u64, limit: usize) -> Result<Vec<u8>> {
    check_cancel()?;
    let executable = exe.canonicalize().context("cannot resolve executable")?;
    ensure!(executable.is_file(), "expected a regular executable file");
    let mut command = Command::new(&executable);
    command
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::inherit())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        ensure!(
            executable
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")),
            "choose an .exe file"
        );
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().context("cannot start executable")?;
    let stdout = child.stdout.take().context("missing pipe")?;
    let reader = thread::spawn(move || collect(stdout, limit));
    let start = Instant::now();
    let status = loop {
        if INTERRUPTED.load(Ordering::Relaxed) || start.elapsed() >= Duration::from_secs(timeout) {
            let _ = child.kill();
            let _ = child.wait();
            check_cancel()?;
            bail!("command exceeded {timeout} seconds");
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(err.into());
            }
        }
    };
    ensure!(status.success(), "command failed ({status})");
    let bytes = reader
        .join()
        .map_err(|_| anyhow::anyhow!("lost stdout reader"))??;
    ensure!(bytes.len() <= limit, "command produced too much output");
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    fn drains_but_bounds_output() {
        let mut input = &b"0123456789"[..];
        assert_eq!(super::collect(&mut input, 3).unwrap(), b"0123");
        assert!(input.is_empty());
    }
}
