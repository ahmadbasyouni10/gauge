//! A startup error can happen before the webview or dialog plugin is available.
use super::Smoke;
use std::io::Write;
use tauri::utils::config::WindowConfig;

#[cfg(windows)]
pub(super) fn check_webview(smoke: Smoke) {
    // Wry opens its own blocking dialog on a missing runtime, even for --smoke.
    if tauri::webview_version().is_err() {
        report(
            smoke,
            "Microsoft Edge WebView2 is unavailable for this Windows account. \
             Run the full offline Gauge installer from this account. If WebView2 is already \
             installed, repair Microsoft Edge WebView2 Runtime in Windows Settings.",
        );
    }
}

// Tauri panics if creating a configured window fails before the setup hook.
// Create the same windows in that hook instead, where we can handle the error.
pub(super) fn defer_windows(windows: &mut [WindowConfig]) -> Vec<WindowConfig> {
    let mut pending = Vec::new();
    for window in windows.iter_mut().filter(|w| w.create) {
        pending.push(window.clone());
        window.create = false;
    }
    pending
}

// Both native errors and plugin messages can include private paths.
fn advice(error: &tauri::Error) -> &'static str {
    match error {
        tauri::Error::Io(_)
        | tauri::Error::UnknownPath
        | tauri::Error::InvalidAppDirectoriesOverride(..) => {
            "Check free disk space and make sure your account can write to its local app data folder."
        }
        tauri::Error::Runtime(_) if cfg!(windows) => {
            "Close any other copies of Gauge and try again. If the window still won’t open, \
             repair Microsoft Edge WebView2 Runtime in Windows Settings."
        }
        _ => "Close any other copies of Gauge and try again. If that fails, reinstall Gauge.",
    }
}

pub(super) fn failed(smoke: Smoke, error: &tauri::Error) -> ! {
    report(smoke, advice(error))
}

#[cfg(any(windows, test))]
fn interactive(smoke: Smoke, recording_shortcut: bool, ci: bool) -> bool {
    smoke == Smoke::Off && !recording_shortcut && !ci
}

fn report(_smoke: Smoke, message: &'static str) -> ! {
    const TITLE: &str = "Gauge couldn’t start";
    let _ = writeln!(std::io::stderr(), "{TITLE}. {message}");
    #[cfg(windows)]
    if interactive(
        _smoke,
        super::recording_requested("shortcut"),
        std::env::var_os("CI").is_some(),
    ) {
        rfd::MessageDialog::new()
            .set_title(TITLE)
            .set_level(rfd::MessageLevel::Error)
            .set_description(message)
            .show();
    }
    std::process::exit(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_interactive_launch_can_wait_for_a_dialog() {
        assert!(interactive(Smoke::Off, false, false));
        assert!(!interactive(Smoke::Off, true, false));
        assert!(!interactive(Smoke::Off, false, true));
        for smoke in [
            Smoke::Home,
            Smoke::Explore,
            Smoke::Trial,
            Smoke::DefaultTrial,
            Smoke::Measure,
            Smoke::Display,
        ] {
            assert!(!interactive(smoke, false, false));
        }
    }

    #[test]
    fn defer_only_the_requested_windows_and_keep_their_profile_settings() {
        let main = WindowConfig {
            incognito: true,
            ..Default::default()
        };
        let manual = WindowConfig {
            label: "manual".into(),
            create: false,
            ..Default::default()
        };
        let mut windows = [main.clone(), manual.clone()];
        assert_eq!(defer_windows(&mut windows), [main]);
        assert_eq!(windows[1], manual);
        assert!(defer_windows(&mut windows).is_empty());
    }

    #[test]
    fn advice_keeps_local_paths_and_plugin_details_private() {
        let private = r"C:\Users\Private Ω\AppData";
        let io = tauri::Error::Io(std::io::Error::other(private));
        let plugin = tauri::Error::PluginInitialization("plugin".into(), private.into());
        assert!(advice(&io).contains("disk space"));
        assert!(advice(&plugin).contains("reinstall Gauge"));
        for error in [io, plugin] {
            assert!(!advice(&error).contains("Private"));
        }
    }
}
