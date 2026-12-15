"""Watch a single seek in the actual WebKitGTK window, including its compositor."""
import json
import sys
from pathlib import Path

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, Gtk, WebKit2

root = Path(__file__).resolve().parents[2]
dist = root / "desktop/dist"
run = json.loads((root / "docs/research/energy.json").read_text())["trials"][1]
trace = run["trace"]
seeks = [0, trace["doneMs"], 0, trace["doneMs"]]
results = []

# Use the production replay, CSS, liquid solver and recorded trial. Do not check
# canvas.readPixels. On WebKitGTK 2.52.6 that sees a newer frame than the user.
page = """
<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="styles.css">
<link rel="stylesheet" href="machine.css">
<link rel="stylesheet" href="playback.css">
<main class="frame" id="workspace"></main>
<script type="module">
import {Playback, replayView} from './playback.js'
const r = TRIAL
const host = document.querySelector('main')
host.innerHTML = replayView(r, r.trace, false)
const player = new Playback(host, r, r.trace)
const rail = document.querySelector('#playhead')
const canvas = document.querySelector('#video .medium')
window.seek = async ms => {
  rail.value = ms
  rail.dispatchEvent(new Event('input'))
  await document.fonts.ready
  while (canvas.dataset.renderer === 'webgl2' && !canvas.dataset.plate) {
    await new Promise(requestAnimationFrame)
  }
  const {x,y,width,height} = canvas.getBoundingClientRect()
  setTimeout(() => document.title = JSON.stringify([
    ms, canvas.dataset.renderer, x+width/2, y, height,
  ]), 250)
}
window.seek(0)
</script>
""".replace("TRIAL", json.dumps(run).replace("<", "\\u003c"))


def measure(view, _):
    title = view.get_title() or ""
    if not title.startswith("["):
        return
    ms, engine, x, y, height = json.loads(title)
    if engine != "webgl2" or ms != seeks[len(results)] or height < 100:
        print("Unexpected rendering path or sample", title)
        Gtk.main_quit()
        return
    # The center is clear of the chassis bevels. Copper has a red component
    # well above blue, unlike the neutral graphite of the uncovered metal.
    pixels = Gdk.pixbuf_get_from_window(view.get_window(), round(x), round(y), 1, round(height))
    rgb = pixels.get_pixels()
    stride = pixels.get_rowstride()
    fraction = sum(rgb[i] > rgb[i+2]+45 for i in range(0, len(rgb), stride))/pixels.get_height()
    sample = trace["samples"][-1 if ms else 0]
    expected = sample["vramUsed"]/trace["vramTotal"]
    print(f"Seek {ms} ms. Measured {expected:.1%}, drawn {fraction:.1%}", flush=True)
    if abs(fraction-expected) > .04:  # Allow the meniscus and antialiased edge.
        Gtk.main_quit()
        return
    results.append(ms)
    if len(results) == len(seeks):
        Gtk.main_quit()
    else:
        view.evaluate_javascript(f"window.seek({seeks[len(results)]})", -1, None, None, None)


window = Gtk.Window()
window.set_default_size(1220, 820)
web = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
web.get_settings().set_allow_file_access_from_file_urls(True)
window.add(web)
web.connect("notify::title", measure)
window.show_all()
web.load_html(page, (dist / "index.html").as_uri())
Gtk.main()
sys.exit(0 if results == seeks else 1)
