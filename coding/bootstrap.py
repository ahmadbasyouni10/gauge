#!/usr/bin/env python3
"""Prepare Gauge's offline coding clients on Ubuntu amd64. Dry run by default."""

import argparse
import base64
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path


UV = "0.13.15"
PYTHON = "3.12.16"
AIDER = "0.86.2"
UV_WHEEL = (
    "https://files.pythonhosted.org/packages/3c/02/"
    "3b4eb5ec9e7fa1dc7d195a09e46dbc828ba671f728d7fe257ae6ec77c7b5/"
    f"uv-{UV}-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl"
)
UV_SHA256 = "58264a947daa2a6da71cd7d63542c0cb3369e70aec905fa13d936d7c67c93b28"
AIDER_SHA256 = "64f6a0c66c9f4633ad9f479bca3e64ebcba02b9da03c6b604b74a44736b2416e"
# Sorted uv pip freeze names and versions from the Ubuntu amd64 trials.
FREEZE_SHA256 = "023ff1b7c81b9fd8f4ebd9217e83cb8f92481ba3f50da0060436934d3be3d031"
# npm dist.integrity values, pinned independently of the download response.
NPM = {
    "node": ("24.24.0", "xYN4A7XAcYxmqIBttSk7fqc+bJzsZoID7vOkRt0Q15P21Sjc9NdoOQWk94YYs8LQNaCUhN7P0Kz0quC7Q6+/TA=="),
    "opencode": ("1.19.6", "SUQS023u46+2+wMUej1Cm8VSFpHUd2c6cO4m2r7suRaCgrdIjR1iXr7ebl31xb/gHzaYS65xnj1fxRqHpzhU1A=="),
}
ENCODINGS = {
    "cl100k_base": "223921b76ee99bde995b7ff738513eef100fb51d18c93597a113bcffe865b2a7",
    "o200k_base": "446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d",
}
VERSIONS = {name: spec[0] for name, spec in NPM.items()}
VERSIONS.update(uv=UV, python=PYTHON, aider=AIDER)


def copy_checked(source, dest, digest):
    checksum = hashlib.new("sha512" if len(digest) == 128 else "sha256")
    with dest.open("xb") as output:
        while chunk := source.read(1024 * 1024):
            if output.tell() + len(chunk) > 256 * 1024**2:
                raise ValueError(f"Oversized download: {dest.name}")
            checksum.update(chunk)
            output.write(chunk)
    if checksum.hexdigest() != digest:
        raise ValueError(f"Checksum mismatch: {dest.name}")


def download(url, dest, digest):
    print("Verifying", url.rsplit("/", 1)[1], flush=True)
    with urllib.request.urlopen(url, timeout=60) as response:
        copy_checked(response, dest, digest)


def executable(source, dest):
    with dest.open("xb") as output:
        shutil.copyfileobj(source, output)
    dest.chmod(0o700)


def extract_npm(archive, dest):
    # Ignore all other paths, links, package scripts and metadata.
    with tarfile.open(archive, "r|gz") as package:
        for member in package:
            if member.name != f"package/bin/{dest.name}":
                continue
            if not member.isfile() or member.size > 256 * 1024**2:
                raise ValueError(f"Invalid npm executable: {dest.name}")
            with package.extractfile(member) as source:
                executable(source, dest)
            return
    raise ValueError(f"Missing executable: {dest.name}")


def probe(root, *command):
    # Exercise the same namespace and absolute venv links as isolate.sh.
    path_env = "/usr/bin:/bin"
    if root:
        path_env = f"{root}/bin:{root}/aider/bin:" + path_env
    args = [
        "/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session",
        "--cap-drop", "ALL", "--ro-bind", "/usr", "/usr",
        "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
        "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev",
        "--tmpfs", "/tmp", "--dir", "/tmp/user", "--dir", "/job", "--clearenv",
        "--setenv", "PATH", path_env,
        "--setenv", "HOME", "/tmp/user", "--setenv", "LANG", "C.UTF-8",
        "--setenv", "TIKTOKEN_CACHE_DIR", "/tokens",
        "--setenv", "LITELLM_LOCAL_MODEL_COST_MAP", "True",
        "--setenv", "DO_NOT_TRACK", "1",
    ]
    if root:
        for path in ("bin/node", "bin/opencode", "aider", "py"):
            args.extend(["--ro-bind", root / path, root / path])
        args.extend(["--ro-bind", root / "tokens", "/tokens"])
    result = subprocess.run(
        [*args, "--chdir", "/job", "--", *command],
        timeout=45, text=True, stdout=subprocess.PIPE, check=True,
    )
    return result.stdout.strip()


def preflight(root):
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise ValueError("Run in an Ubuntu amd64 shell, including WSL2.")
    if os.geteuid() == 0:
        raise ValueError("Run as your ordinary Linux user, without sudo.")
    if root.parent == root:
        raise ValueError("Choose a new directory.")
    if not root.is_absolute() or root.resolve() != root or not root.parent.is_dir():
        raise ValueError("Use an absolute Linux path under an existing, non-symlink parent.")
    if ":" in str(root) or re.match(r"^/mnt/[A-Za-z](/|$)", str(root)):
        raise ValueError("Choose a native Linux path without ':' such as /var/tmp/gauge-tools.")
    if not os.access(root.parent, os.W_OK | os.X_OK):
        raise ValueError("The parent directory is not writable.")
    if os.path.lexists(root):
        raise ValueError(f"Destination already exists. Choose a new directory: {root}")
    if not os.access("/usr/bin/bwrap", os.X_OK):
        raise ValueError("Missing /usr/bin/bwrap. The Ubuntu bubblewrap package is required.")
    try:
        probe(None, "/usr/bin/true")
    except subprocess.SubprocessError as exc:
        raise ValueError("Bubblewrap could not create the required unprivileged namespaces.") from exc
    print("Bubblewrap isolation passed. Free GiB:", shutil.disk_usage(root.parent).free // 1024**3)


def verify(root):
    interpreter = root / "aider/bin/python"
    if root / "py" not in interpreter.resolve(strict=True).parents:
        raise ValueError("Aider points outside the private Python installation.")
    for name, command in [
        ("node", ["node"]), ("opencode", ["opencode"]),
        ("python", [interpreter]), ("aider", ["aider"]),
    ]:
        output = probe(root, *command, "--version")
        if VERSIONS[name] not in output.split() and output != "v" + VERSIONS[name]:
            raise ValueError(f"Unexpected {name} version: {output}")
        print("Offline check:", output)
    probe(root, interpreter, "-I", "-c",
          "import tiktoken; [tiktoken.get_encoding(k).encode('check') for k in "
          + repr(list(ENCODINGS)) + "]")
    print("Offline tokenizer check passed.")


def install(root):
    root.mkdir(mode=0o700)
    for name in ("bin", "py", "tokens"):
        (root / name).mkdir()
    with tempfile.TemporaryDirectory(prefix=".setup-", dir=root) as tmp:
        stage = Path(tmp)
        wheel = stage / "uv.whl"
        download(UV_WHEEL, wheel, UV_SHA256)
        uv = root / "bin/uv"
        with zipfile.ZipFile(wheel) as archive:
            with archive.open(f"uv-{UV}.data/scripts/uv") as source:
                executable(source, uv)
        for name, (version, integrity) in NPM.items():
            package = name + "-linux-x64"
            url = f"https://registry.npmjs.org/{package}/-/{package}-{version}.tgz"
            tar = stage / (name + ".tgz")
            download(url, tar, base64.b64decode(integrity, validate=True).hex())
            extract_npm(tar, root / "bin" / name)
        for encoding, checksum in ENCODINGS.items():
            url = f"https://openaipublic.blob.core.windows.net/encodings/{encoding}.tiktoken"
            # Tiktoken looks up SHA-1(URL). SHA-256 above checks file content.
            key = hashlib.sha1(url.encode(), usedforsecurity=False).hexdigest()
            download(url, root / "tokens" / key, checksum)

        env = {
            "HOME": tmp, "TMPDIR": tmp, "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8",
            "UV_CACHE_DIR": str(stage / "cache"), "UV_PYTHON_INSTALL_DIR": str(root / "py"),
            "UV_LINK_MODE": "copy", "UV_SYSTEM_CERTS": "true", "UV_CONCURRENT_DOWNLOADS": "2",
        }

        def run(*args):
            return subprocess.run(
                [uv, "--no-config", *args], env=env, cwd=root, text=True, timeout=900,
                check=True, stdout=subprocess.PIPE,
            ).stdout.strip()

        run("python", "install", "--no-bin", PYTHON)
        run("venv", "--managed-python", "--no-python-downloads", "--python", PYTHON, "aider")
        python = root / "aider/bin/python"
        req = stage / "requirements.txt"
        req.write_text(f"aider-chat=={AIDER} --hash=sha256:{AIDER_SHA256}\n")
        run("pip", "install", "--python", python, "--only-binary", ":all:", "-r", req)
        run("pip", "check", "--python", python)
        packages = run("pip", "freeze", "--python", python)
    pins = "\n".join(sorted(packages.splitlines())) + "\n"
    (root / "installed.txt").write_bytes(pins.encode())
    if hashlib.sha256(pins.encode()).hexdigest() != FREEZE_SHA256:
        raise ValueError("Package versions differ from the trial. Review installed.txt.")
    verify(root)
    (root / "versions.json").write_text(json.dumps(VERSIONS, indent=2) + "\n")


def self_test():
    import io
    import unittest

    class Checks(unittest.TestCase):
        def setUp(self):
            temp = tempfile.TemporaryDirectory(prefix="gauge-check-", dir="/var/tmp")
            self.addCleanup(temp.cleanup)
            self.root = Path(temp.name)

        def test_integrity(self):
            expected = hashlib.sha256(b"original").hexdigest()
            copy_checked(io.BytesIO(b"original"), self.root / "good", expected)
            with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
                copy_checked(io.BytesIO(b"changed"), self.root / "bad", expected)

        def test_extract_only_regular_entry(self):
            path = self.root / "test.tgz"
            dest = self.root / "node"
            with tarfile.open(path, "w:gz") as package:
                package.addfile(tarfile.TarInfo("package/postinstall"))
                link = tarfile.TarInfo("package/bin/node")
                link.type = tarfile.SYMTYPE
                link.linkname = "../postinstall"
                package.addfile(link)
            with self.assertRaisesRegex(ValueError, "Invalid npm executable"):
                extract_npm(path, dest)
            self.assertFalse(dest.exists())
            self.assertFalse((self.root / "package").exists())

        def test_overwrite_refused(self):
            with self.assertRaises(FileExistsError):
                install(self.root)

        def test_dry_run(self):
            target = self.root / "tools"
            preflight(target)
            self.assertFalse(target.exists())

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(Checks)
    return 0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, nargs="?", help="New private Linux tools directory")
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--install", action="store_true", help="Download and install into this new directory")
    actions.add_argument("--self-test", action="store_true", help="Run offline installer tests on Ubuntu")
    actions.add_argument("--verify", action="store_true", help="Check an existing installation offline")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    root = args.directory
    if root is None:
        parser.error("choose an absolute destination or pass --self-test")
    if args.verify:
        if not root.is_absolute() or not root.is_dir() or root.resolve() != root or ":" in str(root):
            parser.error("choose the installed absolute Linux directory from GAUGE_TOOLS")
        if os.geteuid() == 0:
            parser.error("run as your ordinary Linux user")
        verify(root)
        return
    print("Destination:", root)
    print("Versions:", json.dumps(VERSIONS))
    preflight(root)
    if not args.install:
        print("Dry run. Add --install to download tools and both tokenizer files.")
        return
    os.umask(0o077)
    install(root)
    print("Verified GAUGE_TOOLS directory:", root)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.SubprocessError, zipfile.BadZipFile, tarfile.TarError) as exc:
        sys.exit(f"Setup stopped. {exc}")
