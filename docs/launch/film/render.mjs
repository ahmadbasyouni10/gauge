// Renders docs/launch/film to numbered pictures. Build the desktop interface first.
//   node docs/launch/film/render.mjs out-folder [--from 0] [--to 49] [--fps 60] [--scale 1] [--still 12.5]
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [,, out,...rest] = process.argv
const option = (name,value) => rest.includes('--'+name) ? Number(rest[rest.indexOf('--'+name)+1]) : value
const fps = option('fps',60), scale = option('scale',1), still = option('still',-1)
const desktop = fileURLToPath(new URL('../../../desktop/',import.meta.url))
const { chromium } = createRequire(process.env.GAUGE_MODULES ?? desktop)('playwright')
const types = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2'}
const server = createServer(async (request,response) => {
  try {
    const path = new URL(request.url,'http://x').pathname
    let file = path === '/' ? new URL('film.html',import.meta.url) : path.startsWith('/film/') ? new URL(path.slice(6),import.meta.url)
      : path.startsWith('/demo/') ? resolve(desktop,path.slice(1)) : resolve(desktop,'dist',path === '/app' ? 'index.html' : path.slice(1))
    let body = await readFile(file)
    if (path === '/app') body = String(body).replace('src="app.js"','src="/demo/bridge.js"').replace('</head>','<style>body > form { display: none !important }</style></head>')
    response.writeHead(200,{'content-type':types[extname(String(file))] ?? 'text/html'}).end(body)
  } catch { response.writeHead(404).end() }
}).listen(0,'127.0.0.1')
await new Promise(done => server.once('listening',done))
await mkdir(out,{recursive:true})
const browser = await chromium.launch({channel:process.env.GAUGE_BROWSER,args:['--force-color-profile=srgb']})
const page = await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:scale,timezoneId:'America/New_York',locale:'en-US'})
page.on('pageerror',e => { console.error(e.stack); process.exitCode = 1 })
const start = new Date('2026-12-21T21:00:00-05:00')
await page.clock.install({time:start})
await page.goto(`http://127.0.0.1:${server.address().port}/`)
await page.waitForFunction(() => window.film && [...document.querySelectorAll('iframe')].every(f => f.contentDocument?.querySelector('.decision')),null,{polling:100})
await page.evaluate(() => document.getElementById('light').contentDocument.documentElement.setAttribute('data-theme','light'))
await page.clock.pauseAt(new Date(start.getTime()+20000))
const shot = await page.context().newCDPSession(page)
const duration = await page.evaluate(() => window.film.duration)
const from = option('from',0), to = Math.min(option('to',duration),duration)
let clock = 0
for (let n = 0; n < Math.round((still >= 0 ? still+1/fps : to)*fps); n++) {
  const t = n/fps, ms = Math.round((n+1)*1000/fps)
  await page.clock.runFor(ms-clock)
  // Transitions run on the browser's own clock. Hold each one and move it by hand.
  await page.evaluate(([t,step]) => {
    window.film.frame(t)
    const held = window.held ??= new Map()
    for (const d of [document,...[...document.querySelectorAll('iframe')].map(f => f.contentDocument)]) {
      for (const a of d.getAnimations({subtree:true})) {
        if (!held.has(a)) { a.pause(); held.set(a,0); a.currentTime = 0; continue }
        const now = held.get(a)+step, end = a.effect.getComputedTiming().endTime
        held.set(a,now)
        if (now >= end) { a.finish(); held.delete(a) } else a.currentTime = now
      }
    }
  },[t,ms-clock])
  clock = ms
  if (still >= 0 ? n === Math.round(still*fps) : t >= from) {
    const {data} = await shot.send('Page.captureScreenshot',{format:'jpeg',quality:97,captureBeyondViewport:false})
    await writeFile(resolve(out,still >= 0 ? `still-${still}.jpg` : `${String(n).padStart(5,'0')}.jpg`),Buffer.from(data,'base64'))
  }
  if (n%300 === 0) console.log(t.toFixed(1)+' s')
}
await browser.close()
server.close()
