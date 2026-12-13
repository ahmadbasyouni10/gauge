# Install the coding clients

Use this for [Gauge’s coding study](study.mjs). The dashboard and saved reports work without these clients. The installer sets up the Linux tools only. It does not download weights, start inference, install system packages or change a login profile.

## 1. Check the environment

Start in the Gauge repository using **Ubuntu amd64**, either in WSL2 or native Linux. Run as a regular user with Python 3.10+, Bash, a working TLS trust store and Ubuntu’s [bubblewrap](https://github.com/containers/bubblewrap) package. Reserve several GiB during setup. A fresh WSL test used Ubuntu 26.04 and bubblewrap 0.11.1.

In Windows PowerShell, open Ubuntu from the repository with `wsl.exe -d Ubuntu`. Then run these commands in Bash.

```bash
uname -m
command -v bwrap
cat /proc/sys/user/max_user_namespaces
python3 -IB coding/bootstrap.py --self-test
export GAUGE_TOOLS="/var/tmp/gauge-tools-$(id -u)"
python3 -IB coding/bootstrap.py "$GAUGE_TOOLS"
```

The four offline tests check a bad checksum, an archive link, an existing destination and a dry run. The last command also tries the actual unprivileged namespace policy. A positive namespace limit alone does not prove the policy works. If the probe fails, use a host where the required isolation is permitted. Do not disable the sandbox or run as root.

Use a new path on the Linux filesystem with an existing parent. The sample uses `/var/tmp` for a disposable installation. Some systems periodically clean this location. Pick a persistent, user-writable Linux path for long-term use. Moving a completed installation breaks its absolute Python links.

## 2. Install explicitly

```bash
python3 -IB coding/bootstrap.py "$GAUGE_TOOLS" --install
cat "$GAUGE_TOOLS/versions.json"
```

Setup requires internet access for PyPI, the [uv managed Python distribution](https://docs.astral.sh/uv/guides/install-python/), npm and [tiktoken data](https://github.com/openai/tiktoken/blob/main/tiktoken_ext/openai_public.py). The installer creates a private directory with mode 0700, stages downloads there, and refuses an existing destination. Interrupted installations remain separate. Inspect them and choose a fresh path for a retry.

| Location | What is checked |
|---|---|
| `bin/uv` | [uv 0.13.15](https://pypi.org/project/uv/0.13.15/) wheel SHA-256 |
| `bin/node`, `bin/opencode` | [Node 24.24.0](https://registry.npmjs.org/node-linux-x64/24.24.0) and [OpenCode 1.19.6](https://registry.npmjs.org/opencode-linux-x64/1.19.6) tarball SHA-512. Only the named binary is extracted. |
| `py/`, `aider/` | Managed Python 3.12.16 and [Aider 0.86.2](https://pypi.org/project/aider-chat/0.86.2/) in a private virtual environment. The direct wheel is hash-pinned. All 108 resolved package names and versions must match the original study. |
| `tokens/` | SHA-256 for cl100k_base and o200k_base. [Tiktoken’s cache](https://github.com/openai/tiktoken/blob/main/tiktoken/load.py) uses SHA-1 of each URL for the filename. |

The installer runs `uv pip check`, saves the resolved versions in `installed.txt` and checks both clients, Node, Python and both encodings inside network-isolated processes. It writes `versions.json` last. Version matching does not independently pin every transitive wheel’s bytes.

## 3. Preview before running

Once `GAUGE_TOOLS` is set, run `node coding/study.mjs --check` from the host or choose **4** in `Coding.cmd`. This runs version and tokenizer checks inside Linux isolation without loading a model. Each full study repeats them before reading model weights. If a temporary installation expires, install into a new directory under your Linux home and update `GAUGE_TOOLS`.

Use the host where llama.cpp runs. The example paths point to the Windows bundle. Adapt [study.example.json](study.example.json) for another machine, including the server, hardware label, model files and matching hashes. Relative paths start at the config file. Use the same task list, budgets and desktop conditions for each candidate.

**Windows host with WSL clients.** Return to PowerShell with `exit`. This host needs its own Node.js 24 on PATH. Set the same Linux path you selected earlier.

```powershell
$env:GAUGE_DISTRO = 'Ubuntu'
$env:GAUGE_TOOLS = '/var/tmp/gauge-tools-' + (wsl.exe -d Ubuntu --exec id -u).Trim()
node coding/study.mjs --config coding/study.example.json
```

**Native Ubuntu.** Keep the exported variable. Select a Linux llama-server binary and Linux GGUF paths in the config before executing.

```bash
"$GAUGE_TOOLS/bin/node" coding/study.mjs --config coding/study.example.json
```

The preview does not load models. Append `--execute` to the same command when ready to use the GPU. Allow the runner exclusive access to local port 18444. Import the resulting `coding.json` in Gauge’s Coding view. See [the task guide](tasks/README.md) to verify the grader and understand the limits of these measurements.
