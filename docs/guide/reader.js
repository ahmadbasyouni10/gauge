const content = document.getElementById('content')
const theme = document.getElementById('theme')
const smallScreen = matchMedia('(max-width: 900px)')
const step = i => String(i + 1).padStart(2, '0')
function setTheme(light) {
  document.documentElement.classList.toggle('light', light)
  theme.title = light ? 'Use dark theme' : 'Use light theme'
  theme.setAttribute('aria-label', theme.title)
  theme.innerHTML = svg(light ? 'moon' : 'sun')
}
setTheme(false)
theme.addEventListener('click', () => setTheme(!document.documentElement.classList.contains('light')))

function snippet({ file, line, code }, exact = false) {
  const last = line + code.split('\n').length - 1
  const lines = last > line ? `L${line}–${last}` : `L${line}`
  // Keep the original indentation beside a proposed edit so the source is copyable.
  const indent = exact ? 0 : Math.min(...code.split('\n').filter(s => s.trim()).map(s => s.match(/^ */)[0].length))
  const text = code.split('\n').map(s=>s.slice(indent)).join('\n')
  return `<figure class="inspect">
    <figcaption class="source">${link(file + '#L' + line, file)}<span>${lines}</span></figcaption>
    <pre>${esc(text).replace(/(?<=[\w)])\.(?=[a-z_])/gi, '<wbr>.')}</pre></figure>`
}

function title(name, copy, actions = '') {
  return `<div class="title"><div><h1>${name}</h1><p>${copy}</p></div>${actions}</div>`
}

function pager(group, index, size, end) {
  const previous = index === 0 ? '#system' : `#${group}/${index-1}`
  const next = index === size-1 ? end : [`#${group}/${index+1}`, group === 'review' ? 'Next edit' : 'Next']
  const count = `<span class="muted">${index+1} of ${size}</span>`
  return `<div class="pager">
    <a class="btn ghost" href="${previous}">${svg('back')}${index === 0 ? 'Map' : 'Back'}</a>
    ${group === 'review' ? count : `<button type="button" aria-label="Jump to step, ${index+1} of ${size}" id="jump" aria-expanded="false" aria-controls="steps">${count}</button>`}
    <a class="btn primary" href="${next[0]}">${next[1]}${svg('next')}</a>
  </div>`
}

function deeper({ label, sections }) {
  return `<details class="method"><summary><span>${esc(label)}</span></summary>
    ${sections.map(({ text, snippet: source }) => `<p>${esc(text)}</p>${snippet(source)}`).join('')}
  </details>`
}

const walkthroughs = {
  test: ['Test walkthrough', 'Follow a Deep chat test from click to verdict. Synthetic example.', '#concepts/retests', 'Retest'],
  sensor: ['Sensor walkthrough', 'Follow a temperature from the NVIDIA driver to the display.', '#machine/0', 'Slider'],
  machine: ['Memory slider', 'See how moving a layer changes the liquid.', '#concepts/offload', 'Try a split'],
  xray: ['X-ray', 'Follow a forward pass through the untimed worker.', '#concepts/xray', 'Shapes'],
  cli: ['Command line', 'Start from a terminal and follow the shared Rust code.', '#system', 'Finish'],
  explore: ['Explore', 'Follow one file from the catalog to a fresh decision.', '#rigs/0', 'Compare rigs'],
  rigs: ['Rigs like yours', 'What a result from another computer can tell you.', '#test/0', 'Trace a test'],
  activity: ['Open apps', 'How to compare two tests under different desktop loads.', '#test/0', 'Trace a test'],
  ticket: ['Kitchen ticket', 'Follow one result from local history to an image.', '#system/7', 'History'],
  conversation: ['Open chat', 'Follow a local conversation from a passed test to shutdown.', '#system', 'Finish'],
  coding: ['Coding study', 'Follow five repairs from the CLI to a measured pick.', '#concepts/repairs','Results'],
  edit: ['JavaScript snippet', 'Follow a pasted function through the optional coding client.', '#concepts/repairs','Results']
}

function map(group, index) {
  const pages = book[group]
  const page = pages[index]
  const walking = group !== 'system'
  const [caption, description, end, verb] = walkthroughs[group] ?? []
  const branches = page.links ?? (page.link ? [page.link] : [])
  const parts = book.system.map(({ id, label }, i) => `
    <a href="#system/${i}" class="node" ${id === page.id ? 'aria-current="step"' : ''}>
      ${part(id, i)}<span>${label}</span>
    </a>`).join('')
  const choices = walking
    ? '<a class="btn" href="#system">Exit walkthrough</a>'
    : `<a class="btn ghost" href="#sensor/0">Trace a reading</a><a class="btn primary" href="#test/0">Trace a test ${svg('next')}</a>`
  const progress = walking
    ? pager(group, index, pages.length, [end,verb])
    : `<div class="actions">
        <a class="btn back-to-map ghost" href="#system">Map</a>
        <a class="btn" href="${index < pages.length-1 ? '#system/'+(index+1) : '#concepts/retests'}">
        ${index < pages.length-1 ? 'Next · ' + pages[index+1].label : 'Compare retests'}${svg('next')}</a>
      </div>`
  return title(walking ? caption : 'Inside Gauge', walking ? description
    : 'Choose a part to see how Gauge tests a local model.',
    `<div class="actions">${choices}</div>`) + `
    <div class="layout">
      <div class="map">
        <div class="map-head"><span class="label">System map</span><span class="muted">${walking ? '← → Step through' : '<a href="#cli/0" aria-label="Command line">CLI</a><a href="#coding/0">Coding study</a><a href="#edit/0">Snippet</a>'}</span></div>
        <div class="net" role="group" aria-label="System map">${parts}</div>
        <div class="legend">
          <a href="#explore/0">Explore ${svg('next')}</a>
          <a href="#concepts/offload">Split layers ${svg('next')}</a>
          <a href="#concepts/replay">Replay ${svg('next')}</a>
          <a href="#concepts/xray">X-ray ${svg('next')}</a>
        </div>
      </div>
      <article class="stage ${walking ? 'walkthrough' : ''}" id="reading" tabindex="-1" aria-labelledby="detail">
        ${walking ? progress + `<ol id="steps" hidden>${pages.map((p,i)=>`<li><a href="#${group}/${i}" ${index===i ? 'aria-current="step"' : ''}><span>${step(i)}</span>${esc(p.title)}</a></li>`).join('')}</ol>` : `<div class="kicker">Part · ${step(index)} / ${String(pages.length).padStart(2,'0')}</div>`}
        <h2 id="detail">${esc(page.title)}</h2>
        <p class="lead">${esc(page.what)}</p>
        ${snippet(page.snippet)}
        <p class="muted">${esc(page.note)}</p>
        <p><strong>Why this way?</strong> ${esc(page.why)}</p>
        ${!walking && page.reject ? `<p><strong>Tradeoff</strong> · ${esc(page.reject)}</p>` : ''}
        ${page.deeper ? deeper(page.deeper) : ''}
        ${branches.map(([url,label]) => `<a class="branch" href="${url}">${esc(label)} ${svg('next')}</a>`).join('')}
        ${walking ? '' : progress}
      </article>
    </div>`
}

function sidebar(group, items, index) {
  return `<div class="menu" role="group" aria-label="${group === 'review' ? 'First edits' : 'Concepts'}">
    ${items.map((page, i)=>`<a href="#${group}/${page.id || i}" ${i === index ? 'aria-current="page"' : ''}>
      <span class="label">${step(i)}</span> ${esc(page.label)}</a>`).join('')}
  </div>`
}

function review(index) {
  const page = book.edits[index]
  const setup = page.check.startsWith('cargo ') ?
    'Use a Rust toolchain in the terminal where you’ll run the check. Try <code>cargo --version</code>. If you installed Rust in WSL, open the checkout in Ubuntu. The first build may fetch dependencies.' :
    'Use PowerShell with Node 24, pnpm and Microsoft Edge. In a new checkout, run <code>pnpm --dir desktop install --frozen-lockfile --ignore-scripts</code> first.'
  return title('Your first edit', 'Make one change, then check it from the repository root.') + `
    <div class="split">
      <div>${sidebar('review', book.edits, index)}
        <p class="reading-list">Read the <a href="#system/2">planner</a> first. Then inspect the <a href="#test/3">session lock</a> and the <a href="#system/7">SQLite write</a>.</p>
      </div>
      <article class="lesson" id="reading" tabindex="-1" aria-labelledby="detail">
        <div class="kicker">Edit ${step(index)} · ${esc(page.label)}</div>
        <h2 id="detail">${esc(page.title)}</h2><p>${esc(page.what)}</p>
        <p class="muted">${setup}</p>
        ${snippet(page.snippet,true)}
        <p>${esc(page.edit)}</p>
        <pre class="inspect">${esc(page.patch)}</pre>
        <h3>Check the change</h3>
        <pre class="inspect command">${page.check.split('\n').map(line => line.split(' ').map(s => `<span>${esc(s)}</span>`).join(' ')).join('\n')}</pre>
        <p>${esc(page.expect)}</p>
        <p class="muted">After any source edit, use Node 24 to check this page with <code>node docs/guide/build.mjs <span class="unit">--check</span></code>. If a line moved or changed, run <code>node docs/guide/build.mjs</code> and check again.</p>
        ${pager('review', index, book.edits.length, ['#system','Back to map'])}
      </article>
    </div>`
}

function render(initial = false) {
  const [group, value] = location.hash.slice(1).split('/')
  const section = ['concepts','review'].includes(group) ? group : 'system'
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + section) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  const index = Number(value)
  const valid = pages => Number.isInteger(index) && pages[index] ? index : 0
  if (section === 'review') content.innerHTML = review(valid(book.edits))
  else if (section === 'concepts') lesson(Math.max(lessons.findIndex(p => p.id === value), 0))
  else {
    const kind = Object.hasOwn(walkthroughs,group) ? group : 'system'
    content.innerHTML = map(kind, valid(book[kind]))
  }
  const jump = document.getElementById('jump')
  if (jump) {
    const steps = document.getElementById('steps')
    jump.onclick = () => {
      steps.hidden = !steps.hidden
      jump.setAttribute('aria-expanded',String(!steps.hidden))
      if (!steps.hidden) steps.querySelector('[aria-current]').focus()
      else jump.focus()
    }
  }
  if (initial && !value) return
  const target = value ? document.getElementById('reading') : content
  target.focus({ preventScroll: true })
  if (value && smallScreen.matches) target.scrollIntoView()
  else window.scrollTo(0,0)
}
window.addEventListener('hashchange', () => render())
document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return
  if (event.key === 'Escape' && content.querySelector('#steps:not([hidden])')) {
    document.getElementById('jump').click()
    return
  }
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  const walk = event.target.closest('.walkthrough')
  if (!walk) return
  event.preventDefault()
  const buttons = walk.querySelectorAll('.pager a')
  buttons[event.key === 'ArrowRight' ? 1 : 0].click()
})
document.addEventListener('click', event => {
  const anchor = event.target.closest('a[href^="#"]')
  if (anchor?.hash === '#content') {
    event.preventDefault()
    content.focus()
    return
  }
  if (anchor && anchor.hash === location.hash) {
    event.preventDefault()
    render()
  }
})
render(true)
