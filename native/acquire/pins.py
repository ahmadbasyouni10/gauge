"""Regenerate archive, layout and installed-content pins from a reviewed GitHub release.

Use only files already downloaded by the maintainer. Never execute or extract them.
"""
import argparse
from hashlib import file_digest, sha256
import json
from pathlib import Path
import re
import tarfile
import zipfile

TAG = "b13171"
COMMIT = "88405c1afe4557e6e90e078650d94d61a3a568aa"
BASE = f"https://github.com/ggml-org/llama.cpp/releases/download/{TAG}/"


def matrix():
    for arch, win_cuda, linux_cuda in (("x64", "12.4", "12.8"), ("arm64", "13.5", "13.5")):
        win = f"llama-{TAG}-bin-win"
        linux = f"llama-{TAG}-bin-ubuntu"
        suffix = "" if arch == "x64" else "-arm64"
        for backend in ("cpu", "vulkan"):
            yield "win-" + backend + suffix, [f"{win}-{backend}-{arch}.zip"]
            suffix_linux = "" if backend == "cpu" else "-vulkan"
            yield "linux-" + backend + suffix, [f"{linux}{suffix_linux}-{arch}.tar.gz"]
        yield "win-cuda" + suffix, [
            f"{win}-cuda-{win_cuda}-{arch}.zip",
            f"cudart-llama-bin-win-cuda-{win_cuda}-{arch}.zip",
        ]
        cuda = f"{linux}-cuda-{linux_cuda}-{arch}.tar.gz"
        yield "linux-cuda" + suffix, [cuda, "cudart-" + cuda]
        yield ("macos-cpu" if arch == "x64" else "macos-metal-arm64"), [f"llama-{TAG}-bin-macos-{arch}.tar.gz"]


def digest(f):
    with f:
        return file_digest(f, "sha256").hexdigest()


def read_entries(path):
    if path.suffix == ".zip":
        with zipfile.ZipFile(path) as z:
            for m in z.infolist():
                if m.is_dir() or (m.external_attr >> 28) not in (0, 8):
                    raise ValueError(m.filename)
                yield m.filename, m.file_size, digest(z.open(m)), None
        return
    root = path.name.removesuffix(".tar.gz") if path.name.startswith("cudart-") else f"llama-{TAG}"
    with tarfile.open(path, "r|gz") as t:
        for m in t:
            if m.isdir() and m.name == root:
                continue
            if not m.name.startswith(root + "/"):
                raise ValueError(m.name)
            name = m.name[len(root) + 1:]
            if m.isfile():
                yield name, m.size, digest(t.extractfile(m)), None
            elif m.issym() and m.size == 0:
                yield name, 0, None, m.linkname
            else:
                raise ValueError(m.name)


def bundle(key, names, assets, folders):
    pins = []
    rows = {}
    seen = set()
    expanded = 0
    for name in names:
        asset = assets[name]
        path = next((p / name for p in folders if (p / name).is_file()), None)
        if path is None or asset["browser_download_url"] != BASE + name:
            raise ValueError(f"Missing or unexpected archive {name}")
        size = path.stat().st_size
        checksum = digest(path.open("rb"))
        if asset["size"] != size or asset["digest"] != "sha256:" + checksum:
            raise ValueError(f"Release hash or size mismatch for {name}")
        pins.append(f'''            Pin {{
                name: "{name}",
                bytes: {size},
                sha256: "{checksum}",
            }},''')
        for member, file_size, content, link in read_entries(path):
            if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.+-]*", member) or member.lower() in seen:
                raise ValueError(member)
            seen.add(member.lower())
            expanded += file_size
            rows[member] = (file_size, content, link)
    exe = ".exe" if key.startswith("win-") else ""
    for binary in ("llama-bench", "llama-server", "llama-cli"):
        if not rows[binary + exe][1]:
            raise ValueError(binary)
    layout = sha256()
    files = sha256()
    for name, (size, checksum, link) in sorted(rows.items()):
        if link is not None:
            targets = {name}
            target = link
            while target is not None:
                if target in targets or not target.startswith("lib"):
                    raise ValueError((name, target))
                targets.add(target)
                target = rows[target][2]
            layout.update(f"{name} -> {link}\n".encode())
        else:
            layout.update(f"{name} {size}\n".encode())
            files.update(bytes.fromhex(checksum))
    return f'''    Bundle {{
        id: "{TAG}-{key}",
        archives: &[
{chr(10).join(pins)}
        ],
        expanded: {expanded},
        layout: "{layout.hexdigest()}",
        files: "{files.hexdigest()}",
    }},'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path, help="GitHub release API JSON")
    parser.add_argument("folders", nargs="+", type=Path, help="Folders with original release assets")
    args = parser.parse_args()
    release = json.loads(args.release.read_bytes())
    if release["tag_name"] != TAG or release["target_commitish"] != COMMIT:
        raise ValueError("Unexpected tag or commit")
    assets = {a["name"]: a for a in release["assets"]}
    entries = [bundle(k, n, assets, args.folders) for k, n in matrix()]
    text = f'''// Generated by pins.py from https://github.com/ggml-org/llama.cpp/releases/tag/{TAG}
// {COMMIT} published {release["published_at"]}
use super::{{Bundle, Pin}};

#[rustfmt::skip]
pub(super) const BUNDLES: &[Bundle] = &[
{chr(10).join(entries)}
];
'''
    (Path(__file__).parent / "src" / "pins.rs").write_text(text, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
