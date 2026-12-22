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

# Use the production replay, CSS, liquid solver and recorded trial. Do not read
# the canvas back. On WebKitGTK 2.52.6 that sees a newer frame than the user.
page = """
<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="styles.css">
<link rel="stylesheet" href="home.css">
<link rel="stylesheet" href="machine.css">
<link rel="stylesheet" href="playback.css">
<main class="frame" id="workspace"></main>
<script type="module">
import {Playback, replayView} from './playback.js'
import {rest} from './meter.js'
import {bodies} from './solid.js'
const r = TRIAL
const host = document.querySelector('main')
host.innerHTML = replayView(r, r.trace, false)
const player = new Playback(host, r, r.trace)
const rail = document.querySelector('#playhead')
const canvas = document.querySelector('#video .assembly canvas')
window.seek = async ms => {
  rail.value = ms
  rail.dispatchEvent(new Event('input'))
  await document.fonts.ready
  // The page slides in once. Measure where it comes to rest.
  await Promise.all(host.firstElementChild.getAnimations().map(a => a.finished))
  const box = canvas.getBoundingClientRect()
  const {w,h,d,room} = bodies.card, {yaw,pitch} = rest.card
  const scale = Math.min(box.width/room[0],box.height/room[1])
  // One column of the glass between the fans, and the liquid surface seen from above.
  const at = 148-w/2, height = scale*h*Math.cos(pitch)
  const x = box.x+box.width/2+scale*(at*Math.cos(yaw)-d/2*Math.sin(yaw))
  const back = -d/2*Math.cos(yaw)-at*Math.sin(yaw)
  const y = box.y+box.height/2-height/2-scale*back*Math.sin(pitch)
  const surface = scale*d*Math.sin(pitch)/Math.cos(yaw)
  setTimeout(() => document.title = JSON.stringify([ms, x, y, height, surface]), 250)
}
window.seek(0)
</script>
""".replace("TRIAL", json.dumps(run).replace("<", "\\u003c"))


def measure(view, _):
    title = view.get_title() or ""
    if not title.startswith("["):
        return
    ms, x, y, height, surface = json.loads(title)
    if ms != seeks[len(results)] or height < 100:
        print("Unexpected size or sample", title)
        Gtk.main_quit()
        return
    # The liquid is far bluer than the gray part around it. Look for its top
    # edge, since thin line work on the shroud crosses the liquid below.
    pixels = Gdk.pixbuf_get_from_window(view.get_window(), round(x), round(y), 1, round(height))
    rgb = pixels.get_pixels()
    stride = pixels.get_rowstride()
    rows = pixels.get_height()
    top = next((y for y in range(rows) if rgb[y*stride+2] > rgb[y*stride]+30), rows)
    fraction = (rows-top-surface)/rows
    sample = trace["samples"][-1 if ms else 0]
    expected = sample["vramUsed"]/trace["vramTotal"]
    print(f"Seek {ms} ms. Measured {expected:.1%}, drawn {fraction:.1%}", flush=True)
    if abs(fraction-expected) > .04:  # Allow the outline and antialiased edge.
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
