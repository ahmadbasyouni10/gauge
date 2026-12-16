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
const catalog = JSON.parse(read('native/data/models.json'))
mkdirSync(samples, { recursive:true })
const browser = await chromium.launch({
  channel: process.env.GAUGE_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined),
  headless: true, args: ['--disable-gpu']
})
const failures = []

async function checkSources(panel, exact = false) {
  const samples = await panel.locator('figure.inspect').evaluateAll(figures => figures.map(figure=>{
    const link = figure.querySelector('a')
    return [link.getAttribute('href'), link.textContent, figure.querySelector('pre').textContent]
  }))
  assert(samples.length)
  for (const [href, file, text] of samples) {
    const first = Number(href.split('#L')[1])-1
    assert(first >= 0 && href === file+'#L'+(first+1))
    const source = read(file).split('\n').slice(first, first+text.split('\n').length)
    const indent = exact ? 0 : Math.min(...source.filter(s=>s.trim()).map(s=>s.match(/^ */)[0].length))
    assert.equal(text,source.map(line=>line.slice(indent)).join('\n'),href)
  }
}

async function checkRetests(page, check) {
  const result = page.locator('#result')
  assert.match(await result.innerText(), /Deep needs a retest/)
  for (const failed of [0,1,2]) {
    await page.locator('#failed').selectOption({index:failed})
    for (const passed of [0,1,2]) {
      await page.locator('#passed').selectOption({index:passed})
      for (const when of [0,1,2]) {
        await page.locator('#when').selectOption({index:when})
        const value = await result.innerText()
        const resolved = when === 0 && passed >= failed
        assert(value.includes(resolved ? 'Failure cleared' : 'Failed a check'))
        const expected = when === 0 ? ['Quick','Standard','Deep'][failed]+' needs a retest' : 'Check the test dates'
        assert.equal(value.includes(expected),!resolved)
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

async function chooseStudy(page, windows, data, findings) {
  const picker = page.locator('#study')
  await picker.focus()
  await picker.selectOption({index:windows ? 0 : 1})
  assert(await picker.evaluate(node=>document.activeElement === node))
  assert.match(await picker.locator(':checked').textContent(), windows ? /Windows/ : /Linux under WSL2/)
  const paths = await page.locator('.ref a').evaluateAll(links=>links.map(a=>a.getAttribute('href')))
  const file = 'docs/research/'+data+'.json'
  assert.deepEqual(paths.filter(s=>s.endsWith('.json')),[file])
  assert.deepEqual(paths.filter(s=>s.endsWith('.md')),['docs/research/'+findings+'.md'])
  return JSON.parse(read(file))
}

async function checkTrials(page, check, windows) {
  const name = windows ? 'windows-checks' : 'chat-summary'
  const chat = await chooseStudy(page,windows,name,windows ? name : 'chat-results')
  const result = page.locator('#result')
  assert.match(await result.innerText(),/Cooked.*Qwen3\.5 9B · Q4_K_M.*same instruction/s)
  const picker = page.locator('#trial')
  const reasons = {
    wordsOrFormat: 'tea/water', wrongCount: '10 full packs and 5 loose cards',
    invalidObject: 'single JSON object', toolCallCount: 'exactly one tool call',
  }
  let index = 0
  for (const file of chat.files) for (const run of windows ? [file] : file.runs) {
    await picker.selectOption({index:index++})
    const selected = await picker.locator(':checked').textContent()
    assert(selected.includes(file.title+' '+file.quant))
    const text = await result.innerText()
    assert(text.includes(file.title+' · '+file.quant))
    const model = catalog.models.find(m=>m.files[0].sha256 === file.modelSha256)
    assert(text.includes((model.files[0].bytes/2**30).toFixed(2)+' GiB'))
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
      assert.equal(rows[i][0],chat.checks[i] === 'Call a tool' ? 'Write a tool request' : chat.checks[i])
      if (code === null || code === 'pass') assert.equal(rows[i][1],code === null ? 'Skipped' : 'Passed')
      else assert(rows[i][1].startsWith('Failed') && rows[i][1].includes(reasons[code]))
    }
    await result.locator('summary').click()
    const details = await result.locator('details').innerText()
    assert(details.includes(file.modelSha256) && details.includes(chat.build) && details.includes(chat.environment))
    assert(details.includes('node --test test/'+name+'.test.mjs'))
    assert.equal(details.includes('Installed MSVC CLI'),windows)
    if (windows) assert(details.includes(chat.commit.slice(0,7)))
    await check(name+'-'+index,file.quant==='Q5_K_M')
    await result.locator('summary').click()
  }
  assert.equal(index,windows ? 5 : 7)
  assert.equal(await picker.locator('option').count(),index)
}

async function checkJobs(page, check) {
  const data = JSON.parse(read('docs/research/tasks.json'))
  const file = page.getByRole('combobox',{name:'Model file'})
  const job = page.getByRole('combobox',{name:'Job'})
  const result = page.locator('#result')
  const labels = {json:'JSON extraction',tools:'Tool requests',math:'Arithmetic',recall:'Record lookup'}
  const seconds = ms => (ms/1000).toFixed(3)+' s'
  assert.deepEqual(await file.locator('option').allTextContents(),data.models.map(m => m.title+' '+m.quant))
  assert.deepEqual(await job.locator('option').allTextContents(),Object.values(labels))
  assert.equal(await file.locator(':checked').textContent(),'Qwen3.5 4B Q4_K_M')
  assert.match(await result.innerText(),/List open orders.*The values were right\. The JSON was inside a code block\./s)
  const source = await page.locator('.experiment > .label').textContent()
  assert(source.includes('15 Dec 2026 UTC') && source.includes(data.hardware.gpu) && source.includes(data.hardware.environment))
  for (const path of ['docs/research/tasks.json','docs/research/tasks.md','#test/15','#test/18']) {
    assert.equal(await page.locator(`.ref a[href="${path}"]`).count(),1)
  }
  await page.keyboard.press('Tab')
  assert(await file.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Tab')
  await page.keyboard.press('ArrowDown')
  assert(await job.evaluate(el => el === document.activeElement))
  assert.match(await result.innerText(),/Write a tool request.*Skip an unneeded call.*No tool ran\./s)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert(await result.locator('details').evaluate(el => el.open))
  let inspected = 0
  for (const model of data.models) {
    await file.selectOption({label:model.title+' '+model.quant})
    for (const [key,label] of Object.entries(labels)) {
      await job.selectOption({label})
      const runs = data.trials.filter(r => r.model === model.id && r.job === key)
      assert.deepEqual(runs.map(r=>r.round),[1,2])
      const rows = await result.locator('tr').evaluateAll(items =>
        items.map(row => Array.from(row.cells,cell => cell.textContent)))
      assert.deepEqual(rows.shift(),[label,'Run 1','Run 2'])
      assert.deepEqual(rows.shift(),['Verdict',...runs.map(r =>
        r.grade[0].toUpperCase()+r.grade.slice(1)+' '+r.checks.filter(c=>c.passed).length+'/3 passed')])
      for (const [i,name] of data.jobs[key].entries()) {
        assert.deepEqual(rows.shift(),[name === 'Call a tool' ? 'Write a tool request' : name,
          ...runs.map(r => r.checks[i].passed ? 'Passed' : 'Failed')])
        const [note] = rows.shift()
        for (const run of runs) assert(note.includes(run.checks[i].detail))
      }
      assert.deepEqual(rows,[
        ['Writing',...runs.map(r => r.decode.toFixed(2)+' tokens/s')],
        ['First output',...runs.map(r => r.firstMs+' ms')],
        ['Answer checks',...runs.map(r => seconds(r.checkMs))],
        ['Whole test',...runs.map(r => seconds(r.elapsedMs))],
      ])
      await result.locator('summary').click()
      const setup = await result.locator('details').innerText()
      assert(setup.includes(data.runtime.build) && setup.includes(model.title+' '+model.quant))
      assert(model.sha256.every(digest => setup.includes(digest)))
      assert(await result.locator('th,td,pre').evaluateAll(cells =>
        cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1)), 'Clipped job results')
      for (const run of runs) {
        assert(setup.includes(new Date(run.at).toISOString().slice(11,19)+' UTC'))
        assert(setup.includes('Load '+seconds(run.loadMs)))
        inspected++
      }
      await check('jobs-'+model.id+'-'+key, model.id === 'phi4-mini' && key === 'tools')
      await result.locator('summary').click()
    }
  }
  assert.equal(inspected,data.trials.length)
}

async function checkPairs(page, check, windows) {
  const name = windows ? 'paired-summary' : 'linux-summary'
  const paired = await chooseStudy(page,windows,name,windows ? 'paired-results' : 'linux-repairs')
  const result = page.locator('#result')
  const file = page.locator('#file')
  const client = page.locator('#tool')
  assert.deepEqual(await file.locator('option').allTextContents(),paired.models.map(m=>m.title+' '+m.quant))
  const pick = windows ? 'q4-35' : 'gemma4-e4'
  assert.equal(await file.inputValue(),String(paired.models.findIndex(m=>m.id===pick)))
  assert.equal(await client.locator(':checked').textContent(),windows ? 'OpenCode' : 'Aider')
  assert.match(await result.innerText(),windows ? /visible paging check/ : /Boolean true/)
  const stops = {tokenLimit:'Token limit', budget:'Budget spent', truncated:'Cut off', syntaxError:'Syntax error'}
  const seconds = ms => (ms/1000).toLocaleString('en-US',{minimumFractionDigits:1,maximumFractionDigits:1})+' s'
  let attempts = 0
  let publicPasses = 0, hiddenMisses = 0
  for (const pair of paired.results) {
    const model = paired.models.find(m=>m.id===pair.model)
    await file.selectOption({label:model.title+' '+model.quant})
    await client.selectOption({label:pair.client === 'aider' ? 'Aider' : 'OpenCode'})
    const rows = await result.locator('tbody tr').evaluateAll(items => items.map(tr => [
      tr.dataset.task, ...Array.from(tr.cells).slice(1).map(cell=>cell.textContent)
    ]))
    assert.equal(rows.length,5)
    let solved = 0, both = 0, lost = 0
    const times = []
    for (const [i,task] of paired.tasks.entries()) {
      assert.equal(rows[i][0],task.id)
      let passes = 0
      for (const [round,[state,visible,hidden,ms]] of pair.attempts[task.id].entries()) {
        const pass = state === 'changed' && visible === task.public && hidden === task.heldOut
        const cell = rows[i][round+1]
        if (stops[state]) assert.equal(cell,stops[state]+'Ungraded'+seconds(ms))
        else {
          assert(cell.startsWith(pass ? 'Solved' : state === 'unchanged' ? 'No edit' : 'Missed'))
          assert(cell.includes(`${visible}/${task.public} visible · ${hidden}/${task.heldOut} held out`))
          if (visible === task.public) {
            publicPasses++
            if (hidden < task.heldOut) hiddenMisses++
          }
        }
        assert(cell.endsWith(seconds(ms)))
        if (pass) passes++
        else lost += ms
        times.push(ms)
        attempts++
      }
      solved += passes
      if (passes === 2) both++
    }
    const text = await result.innerText()
    assert(text.includes(`${both} / 5 fixed twice`))
    assert(text.includes(`${solved} / 10 attempts solved`))
    times.sort((a,b)=>a-b)
    assert(text.includes(seconds((times[4]+times[5])/2)+' median'))
    assert(text.includes(seconds(lost)+' of '+seconds(times.reduce((a,b)=>a+b))))
    assert.match(text,/Cooked for unattended work/)
    const best = pair.client===(windows ? 'opencode' : 'aider') && pair.model===pick
    assert.equal(text.includes('First for assisted repairs'),best)
    if (!windows && model.title==='Qwen3.5 9B' && pair.client==='opencode') assert.match(text,/Frozen, unsorted input/)
    await result.locator('summary').click()
    const details = await result.locator('details').innerText()
    assert(details.includes(paired.runtime.build) && details.includes(paired.hardware.environment))
    assert(details.includes(model.title+' '+model.quant) && model.sha256.every(sha=>details.includes(sha)))
    assert.equal(details.includes('A browser was open'),windows)
    assert.equal(details.includes('No server working set cap'),!windows)
    assert.equal(await result.getByText('Recipe',{exact:true}).getAttribute('href'),
      windows ? 'coding/compare.example.json' : 'coding/variants.example.json')
    if (pair.model === 'q4-35') {
      assert.match(details,/requested CPU placement for experts in 29 layers.*did not confirm individual experts/s)
    }
    await check(name+'-'+pair.model+'-'+pair.client,best || (model.quant==='Q5_K_M' && pair.client==='opencode'))
    await result.locator('summary').click()
  }
  assert((await result.innerText()).includes(`${hiddenMisses} of ${publicPasses} attempts`))
  assert.equal(attempts,windows ? 60 : 80)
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
  assert.equal(await page.locator('.method pre').count(),8)
  assert.match(await page.locator('.method').innerText(),/a\.timing\.cmp[\s\S]+rate\.total_cmp[\s\S]+other\.pressure\.cmp/)
  assert.match(await page.locator('.method').innerText(),/Priority::Quality[\s\S]+Level::Deep[\s\S]+other\.setup\.check_run_id/)
  assert.match(await page.locator('.method').innerText(),/decisions\(focused, level\).*decisions\(answers, Level::Quick\)/s)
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
    for (const flow of ['test','sensor','cli','machine','xray','coding','edit','explore','rigs','activity','ticket','conversation']) {
      if (flow === 'conversation') await visit('system/3')
      if (flow === 'activity' || flow === 'ticket') await visit('system/7')
      if (flow === 'machine') await visit('concepts/offload')
      if (flow === 'xray') await visit('concepts/xray')
      if (flow === 'rigs') await visit('explore/0')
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
        if (flow==='sensor' && index===5) assert.match(await panel.innerText(),/if \(home !== snapshot \|\| !homeVisible\(\) \|\| !panel\) return/)
        if (flow==='test' && index===2) assert.match(await panel.innerText(),/\.start\(app\.profile/)
        if (flow==='test' && index===count-1) {
          const end = await panel.innerText()
          assert.match(end,/synthetic Deep.*One pass, two misses and three skips/s)
          assert.doesNotMatch(end,/tokens\/s/)
        }
        if (flow==='test' && index===5) assert.match(await panel.innerText(),/Interruption::Game/)
        if (flow==='test' && index===6) assert.match(await panel.innerText(),/digest == part.sha256/)
        if (flow==='test' && index===7) assert.match(await panel.innerText(),/Sha256::new/)
        if (flow==='test' && index===14) assert.match(await panel.innerText(),/crate::checks::run/)
        if (flow==='test' && index===15) assert.match(await panel.innerText(),/Chat follow-up.*Find two records/s)
        if (flow==='test' && index===17) assert.match(await panel.innerText(),/failures >= 2.*three skipped/s)
        if (flow==='test' && index===18) assert.match(await panel.innerText(),/run\.grade\(\)/)
        if (flow==='test' && index===21) assert.match(await panel.innerText(),/result\(last,previousFailure,home\.setup\.localCopyBytes\)/)
        if (flow==='explore' && index===5) assert.match(await panel.innerText(),/Duration::days\(7\)/)
        if (flow==='explore' && index===6) assert.match(await panel.innerText(),/await api\.discover/)
        if (flow==='explore' && index===7) assert.match(await panel.innerText(),/fn confirmed/)
        if (flow==='explore' && index===8) assert.match(await panel.innerText(),/stem\(pin, &base\.quant\)\? != stem\(part, &file\.quant\)\?/)
        if (flow==='explore' && index===count-1) assert.match(await panel.innerText(),/reviewLevel.*checkLevel/s)
        if (flow==='rigs' && index===count-1) assert.match(await panel.innerText(),/clipboard\.writeText\(payload\)/)
        if (flow==='activity' && index===count-1) assert.match(await panel.innerText(),/await api\.home\(choices,r\.id\)/)
        if (flow==='ticket' && index===count-1) assert.match(await panel.innerText(),/persist_noclobber/)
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
          if (flow==='explore' && index===6) assert.match(await panel.innerText(),/qwen_code_window\(\)/)
          if (flow==='explore' && index===7) assert.match(await panel.innerText(),/file_type\(quant\).*eq_ignore_ascii_case\(quant\)/s)
          if (flow==='test' && index===13) {
            assert.match(await panel.innerText(),/finished: Instant::now\(\)[\s\S]*403,159 millijoules[\s\S]*"mj": 403159/)
          }
          if (flow==='test' && index===18) {
            assert.match(await panel.innerText(),/MIN_RATE.*FAST_RATE.*FIRST_MS.*FirstUnknown/s)
          }
          if (flow==='test' && index===21) {
            assert.match(await panel.innerText(),/at > failed.at && retested >= required.*needs a retest/s)
            assert.match(await panel.innerText(),/previousFailure\.at >= r\.at.*computer clock/s)
          }
          if (flow==='edit' && index===2) {
            assert.match(await panel.innerText(),/device_budget\(b, cache, s\.reserve_gpu\).*host\.saturating_add.*observed\.max\(workspace\)/s)
          }
          if (flow==='coding' && index===2) assert.match(await panel.innerText(),/Q4_K_M.*Q5_K_M.*Object\.freeze/s)
          if (flow==='edit' && index===count-1) assert.match(await panel.innerText(),/Windows MSVC CLI.*Linux CLI.*"graded":false/s)
          await check(flow+'-note-'+index,flow==='test' && (index===5 || index===9 || index===18))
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
    for (const id of ['attention','cache','quant','experts','offload','replay','xray','timing','trials','jobs','retests','repairs','harnesses']) {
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
        assert.match(await result.innerText(),/64 MiB on the GPU and 64 MiB in RAM.*23\.03 MiB on the GPU and 27\.22 MiB in RAM.*Ubuntu/)
        await slider.fill('1')
        assert.match(await result.innerText(),/0 MiB on the GPU and 128 MiB in RAM/)
        await slider.fill('2')
        assert.match(await result.innerText(),/16 MiB on the GPU and 112 MiB in RAM/)
        await slider.press('Home')
        assert.match(await result.innerText(),/9\.44 tokens\/s\s+Measured/)
      }
      if (id === 'replay') {
        assert.match(await page.locator('article').innerText(),/speed only.*52\.4 tokens\/s.*10 seconds.*No answers were checked/s)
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
      if (id === 'jobs') {
        await checkJobs(page,check)
        continue
      }
      if (id === 'trials' || id === 'repairs') {
        const inspectStudy = id === 'trials' ? checkTrials : checkPairs
        const first = await result.innerHTML()
        await inspectStudy(page,check,true)
        await inspectStudy(page,check,false)
        await page.locator('#study').selectOption({index:0})
        assert.equal(await result.innerHTML(),first,'Returning to Windows must restore its original choices')
        continue
      }
      for (const input of await page.locator('select').all()) {
        const initial = await result.innerHTML()
        await input.selectOption({index:1})
        assert.notEqual(await result.innerHTML(),initial,id+' menu')
        await input.selectOption({index:0})
      }
      await check(id+'-edited')
      if (id === 'retests') {
        await visit('concepts/retests')
        await checkRetests(page,check)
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
      await checkSources(page.locator('article'),true)
      const prerequisites = await page.locator('article .muted').first().innerText()
      assert.match(prerequisites,i===4 ? /PowerShell.*Node 24.*--frozen-lockfile/ : /cargo --version.*WSL.*Ubuntu/)
      if (i===4) {
        const commands = await page.locator('pre.command').innerText()
        assert.match(commands, /pnpm --dir desktop run check\npnpm --dir desktop run build\n/)
        assert.match(commands, /\$env:GAUGE_BROWSER = 'msedge'\nnode --test --test-name-pattern='missing sensors' desktop\/spec\/home.spec.mjs/)
      }
      await check('edit-'+i)
    }
  }
  await page.locator('#theme').click()
  await visit('concepts')
  for (const id of ['trials','jobs','retests','repairs']) {
    await visit('concepts/'+id)
    await check(id+'-light',width===1024 || width===320)
    if ((id === 'trials' || id === 'repairs') && (width===1024 || width===320)) {
      await page.locator('#study').selectOption({index:1})
      await check(id+'-linux-light',true)
    }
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
