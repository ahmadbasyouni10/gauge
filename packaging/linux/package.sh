#!/usr/bin/env bash
# Build with the target distribution's linker and dependency metadata.
set -euo pipefail
# Debian control directories need 0755 even on a host with a private umask.
umask 022
cd "$(dirname "$0")/../.."
bin=$(realpath "${1:?Pass the absolute release directory}")
out=$(realpath -m "${2:?Pass a distribution directory}")
stage=$(mktemp -d)
root="$stage/gauge-desktop"
version=$(node -p "require('./desktop/src-tauri/tauri.conf.json').version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
arch=$(dpkg --print-architecture)
# The package name uses dpkg's native architecture, even on a multiarch host.
elf_target() {
  LC_ALL=C readelf -h "$1" | awk '/^[[:space:]]*(Class|Data|Machine):/'
}
native=$(elf_target "$(command -v dpkg)")
for exe in gauge-desktop gauge; do
  install -Dm755 "$bin/$exe" "$root/usr/bin/$exe"
  actual=$(elf_target "$root/usr/bin/$exe")
  if [[ -z "$actual" || "$actual" != "$native" ]]; then
    echo "$exe does not match the $arch package architecture." >&2
    exit 1
  fi
done
install -Dm644 desktop/src-tauri/icons/128x128.png "$root/usr/share/icons/hicolor/128x128/apps/gauge-desktop.png"
entry="$root/usr/share/applications/com.gauge.local.desktop"
mkdir -p "$root/usr/share/applications"
# Existing Windows worktrees can retain CRLF after the checkout rules change.
sed 's/\r$//' packaging/linux/com.gauge.local.desktop >"$entry"
desktop-file-validate "$entry"
mkdir -p "$root/usr/share/doc/gauge-desktop" "$root/DEBIAN" "$stage/debian" "$out"
{
  printf 'Gauge\n\n'
  cat LICENSE
  printf '\nInter (inter.woff2)\n\n'
  cat web/Inter-LICENSE.txt
  printf '\nllama.cpp (X-ray bindings)\n\n'
  cat native/xray/LICENSE-llama.cpp
} >"$root/usr/share/doc/gauge-desktop/copyright"
cd "$stage"
cat >debian/control <<'EOF'
Source: gauge-desktop
Section: utils
Priority: optional
Maintainer: Gauge contributors <noreply@github.com>

Package: gauge-desktop
Architecture: any
Description: Choose and test AI models on this computer
EOF

deps=$(dpkg-shlibdeps -O -e"$root/usr/bin/gauge" -e"$root/usr/bin/gauge-desktop")
if [[ "$deps" != shlibs:Depends=*libwebkit2gtk-4.1-0* ]]; then
  echo "The desktop package lacks its WebKitGTK 4.1 dependency." >&2
  exit 1
fi
# The later llama.cpp download also requires OpenMP, the C++ runtime and OpenSSL.
cat >"$root/DEBIAN/control" <<EOF
Package: gauge-desktop
Version: $version
Section: utils
Priority: optional
Architecture: $arch
Maintainer: Gauge contributors <noreply@github.com>
Homepage: https://github.com/ahmadbasyouni10/gauge
Depends: ${deps#shlibs:Depends=}, ca-certificates, libgomp1, libstdc++6, libssl3t64 | libssl3
Suggests: libvulkan1
Description: Choose and test AI models on this computer
 Gauge checks local memory, suggests a model and measures it on demand.
 Includes the Gauge command line tool. Model weights are downloaded separately.
EOF

name="gauge-desktop_${version}_${arch}.deb"
dpkg-deb --root-owner-group --build "$root" "$out/$name"
cd "$out"
sha256sum "$name" >"$name.sha256"
sha256sum -c "$name.sha256"
dpkg-deb --info "$name"
