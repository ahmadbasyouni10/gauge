# Install the optional coding clients

Use this guide to run a [native comparison](README.md) or request [one ungraded JavaScript repair](../docs/research/coding-use.md). You can review a local comparison, test a chat model and use built-in chat without these tools.

Gauge and the model server run on the host. The adapter uses **host Node 24**. The clients and grader run in **Ubuntu amd64**, either directly on Linux or in WSL2 on Windows. There is no native Windows or macOS client adapter in this release.

Use a trusted Gauge checkout matching your CLI and desktop build. Run all commands from its root. Keep the checkout unchanged during a study or an edit. The host runs the adapter as your account. A recipe, report or checksum cannot establish that the scripts you chose are trustworthy.

## 1. Check Linux isolation

Use an ordinary Ubuntu account with Bash, Python 3.10 or newer, a working TLS trust store and Ubuntu’s [bubblewrap](https://github.com/containers/bubblewrap) package. Reserve several GiB for tools and temporary files. On Windows, keep the checkout and study results on a local drive visible under WSL’s standard drive mounts. Enter Ubuntu from PowerShell with `wsl.exe -d Ubuntu`. Substitute your distribution name throughout.

Run in Ubuntu Bash. The last command shows the plan and free space without downloading anything.

```bash
uname -m
command -v bwrap
python3 -IB coding/bootstrap.py --self-test
export GAUGE_TOOLS="$HOME/gauge-tools"
python3 -IB coding/bootstrap.py "$GAUGE_TOOLS"
```

Expect `x86_64` and a successful unprivileged namespace probe. The [installer](bootstrap.py) checks bad checksums, archive links, existing destinations and a dry run. If isolation fails, use a host that permits it. Keep the sandbox enabled and stay out of root sessions.

Choose a new absolute directory under an existing writable parent on the Linux filesystem. Avoid symlinks, colons and Windows mounts. If the tools are already installed, set `GAUGE_TOOLS` to their original location and skip to step 3. Moving the directory breaks Python links.

## 2. Download only after checking the plan

```bash
python3 -IB coding/bootstrap.py "$GAUGE_TOOLS" --install
cat "$GAUGE_TOOLS/versions.json"
```

This installs the Linux tools in a private directory with mode `0700`. It uses PyPI, the [uv managed Python distribution](https://docs.astral.sh/uv/guides/install-python/), npm and [tiktoken data](https://github.com/openai/tiktoken/blob/main/tiktoken_ext/openai_public.py). It leaves system packages and login profiles alone. Model weights and the host runtime are separate.

| Component | Installer check |
| --- | --- |
| [uv 0.13.15](https://pypi.org/project/uv/0.13.15/) | Wheel SHA-256 |
| [Node 24.24.0](https://registry.npmjs.org/node-linux-x64/24.24.0) and [OpenCode 1.19.6](https://registry.npmjs.org/opencode-linux-x64/1.19.6) | Tarball SHA-512 and extraction of just the named binaries |
| Python 3.12.16 and [Aider 0.86.2](https://pypi.org/project/aider-chat/0.86.2/) | Private managed interpreter, Aider wheel SHA-256, `uv pip check` and a digest of sorted package names and versions in `installed.txt` |
| `cl100k_base` and `o200k_base` | SHA-256 of each encoding. [Tiktoken’s cache](https://github.com/openai/tiktoken/blob/main/tiktoken/load.py) names files by SHA-1 of their URLs. |

The installer checks versions and tokenizers offline before writing `versions.json`. It does not independently pin every transitive wheel’s bytes. An interrupted install can leave files. Inspect them and use a new destination for a retry.

## 3. Prepare the host terminal

Use the same host account and Gauge profile for the CLI and desktop. If you set `GAUGE_HOME`, keep the same absolute **host** directory for both. Use the **Linux** installation directory for `GAUGE_TOOLS`. Set these variables again when you open a new terminal.

### Windows PowerShell

Return from WSL with `exit`. Use a trusted Windows Node 24 installation. The example assumes the default [Windows install](../packaging/windows/installer.nsi) with the CLI included. Adjust the executable locations if needed. Check the resolved Node path before running it.

```powershell
$env:GAUGE_DISTRO = 'Ubuntu'
$env:GAUGE_TOOLS = (wsl.exe -d $env:GAUGE_DISTRO --exec printenv HOME).Trim() + '/gauge-tools'
$bin = Join-Path $env:LOCALAPPDATA 'Programs\Gauge'
$cli = Join-Path $bin 'gauge.exe'
$desktop = Join-Path $bin 'gauge-desktop.exe'
$node = (Get-Command node.exe -CommandType Application).Source
$adapter = (Resolve-Path -LiteralPath 'coding/adapter.mjs').Path
$node
```

```powershell
& $node --version
& $node coding/study.mjs --check
& $node coding/check-edit.mjs
```

### Native Ubuntu Bash

The installed Linux Node can serve as host Node. These commands assume the [Linux package](../packaging/linux/package.sh) is installed.

```bash
export GAUGE_TOOLS="$HOME/gauge-tools"
node="$GAUGE_TOOLS/bin/node"
adapter="$(realpath coding/adapter.mjs)"
"$node" --version
"$node" coding/study.mjs --check
"$node" coding/check-edit.mjs
```

The [offline check](study.mjs) verifies both clients, Python, the isolated Node and both encodings. The [edit check](check-edit.mjs) uses a local server with fixed replies to exercise each client on a sum. Neither loads a model, creates a study or verifies an end-to-end native edit. A failure here is a reason to check the distribution, paths, tool versions and namespace policy before using a model.

## 4. Choose what to run

**No local study yet?** In that terminal, [preview and run a comparison](README.md) using `coding/compare.example.json`. The [old Node configuration](study.example.json) uses a different format. Check the [task guide](tasks/README.md) for fixture details. The desktop can read its result on a normal launch. Importing a report cannot create the local receipt.

**Already have a measured pick?** Close the existing desktop window after stopping any local session. Launch the desktop with exactly two absolute paths after `--with-clients`, in this order.

Windows PowerShell

```powershell
& $desktop --with-clients $node $adapter
```

Native Ubuntu Bash

```bash
gauge-desktop --with-clients "$node" "$adapter"
```

This [opt-in](../desktop/src-tauri/src/coding.rs) lasts for one launch. A normal shortcut, relative paths or extra arguments leave the window in review mode. It does not remember your executable choices. Choose **Home → Coding → Try one repair** and start with the public example. Only select **Suggest a change** when you want to load the measured model.

If only **Review the repairs** appears, check the launch arguments and the displayed setup warning. If there is **No clear pick**, review the missed checks and the recorded driver and app conditions. An import or an unresolved tie cannot supply a pick. See [how to read the comparison](../docs/research/coding-use.md) or [use the CLI](README.md#request-a-suggestion-from-the-cli).
