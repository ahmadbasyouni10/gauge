// Builds docs/CODE-TOUR.html from steps.mjs and one pinned commit.
//   node docs/tour/build.mjs                 write the page
//   node docs/tour/build.mjs --check         compare it with the commit it links to
//   node docs/tour/build.mjs --check --online   also ask GitHub for every linked file
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { layers, order, steps, words } from './steps.mjs'

const root = fileURLToPath(new URL('../../',import.meta.url))
const pin = readFileSync(new URL('pin.txt',import.meta.url),'utf8').trim()
assert.match(pin,/^[0-9a-f]{40}$/)
if (process.argv.includes('--pin')) { console.log(pin); process.exit() }
const github = `https://github.com/ahmadbasyouni10/gauge/blob/${pin}/`
const files = new Map()
const read = path => {
  if (!files.has(path)) files.set(path,execFileSync('git',['show',`${pin}:${path}`],{cwd:root,encoding:'utf8',maxBuffer:1e8}).replaceAll('\r\n','\n').split('\n'))
  return files.get(path)
}
const esc = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')

function cut([path,from,to,offset = 0]) {
  const lines = read(path), hits = lines.flatMap((line,i) => line.includes(from) ? [i] : [])
  assert.equal(hits.length,1,`${path} has “${from}” ${hits.length} times`)
  const start = hits[0]+offset
  const length = typeof to === 'number' ? to : lines.slice(start,start+30).findIndex(line => line.includes(to))+1
  assert(length > 0,`“${to}” is missing after ${path}:${start+1}`)
  const code = lines.slice(start,start+length)
  const indent = Math.min(...code.filter(line => line.trim()).map(line => line.match(/^ */)[0].length))
  return {path, first:start+1, last:start+length, code:code.map(line => line.slice(indent)).join('\n')}
}

const keywords = new Set(`as async await break case const continue crate default do else ensure enum export false fn for from function if impl import in interface let loop match mod move mut null pub return self Self static struct super switch throw true try type undefined use void while`.split(' '))
const token = /(\/\/.*$|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'(?!\w)|`(?:[^`\\]|\\.)*`)|(\b\d[\d_]*(?:\.\d+)?\b)|([A-Za-z_][\w]*!?)|([\s\S])/gm
const colour = code => [...code.matchAll(token)].map(([all,comment,string,number,word]) =>
  comment ? `<i>${esc(comment)}</i>` : string ? `<q>${esc(string)}</q>` : number ? `<u>${esc(number)}</u>` :
  word && keywords.has(word) ? `<b>${esc(word)}</b>` : esc(all)).join('')

const links = new Set()
const link = (path,first,last) => {
  const url = github+path+(first ? `#L${first}${last > first ? `-L${last}` : ''}` : '')
  links.add(path)
  return url
}
const panel = spec => {
  const {path,first,last,code} = cut(spec)
  return `<figure class="code"><figcaption><span>${path}</span><a href="${link(path,first,last)}">${last > first ? `Lines ${first}–${last}` : `Line ${first}`} on GitHub</a></figcaption><pre tabindex="0"><code>${colour(code)}</code></pre></figure>`
}
// GitHub’s own rule for heading anchors.
const anchor = heading => heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,'').replaceAll(' ','-')
const headings = read('docs/DECISIONS.md').filter(line => line.startsWith('## ')).map(line => line.slice(3))
const decision = title => {
  const found = headings.filter(heading => heading === title || heading.startsWith(title+' · '))
  assert.equal(found.length,1,`DECISIONS.md has no single “${title}”`)
  links.add('docs/DECISIONS.md')
  return `<a href="${github}docs/DECISIONS.md#${anchor(found[0])}">${esc(title)}</a>`
}

const article = (step,i) => `<article id="${step.id}" data-layer="${step.layer}">
  <p class="where"><span class="dot"></span>${layers[step.layer][0]}<span>${i+1} of ${steps.length}</span></p>
  <h3>${step.title}</h3>
  <p>${step.does}</p>
  ${panel(step.code)}${step.also ? panel(step.also) : ''}
  <div class="notes"><section><h4>${step.compare[0]}, coming from Python or Go</h4><p>${step.compare[1]}</p></section>
  <section><h4>Why it works this way</h4><p>${step.why[1]}</p><p>${decision(step.why[0])}</p></section></div>
</article>`

const ids = layer => steps.map((s,i) => s.layer === layer ? `<a href="#${s.id}" data-to="${s.id}" aria-label="Step ${i+1}, ${esc(s.title)}">${i+1}</a>` : '').join('')
const box = (layer,note) => `<div class="box" data-layer="${layer}"><h3>${layers[layer][0]}</h3><small>${layers[layer][1]}</small><p>${note}</p><nav aria-label="Steps in ${layers[layer][0]}">${ids(layer)}</nav></div>`
const wire = (there,back,side='') => `<div class="wire ${side}"><span>${there}</span><i aria-hidden="true"></i>${back ? `<span>${back}</span>` : ''}</div>`

for (const [path] of order) read(path)
const page = readFileSync(new URL('page.html',import.meta.url),'utf8').replaceAll('\r\n','\n')
const font = readFileSync(new URL('../../web/inter.woff2',import.meta.url)).toString('base64')
const parts = {
  font, pin:pin.slice(0,7), commit:`https://github.com/ahmadbasyouni10/gauge/tree/${pin}`,
  map:`<div class="map">${box('window','Draws the screens and hears your clicks.')}${wire('start, stop','status, 4 times a second','down')}${box('bridge','Turns a call from the page into a checked Rust function.')}${wire('one offer','one status','offer')}${box('engine','Reads the hardware, checks the files, runs the test, grades the answers and decides the verdict. One thread per test.')}${wire('a question','tokens','a')}${box('server','Loads the model on your graphics card and writes the replies.')}${wire('model files','the result','b')}${box('disk','Models by fingerprint. Every result in one database.')}</div>`,
  rail:steps.map((s,i) => `<li data-layer="${s.layer}"><a href="#${s.id}" data-to="${s.id}"><span>${i+1}</span>${s.title}</a></li>`).join(''),
  steps:steps.map(article).join('\n'), count:String(steps.length),
  words:words.map(([lang,...cells]) => `<tr><td>${lang}</td>${cells.map((c,i) => i ? `<td>${c}</td>` : `<th scope="row">${c}</th>`).join('')}</tr>`).join('\n'),
  order:order.map(([path,note]) => `<li><a href="${link(path)}">${path}</a><span>${read(path).length-1} lines</span><p>${note}</p></li>`).join('\n'),
}
const html = page.replace(/\{\{(\w+)\}\}/g,(_,name) => { assert(name in parts,name); return parts[name] })
const target = new URL('../CODE-TOUR.html',import.meta.url)
if (!process.argv.includes('--check')) writeFileSync(target,html)
else {
  assert.equal(readFileSync(target,'utf8').replaceAll('\r\n','\n'),html,'Run node docs/tour/build.mjs and commit the page.')
  assert.doesNotMatch(html,/<(?:script|link|img)[^>]+(?:src|href)="http/,'The page must work offline.')
  console.log(`${steps.length} steps, ${(html.match(/class="code"/g) ?? []).length} snippets and ${links.size} files match ${pin.slice(0,7)}.`)
}
if (process.argv.includes('--online')) {
  for (const path of links) {
    const reply = await fetch(`https://raw.githubusercontent.com/ahmadbasyouni10/gauge/${pin}/${path}`)
    assert.equal(reply.status,200,path)
    assert.equal((await reply.text()).replaceAll('\r\n','\n'),read(path).join('\n'),`${path} differs on GitHub`)
  }
  console.log(`GitHub serves the same ${links.size} files.`)
}
