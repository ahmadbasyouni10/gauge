# Local hardware snapshots

Call `gauge_sensors::sample(&model_directory)` on a worker thread. The result includes a Unix timestamp in milliseconds taken at the end of the read. Use one snapshot to make a recommendation and refresh it before starting a download or test. The call only reads counters and process names. It never starts a model.

## Interpreting a snapshot

All capacities are bytes. A missing optional counter is `null` in JSON unless marked as omitted below. A reported zero remains zero. If the OS cannot identify the CPU or report RAM, the required fields use an empty CPU label or zero total RAM. A zero thread count means the process could not query parallelism.

- RAM starts with physical availability from `sysinfo`. WSL exposes the Linux VM. On Linux, [cgroup hard limits](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files) also constrain total RAM and available headroom. A parent group can be tighter than a child. The calculation makes no allowance for reclaiming charged cache or using swap.
- Disk space comes from `GetDiskFreeSpaceExW` on Windows or `statvfs` on Unix. For a new directory the probe uses the nearest existing directory on the path. An unreadable or broken path can leave space unknown.
- Read each GPU independently. An index distinguishes entries in one snapshot. The runtime may enumerate them in another order. The backend is a candidate family. Check runtime support separately.
- `appsKnown` means the scan finished and yielded at least one usable process name. With `appsKnown: true`, an empty `apps` list means no recognized classes were visible. Older snapshots and failed scans default to unknown. An interrupted scan can still contain hints, including a game that blocks a test. Categories such as music and editor indicate a running process. They say nothing about playback, open files or focus.
- `busy` is true for recognized game executables or any device reporting at least 70% GPU utilization. Other app classes are hints only. A quiet launcher alone does not imply a running game. This check can miss games, particularly across a VM boundary. Process paths, names, command lines and window titles are absent from the result.

## GPU sources

| Source | What the snapshot can tell you |
| --- | --- |
| Windows and Linux NVIDIA | NVML reports total, free and used independently. Reserved memory can leave a gap. Fan speed is the driver's percentage for fan 0. The temperature limit is hardware slowdown. Old or unavailable libraries can fall back to an absolute-path `nvidia-smi` query with a three-second timeout. Its memory fields have MiB precision. Failed lookups wait ten seconds before retrying. No historical counter is reused. |
| Windows DXGI | Dedicated capacity and, where supported, adapter-wide PDH dedicated usage. Free is their difference. [DXGI process usage](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_4/ns-dxgi1_4-dxgi_query_video_memory_info) would only cover this application. Shared system memory is excluded. |
| Linux DRM | Device-local counters where the driver exposes them. Free is reported [VRAM capacity minus usage](https://docs.kernel.org/gpu/amdgpu/driver-misc.html#gpu-memory-usage-information). The [hardware monitor](https://docs.kernel.org/gpu/amdgpu/thermal.html#hwmon-interfaces) supplies temperature, critical temperature, power and fan RPM as a percentage of maximum RPM. APU power can include the CPU. |
| macOS Metal | Metal enumerates devices and reports [unified memory](https://developer.apple.com/documentation/metal/mtldevice/hasunifiedmemory). On Apple silicon use available RAM once. Per-device free, used and total remain unknown. |

### NVIDIA energy and heat

On Windows and Linux, `Gpu::total_energy_mj` holds the [NVML energy counter](https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlDeviceQueries.html) for the whole GPU since the last driver reload. It stays in memory and never enters JSON. A difference includes all work on that GPU. Discard the interval if the counter goes backwards or the device changes.

`hwThermalSlowdown` and `swThermalSlowdown` report the [thermal clock events](https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlClocksEventReasons.html) active at the instant of the read. A supported flag can be true or false. Missing or unsupported flags are omitted. A sample can miss a short slowdown between reads. The command fallback supplies none of these three readings.

## Checking the crate

From this directory run `cargo test` for fixtures. Run `cargo run --release --example snapshot -- <model-directory>` for local JSON. Run `cargo test --release live_snapshot -- --ignored --nocapture` to measure the first call and ten subsequent calls. These timings cover sensor polling only.

On a machine with an NVIDIA card and an AMD integrated GPU, expect two Windows entries with independent memory readings. WSL may expose only the NVIDIA card. A CPU-only system can return an empty GPU list. A supported driver can still omit temperature, fan speed, power or memory counters.
