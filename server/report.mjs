import { readFile, writeFile, stat } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { validateTrials } from '../web/coding-data.mjs'
import { validate } from '../web/data.mjs'

const read = (name) => readFile(new URL('../web/' + name, import.meta.url))
const dataURL = async (name, type) => `data:${type};base64,${(await read(name)).toString('base64')}`
const {
  values,
  positionals: [input, output, ...extra],
} = parseArgs({
  options: {
    study: { type: 'string' },
    coding: { type: 'boolean' },
    guide: { type: 'boolean' },
    home: { type: 'boolean' },
    compare: { type: 'boolean' },
  },
  allowPositionals: true,
})
if (!input || !output || !/\.html?$/i.test(output))
  throw Error('Use node server/report.mjs run.json output.html [--study coding.json] [more-runs.json]')
if (
  values.compare &&
  (!extra.length || extra.length > 59 || values.study || values.coding || values.home || values.guide)
)
  throw Error('Use --compare with two to sixty runs and no other opening view.')
if ([input, ...extra, values.study].some((file) => file && resolve(file) === resolve(output)))
  throw Error('Choose a separate HTML output.')
let study = ''
if (values.study) {
  const info = await stat(values.study)
  if (!info.isFile() || info.size > 8000000) throw Error('Choose a coding report up to 8 MB.')
  const data = validateTrials(JSON.parse((await readFile(values.study, 'utf8')).replace(/^\uFEFF/, '')))
  study =
    '<script id="study" type="application/json">' +
    JSON.stringify(data).replaceAll('<', '\\u003c') +
    '</script>'
}
const readRun = async (file) =>
  validate(JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')))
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
const licenses = await Promise.all(
  [
    ['Gauge', '../LICENSE'],
    ['Inter', 'Inter-LICENSE.txt'],
    ['Lucide and Feather', 'Lucide-LICENSE.txt'],
  ].map(async ([name, path]) => {
    const text = (await read(path)).toString().replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    return `<h3>${name}</h3><pre>${text}</pre>`
  }),
)
const html = (await read('index.html'))
  .toString()
  .replace(
    '<body>',
    values.compare
      ? '<body data-initial="compare">'
      : values.coding || values.study
        ? '<body data-initial="coding">'
        : values.guide
          ? '<body data-initial="guide">'
          : values.home
            ? '<body data-initial="home">'
            : '<body data-initial="overview">',
  )
  .replace('/mark.svg', await dataURL('mark.svg', 'image/svg+xml'))
  .replace(
    '</footer>',
    () =>
      `</footer><details style="width:var(--measure);margin:auto"><summary>Software licenses</summary>${licenses.join('\n')}</details>`,
  )
  .replace('<link rel="stylesheet" href="workspace.css" />', '')
  .replace('<link rel="stylesheet" href="catalog.css" />', '')
  .replace('<link rel="stylesheet" href="trials.css" />', '')
  .replace(
    /<link rel="stylesheet"[^>]*>/,
    '<style>' +
      css +
      '\n' +
      (await read('workspace.css')).toString() +
      '\n' +
      (await read('catalog.css')).toString() +
      '\n' +
      (await read('trials.css')).toString() +
      '</style>',
  )
  .replace(
    /<script type="module".*<\/script>/,
    () =>
      `<script id="snapshot" type="application/json">${json}</script>${study}<script type="module">${app}</script>`,
  )
await writeFile(output, html)
