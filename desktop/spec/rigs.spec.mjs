import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'

async function visit(t,index=indexFixture(),custom={}) {
  const ui = await open(browser,{index,...custom})
  t.after(ui.close)
  const {page,action} = ui
  const button = (index,id)=>page.locator(`[data-index="${index}"]`+(id===undefined?'':`[data-id="${id}"]`))
  await action('explore').click()
  await button('section','rigs').press('Enter')
  const calls = key=>page.evaluate(key=>window.commands.filter(c=>c.name===key).map(c=>c.args),key)
  return {...ui,button,calls,dialog:page.getByRole('dialog')}
}

test('published checks keep misses and skips distinct and require a new local offer',async t=>{
  const {page,button,calls,capture,dialog} = await visit(t)
  assert.match(await page.locator('.catalog-body').innerText(),/No community reports yet/)
  assert.equal(await button('preview').count(),0)
  assert.equal(await button('report').count(),5)
  const line = button('report',1)
  assert.match(await line.innerText(),/52\.9 tokens\/s[\s\S]*100 ms to first token[\s\S]*3 of 5 passed[\s\S]*1 skipped/)
  await capture('rigs-first-fixture')
  await line.press('Enter')
  assert.equal(await dialog.locator('dd').getByText('Missed',{exact:true}).count(),2)
  assert.equal(await dialog.locator('dd').getByText('Skipped',{exact:true}).count(),1)
  const check = button('model','q35-9')
  assert(await check.evaluate(el=>el.getBoundingClientRect().bottom < innerHeight))
  await capture('rigs-detail-fixture')
  await check.press('Enter')
  assert.doesNotMatch(await dialog.innerText(),/52\.9 tokens\/s/)
  await button('choose','q35-9').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await calls('home')).at(-1).choices.selected,'q35-9')
  assert.deepEqual(await calls('start'),[])
})

test('a shared task keeps its own names even when there are as many answers as Quick',async t=>{
  const index = indexFixture()
  const names = ['Calculate totals','Apply a discount','Split a budget']
  index.rigs.taskNames = {math:names}
  Object.assign(index.rigs.reports[0].report,{level:'math',checks:[false,true,true]})
  const {button,dialog,capture} = await visit(t,index)
  assert.match(await button('report',0).innerText(),/Arithmetic/)
  await button('report',0).click()
  for (const name of names) await dialog.getByText(name,{exact:true}).waitFor()
  assert.doesNotMatch(await dialog.innerText(),/Chat follow-up/)
  await capture('rigs-math')
})

test('unknown or unmatched hardware, removed data and warnings never fill the matched list',async t=>{
  const index = indexFixture()
  const items = index.rigs.reports
  for (const r of items) r.similarity = 'other'
  items[2].flag = 'outsidePeers'
  index.cache.revision = 'a'.repeat(40)
  index.machine.unavailable = true
  const {button,page,capture,dialog,calls} = await visit(t,index)
  assert.match(await page.locator('.catalog-body').innerText(),/Couldn’t read[\s\S]*No updated reports/)
  assert.equal(await button('report').first().isVisible(),false)
  await capture('rigs-stale-fixture')
  assert.doesNotMatch(await page.locator('.catalog-body').innerText(),/Other hardware/)
  await page.getByText(/^Reports · 4$/).press('Enter')
  assert.equal(await page.locator('.rig-row:visible').count(),4)
  await capture('rigs-other-hardware-fixture')
  await page.getByText(/Unusual readings/).click()
  await button('report',2).click()
  assert.match(await dialog.innerText(),/four times/)
  assert.equal(await button('model').count(),0)
  await capture('rigs-flagged-fixture')
  assert.deepEqual(await calls('start'),[])
})

test('an empty archive leaves a path back to testing and no invented examples',async t=>{
  const index = indexFixture()
  index.rigs.reports = []
  const {page,button,capture} = await visit(t,index)
  assert.match(await page.locator('.catalog-body').innerText(),/No reviewed reports yet/)
  assert.equal(await button('report').count(),0)
  await capture('rigs-empty-fixture')
  await page.getByText('Back to Home').press('Enter')
  await page.locator('.decision').waitFor()
})

test('a report with a different context keeps this computer’s estimate explicit',async t=>{
  const index = indexFixture()
  index.rigs.reports[0].report.context = 8192
  index.rigs.reports[0].similarity = 'capacity'
  index.rigs.reports[0].source = 'community'
  const {button,dialog,calls,capture,page} = await visit(t,index)
  assert.match(await page.locator('.catalog-body').innerText(),/Community reports[\s\S]*Similar capacity[\s\S]*Gauge tests/)
  await button('report',0).click()
  assert.match(await dialog.innerText(),/8,192 tokens[\s\S]*current limit of 4,096\s+tokens/)
  await capture('rigs-different-context-fixture')
  await button('model','q35-4').click()
  assert.match(await dialog.innerText(),/Auto · 4,096 tokens/)
  assert.deepEqual(await calls('start'),[])
})

async function share(t) {
  const index = indexFixture()
  const data = fixture()
  const reports = index.rigs.reports.slice(0,2).map(i=>i.report)
  data.history = reports.map((r,i)=>{
    const m = index.rows.find(x=>x.setup.model.id===r.model).setup.model
    return {...data.setup.last,id:'local-fixture-'+i,hasTrace:true,at:Date.parse(r.day+'T06:25:34Z'),
      title:m.title,quant:m.quant,identity:r.identity,checkLevel:r.level,decode:r.decodeMilli/1000,
      checks:r.checks.map((passed,j)=>({name:index.rigs.checkNames[j],passed,detail:'private'})),
      verdict:{grade:'cooked',reason:'failed',passed:3,expected:6}}
  })
  const ui = await visit(t,index,{data})
  const {page,button} = ui
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const next = api.invoke
    window.copied = []
    window.previews = []
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      if (window.deny) throw new Error('denied')
      window.copied.push(text)
    }}})
    api.invoke = async(name,args)=>{
      if (name==='open_source') { window.commands.push({name,args});return }
      if (name!=='preview_rig') return next(name,args)
      window.commands.push({name,args})
      return new Promise((ok,no)=>window.previews.push({ok,no}))
    }
  })
  await button('preview').click()
  const messages = reports.map(r=>JSON.stringify(r,null,2)+'\n')
  const finish = (n,answer)=>page.evaluate(([n,a])=>window.previews[n].ok(a),[n,answer])
  return {...ui,messages,finish,select:ui.dialog.locator('select'),field:ui.dialog.locator('textarea')}
}

test('copy uses the exact preview and an explicit click opens only the blank issue',async t=>{
  const {page,calls,button,dialog,capture,messages,finish,field} = await share(t)
  const first = dialog.locator('select option').first()
  assert.match(await first.textContent(),/^Deep · Qwen3\.5 4B · Q4_K_M · 15 Dec 2026 · 01:25$/)
  await capture('rigs-loading-fixture')
  await finish(0,{payload:messages[0],flag:null,duplicate:false})
  assert.equal(await field.inputValue(),messages[0])
  assert.equal(await field.getAttribute('readonly'),'')
  assert.deepEqual(await calls('preview_rig'),[{id:'local-fixture-0'}])
  assert.match(await page.getByRole('dialog').innerText(),/GitHub shows your username beside the public report/)
  await capture('rigs-preview-fixture')
  for (const width of [1220,980,820,610,480,320]) {
    await page.setViewportSize({width,height:740})
    assert(await page.evaluate(()=>[document.documentElement,document.querySelector('dialog')].every(el=>el.scrollWidth<=innerWidth)))
    assert.match(await dialog.innerText(),/Qwen3\.5 4B · Q4_K_M[\s\S]*15 Dec 2026 · 01:25 local[\s\S]*Deep · 3 of 5 passed · 83\.7 tokens\/s/)
  }
  await capture('rigs-preview-small-fixture')
  await dialog.getByText('Copy report').press('Enter')
  await dialog.getByText(/Copied\./).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.copied),[messages[0]])
  assert.deepEqual(await calls('open_source'),[])
  await capture('rigs-copied-fixture')
  await button('source').press('Enter')
  assert.deepEqual(await calls('open_source'),[{url:'https://github.com/ahmadbasyouni10/gauge/issues/new?template=rig.yml'}])
  await page.keyboard.press('Escape')
  assert.equal(await button('preview').evaluate(el=>el===document.activeElement),true)
})

test('only the selected report can be copied and clipboard refusal offers manual selection',async t=>{
  const {page,dialog,select,messages,finish,field,capture} = await share(t)
  await select.selectOption('1')
  await finish(1,{payload:messages[1],duplicate:false,flag:null})
  await finish(0,{payload:messages[0],duplicate:false,flag:null})
  assert.equal(await field.inputValue(),messages[1])
  await page.evaluate(()=>{window.deny=true})
  await dialog.getByText('Copy report').click()
  await dialog.getByText(/Clipboard access is off/).waitFor()
  assert.equal(await field.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),messages[1])
  await capture('rigs-copy-refused-fixture')
  await select.selectOption('0')
  assert.equal(await field.count(),0)
  await finish(2,{payload:messages[1],flag:null,duplicate:false})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await field.count(),0)
  assert.match(await dialog.innerText(),/test changed/)
  assert.equal(await dialog.getByText('Copy report').count(),0)
  await capture('rigs-preview-changed-fixture')
})

test('refusal, dismissal and duplicate handling never offer a stale submission',async t=>{
  const {page,button,select,messages,finish,field,dialog,calls,capture} = await share(t)
  await page.evaluate(()=>window.previews[0].no('<b>Missing trace</b>'))
  assert.match(await dialog.innerText(),/<b>Missing trace<\/b>/)
  assert.equal(await dialog.locator('b').count(),0)
  await capture('rigs-error-fixture')
  await select.selectOption('1')
  await finish(1,{payload:messages[1],duplicate:true,flag:null})
  await field.waitFor()
  assert.match(await dialog.innerText(),/already in the index/)
  assert.equal(await button('source').count(),0)
  assert.equal(await dialog.getByText('Copy report').count(),0)
  await capture('rigs-preview-duplicate-fixture')
  await select.selectOption('0')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert(await button('preview').evaluate(el=>el===document.activeElement))
  await capture('rigs-preview-dismissed-fixture')
  await button('report',1).click()
  await finish(2,{payload:messages[0],duplicate:false,flag:null})
  assert.match(await dialog.innerText(),/Check fit here/)
  assert.equal(await field.count(),0)
  assert.deepEqual(await calls('open_source'),[])
})
