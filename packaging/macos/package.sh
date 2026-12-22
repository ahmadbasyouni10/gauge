#!/usr/bin/env bash
# The CI signature binds nested binaries and resources. It carries no publisher identity.
set -euo pipefail
cd "$(dirname "$0")/../.."
bin=${1:?Pass the absolute release directory}
out=${2:?Pass a distribution directory}
stage=$(mktemp -d)
app="$stage/Gauge.app"
resources="$app/Contents/Resources"
version=$(node -p "require('./desktop/src-tauri/tauri.conf.json').version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
mkdir -p "$app/Contents/MacOS" "$resources" "$stage/Gauge.iconset" "$out"
arch=$(uname -m)
for exe in gauge-desktop gauge; do
  install -m755 "$bin/$exe" "$app/Contents/MacOS/$exe"
  if [[ $(lipo -archs "$app/Contents/MacOS/$exe") != "$arch" ]]; then
    echo "$exe does not match the $arch package architecture." >&2
    exit 1
  fi
done
install -m644 LICENSE web/Inter-LICENSE.txt native/xray/LICENSE-llama.cpp "$resources/"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    pixels=$((size * scale))
    suffix=''
    if [[ $scale == 2 ]]; then suffix='@2x'; fi
    sips -z "$pixels" "$pixels" desktop/src-tauri/icons/1024x1024.png \
      --out "$stage/Gauge.iconset/icon_${size}x${size}$suffix.png" >/dev/null
  done
done
iconutil -c icns -o "$resources/Gauge.icns" "$stage/Gauge.iconset"
cat >"$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.gauge.local</string>
  <key>CFBundleExecutable</key><string>gauge-desktop</string>
  <key>CFBundleName</key><string>Gauge</string>
  <key>CFBundleDisplayName</key><string>Gauge</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>Gauge.icns</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSMinimumSystemVersion</key><string>13.3</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app/Contents/MacOS/gauge"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
cd "$out"
name="Gauge-$version-macos-$arch.zip"
ditto -c -k --keepParent "$app" "$name"
shasum -a 256 "$name" >"$name.sha256"
shasum -a 256 -c "$name.sha256"
