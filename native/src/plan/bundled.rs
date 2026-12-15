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

pub(super) fn preferred(missing_vc: bool) -> bool {
    PIN.is_some()
        && (missing_vc || std::env::var_os("GAUGE_USE_BUNDLED_CPU").is_some_and(|v| v == "1"))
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

#[cfg(test)]
mod tests {
    use super::*;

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
