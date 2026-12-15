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

pub(super) fn disk(root: &Path) -> Option<u64> {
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
pub(super) fn apps() -> Vec<String> {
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
            return Vec::new();
        };
        let snapshot = Owned::new(handle);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(*snapshot, &mut entry).is_ok();
        classes(std::iter::from_fn(|| {
            if !more {
                return None;
            }
            let end = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
            more = Process32NextW(*snapshot, &mut entry).is_ok();
            Some(name)
        }))
    }
}

#[cfg(not(windows))]
pub(super) fn apps() -> Vec<String> {
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    classes(
        system
            .processes()
            .values()
            .filter_map(|proc| proc.name().to_str()),
    )
}

// Only these constants may leave the process scan. Don't query paths,
// command lines, window titles, environment variables, users or documents.
fn classes<S: AsRef<str>>(names: impl Iterator<Item = S>) -> Vec<String> {
    // Preserve that a second engine is present. The study controller owns
    // one server, so deduplicating every engine would hide outside load.
    let mut engine_seen = false;
    names
        .filter_map(|name| {
            let lower = name.as_ref().to_ascii_lowercase();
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
                "obs" | "obs64" | "streamlabs desktop" | "obs-studio" => Some("streaming"),
                "blender" | "resolve" | "afterfx" | "adobe premiere pro" | "ffmpeg"
                | "handbrake" => Some("rendering"),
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
        .collect()
}

pub(super) fn busy(apps: &[String], gpus: &[Gpu]) -> bool {
    // A launcher or idle browser alone isn't evidence of contention.
    apps.iter().any(|app| app == "game")
        || gpus
            .iter()
            .any(|gpu| gpu.utilization.is_some_and(|pct| pct >= 70.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_engine_is_visible_without_process_identifiers() {
        let classes = classes(
            [
                "llama-server",
                "ollama.exe",
                "llama-server",
                "chrome",
                "CHROME",
            ]
            .into_iter(),
        );
        assert_eq!(classes, ["another inference app", "browser", "inference"]);
    }

    #[test]
    fn classifies_games_but_never_exposes_unrecognized_names() {
        let apps = classes(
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
        assert!(!busy(
            &classes(["Steam.exe", "SteamWebHelper", "Firefox", "ollama", "java"].into_iter()),
            &[]
        ));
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
