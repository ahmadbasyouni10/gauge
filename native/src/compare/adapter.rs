//! The adapter runs only when an operator explicitly supplies both executables.
//! A recipe or an imported result is never a source of commands.
use crate::process;
use anyhow::{Result, ensure};
use gauge_runner::{
    Server,
    process::{Deadline, Owned},
};
use serde_json::Value;
use std::{
    env,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(super) struct Adapter {
    node: PathBuf,
    script: PathBuf,
    tasks: Vec<String>,
    pub(super) protocol: String,
}

impl Adapter {
    pub fn new(node: &Path, script: &Path, tasks: &[String]) -> Result<Self> {
        let node = std::path::absolute(node)?;
        let script = std::path::absolute(script)?;
        ensure!(
            node.is_file()
                && script.is_file()
                && script.file_name().is_some_and(|n| n == "adapter.mjs"),
            "Select Node and the trusted coding/adapter.mjs in your Gauge checkout."
        );
        #[cfg(windows)]
        ensure!(
            node.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("exe")),
            "Select the Node executable."
        );
        ensure!(
            env::var_os("GAUGE_TOOLS").is_some_and(|v| !v.is_empty()),
            "Set GAUGE_TOOLS to the isolated Linux client installation."
        );
        let protocol = super::protocol::fingerprint(&script, tasks)?;
        Ok(Self {
            node,
            script,
            protocol,
            tasks: tasks.to_vec(),
        })
    }

    fn check(&self) -> Result<()> {
        ensure!(
            self.protocol == super::protocol::fingerprint(&self.script, &self.tasks)?,
            "Study scripts or fixtures changed during the comparison."
        );
        Ok(())
    }

    fn command(&self) -> Result<Command> {
        let mut cmd = Command::new(&self.node);
        cmd.arg(&self.script)
            .env_clear()
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());
        for key in [
            "GAUGE_TOOLS",
            "GAUGE_DISTRO",
            "TMP",
            "TEMP",
            "TMPDIR",
            "SYSTEMROOT",
            "WINDIR",
            "LOCALAPPDATA",
            "USERPROFILE",
            "LANG",
        ] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
        #[cfg(windows)]
        {
            let system = env::var_os("SYSTEMROOT")
                .map(PathBuf::from)
                .filter(|v| v.is_absolute())
                .ok_or_else(|| anyhow::anyhow!("Cannot locate the Windows system directory."))?
                .join("System32");
            cmd.env("PATH", &system);
        }
        #[cfg(not(windows))]
        cmd.env("PATH", "/usr/bin:/bin");
        Ok(cmd)
    }

    pub fn invoke(
        &self,
        mut server: Option<&mut Server>,
        message: Value,
        timeout: u64,
        mut check: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        process::check_cancel()?;
        self.check()?;
        let mut cmd = self.command()?;
        let mut adapter = match server.as_ref() {
            Some(s) => s.study_adapter(&mut cmd, message)?,
            None => Owned::with_input(&mut cmd, &serde_json::to_vec(&message)?)?,
        };
        let clock = Deadline::seconds(timeout);
        let mut last = Instant::now();
        loop {
            process::check_cancel()?;
            clock.check()?;
            if let Some(s) = server.as_mut() {
                ensure!(s.alive(), "The study server stopped unexpectedly.");
            }
            if let Some(status) = adapter.child.try_wait()? {
                ensure!(
                    status.success(),
                    "The coding adapter stopped ({status}). The incomplete study cannot be ranked."
                );
                break;
            }
            if last.elapsed() >= Duration::from_secs(2) {
                check()?;
                last = Instant::now();
            }
            thread::sleep(Duration::from_millis(80));
        }
        self.check()
    }
}
