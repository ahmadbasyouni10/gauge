import { readFile, writeFile } from 'node:fs/promises'
import { validate } from '../web/data.mjs'

const read = (name) => readFile(new URL('../web/' + name, import.meta.url))
const dataURL = async (name, type) => `data:${type};base64,${(await read(name)).toString('base64')}`
const [input, output] = process.argv.slice(2)
const readRun = async (file) =>
  validate(JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')))
const extra = process.argv.slice(4).filter((arg) => !['--guide', '--coding'].includes(arg))
const result = await Promise.all([input, ...extra].map(readRun))
const json = JSON.stringify(result).replaceAll('<', '\\u003c')
const css = (await read('style.css'))
  .toString()
  .replace('url(inter.woff2)', 'url(' + (await dataURL('inter.woff2', 'font/woff2')) + ')')
// Reports run over file:// without a module loader or a network connection.
const modules = new Map()
async function inlineModule(name, ancestors = []) {
  if (ancestors.includes(name)) throw Error('Circular report dependency: ' + name)
  if (modules.has(name)) return modules.get(name)
  let source = (await read(name)).toString()
  const imports = /^import\s+(?:\{[^}]*\}|[\w$]+)\s+from\s+['"]\.\/([a-z0-9-]+\.mjs)['"]/gm
  for (const [line, dependency] of source.matchAll(imports)) {
    const child = await inlineModule(dependency, [...ancestors, name])
    source = source.replace(line, () =>
      line.replace(
        './' + dependency,
        'data:text/javascript;base64,' + Buffer.from(child).toString('base64'),
      ),
    )
  }
  modules.set(name, source)
  return source
}
const app = await inlineModule('app.mjs')
const html = (await read('index.html'))
  .toString()
  .replace(
    '<body>',
    process.argv.includes('--coding')
      ? '<body data-initial="coding">'
      : process.argv.includes('--guide')
        ? '<body data-initial="guide">'
        : '<body>',
  )
  .replace('/mark.svg', await dataURL('mark.svg', 'image/svg+xml'))
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + css + '</style>')
  .replace(
    /<script type="module".*<\/script>/,
    () =>
      `<script id="snapshot" type="application/json">${json}</script><script type="module">${app}</script>`,
  )
await writeFile(output, html)
