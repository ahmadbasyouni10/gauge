//! An installer can carry one statically linked CPU server. Only a pin
//! supplied when building Gauge authorizes the file next to this executable.
use super::{Runtime, Setup};
use anyhow::{Context, Result, ensure};
use gauge_acquire::hash_file;
use std::{fs, path::Path, sync::atomic::AtomicBool};

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const PIN: Option<&str> = option_env!("GAUGE_CPU_SHA256");
#[cfg(not(all(target_os = "windows", target_arch = "x86_64")))]
const PIN: Option<&str> = None;

const SERVER: &str = "llama-server.exe";

fn use_standalone(built_in: bool, missing_vc: bool, requested: bool) -> bool {
    built_in && (missing_vc || requested)
}

pub(super) fn preferred(missing_vc: bool) -> bool {
    use_standalone(
        PIN.is_some(),
        missing_vc,
        std::env::var_os("GAUGE_USE_BUNDLED_CPU").is_some_and(|v| v == "1"),
    )
}

fn identity(pin: &str) -> Result<String> {
    ensure!(
        pin.len() == 64
            && pin
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
        "The bundled CPU fingerprint is invalid."
    );
    Ok(format!("b13171-win-static-{pin}"))
}

fn folder() -> Result<std::path::PathBuf> {
    let exe = std::env::current_exe()?;
    Ok(exe
        .parent()
        .context("No installation directory.")?
        .join("cpu"))
}

fn plain(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & REPARSE_POINT == 0
    }
    #[cfg(not(windows))]
    {
        !meta.file_type().is_symlink()
    }
}

fn layout(dir: &Path) -> Result<()> {
    let meta = dir.symlink_metadata()?;
    ensure!(
        meta.is_dir() && plain(&meta),
        "Unexpected CPU engine folder."
    );
    let mut entries = fs::read_dir(dir)?;
    let entry = entries.next().context("Missing CPU engine.")??;
    let file = entry.path().symlink_metadata()?;
    ensure!(
        entry.file_name() == SERVER
            && file.is_file()
            && plain(&file)
            && file.len() > 0
            && entries.next().is_none(),
        "Unexpected files in the CPU engine folder."
    );
    Ok(())
}

pub(super) fn runtime() -> Result<Runtime> {
    let id = identity(PIN.context("This build has no bundled CPU engine.")?)?;
    let dir = folder()?;
    layout(&dir)?;
    Ok(Runtime {
        id,
        alternate: false,
        space: 0,
        transfer: 0,
        local: Some(dir),
    })
}

fn verify(dir: &Path, pin: &str, cancel: &AtomicBool) -> Result<()> {
    layout(dir)?;
    ensure!(
        hash_file(&dir.join(SERVER), cancel, &|_, _| {})? == pin,
        "The bundled CPU engine does not match its fingerprint."
    );
    Ok(())
}

pub(crate) fn validate(s: &Setup, dir: &Path, cancel: &AtomicBool) -> Result<()> {
    let pin = PIN.context("This build has no bundled CPU engine.")?;
    ensure!(
        s.backend == "cpu" && s.layers == 0 && s.runtime_id == identity(pin)? && dir == folder()?,
        "The quoted CPU engine changed."
    );
    verify(dir, pin, cancel)
}

/// Check the installed executable against this program's embedded pin.
/// This path creates no profile, starts no server and loads no model.
pub fn check_cpu_package_if_requested() {
    if std::env::args_os()
        .nth(1)
        .is_none_or(|v| v != "--check-cpu-package")
    {
        return;
    }
    let matches = PIN.zip(folder().ok()).is_some_and(|(pin, dir)| {
        identity(pin).is_ok() && verify(&dir, pin, &AtomicBool::new(false)).is_ok()
    });
    std::process::exit(if matches { 0 } else { 19 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_uses_the_included_server_only_when_a_dll_is_missing() {
        assert!(!use_standalone(false, true, true));
        assert!(!use_standalone(true, false, false));
        for absent in ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"] {
            let no_dll =
                super::super::prerequisites::Windows::probe("x86_64", |name| name != absent);
            assert!(use_standalone(true, no_dll.missing_vc, false));
        }
        assert!(use_standalone(true, false, true));
    }

    #[test]
    fn layout_is_only_a_quote_check_and_cannot_authorize_altered_bytes() {
        let profile = tempfile::tempdir().unwrap();
        let dir = profile.path().join("Gauge Ω");
        fs::create_dir(&dir).unwrap();
        let file = dir.join(SERVER);
        fs::write(&file, b"abc").unwrap();
        let pin = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let cancel = AtomicBool::new(false);
        verify(&dir, pin, &cancel).unwrap();
        assert!(identity("abc").is_err());
        assert!(identity(&pin.to_uppercase()).is_err());
        fs::write(file, b"xyz").unwrap();
        assert!(layout(&dir).is_ok());
        assert!(verify(&dir, pin, &cancel).is_err());
        fs::write(dir.join("other.dll"), b"unrelated").unwrap();
        assert!(layout(&dir).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn a_link_cannot_redirect_the_bundled_engine() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let cpu = dir.path().join("cpu");
        fs::create_dir(&cpu).unwrap();
        fs::write(dir.path().join("unrelated"), b"abc").unwrap();
        symlink(dir.path().join("unrelated"), cpu.join(SERVER)).unwrap();
        assert!(layout(&cpu).is_err());
        symlink(&cpu, dir.path().join("redirected")).unwrap();
        assert!(layout(&dir.path().join("redirected")).is_err());
    }
}
