# Sources and notices

Gauge's own code is covered by the [project license](LICENSE). The following files carry third-party material.

## Desktop and command line

The desktop embeds [Inter](web/inter.woff2) by The Inter Project Authors with its [SIL Open Font License 1.1](web/Inter-LICENSE.txt). Both the desktop and the CLI use [X-ray bindings](native/xray/src/abi.rs) generated from [llama.cpp b13171](https://github.com/ggml-org/llama.cpp/tree/88405c1afe4557e6e90e078650d94d61a3a568aa) under the [ggml authors’ MIT license](native/xray/LICENSE-llama.cpp).

The Debian package collects these notices and the Gauge license in `/usr/share/doc/gauge-desktop/copyright`. The Mac app keeps them in `Gauge.app/Contents/Resources`.

The [Windows build script](packaging/windows/build-cpu.ps1) compiles a statically linked CPU server from the same llama.cpp revision. Packages that include this server install `llama-LICENSE.txt` and `llama-NOTICES.txt` beside the Gauge executables. Keep both files with the server when redistributing it.

## Dashboard and offline reports

| File | Source | Notice |
| --- | --- | --- |
| [inter.woff2](web/inter.woff2) | [Inter](https://github.com/rsms/inter), The Inter Project Authors | [SIL Open Font License 1.1](web/Inter-LICENSE.txt) |
| [icons.mjs](web/icons.mjs) | SVG paths from [Lucide](https://github.com/lucide-icons/lucide), including portions of [Feather](https://github.com/feathericons/feather) | [ISC and MIT notices](web/Lucide-LICENSE.txt) |

The [report builder](server/report.mjs) embeds the assets and license texts. Expand **Software licenses** below the footer to read them offline. Keep these notices with redistributed copies.

## Benchmark examples

The [coding studies](coding/README.md) include task source and model-generated edits to the [Gauge fixtures](coding/tasks/README.md). The edits are evidence for the recorded tests and include failing solutions. Review any generated code before reuse.

The [Qwen4 manifest](qwen4/files.json) records an external model repository, revision, filenames, sizes and hashes. Gauge does not distribute model weights. Check each publisher's license before downloading or redistributing weights. Optional runtimes and coding clients have their own licenses.

## llama.cpp workflow excerpt

The [proposed benchmark test](docs/llama-bench-depth.patch) includes context from the [llama.cpp CPU workflow](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/.github/workflows/build-cpu.yml). The [upstream license](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/LICENSE) applies to that context.

> MIT License
>
> Copyright (c) 2023-2026 The ggml authors
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.
