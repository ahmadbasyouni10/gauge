#!/usr/bin/env bash
set -euo pipefail
# The host supplies only the selected task and installed CLI runtimes.
tools=$1
mode=$2
src=$3
shift 3
cd "$(dirname "$0")"
[[ "$tools" = /* && -x "$tools/bin/node" ]] || exit 64
sandbox=(bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64
  --proc /proc --dev /dev --tmpfs /tmp --dir /job --clearenv
  --setenv LANG C.UTF-8 --setenv PATH "$tools/bin:$tools/aider/bin:/usr/bin:/bin"
  --setenv HOME /tmp/user --setenv USER gauge --setenv TZ UTC
  --ro-bind "$tools/bin/node" "$tools/bin/node")
if [[ $mode = grade ]]; then
  ulimit -t 8
  exec "${sandbox[@]}" --ro-bind "$src" /job --chdir /job -- node --max-old-space-size=128 \
    --permission --allow-fs-read=/job --test --test-isolation=none --test-reporter=tap "$1.mjs"
fi
[[ $mode = client ]] || exit 64
exec "${sandbox[@]}" --ro-bind "$tools/bin/opencode" "$tools/bin/opencode" \
  --ro-bind "$tools/aider" "$tools/aider" --ro-bind "$tools/py" "$tools/py" \
  --ro-bind "$tools/tokens" /tokens --ro-bind "$PWD/client.mjs" /client.mjs \
  --ro-bind "$src/fixture" /fixture --ro-bind "$src/task.json" /task.json \
  --chdir /job -- node /client.mjs "$@"
