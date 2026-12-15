//! The renderer supplies only opaque preview pixels. The native picker owns the destination.
use std::{
    fs::File,
    io::{self, ErrorKind},
    path::{Component, Path, Prefix},
};
use tauri::{
    AppHandle, Manager,
    async_runtime::{Mutex, spawn_blocking},
    ipc::{InvokeBody, Request},
};
use tauri_plugin_dialog::{DialogExt, FilePath};

const WIDTH: usize = 1080;
const STRIDE: usize = WIDTH * 4;
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SaveError {
    Busy,
    Interrupted,
    Preview,
    Location,
    Write,
    Conflict,
}
static SAVING: Mutex<()> = Mutex::const_new(());

#[tauri::command]
pub(crate) async fn save_ticket(
    handle: AppHandle,
    request: Request<'_>,
) -> Result<bool, SaveError> {
    let guard = SAVING.try_lock().map_err(|_| SaveError::Busy)?;
    let ticket = Ticket::preview(request.body())?;
    spawn_blocking(move || {
        let _guard = guard;
        let window = handle
            .get_webview_window("main")
            .ok_or(SaveError::Interrupted)?;
        let dialog = handle
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Save kitchen ticket")
            .set_file_name("Gauge-ticket.png")
            .add_filter("PNG image", &["png"]);
        // The executable folder can be read-only. Start in a user folder.
        let folder = handle
            .path()
            .picture_dir()
            .ok()
            .filter(|path| path.is_dir())
            .or_else(|| handle.path().home_dir().ok());
        let choice = match folder {
            Some(folder) => dialog.set_directory(folder),
            None => dialog,
        }
        .blocking_save_file();
        save(choice, |file| ticket.encode(file))
    })
    .await
    .map_err(|_| SaveError::Interrupted)?
}

struct Ticket {
    height: u32,
    rgb: Vec<u8>,
}

impl Ticket {
    fn preview(body: &InvokeBody) -> Result<Self, SaveError> {
        let InvokeBody::Raw(rgba) = body else {
            return Err(SaveError::Preview);
        };
        let height = rgba.len() / STRIDE;
        if !(900..=2400).contains(&height) || !rgba.len().is_multiple_of(3 * STRIDE) {
            return Err(SaveError::Preview);
        }
        let mut rgb = Vec::with_capacity(height * WIDTH * 3);
        for pixel in rgba.as_chunks::<4>().0 {
            if pixel[3] != 255 {
                return Err(SaveError::Preview);
            }
            rgb.extend_from_slice(&pixel[..3]);
        }
        Ok(Self {
            height: height as u32,
            rgb,
        })
    }

    fn encode(&self, file: &mut File) -> io::Result<()> {
        let mut encoder = png::Encoder::new(file, WIDTH as u32, self.height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header()?;
        writer.write_image_data(&self.rgb)?;
        writer.finish()?;
        Ok(())
    }
}

fn ordinary_name(name: &str) -> bool {
    if name.chars().any(char::is_control) {
        return false;
    }
    if !cfg!(windows) {
        return true;
    }
    // Windows resolves device names even with an extension or a space before the dot.
    let base = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let port = base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"));
    !name.contains([':', '\\', '/', '<', '>', '"', '|', '?', '*'])
        && !matches!(
            base.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
        )
        && !port.is_some_and(|n| {
            matches!(n, "¹" | "²" | "³") || n.len() == 1 && n.as_bytes()[0].is_ascii_digit()
        })
}

fn destination(path: &Path) -> Result<&Path, SaveError> {
    let folder = path.parent().ok_or(SaveError::Location)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(SaveError::Location)?;
    let (stem, ext) = name.rsplit_once('.').ok_or(SaveError::Location)?;
    let valid = path.is_absolute()
        && !path.as_os_str().as_encoded_bytes().starts_with(b"//")
        && folder.components().all(|part| match part {
            Component::Prefix(p) => matches!(p.kind(), Prefix::Disk(_)),
            Component::RootDir => true,
            Component::Normal(n) => !cfg!(windows) || n.to_str().is_some_and(ordinary_name),
            _ => false,
        })
        && !stem.trim_matches([' ', '.']).is_empty()
        && ext.eq_ignore_ascii_case("png")
        && ordinary_name(name);
    valid.then_some(folder).ok_or(SaveError::Location)
}

fn save(
    choice: Option<FilePath>,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> Result<bool, SaveError> {
    let Some(choice) = choice else {
        return Ok(false);
    };
    let path = choice.as_path().ok_or(SaveError::Location)?;
    let folder = destination(path)?;
    // The picker may have offered to replace a file. Publish only a complete
    // image under a still-unused name. On failure only our temporary file drops.
    let mut image = tempfile::NamedTempFile::new_in(folder).map_err(|_| SaveError::Write)?;
    write(image.as_file_mut())
        .and_then(|_| image.as_file().sync_all())
        .map_err(|_| SaveError::Write)?;
    image
        .persist_noclobber(path)
        .map_err(|err| match err.error.kind() {
            ErrorKind::AlreadyExists => SaveError::Conflict,
            _ => SaveError::Write,
        })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        io::{Cursor, Write},
    };

    #[test]
    fn accepts_only_bounded_opaque_three_times_previews() {
        let json = serde_json::json!({"path": "target.png", "pixels": []});
        assert!(Ticket::preview(&InvokeBody::Json(json)).is_err());
        for size in [
            0,
            897 * STRIDE,
            900 * STRIDE + 1,
            901 * STRIDE,
            2403 * STRIDE,
        ] {
            assert!(Ticket::preview(&InvokeBody::Raw(vec![255; size])).is_err());
        }
        let mut rgba = vec![255; 2400 * STRIDE];
        *rgba.last_mut().unwrap() = 254;
        assert!(Ticket::preview(&InvokeBody::Raw(rgba.clone())).is_err());
        *rgba.last_mut().unwrap() = 255;
        assert_eq!(
            Ticket::preview(&InvokeBody::Raw(rgba)).unwrap().height,
            2400
        );
    }

    #[test]
    fn saved_png_has_only_the_preview_rgb_and_no_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("試し 3.5.PNG");
        let mut rgba = vec![255; 900 * STRIDE];
        rgba[0..3].copy_from_slice(&[3, 7, 11]);
        rgba[STRIDE..STRIDE + 3].copy_from_slice(&[13, 17, 19]);
        let ticket = Ticket::preview(&InvokeBody::Raw(rgba)).unwrap();
        assert!(save(Some(path.clone().into()), |f| ticket.encode(f)).unwrap());
        let bytes = fs::read(path).unwrap();
        let mut chunks = &bytes[8..];
        while !chunks.is_empty() {
            let len = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
            assert!(matches!(&chunks[4..8], b"IHDR" | b"IDAT" | b"IEND"));
            chunks = &chunks[len + 12..];
        }
        let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
        let mut rgb = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut rgb).unwrap();
        assert_eq!((frame.width, frame.height), (1080, 900));
        assert_eq!(frame.color_type, png::ColorType::Rgb);
        assert_eq!(frame.bit_depth, png::BitDepth::Eight);
        assert_eq!(&rgb[..3], &[3, 7, 11]);
        assert_eq!(&rgb[WIDTH * 3..WIDTH * 3 + 3], &[13, 17, 19]);
        assert_eq!(rgb, ticket.rgb);
    }

    #[test]
    fn cancellation_and_invalid_destinations_do_not_start_writes() {
        assert_eq!(save(None, |_| unreachable!()), Ok(false));
        let url = FilePath::Url("file:///ticket.png".parse().unwrap());
        assert_eq!(
            save(Some(url), |_| unreachable!()).unwrap_err(),
            SaveError::Location
        );
        let dir = tempfile::tempdir().unwrap();
        for name in [
            ".png",
            "..png",
            " .png",
            "file",
            "file.png.exe",
            "line\nbreak.png",
            "../ticket.png",
        ] {
            assert!(destination(&dir.path().join(name)).is_err(), "{name}");
        }
        for name in [
            "other.txt:ticket.png",
            "CON.png",
            "Lpt¹.photo.png",
            "cOm1 .png",
            "Nul.data.png",
            "CONOUT$.png",
        ] {
            assert_eq!(
                destination(&dir.path().join(name)).is_ok(),
                !cfg!(windows),
                "{name}"
            );
        }
        for path in [
            "ticket.png",
            "//server/share/ticket.png",
            r"\\server\share\ticket.png",
            r"\\?\C:\ticket.png",
            r"C:\dir:stream\ticket.png",
        ] {
            assert!(destination(Path::new(path)).is_err(), "{path}");
        }
    }

    #[test]
    fn failed_write_leaves_no_partial_files_or_private_paths() {
        let dir = tempfile::tempdir().unwrap();
        let name = dir.path().join("private.png");
        let error = save(Some(name.clone().into()), |f| {
            f.write_all(b"partial")?;
            assert!(!name.exists());
            Err(io::Error::other(name.display().to_string()))
        })
        .unwrap_err();
        assert_eq!(error, SaveError::Write);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_file_created_during_or_before_save_always_wins() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.png");
        for race in [true, false] {
            let error = save(Some(path.clone().into()), |f| {
                f.write_all(b"ticket")?;
                if race {
                    File::create_new(&path)?.write_all(b"original")?;
                }
                Ok(())
            })
            .unwrap_err();
            assert_eq!(error, SaveError::Conflict);
            assert_eq!(fs::read(&path).unwrap(), b"original");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_or_replaces_a_dangling_link() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("link.png");
        let target = dir.path().join("missing");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(save(Some(link.clone().into()), |f| f.write_all(b"ticket")).is_err());
        assert_eq!(link.read_link().unwrap(), target);
        assert!(!target.exists());
    }
}
