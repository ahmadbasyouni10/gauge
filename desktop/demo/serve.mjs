// Serves the built interface with sample data. Run `pnpm run demo`.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const demo = fileURLToPath(new URL('.', import.meta.url))
const types = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json',
  '.svg':'image/svg+xml','.woff2':'font/woff2'}
const port = Number(process.env.PORT ?? 4320)

createServer(async (request,response) => {
  try {
    const path = normalize(decodeURIComponent(new URL(request.url,'http://localhost').pathname)).replaceAll(sep,'/')
    const file = path === '/' ? join(dist,'index.html')
      : ['/demo/bridge.js','/demo/sample.json'].includes(path) ? join(demo,path.slice(6)) : join(dist,path)
    if (!file.startsWith(dist) && !file.startsWith(demo)) throw new Error('Outside the demo')
    let body = await readFile(file)
    if (path === '/') body = String(body).replace('src="app.js"','src="/demo/bridge.js"')
    response.writeHead(200,{'content-type':types[extname(file)] ?? 'application/octet-stream','cache-control':'no-store'}).end(body)
  } catch { response.writeHead(404).end('Not found') }
}).listen(port,'127.0.0.1',() => console.log(`Gauge with sample data: http://localhost:${port}`))
