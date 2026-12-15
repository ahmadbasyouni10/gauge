# Keep the same model, change where it lives

A Linux program under WSL2 can read a Windows file in place. For one chat session that can be the easiest choice. For repeated restarts on this machine, keeping the weights inside Linux saved more time than changing the model's writing speed would have.

On 15 December 2026 UTC, the same Qwen3.5 9B Q4_K_M file on the same RTX 3060 produced these medians. The [eight individual measurements](storage.json) include the file hash, exact executable digest and a separate hash of each private result.

| Measured stage | Windows file through WSL | Linux file under WSL |
| --- | ---: | ---: |
| Start the server and load the model | 29.619 s | 1.481 s |
| Time to first token after loading | 175 ms | 148.5 ms |
| Write the reply | 53.13 tokens/s | 53.26 tokens/s |
| Whole Quick test | 61.710 s | 11.710 s |

A first token time starts **after** the server is ready. The Quick test includes verifying the file, starting the server, writing the timed answer and checking three additional replies. Gauge keeps the model loaded during a chat. A second message in that chat does not require another launch.

Every run missed **Follow instructions**. Moving a file cannot fix an answer. This is a storage comparison inside Linux. A native Windows program reading the Windows file does not use the WSL mount and was outside this experiment.

## What changed

1. Checked free space. Copied the existing 5,680,522,464-byte file once to an empty Linux test directory. Writing and syncing took 24.827 seconds. Reading it back to verify the published SHA-256 took another 2.884 seconds. No second download. Removed the temporary copy after rechecking the hash. Kept the original.
2. In a separate study profile under WSL2, mounted either file read-only at the same visible path for the command. The Windows mount reported `9p` and the Linux mount `ext4` with `findmnt`. The corresponding `stat -f` labels are `v9fs` and `ext2/ext3`. The Linux runtime, app data and CLI path stayed put. Each run had a fresh server and the normal integrity check.
3. Ran A B B A B A A B with A for the Windows file, B for Linux. Four trials per location. No forced eviction of the system file cache. These are repeated starts with the OS free to reuse pages. The initial copy warmed both locations. Background Windows activity was not held constant.
4. The [CLI](../../native/src/session.rs) held one inference lease per job. No ordinary Linux app group changed, and a separate host check watched for games and heavy workloads. Same model hash, 33 GPU layers confirmed by the loader, eight CPU workers, F16 cache, 4,096 context, CUDA b13171. Each reply had a 45-token prompt and 128 output tokens. No discarded trials. The [other app comparison](apps.md) used a different session.

## Check before moving anything

For a model already under `C:\Users\…`, look under `/mnt/c/Users/…` from Ubuntu. A space in a folder name needs quotes. The following commands only read information. Replace the example with your own filename.

```bash
MODEL="/mnt/c/Users/your-name/Models/model.gguf"
ls -lh "$MODEL"
findmnt -T "$MODEL" -n -o FSTYPE
findmnt -T "$HOME" -n -o FSTYPE
df -h "$HOME"
free -h
nvidia-smi
```

If both folders use the same file system, this experiment has little to say about your choice. If the extra space matters, keep a single verified copy. For a native Windows user the simplest first step is still the desktop installer. Microsoft's [WSL storage guide](https://learn.microsoft.com/en-us/windows/wsl/filesystems) explains the cost of crossing between file systems.

The WSL guest reported **15.18 GiB** of memory in this experiment. The Windows host had 32 GB installed. The default WSL2 [memory limit](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) is half of host memory. `swap=8GB` would allocate disk-backed swap for the virtual machine. It would add neither GPU memory nor physical RAM. These trials left Windows, WSL and swap settings unchanged.
