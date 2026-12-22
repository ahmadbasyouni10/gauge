# Review Gauge screens offline

Build with Node 24.2 or later from the repository root. Supply two trusted, completed Edge capture folders. The last path must be new or empty, with an existing parent. Paths may be relative or absolute.

```sh
node docs/review/build.mjs ../edge-shots ../profiles ../screen-review
node docs/review/check.mjs ../edge-shots ../profiles ../screen-review
```

Open `index.html` directly. Keep `captures/` and the Inter license beside it when moving the folder. The builder uses Node built-ins. The check uses the desktop Playwright installation and runs offline with GPU acceleration disabled. It defaults to Edge on Windows and Playwright Chromium elsewhere. Set `GAUGE_BROWSER=msedge` for an installed Edge channel. Pass a fourth, new directory to the check to save review screenshots.

**Find a screen** filters by screen, state or file. Use the arrow keys on the state list. Previous and Next keep that state across screens. **Extra captures** includes other sizes, test conditions and simulated computers. **Full size** opens the original pixels. Tab to the image to scroll it with the keyboard. Escape closes a dialog. Browser history and fragments such as `#home/first` and `#extra/amd-live` reopen a selection.

## What the images establish

[The state map](states.mjs) describes each screen in the app. Direct captures show a specific state. Shared captures show a common view or an access step and cannot establish a separate state. N/A entries have a reason and no image. [Other captures](captures.mjs) are outside the state matrix.

All screenshots show the running front end in Edge with a [test bridge](../../desktop/spec/browser.mjs). The [profile runner](../../desktop/spec/profiles.mjs) supplies simulated computers. Even a screen labelled Live, a replay or a saved result illustrates a fixture. These images cannot verify a native installation, a hardware reading or a completed test. “PNG modified” uses the original input file’s UTC modification time. Editing or copying a file can change it. The builder cannot authenticate the pixels or infer which revision produced them.

## Recreate the inputs

Use a clean destination for each capture run. With the desktop dependencies, Edge and the Rust toolchain available, run these commands from the repository root in PowerShell 7.4 or newer. Keep the generated files outside the checkout.

```powershell
$env:GAUGE_BROWSER = 'msedge'
$env:GAUGE_HARDWARE_RENDER = ''
$env:GAUGE_SHOTS = [IO.Path]::GetFullPath((Join-Path $PWD '../edge-shots'))
pnpm --dir desktop build
node --test --test-concurrency=2 'desktop/spec/*.spec.mjs'
cargo run --locked --manifest-path native/Cargo.toml --example simulate -- hot nvidia-8 nvidia-24 amd intel cpu apple-8 apple-128 low missing offline > ../profiles.json
node desktop/spec/profiles.mjs ../profiles.json ../profiles
```

Review the inputs before distributing a gallery. Only declared direct-child PNGs are read. Keep input folders still during the build. Paths with links, hard-linked images, metadata-bearing PNGs and partial or corrupt files fail validation. Limits are 600 images, 4 MiB each, 128 MiB total, 8 million pixels per image and 8,192 pixels per side. The check compares image bytes, timestamps, descriptions and routes, then tests keyboard use, a 320 px viewport, forced colors, a broken link and a missing image.

## A reader tried the guide

On 16 December 2026 a fresh reviewer opened [Inside Gauge](../../Inside-Will-It-Cook.html) from a local file in Edge with external requests blocked. The reviewer had the product rules, no project code or prior discussion. They followed the 23 steps from a test to a verdict, the eight steps from sensor to display and the source checks. They distinguished the locked worker from the window, writing time from grading time, and the last observed temperature from an interpolation.

Using only [First edits → File identity](../../Inside-Will-It-Cook.html#review/2), the reviewer applied an extra-shard check at the correct line of `native/src/history.rs` in an isolated checkout. I checked the diff independently. The only change added a second hash to a one-part import and asserted that the importer rejected it. `cargo test --manifest-path native/Cargo.toml archive_import` exercised that test successfully. I left the exercise out of the main checkout so a new reader can still make it.

Two points of friction changed the guide. The indentation of code next to an edit is now exact. I tried the formatted insertion a second time, including `cargo fmt --manifest-path native/Cargo.toml --all -- --check`. The preview checks those original lines against the files, including leading spaces. The walkthrough’s synthetic failure used to share a page with a real writing rate. The reading now appears only with [the actual replay](../../Inside-Will-It-Cook.html#concepts/replay). The final test step ends with the synthetic outcome.
