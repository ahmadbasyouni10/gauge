import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(resolve(root, 'desktop/package.json'))
const { chromium } = require(process.env.GAUGE_PLAYWRIGHT || 'playwright')
const samples = resolve(import.meta.dirname, '.review')
const guide = pathToFileURL(resolve(root,'Inside-Will-It-Cook.html')).href
const read = file => readFileSync(resolve(root,file),'utf8').replaceAll('\r\n','\n')
const chat = JSON.parse(read('docs/research/chat-summary.json'))
const paired = JSON.parse(read('docs/research/paired-summary.json'))
mkdirSync(samples, { recursive:true })
const browser = await chromium.launch({
  channel: process.env.GAUGE_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined),
  headless: true, args: ['--disable-gpu']
})
const failures = []

async function checkSources(panel) {
  const samples = await panel.locator('figure.inspect').evaluateAll(figures => figures.map(figure=>{
    const link = figure.querySelector('a')
    return [link.getAttribute('href'), link.textContent, figure.querySelector('pre').textContent]
  }))
  assert(samples.length)
  for (const [href, file, text] of samples) {
    const first = Number(href.split('#L')[1])-1
    assert(first >= 0 && href === file+'#L'+(first+1))
    const source = read(file).split('\n').slice(first, first+text.split('\n').length)
    const indent = Math.min(...source.filter(s=>s.trim()).map(s=>s.match(/^ */)[0].length))
    assert.equal(text,source.map(line=>line.slice(indent)).join('\n'),href)
  }
}

async function checkRetests(page, check) {
  const result = page.locator('#result')
  assert.match(await result.innerText(), /More to check/)
  for (const failed of [0,1,2]) {
    await page.locator('#failed').selectOption({index:failed})
    for (const passed of [0,1,2]) {
      await page.locator('#passed').selectOption({index:passed})
      for (const when of [0,1,2]) {
        await page.locator('#when').selectOption({index:when})
        const value = await result.innerText()
        const resolved = when === 0 && passed >= failed
        assert(value.includes(resolved ? 'Failure cleared' : 'Failed a check'))
        assert.equal(value.includes('More to check'),!resolved)
        assert.equal(value.includes('Check the computer clock'),when !== 0)
        if (when === 0 && passed < failed) assert.match(value,/never asked/)
        if (when === 2) assert.match(value,/clock went backward.*earlier timestamp/s)
        const counts = [3,5,6]
        const states = await result.locator('tbody tr').evaluateAll(rows=>
          rows.map(row=>Array.from(row.cells).slice(1).map(cell=>cell.textContent)))
        assert.equal(states.length,Math.max(counts[failed],counts[passed]))
        for (const [i,row] of states.entries()) {
          assert.equal(row[0],i >= counts[failed] ? 'Outside test' : i === counts[failed]-1 ? 'Failed' : 'Passed')
          assert.equal(row[1],i >= counts[passed] ? 'Outside test' : 'Passed')
        }
        if (when === 1) assert.match(value,/timestamps tie/)
        if (failed === 2 && passed === 2 && when === 0) await check('deep-pass',true)
      }
    }
  }
}

async function checkTrials(page, check) {
  const result = page.locator('#result')
  assert.match(await result.innerText(),/Cooked.*Qwen3\.5 9B · Q4_K_M.*54\.7 tokens\/s.*3 of 5 attempted checks passed · 1 skipped/s)
  const picker = page.locator('#trial')
  const reasons = {
    wordsOrFormat: 'tea/water', wrongCount: '10 full packs and 5 loose cards',
    invalidObject: 'single JSON object', toolCallCount: 'exactly one tool call',
  }
  let index = 0
  for (const file of chat.files) for (const run of file.runs) {
    await picker.selectOption({index:index++})
    const text = await result.innerText()
    assert(text.includes(file.title+' · '+file.quant))
    assert(text.includes(run.atUtc.slice(11,19)+' UTC'))
    assert(text.includes(run.tokensPerSecond.toFixed(1)+' tokens/s'))
    assert(text.includes(run.firstMs+' ms'))
    assert(text.includes((run.checkMs/1000).toFixed(3)+' s'))
    const attempted = run.outcomes.filter(code=>code!==null).length
    assert(text.includes(`${run.verdict.passed} of ${attempted} attempted checks passed · ${chat.checks.length-attempted} skipped`))
    const rows = await result.locator('tbody tr').evaluateAll(rows =>
      rows.map(row => Array.from(row.cells).map(cell=>cell.textContent)))
    assert.equal(rows.length,chat.checks.length)
    for (const [i,code] of run.outcomes.entries()) {
      assert.equal(rows[i][0],chat.checks[i])
      if (code === null || code === 'pass') assert.equal(rows[i][1],code === null ? 'Skipped' : 'Passed')
      else assert(rows[i][1].startsWith('Failed') && rows[i][1].includes(reasons[code]))
    }
    await result.locator('summary').click()
    const details = await result.locator('details').innerText()
    assert(details.includes(file.modelSha256) && details.includes(chat.build))
    await check('deep-trial-'+index,index===3)
    await result.locator('summary').click()
  }
  assert.equal(index,7)
  assert.equal(await picker.locator('option').count(),index)
}

async function checkPairs(page, check) {
  const result = page.locator('#result')
  assert.match(await result.innerText(),/3 \/ 5 fixed twice.*6 \/ 10.*27.8 s median.*131.9 s of 288.6 s/s)
  assert.match(await result.innerText(),/19 of 31 attempts/)
  let attempts = 0
  for (const pair of paired.results) {
    await page.locator('#file').selectOption({index:paired.models.findIndex(m=>m.id===pair.model)})
    await page.locator('#tool').selectOption({label:pair.client === 'aider' ? 'Aider' : 'OpenCode'})
    const rows = await result.locator('tbody tr').evaluateAll(items => items.map(tr => [
      tr.dataset.task, ...Array.from(tr.cells).slice(1).map(cell=>cell.textContent)
    ]))
    assert.equal(rows.length,5)
    let solved = 0, both = 0
    for (const [i,task] of paired.tasks.entries()) {
      assert.equal(rows[i][0],task.id)
      let passes = 0
      for (const [round,[state,visible,hidden,ms]] of pair.attempts[task.id].entries()) {
        const pass = state === 'changed' && visible === task.public && hidden === task.heldOut
        const cell = rows[i][round+1]
        if (state === 'tokenLimit') assert.match(cell,/Token limitUngraded/)
        else {
          assert(cell.startsWith(pass ? 'Solved' : state === 'unchanged' ? 'No edit' : 'Missed'))
          assert(cell.includes(`${visible}/${task.public} visible · ${hidden}/${task.heldOut} held out`))
        }
        assert(cell.endsWith((ms/1000).toLocaleString('en-US',{minimumFractionDigits:1,maximumFractionDigits:1})+' s'))
        if (pass) passes++
        attempts++
      }
      solved += passes
      if (passes === 2) both++
    }
    const text = await result.innerText()
    assert(text.includes(`${both} / 5 fixed twice`))
    assert(text.includes(`${solved} / 10 attempts solved`))
    assert.match(text,/Cooked for unattended work/)
    assert.equal(text.includes('First for assisted repairs'),pair.client==='opencode' && pair.model==='q4-35')
    await result.locator('summary').click()
    if (pair.model === 'q4-35') {
      assert.match(await result.locator('details').innerText(),/requested CPU placement for experts in 29 layers.*did not confirm individual experts/s)
    }
    await check('repairs-'+pair.model+'-'+pair.client, pair.model==='q4-35' && pair.client==='opencode')
    await result.locator('summary').click()
  }
  assert.equal(attempts,60)
}

async function inspect(width, height, thorough) {
  const page = await browser.newPage({ viewport: {width,height}, offline:true, reducedMotion:'reduce' })
  page.setDefaultTimeout(4000)
  page.on('pageerror', error => failures.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') failures.push(message.text().slice(0,250))
  })
  page.on('request', req => {
    if (/^https?:/.test(req.url())) failures.push(req.url())
  })
  const check = async (name, capture = false) => {
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    if (wide) failures.push(name+' overflow '+width)
    if (capture) await page.screenshot({ path:resolve(samples,`${width}-${name}.png`), fullPage:true })
    assert.equal(await page.locator('article h2').count(),1,name)
    assert.equal(await page.locator('nav [aria-current]').count(),1,name)
    assert.equal(await page.locator('.net .node[aria-current]').count(),await page.locator('.map').count(),name)
  }
  const visit = async route => {
    const anchor = page.locator(`a[href="#${route}"]`).first()
    await anchor.click()
    await page.waitForURL(guide+'#'+route)
    await page.waitForFunction(() => document.activeElement.matches('#reading, #content') || window.location.hash === '#content')
  }

  await page.goto(guide)
  await page.evaluate(()=>document.fonts.ready)
  assert.deepEqual(failures,[])
  await check('system',true)
  assert.equal(await page.locator('.node').count(),9)
  assert(await page.locator('.map').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight),`Map is clipped at ${width}×${height}`)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert(await page.locator('#content').evaluate(el=>el===document.activeElement))
  await visit('system/2')
  await check('plan',true)
  await page.locator('.method summary').click()
  assert.equal(await page.locator('.method pre').count(),4)
  await check('ranking',thorough)

  if (thorough) {
    for (let i=0; i<9; i++) {
      await visit('system/'+i)
      await check('module-'+i)
      await checkSources(page.locator('article'))
      const code = await page.locator('.inspect pre').allTextContents()
      assert(code.length > 0 && code.every(text => text.trim().length > 0))
      assert.equal(await page.locator('.source a[href*="#L"]').count(),code.length)
    }
    for (const flow of ['test','sensor','cli','machine','xray','coding','edit']) {
      if (flow === 'machine') await visit('concepts/offload')
      if (flow === 'xray') await visit('concepts/xray')
      await visit(flow+'/0')
      await check(flow,true)
      await checkSources(page.locator('article'))
      if (flow === 'machine') {
        assert.match(await page.locator('.inspect pre').first().textContent(),/current === inspector/)
      }
      const count = Number((await page.locator('.pager .muted').innerText()).split(' ').at(-1))
      await page.locator('#jump').click()
      assert.equal(await page.locator('#steps a').count(),count)
      assert.equal(await page.locator('#steps a:focus').getAttribute('href'),'#'+flow+'/0')
      if (flow==='test') await check('steps',true)
      await page.keyboard.press('Escape')
      assert(await page.locator('#steps').isHidden())
      assert(await page.locator('#jump:focus').count())
      if (await page.locator('.method').count()) {
        await page.locator('.method summary').click()
        await check(flow+'-note-0')
        await page.locator('.method summary').click()
      }
      for (let index=1;index<count;index++) {
        await page.keyboard.press('ArrowRight')
        await page.waitForURL(guide+'#'+flow+'/'+index)
        await page.waitForFunction(i=>document.querySelector('.pager .muted').textContent.startsWith(i+' of'),index+1)
        const updated = ['coding','edit'].includes(flow) || flow==='test' && index>=12
        await check(flow+'-'+index, index===count-1 || (updated && width===1280))
        const panel = page.locator('article')
        await checkSources(panel)
        if (flow==='sensor' && index===5) assert.match(await panel.innerText(),/home === snapshot/)
        if (flow==='test' && index===2) assert.match(await panel.innerText(),/\.start\(app\.profile/)
        if (flow==='test' && index===count-1) assert.match(await panel.innerText(),/52\.4 tokens\/s.*10 seconds/)
        if (flow==='test' && index===13) assert.match(await panel.innerText(),/crate::checks::run/)
        if (flow==='test' && index===14) assert.match(await panel.innerText(),/Chat follow-up.*Find two records/s)
        if (flow==='test' && index===16) assert.match(await panel.innerText(),/failures >= 2.*three skipped/s)
        if (flow==='test' && index===17) assert.match(await panel.innerText(),/run\.grade\(\)/)
        if (flow==='test' && index===20) assert.match(await panel.innerText(),/result\(last,previousFailure\)/)
        if (flow==='test' && index===count-1) {
          assert.match(await panel.innerText(),/Cooked.*Follow instructions.*Extract JSON/s)
          assert.equal(await panel.locator('.branch').getAttribute('href'),'#concepts/trials')
        }
        if (flow==='coding' && index===2) assert.match(await panel.innerText(),/run\.hidden\.ok.*run\.changed/)
        if (flow==='coding' && index===count-1) assert.match(await panel.innerText(),/row\.solved != row\.attempts.*60_000/s)
        if (flow==='edit' && index===1) assert.match(await panel.innerText(),/reserveEdit.*stopEdit.*suggest.*cancelled/s)
        if (flow==='edit' && index===4) assert.match(await panel.innerText(),/edits\.id\(\) == id.*cancel\.load/s)
        if (flow==='edit' && index===count-1) assert.match(await panel.innerText(),/line\.textContent/)
        if (await panel.locator('.method').count()) {
          await panel.locator('summary').click()
          if (flow==='test' && index===17) {
            assert.match(await panel.innerText(),/MIN_RATE.*FAST_RATE.*FIRST_MS.*FirstUnknown/s)
          }
          if (flow==='test' && index===20) {
            assert.match(await panel.innerText(),/at > failed.at && retested >= required.*More to check/s)
            assert.match(await panel.innerText(),/unresolved\.at >= r\.at.*computer clock/s)
          }
          if (flow==='edit' && index===2) {
            assert.match(await panel.innerText(),/device_budget\(b, kv, s\.reserve_gpu\).*host\.saturating_add.*observed\.max\(workspace\)/s)
          }
          await check(flow+'-note-'+index,flow==='test' && (index===8 || index===17))
          await panel.locator('summary').click()
        }
      }
      await page.keyboard.press('ArrowLeft')
      await page.waitForURL(guide+'#'+flow+'/'+(count-2))
      await page.locator('#jump').click()
      await page.locator('#steps a').first().click()
      await page.waitForURL(guide+'#'+flow+'/0')
      await page.waitForSelector('#steps[hidden]',{state:'attached'})
      await visit('system')
    }

    await visit('concepts')
    await check('tokens',true)
    const result = page.locator('#result')
    assert.match(await result.textContent(),/3 tokens/)
    await page.locator('#line').fill('returnscore;')
    assert.match(await result.textContent(),/4 tokens/)
    await page.locator('#line').fill('ƥش🌐</span><script>throw 1</script>')
    assert.equal(await page.locator('#result script').count(),0)
    for (const id of ['attention','cache','quant','experts','offload','replay','xray','timing','trials','retests','repairs','harnesses']) {
      await visit('concepts/'+id)
      await check(id,true)
      if (id === 'offload') {
        const slider = page.locator('#layers')
        assert.equal(await page.locator('.measured').count(),12)
        assert.match(await result.innerText(),/52\.38 tokens\/s\s+Measured/)
        const dots = await page.locator('.curve i').evaluateAll(nodes => nodes.map(n=>getComputedStyle(n).backgroundColor))
        assert.equal(new Set(dots).size,2,'The measured and estimated dots must look different')
        await page.locator('.curve').click({position:{x:0,y:1}})
        assert.equal(await slider.inputValue(),'0')
        await slider.fill('14')
        assert.match(await result.innerText(),/Estimated from the time per token at 12 layers .* and 16 layers/)
        await check('estimate',true)
        await slider.fill('16')
        assert.match(await result.innerText(),/16\.23 tokens\/s\s+Measured/)
        await slider.press('Home')
        assert.match(await result.innerText(),/9\.44 tokens\/s\s+Measured/)
      }
      if (id === 'replay') {
        await page.getByRole('button',{name:'Start',exact:true}).click()
        assert.match(await result.innerText(),/Loading.*No report yet/s)
        await page.getByRole('button',{name:'Prompt',exact:true}).click()
        assert.match(await result.innerText(),/Reading.*0 \/ 128/s)
        await page.getByRole('button',{name:'First token',exact:true}).click()
        assert.match(await result.innerText(),/Writing.*1 \/ 128/s)
        await page.getByRole('button',{name:'End',exact:true}).click()
        assert.match(await result.innerText(),/Complete.*128 \/ 128.*61 °C/s)
        await check('recorded-end',true)
        await page.locator('#clock').fill('3707')
        assert.match(await result.innerText(),/49 °C/)
        await page.locator('#clock').press('ArrowRight')
        assert.match(await result.innerText(),/59 °C/)
      }
      if (id === 'xray') {
        assert.match(await result.innerText(),/4,096 × 6 × 1 × 1.*4,096 × 1 × 1 × 1/s)
        for (const [index,name] of ['GET_ROWS','GATED_DELTA_NET','FLASH_ATTN_EXT','MUL_MAT'].entries()) {
          await page.locator('#operation').selectOption({index})
          assert.match(await result.innerText(),new RegExp(name))
          await check('graph-'+index,index===1)
        }
        await page.locator('#operation').selectOption({index:0})
      }
      const ranges = page.locator('input[type=range]')
      for (const input of await ranges.all()) {
        await input.press('Home')
        const low = await result.innerHTML()
        await input.press('End')
        assert.notEqual(await result.innerHTML(),low,id+' slider')
      }
      for (const input of await page.locator('select').all()) {
        const initial = await result.innerHTML()
        await input.selectOption({index:1})
        assert.notEqual(await result.innerHTML(),initial,id+' menu')
        await input.selectOption({index:0})
      }
      await check(id+'-edited')
      if (id === 'trials') {
        await visit('concepts/trials')
        await checkTrials(page,check)
      }
      if (id === 'retests') {
        await visit('concepts/retests')
        await checkRetests(page,check)
      }
      if (id === 'repairs') {
        await visit('concepts/repairs')
        await checkPairs(page,check)
      }
    }
    for (const [model,client,solves] of [[0,0,0],[0,1,0],[1,0,6],[1,1,5]]) {
      await page.locator('#model').selectOption({index:model})
      await page.locator('#client').selectOption({index:client})
      assert.match(await page.locator('.metric').innerText(),new RegExp(`^${solves} / 10`))
      await page.locator('#result summary').click()
      await check(`patch-${model}-${client}`,model===0&&client===0)
    }
    await visit('concepts/timing')
    assert.match(await result.innerText(),/1,959\.6 ± 4\.44/)
    await page.locator('select').selectOption({index:3})
    assert.match(await result.innerText(),/1,662\.5 ± 47\.93/)
    await visit('review')
    for(let i=0;i<5;i++) {
      await visit('review/'+i)
      await checkSources(page.locator('article'))
      await check('edit-'+i)
    }
  }
  await page.locator('#theme').click()
  await visit('concepts')
  for (const id of ['trials','retests','repairs']) {
    await visit('concepts/'+id)
    await check(id+'-light',width===1024 || width===320)
  }
  await visit('review')
  await check('review',true)
  await visit('system')
  await check('light',true)
  await page.close()
}

try {
  await inspect(1280,800,true)
  await inspect(380,830,true)
  await inspect(1024,640,false)
  await inspect(820,640,false)
  await inspect(320,667,true)
  await inspect(480,540,false)
  await inspect(720,640,false)
} finally {
  await browser.close()
}
assert.deepEqual(failures,[])
