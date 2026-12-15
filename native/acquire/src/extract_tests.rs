use super::*;
use crate::Pin;
use flate2::{Compression, write::GzEncoder};
use std::fs;
use tar::EntryType;
use tempfile::{TempDir, tempdir};
use zip::{ZipWriter, write::SimpleFileOptions};

const ZIP: &[Pin] = &[Pin {
    name: "fixture.zip",
    bytes: 0,
    sha256: "",
}];
const TAR: &[Pin] = &[Pin {
    name: "fixture.tar.gz",
    bytes: 0,
    sha256: "",
}];

fn fixture() -> Result<(TempDir, PathBuf, PathBuf)> {
    let root = tempdir()?;
    let path = root.path().join("archive");
    let stage = root.path().join("stage");
    fs::create_dir(&stage)?;
    Ok((root, path, stage))
}

fn bundle(archives: &'static [Pin], expanded: u64) -> Bundle {
    Bundle {
        id: "fixture",
        archives,
        expanded,
        layout: "",
        files: "",
    }
}

fn make_zip(path: &Path, names: &[&str], link: bool) -> Result<()> {
    let mut out = ZipWriter::new(File::create_new(path)?);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for name in names {
        out.start_file(name, options)?;
        out.write_all(b"abc")?;
    }
    if link {
        out.add_symlink("link", "../escape", options)?;
    }
    out.finish()?;
    Ok(())
}

fn make_tar(path: &Path, entries: &[(&str, EntryType, &str)]) -> Result<()> {
    let mut archive =
        tar::Builder::new(GzEncoder::new(File::create_new(path)?, Compression::fast()));
    for (name, kind, target) in entries {
        let mut header = tar::Header::new_gnu();
        let data = if kind.is_file() { &b"abc"[..] } else { &[] };
        header.set_size(data.len() as u64);
        header.set_mode(0o6755);
        header.set_entry_type(*kind);
        let path = format!("llama-b13171/{name}");
        header.as_mut_bytes()[..path.len()].copy_from_slice(path.as_bytes());
        if !target.is_empty() {
            header.set_link_name_literal(target.as_bytes())?;
        }
        header.set_cksum();
        archive.append(&header, data)?;
    }
    archive.into_inner()?.finish()?;
    Ok(())
}

#[test]
fn portable_runtime_names_are_strict_single_components() {
    for bad in [
        ".",
        "..",
        "../escape",
        "/abs",
        r"C:\folder",
        r"..\file",
        "file:ads",
        "NUL.exe",
        "COM1",
        "a.",
        "a ",
        "a\0b",
        "lpt9.dll",
    ] {
        assert!(!safe_name(bad), "{bad:?}");
    }
    assert!(safe_name("libllama.so.1.1.1"));
}

#[test]
fn zip_blocks_escape_case_collisions_symlinks_and_size_overruns() -> Result<()> {
    for (names, link, expanded) in [
        (vec!["../escape"], false, 3),
        (vec!["lib.dll", "LIB.dll"], false, 6),
        (vec!["safe.dll"], true, 3),
        (vec!["large.dll"], false, 2),
        (vec!["small.dll"], false, 4),
    ] {
        let (root, path, stage) = fixture()?;
        make_zip(&path, &names, link)?;
        assert!(
            unpack(
                &bundle(ZIP, expanded),
                &[path],
                &stage,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        assert!(!root.path().join("escape").exists());
    }
    Ok(())
}

#[test]
fn zip_never_replaces_existing_files_and_honors_cancel() -> Result<()> {
    let (_root, path, stage) = fixture()?;
    make_zip(&path, &["bench.exe"], false)?;
    let exe = stage.join("bench.exe");
    assert!(
        unpack(
            &bundle(ZIP, 3),
            std::slice::from_ref(&path),
            &stage,
            &AtomicBool::new(true)
        )
        .is_err()
    );
    assert!(!exe.exists());
    fs::write(&exe, b"own")?;
    assert!(unpack(&bundle(ZIP, 3), &[path], &stage, &AtomicBool::new(false)).is_err());
    assert_eq!(fs::read(exe)?, b"own");
    Ok(())
}

#[test]
fn tar_blocks_traversal_hardlinks_dangling_links_and_cycles() -> Result<()> {
    for (name, kind, target) in [
        ("../escape", EntryType::Regular, ""),
        ("lib.so", EntryType::Link, "lib.so.1"),
        ("lib.so", EntryType::Symlink, "/tmp/lib.so.1"),
        ("lib.so", EntryType::Symlink, "../lib.so.1"),
        ("lib.so", EntryType::Symlink, "lib.so.1"),
        ("lib.so", EntryType::Symlink, "lib.so"),
        ("pipe", EntryType::Fifo, ""),
    ] {
        let (root, path, stage) = fixture()?;
        make_tar(&path, &[(name, kind, target)])?;
        let expanded = if kind.is_file() { 3 } else { 0 };
        assert!(
            unpack(
                &bundle(TAR, expanded),
                &[path],
                &stage,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        assert!(!root.path().join("escape").exists());
        assert_eq!(fs::read_dir(&stage)?.count(), 0);
    }
    Ok(())
}

#[cfg(unix)]
#[test]
fn safe_library_alias_chain_is_resolved_after_extraction() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let (_root, path, stage) = fixture()?;
    make_tar(
        &path,
        &[
            ("lib.so", EntryType::Symlink, "lib.so.1"),
            ("lib.so.1", EntryType::Symlink, "lib.so.1.2"),
            ("lib.so.1.2", EntryType::Regular, ""),
        ],
    )?;
    unpack(&bundle(TAR, 3), &[path], &stage, &AtomicBool::new(false))?;
    assert_eq!(fs::read_link(stage.join("lib.so"))?, Path::new("lib.so.1"));
    assert_eq!(fs::read(stage.join("lib.so"))?, b"abc");
    assert_eq!(
        stage.join("lib.so").metadata()?.permissions().mode() & 0o7777,
        0o700
    );
    Ok(())
}
