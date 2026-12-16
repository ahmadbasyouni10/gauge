import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localTestId, testTimes } from '../dist/local-identities.js'
import { fixture, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'
import { browser } from './suite.mjs'

// Two different private recordings, same label and rounded speed. The public
// projection keeps its UTC day and omits both the precise time and local ID.
function repeats() {
  const data = fixture()
  const index = indexFixture()
  const run = data.setup.last
  const report = index.rigs.reports.find(row=>row.report.identity===run.identity).report
  index.rigs.reports = []
  const payloads = {}
  data.history = [34,15].map((second,i)=>{
    const at = Date.UTC(2026,11,15,6,25,second)
    const id = `local-${at}-${run.identity.slice(0,12)}`
    const decodeMilli = i ? 52949 : 52938
    payloads[id] = JSON.stringify({...report,decodeMilli},null,2)+'\n'
    return {...run,id,at,decode:decodeMilli/1000,firstMs:report.firstMs,hasTrace:true,
      reportedLayers:report.layers,checkLevel:report.level,checkMs:5301,elapsedMs:12123,
      checks:report.checks.map((passed,n)=>({name:index.rigs.checkNames[n],passed,detail:'Fixture check'})),
      verdict:{grade:'cooked',reason:'failed',passed:3,expected:6}}
  })
  Object.assign(data.setup,{last:data.history[0],checkRunId:data.history[0].id,failedChecks:true})
  return {data,index,payloads}
}

test('only a repeated label needs seconds, with milliseconds for a repeated second',()=>{
  const {data:{history:[a,b]}} = repeats()
  const other = [{...a,quant:'Q8_0'}, {...a,title:'Another file'}, {...a,checkLevel:'quick'}]
  const times = testTimes([a,b,...other])
  assert.match(times[0].stamp,/:34$/)
  assert.match(times[1].stamp,/:15$/)
  assert.deepEqual(times.slice(2).map(t=>t.repeated),[false,false,false])
  const sameSecond = testTimes([a,{...a,at:a.at+1}])
  assert.match(sameSecond[0].stamp,/:34\.000$/)
  assert.match(sameSecond[1].stamp,/:34\.001$/)
  const tied = testTimes([a,{...a,id:'another-record'}])
  assert.notEqual(tied[0].stamp,tied[1].stamp)
})

test('only a native recording key matching its timestamp and file can be shown for the CLI',()=>{
  const {data:{history:[a]}} = repeats()
  assert.equal(localTestId(a),a.id)
  assert.equal(localTestId({...a,identity:a.identity+'.'+'b'.repeat(64)}),a.id)
  for (const change of [{id:a.id+' extra'}, {id:'local-<span>'}, {at:a.at+1}, {method:'llama-bench'},
    {identity:'0'.repeat(64)}, {identity:a.identity+'.invalid'}, {id:'local-0-'+a.identity.slice(0,12),at:0}]) {
    assert.equal(localTestId({...a,...change}),undefined)
  }
})

test('the repeated hour in New York keeps both offsets without expanding unrelated dates',async t=>{
  const {data} = repeats()
  data.history = ['06:25','05:25','04:25'].map((hour,i)=>({...data.history[0],
    id:'legacy-'+i,at:Date.parse('2026-11-01T'+hour+':15Z')}))
  const {page,action,close} = await open(browser,{data})
  t.after(close)
  await action('history').press('Enter')
  const dates = await page.locator('.history time').allInnerTexts()
  assert.match(dates[0],/01:25:15 GMT-5$/)
  assert.match(dates[1],/01:25:15 GMT-4$/)
  assert.match(dates[2],/00:25$/)
  await page.locator('.history button').first().press('Enter')
  assert.equal(await page.locator('dialog .test-id').count(),0)
})

test('the chosen repeat stays identifiable by keyboard from History to the private report preview',async t=>{
  const {data,index,payloads} = repeats()
  const {page,action,capture,close} = await open(browser,{data,index})
  t.after(close)
  await page.setViewportSize({width:320,height:510})
  await page.evaluate(payloads=>{
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async(name,args)=>{
      if (name!=='preview_rig') return invoke(name,args)
      window.commands.push({name,args})
      return {payload:payloads[args.id],flag:null,duplicate:false}
    }
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
  },payloads)
  const dialog = page.getByRole('dialog')
  await action('history').press('Enter')
  const rows = dialog.locator('.history button')
  const stamps = ['15 Dec 2026 · 01:25:34','15 Dec 2026 · 01:25:15']
  assert.deepEqual(await rows.locator('time').allInnerTexts(),stamps)
  await capture('repeat-history-320')
  await dialog.getByRole('button',{name:/01:25:15/}).press('Enter')
  await dialog.getByText('Local test ID and file hashes').press('Enter')
  await page.keyboard.press('Tab')
  const field = dialog.getByRole('textbox',{name:'Test ID for the Gauge CLI'})
  await page.keyboard.press('Control+a')
  const id = data.history[1].id
  assert.equal(await field.evaluate(el=>el===document.activeElement && el.readOnly &&
    el.value.slice(el.selectionStart,el.selectionEnd)),id)
  assert(await field.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom<=innerHeight))
  await capture('repeat-private-id-320')
  await dialog.getByRole('button',{name:'All tests'}).press('Enter')
  assert(await rows.last().evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Escape')
  await action('explore').press('Enter')
  await page.getByRole('combobox',{name:'Explore section'}).selectOption('rigs')
  await page.getByRole('button',{name:'Preview my result'}).press('Enter')
  const picker = dialog.getByRole('combobox',{name:'Completed test'})
  const options = await picker.locator('option').allTextContents()
  assert.deepEqual(options,stamps.map(s=>s+' · Deep · Qwen3.5 9B · Q4_K_M'))
  await picker.press('ArrowDown')
  await dialog.getByText(/01:25:15 local/).waitFor()
  const json = dialog.getByRole('textbox',{name:'Exact report in JSON'})
  assert.equal(await json.inputValue(),payloads[id])
  assert(!payloads[id].includes(id))
  assert.equal(await dialog.locator('.test-id').count(),0)
  await capture('repeat-rig-320')
  await dialog.getByRole('button',{name:'Copy report'}).press('Enter')
  assert.equal(await page.evaluate(()=>window.copied),payloads[id])
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='preview_rig').map(c=>c.args.id)),
    data.history.map(r=>r.id))
  assert(!await page.evaluate(()=>window.commands.some(c=>['start','save_ticket','open_source','reserve_refresh'].includes(c.name))))
})
