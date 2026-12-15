#!/usr/bin/env bash
set -euo pipefail
# Private edits receive text on stdin and have no host task mount.
tools=$1
mode=$2
shift 2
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
  exec "${sandbox[@]}" --ro-bind "$1" /job --chdir /job -- node --max-old-space-size=128 \
    --permission --allow-fs-read=/job --test --test-isolation=none --test-reporter=tap "$2.mjs"
fi
if [[ $mode = edit ]]; then
  [[ $# = 3 ]] || exit 64
  sandbox+=(--tmpfs /job)
elif [[ $mode = client ]]; then
  sandbox+=(--ro-bind "$1/fixture" /fixture --ro-bind "$1/task.json" /task.json)
  shift
else
  exit 64
fi
exec "${sandbox[@]}" --ro-bind "$tools/bin/opencode" "$tools/bin/opencode" \
  --ro-bind "$tools/aider" "$tools/aider" --ro-bind "$tools/py" "$tools/py" \
  --ro-bind "$tools/tokens" /tokens --ro-bind "$PWD/client.mjs" /client.mjs \
  --chdir /job -- node /client.mjs "$@" "$mode"
