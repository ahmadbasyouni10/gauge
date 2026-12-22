#!/usr/bin/env bash
# Publishes the packages that this workflow run installed and launched.
set -euo pipefail

tag=${1:?Give the version tag}
packages=${2:?Give the folder of downloaded build artifacts}
out=${3:?Give an empty output folder}

version=$(node -p "require('./desktop/src-tauri/tauri.conf.json').version")
[[ "$tag" == "v$version" ]] || { echo "The tag $tag doesn’t match app version $version." >&2; exit 1; }
notes="docs/releases/$tag.md"
[[ -s "$notes" ]] || { echo "Write $notes before tagging." >&2; exit 1; }

names=(
  "Gauge-$version-windows-x64-offline-setup.exe"
  "Gauge-$version-macos-arm64.zip"
  "gauge-desktop_${version}_amd64.deb"
)
mkdir -p "$out"
for name in "${names[@]}"; do
  # A rerun can leave more than one build of a system. Take exactly one or stop.
  mapfile -t found < <(find "$packages" -type f -name "$name")
  [[ ${#found[@]} == 1 ]] || { echo "Expected one $name, found ${#found[@]}." >&2; exit 1; }
  (cd "$(dirname "${found[0]}")" && sha256sum -c "$name.sha256")
  cp "${found[0]}" "$out/"
done
cd "$out"
sha256sum "${names[@]}" >SHA256SUMS.txt
cd - >/dev/null
[[ "${DRY_RUN:-}" == 1 ]] && { cat "$out/SHA256SUMS.txt"; exit 0; }

gh release create "$tag" --verify-tag --prerelease --title "Gauge $version" --notes-file "$notes" \
  "${names[@]/#/$out/}" "$out/SHA256SUMS.txt"
