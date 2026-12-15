use crate::Gpu;
use std::{collections::BTreeSet, fs, io, path::Path, sync::OnceLock};
use sysinfo::{CpuRefreshKind, MemoryRefreshKind, System};
#[cfg(not(windows))]
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate};

pub(super) fn cpu() -> String {
    // CPU list refresh opens performance counters on Windows. Only the model
    // string is needed, so keep it for the lifetime of the process.
    static BRAND: OnceLock<String> = OnceLock::new();
    BRAND
        .get_or_init(|| {
            #[cfg(windows)]
            if let Some(model) = cpu_model() {
                return model;
            }
            let mut system = System::new();
            system.refresh_cpu_list(CpuRefreshKind::nothing());
            system
                .cpus()
                .first()
                .map(|cpu| cpu.brand().split_whitespace().collect::<Vec<_>>().join(" "))
                .unwrap_or_default()
        })
        .clone()
}

#[cfg(windows)]
fn cpu_model() -> Option<String> {
    use windows::{
        Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW},
        core::w,
    };

    let mut model = [0u16; 256];
    let mut bytes = size_of_val(&model) as u32;
    // SAFETY: The destination is a writable UTF-16 array of the advertised
    // byte length. No persistent handle is created. Avoid initializing PDH
    // per-core load counters to read a static CPU model.
    unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0"),
            w!("ProcessorNameString"),
            RRF_RT_REG_SZ,
            None,
            Some(model.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
        .ok()
        .ok()?;
    }
    let end = model.iter().position(|v| *v == 0)?;
    let label = String::from_utf16(&model[..end])
        .ok()?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    (!label.is_empty()).then_some(label)
}

pub(super) fn ram() -> (u64, Option<u64>) {
    let mut system = System::new();
    system.refresh_memory_specifics(MemoryRefreshKind::nothing().with_ram());
    let total = system.total_memory();
    let available = system.available_memory();
    let counters = (
        total,
        (total > 0 && available <= total).then_some(available),
    );
    #[cfg(target_os = "linux")]
    let counters = crate::cgroup::constrain(counters);
    counters
}

pub fn disk(root: &Path) -> Option<u64> {
    // Before the first download the data folder may not exist. Find its
    // nearest existing directory, following mount points and directory links.
    let absolute = std::path::absolute(root).ok()?;
    for dir in absolute.ancestors() {
        match fs::metadata(dir) {
            Ok(metadata) if metadata.is_dir() => return available_space(dir),
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                // A dangling link may target another volume.
                if fs::symlink_metadata(dir).is_ok() {
                    return None;
                }
            }
            _ => return None,
        }
    }
    None
}

#[cfg(unix)]
fn available_space(dir: &Path) -> Option<u64> {
    let stats = rustix::fs::statvfs(dir).ok()?;
    stats.f_bavail.checked_mul(stats.f_frsize)
}

#[cfg(windows)]
fn available_space(dir: &Path) -> Option<u64> {
    use windows::{Win32::Storage::FileSystem::GetDiskFreeSpaceExW, core::HSTRING};
    let dir = HSTRING::from(dir.canonicalize().ok()?.as_os_str());
    let mut available = 0;
    // SAFETY: UTF-16 path and out-parameter live through the call. This is
    // the caller's quota-adjusted availability, even for a mounted volume.
    unsafe { GetDiskFreeSpaceExW(&dir, Some(&mut available), None, None) }.ok()?;
    Some(available)
}

#[cfg(windows)]
pub(super) fn apps() -> (Vec<String>, bool) {
    use windows::{
        Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        core::Owned,
    };
    // The full sysinfo refresh opens a handle to every process on Windows.
    // We only need base names from the process snapshot.
    // SAFETY: Owned releases the snapshot when iteration ends. The same
    // initialized writable entry is used for each call with its size set.
    unsafe {
        let Ok(handle) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return (Vec::new(), false);
        };
        let snapshot = Owned::new(handle);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut first = true;
        windows_apps(|| {
            if first {
                first = false;
                Process32FirstW(*snapshot, &mut entry)?;
            } else {
                Process32NextW(*snapshot, &mut entry)?;
            }
            let end = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            Ok(String::from_utf16_lossy(&entry.szExeFile[..end]))
        })
    }
}

#[cfg(windows)]
fn windows_apps(mut next: impl FnMut() -> windows::core::Result<String>) -> (Vec<String>, bool) {
    use windows::Win32::Foundation::ERROR_NO_MORE_FILES;

    // An interrupted walk can still identify a game or another engine.
    // Keep those guards active, but never count a partial walk as complete.
    let mut complete = false;
    let (apps, usable) = classes(std::iter::from_fn(|| match next() {
        Ok(name) => Some(name),
        Err(error) => {
            complete = error.code() == ERROR_NO_MORE_FILES.to_hresult();
            None
        }
    }));
    (apps, usable && complete)
}

#[cfg(not(windows))]
pub(super) fn apps() -> (Vec<String>, bool) {
    let mut system = System::new();
    let refreshed = system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    if refreshed == 0 {
        return (Vec::new(), false);
    }
    classes(
        system
            .processes()
            .values()
            .filter_map(|proc| proc.name().to_str()),
    )
}

// Only these constants may leave the process scan. Don't query paths,
// command lines, window titles, environment variables, users or documents.
fn classes<S: AsRef<str>>(names: impl Iterator<Item = S>) -> (Vec<String>, bool) {
    // Preserve that a second engine is present. The study controller owns
    // one server, so deduplicating every engine would hide outside load.
    let mut engine_seen = false;
    let mut usable = false;
    let apps = names
        .filter_map(|name| {
            let name = name.as_ref();
            usable |= !name.is_empty();
            let lower = name.to_ascii_lowercase();
            let exe = lower.strip_suffix(".exe").unwrap_or(&lower);
            match exe {
                "cs2" | "dota2" | "r5apex" | "r5apex_dx12" | "valorant" | "fortniteclient-"
                | "valorant-win64-" | "overwatch" | "eldenring" | "cyberpunk2077" | "cod"
                | "league of legends" | "league of legen" | "rocketleague" | "destiny2"
                | "gta5" | "gta5_enhanced" | "rdr2" | "wow" | "wowclassic" | "ffxiv_dx11"
                | "minecraft.windows" | "robloxplayerbeta" | "helldivers2" | "starfield"
                | "baldur's gate 3" | "bg3" | "bg3_dx11" | "marvelrivals" | "pathofexile"
                | "witcher3" | "rustclient" | "tslgame" | "warframe.x64" | "escapefromtarkov"
                | "forzahorizon5" | "diablo iv" | "genshinimpact" => Some("game"),
                name if name.ends_with("-win64-shipping") || name.ends_with("-linux-shipping") => {
                    Some("game")
                }
                "chrome" | "google chrome" | "chromium" | "msedge" | "microsoft edge"
                | "firefox" | "brave" | "brave browser" | "safari" | "opera" | "vivaldi" => {
                    Some("browser")
                }
                "discord" | "discordcanary" | "teams" | "ms-teams" | "zoom" | "zoom.us" => {
                    Some("voice chat")
                }
                "spotify" | "applemusic" | "apple music" => Some("music"),
                #[cfg(target_os = "macos")]
                "music" => Some("music"),
                "code" | "code-insiders" | "visual studio code" | "cursor" => Some("editor"),
                "obs" | "obs64" | "streamlabs desktop" | "obs-studio" => Some("streaming"),
                "blender" | "resolve" | "afterfx" | "adobe premiere pro" | "ffmpeg"
                | "ffmpeg-win64" | "handbrake" => Some("rendering"),
                "llama-server"
                | "llama-bench"
                | "llama-cli"
                | "ollama"
                | "ollama_llama_server"
                | "lm studio"
                | "lm-studio"
                | "koboldcpp" => Some(if std::mem::replace(&mut engine_seen, true) {
                    "another inference app"
                } else {
                    "inference"
                }),
                _ => None,
            }
        })
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(str::to_owned)
        .collect();
    (apps, usable)
}

pub(super) fn has_game(apps: &[String]) -> bool {
    apps.iter().any(|app| app == "game")
}

pub(super) fn busy(apps: &[String], gpus: &[Gpu]) -> bool {
    // A launcher or idle browser alone isn't evidence of contention.
    has_game(apps)
        || gpus
            .iter()
            .any(|gpu| gpu.utilization.is_some_and(|pct| pct >= 70.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unrecognized_process_is_different_from_no_usable_names() {
        assert_eq!(classes(std::iter::empty::<&str>()), (vec![], false));
        assert_eq!(classes([""].into_iter()), (vec![], false));
        let names = [
            "personal-project.exe",
            "private-code.exe",
            "Spotify Helper",
            "Electron",
            #[cfg(not(target_os = "macos"))]
            "Music",
            r"C:\private\Cursor.exe",
            "/private/Spotify",
        ];
        assert_eq!(classes(names.into_iter()), (vec![], true));
    }

    #[test]
    fn music_and_editors_are_coarse_hints_only() {
        for (name, label) in [
            ("SPOTIFY.exe", "music"),
            ("AppleMusic.exe", "music"),
            ("Apple Music", "music"),
            #[cfg(target_os = "macos")]
            ("Music", "music"),
            ("Code.exe", "editor"),
            ("code-insiders", "editor"),
            ("Visual Studio Code", "editor"),
            ("Cursor", "editor"),
        ] {
            let (apps, known) = classes([name, name, "private-project"].into_iter());
            assert!(known);
            assert_eq!(apps, [label]);
            assert!(!busy(&apps, &[]));
        }
    }

    #[cfg(windows)]
    #[test]
    fn only_a_normal_windows_finish_confirms_the_scan() {
        use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_NO_MORE_FILES, WIN32_ERROR};

        let walk = |name: &str, end: WIN32_ERROR| {
            let mut entries = [Ok(name.to_owned()), Err(end.into())].into_iter();
            windows_apps(|| entries.next().unwrap())
        };
        assert_eq!(walk("private.exe", ERROR_NO_MORE_FILES), (vec![], true));
        assert_eq!(walk("private.exe", ERROR_ACCESS_DENIED), (vec![], false));
        for error in [ERROR_NO_MORE_FILES, ERROR_ACCESS_DENIED] {
            assert_eq!(windows_apps(|| Err(error.into())), (vec![], false));
        }
        let (apps, known) = walk("cs2.exe", ERROR_ACCESS_DENIED);
        assert!(!known);
        assert_eq!(apps, ["game"]);
        assert!(busy(&apps, &[]));
    }

    #[test]
    fn a_second_engine_is_visible_without_process_identifiers() {
        let (classes, known) = classes(
            [
                "llama-server",
                "ollama.exe",
                "llama-server",
                "chrome",
                "CHROME",
            ]
            .into_iter(),
        );
        assert!(known);
        assert_eq!(classes, ["another inference app", "browser", "inference"]);
    }

    #[test]
    fn classifies_games_but_never_exposes_unrecognized_names() {
        let (apps, known) = classes(
            [
                "private-project.exe",
                "Discord.exe",
                "discord",
                "CHROME",
                "Valorant-Win64-Shipping.exe",
                "ollama",
                "ffmpeg",
                "obs64.exe",
            ]
            .into_iter(),
        );
        assert!(known);
        assert_eq!(
            apps,
            [
                "browser",
                "game",
                "inference",
                "rendering",
                "streaming",
                "voice chat"
            ]
        );
        assert!(busy(&apps, &[]));
        let (quiet, _) =
            classes(["Steam.exe", "SteamWebHelper", "Firefox", "ollama", "java"].into_iter());
        assert!(!busy(&quiet, &[]));
    }

    #[test]
    fn uncreated_directory_uses_its_own_parent() {
        let parent = tempfile::tempdir().unwrap();
        let data = parent.path().join("模型 files").join("models");
        assert!(disk(&data).is_some());
        assert!(!data.exists());
        fs::write(parent.path().join("file"), "").unwrap();
        assert_eq!(disk(&parent.path().join("file")), None);
    }

    #[cfg(unix)]
    #[test]
    fn dangling_links_are_not_free_space_on_the_parent_volume() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("missing");
        std::os::unix::fs::symlink(dir.path().join("unknown"), &link).unwrap();
        assert_eq!(disk(&link.join("data")), None);
    }
}
