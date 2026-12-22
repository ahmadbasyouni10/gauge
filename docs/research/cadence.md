# Can I move the slider without a hitch?

[Intervals and capture metadata](cadence-3060.json) · [Recording protocol](motion-protocol.md) · [Installed probe](../../desktop/src/display.ts)

On 15 December 2026 the installed Windows desktop sustained 165 animation callbacks per second in Live view on an RTX 3060. A different test of the slider exposed two very visible pauses. A high average missed both.

## Installed window, idle

At 06:15:02.837 UTC, the desktop was focused with both WebGL2 vessels on the NVIDIA D3D11 device, 1220 × 820 CSS pixels, device scale 1, motion enabled. After a three-second settle, 1,650 intervals in 10,000.1 ms gave **164.998 callbacks/s**. The median and 95th percentile were 6.1 ms. The 99th percentile and longest were 6.2 ms. Six sensor readings appeared. No interval exceeded 25 ms. This was a live session without an inference job. The JSON identifies the installer by SHA-256.

A second installation at [af95730](https://github.com/ahmadbasyouni10/gauge/tree/af95730) included the spray fix and fresh placement request. At 06:40:22.069 UTC it recorded 1,650 intervals over 10,003.024 ms, **164.950 callbacks/s**, six distinct readings, 6.1 ms median and p95, 6.2 ms p99 and 10.724 ms maximum. The second trace preserves 0.001 ms resolution. Neither trial lost focus.

Run the installed `gauge-desktop.exe --measure-display` with `GAUGE_HOME` set to an existing, isolated profile directory and `GAUGE_REPORT` set to a fresh JSON path in a writable directory. Use absolute paths for both. Keep the window focused and unobstructed until it exits. Keyboard, pointer, focus, visibility, sensor and graphics failures invalidate the test. This mode uses the regular inspector and measures `requestAnimationFrame`. A callback does not certify a unique frame reached the display. At rest the liquid can stop consuming draw calls.

## Slider, separate process

The [pointer driver](../../desktop/spec/motion.mjs) used the compiled UI in Edge 159.0.4402.55, 1440 × 900, hardware WebGL2, and one saved Qwen3 Coder 30B placement estimate. The quote used actual memory readings at 05:28:23 UTC. No model was run for these sweeps. These timings exclude screen recording.

| Start UTC | Overlay | Window | Idle callbacks/s | Drag callbacks/s | Settle callbacks/s | Drag p95 / p99 ms | Worst ms | >25 / >50 ms |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 06:15:28 | Browser default | Headless | 165.005 | 155.813 | 164.998 | 6.1 / 6.2 | 163.6 | 2 / 2 |
| 06:26:11 | Browser default | Headless | 165.004 | 155.875 | 164.998 | 6.2 / 6.2 | 169.6 | 2 / 2 |
| 06:30:49 | CPU hint | Headless | 165.005 | 164.425 | 165.000 | 6.2 / 6.2 | 18.2 | 0 / 0 |
| 06:31:20 | CPU hint | Visible | 165.005 | 164.615 | 164.998 | 6.1 / 6.2 | 18.2 | 0 / 0 |

The saved intervals use the browser clock’s 0.1 ms precision. Percentiles use the nearest rank. The longest idle or settle interval across the four samples was 6.3 ms.

Turning off only the particle overlay removed the long pauses in a short diagnostic. Replacing the radial fill with a linear gradient left one long pause. Giving only the small 2D overlay the `willReadFrequently` hint retained the droplet shape and cleared both pauses in the two full retests. This encourages a software backing store. The GPU still shades both main surfaces. These observations isolate a useful change on this driver. They do not identify a particular shader compilation or establish timings on other systems.

Measure the [effect on model generation](observer.md) independently. The GPU-intensive inspector is closed during that test.

## First crossing of the memory limit

In a later review on the same PC, the new dashed limit mark and the disabled action coincided with a hitch. [The seven recordings](cadence-limits.json) use the same pointer driver, browser version, WebGL2 path, display size, profile and solver settings. The last four used a flat two-color line and a solid disabled button. Each drag produced 121 or 122 layer changes including reversals. No test ran the model.

| Start UTC on 15 Dec | Theme | Idle callbacks/s | Drag callbacks/s | Settle callbacks/s | Drag p95 / p99 ms | Worst ms | >25 / >50 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16:18:55 | dark | 165.004 | 164.231 | 164.996 | 6.1 / 6.2 | 30.3 | 1 / 0 |
| 16:19:59 | dark | 165.005 | 164.228 | 165.000 | 6.1 / 6.2 | 30.3 | 1 / 0 |
| 16:20:27 | light | 165.006 | 164.227 | 164.998 | 6.1 / 6.2 | 30.3 | 1 / 0 |
| 16:26:50 | dark | 165.005 | 165.003 | 165.000 | 6.1 / 6.2 | 6.2 | 0 / 0 |
| 16:27:18 | light | 165.004 | 165.001 | 164.998 | 6.1 / 6.2 | 6.2 | 0 / 0 |
| 16:27:46 | dark | 165.005 | 164.999 | 165.001 | 6.1 / 6.2 | 6.3 | 0 / 0 |
| 17:00:02 | dark | 165.005 | 165.001 | 165.000 | 6.1 / 6.2 | 6.2 | 0 / 0 |

The first three slow frames ended 673 to 679 ms into the drag, when the selected split had crossed into the over-budget range. In shorter diagnostic sweeps, turning off the canvas drawing entirely left a 30.3 ms stall. Removing the shadow alone gave a maximum of 18.2 ms. Changing only the disabled button to a solid fill gave 18.3 ms. Together they gave 6.2 ms. The final runs above repeated the full protocol with the diagnostic overrides removed. This is evidence for the CSS change in Edge on this machine. It does not isolate a driver implementation detail.

## The redesigned window, 22 December

[All intervals](cadence-0.4.json) · [Build source](https://github.com/ahmadbasyouni10/gauge/tree/7c42a951ebb638a7001dc4a31d6acdb0edc73d82)

Machine now draws both vessels in 2D. It no longer needs WebGL.

| What | Where | Callbacks/s | p95 / p99 ms | Worst ms | >25 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Live view, idle | Installed Ubuntu app, software rendering | 61.7 | 17 / 18 | 24 | 0 |
| Preview, idle | Edge 159 on Windows, two runs | 165.0 | 6.2 / 6.2 | 6.3 | 0 |
| Slider drag | Edge 159 on Windows, two runs | 164.8 | 6.2 / 6.2 | 12.1 | 0 |
| Settling | Edge 159 on Windows, two runs | 165.0 | 6.2 / 6.2 | 6.3 | 0 |

WebKitGTK runs its animation clock near 60 a second and rounds to whole milliseconds, so 61.7 is its ceiling on that display. Edge ran headless with GPU rendering on. The unsigned Windows app itself could not open on this PC, so its own frame rate is still unmeasured for this design.
