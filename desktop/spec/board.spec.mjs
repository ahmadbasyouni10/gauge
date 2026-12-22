import assert from 'node:assert/strict'
import {test} from 'node:test'
import {browser} from './suite.mjs'
import {fixture,holdNextReply,open} from './browser.mjs'
import {indexFixture} from './catalog-fixture.mjs'

const GiB = 1024**3
const spread = (median,min=median,max=median) => ({median,min,max})

// Synthetic measurements exercise ranking and display. Rust chooses which
// saved tests may share a row and has its own checks for that.
function row(title,{decode=50,samples=1,answers,level='deep',coding=[],vram=5,method='llama-server · writing v1',trace,...more} = {}) {
  const base = fixture().setup.last
  const run = {...base,id:'local-'+title,title,identity:title,quant:'Q4_K_M',method,decode,output:128,prompt:45,hasTrace:!!trace,trace,...more}
  return {identity:title,title,quant:'Q4_K_M',
    speed:decode ? {run,samples,writing:spread(decode,decode-(samples > 1 ? 2 : 0),decode+(samples > 1 ? 2 : 0)),reading:spread(500),firstMs:spread(200),
      vram:vram === null ? null : spread(vram*GiB),ram:spread(.6*GiB),otherSplits:0,recording:trace ? run : null} : null,
    answers:answers === undefined ? null : {run:run.id,at:run.at,level,grade:'cooked',passed:answers,expected:{quick:3,standard:5,deep:6}[level]},
    coding:coding.map(([client,solved,reliable,medianMs]) => ({client:{id:client.toLowerCase(),title:client,version:'1',mode:'edit'},
      study:'s',at:run.at,solved,attempts:10,reliable,tasks:5,medianMs}))}
}
const recording = (promptMs=2000) => ({startedAt:1,promptMs,doneMs:promptMs+1000,ramTotal:32*GiB,vramTotal:12*GiB,unified:false,thermalLimit:95,
  placement:null,load:[{ms:0,fraction:0},{ms:promptMs,fraction:1}],deltaMs:[],tokenMs:[1,2,3,4].map(n => promptMs+200*n),
  samples:[0,1000,promptMs,promptMs+800].map((ms,i) => ({ms,ramAvailable:16*GiB,vramFree:10*GiB,vramUsed:(2+i)*GiB,temperature:50,
    utilization:[5,20,40,98][i],fan:0,watts:60,busy:false}))})

const board = (...rows) => ({tests:rows.length,elsewhere:0,rows})
async function results(t,options) {
  // The bridge finds a recording through history, as SQLite does by its id.
  const data = options.data ?? fixture()
  data.history = [...options.board?.rows.flatMap(r => r.speed ? [r.speed.run] : []) ?? [],...data.history]
  const app = await open(browser,{...options,data})
  t.after(app.close)
  await app.action('board').click()
  await app.page.locator('#finding').waitFor()
  const ranks = () => app.page.locator('.ranking tbody tr:not(.divider)').evaluateAll(rows => rows.map(r =>
    [r.querySelector('.place').textContent,r.querySelector('.setup').textContent]))
  return {...app,ranks}
}

test('coding ranks repeats first, ties share a place and unmeasured files stay outside the ranking',async t => {
  const {page,ranks} = await results(t,{board:board(
    row('Fast miss',{decode:90,coding:[['Aider',0,0,1000]]}),
    row('Lucky',{coding:[['Aider',5,1,900],['OpenCode',2,0,900]]}),
    row('Steady',{coding:[['OpenCode',4,2,5000]]}),
    row('Slow miss',{decode:20,coding:[['Aider',0,0,9000]]}),
    row('Untested',{decode:200}))})
  assert.deepEqual(await ranks(),[['1','Steady'],['2','Lucky'],['3','Fast miss'],['3','Slow miss'],['','Untested']])
  assert.equal(await page.locator('#finding').innerText(),'Steady solved 4 of 10 coding repairs.')
  assert.equal(await page.locator('.divider').innerText(),'No coding measurement')
  await page.locator('[data-rank=speed]').click()
  assert.deepEqual((await ranks())[0],['1','Untested'])
  assert.equal(await page.locator('[data-rank=speed]').evaluate(el => el === document.activeElement),true)
  assert.equal(await page.locator('[aria-sort]').innerText(),'Speed')
})

test('a perfect short test and a different timing method never take a place',async t => {
  const {page,ranks} = await results(t,{board:board(
    row('Long',{answers:3}),row('Short',{answers:3,level:'quick'}),row('Import',{decode:400,method:'llama-bench'}))})
  assert.deepEqual(await ranks(),[['1','Long'],['','Import'],['','Short']])
  await page.locator('[data-rank=speed]').click()
  assert.deepEqual((await ranks()).at(-1),['','Import'])
  assert.match(await page.locator('.ranking tbody tr').last().innerText(),/llama-bench/)
})

test('every number says whether it was measured and estimates never enter the memory ranking',async t => {
  const index = indexFixture()
  const {setup} = index.rows.find(r => r.setup.gpu && !r.setup.blocked)
  const known = row('Known',{vram:4})
  const guess = {...row('Guess',{vram:null}),identity:setup.model.files.map(f => f.sha256).join('.')}
  const {page,ranks} = await results(t,{index,board:board(known,guess)})
  await page.locator('[data-rank=memory]').click()
  assert.deepEqual(await ranks(),[['1','Known'],['','Guess']])
  assert.match(await page.locator('.ranking tbody tr').last().innerText(),/estimated · GPU memory/)
  const bare = await page.locator('.board').evaluate(el => [...el.querySelectorAll('.amount-line,.need,.lane strong')]
    .filter(n => !n.parentElement.querySelector('.tag')).map(n => n.textContent))
  assert.deepEqual(bare,[])
})

test('two setups compare on their own numbers and swap instead of matching themselves',async t => {
  const {page} = await results(t,{board:board(
    row('One',{decode:60,samples:3,coding:[['Aider',4,2,900]],trace:recording()}),
    row('Two',{decode:40,samples:2,coding:[['Aider',2,1,900]],trace:recording(4000)}))})
  assert.equal(await page.locator('.versus-finding').innerText(),'A writes 50% faster and solved 4 repairs to 2.')
  await page.locator('[data-pick=a][data-file=Two]').click()
  assert.equal(await page.locator('.versus-finding').innerText(),'B writes 50% faster and solved 4 repairs to 2.')
  assert.equal(await page.locator('[data-pick=b][data-file=One]').getAttribute('aria-pressed'),'true')
  await page.locator('.film-strip').nth(1).waitFor()
  assert.equal(await page.locator('.ticks i').count(),8)
  await page.locator('[data-span=whole]').click()
  assert.equal(await page.locator('.axis span').last().innerText(),'5.0 s')
  assert.match(await page.locator('.film-note').first().innerText(),/Loaded in 4\.0 s\. First token after 200 ms\./)
})

test('other hardware, overlapping speeds and mixed methods get no winner',async t => {
  const other = await results(t,{board:{tests:0,elsewhere:3,rows:[]}})
  assert.match(await other.page.locator('#scope').innerText(),/3 saved tests came from other hardware and aren’t ranked\./)
  await other.capture('results-elsewhere')
  const near = await results(t,{board:board(row('One',{decode:51,samples:3}),row('Two',{decode:49,samples:3}))})
  assert.equal(await near.page.locator('.versus-finding').innerText(),'Both write at about the same speed.')
  const mixed = await results(t,{board:board(row('One',{decode:90}),row('Two',{decode:30,method:'llama-bench'}))})
  assert.match(await mixed.page.locator('.versus-finding').innerText(),/different test methods, so they don’t compare/)
})

test('a new computer sees estimates labeled as estimates and no invented speed',async t => {
  const {page,capture,action} = await results(t,{index:indexFixture()})
  assert.match(await page.locator('#scope').innerText(),/Every number below is an estimate from the file/)
  assert.equal(await page.locator('.ranking').count(),0)
  assert((await page.locator('.need').allInnerTexts()).every(x => /estimated/.test(x)))
  assert.doesNotMatch(await page.locator('#untested').innerText(),/tokens\/s/)
  await capture('results-empty')
  await action('board-pick').click()
  await page.locator('.decision').waitFor()
  assert(await page.evaluate(() => window.commands.findLast(c => c.name === 'home').args.choices.selected))
  assert(!await page.evaluate(() => window.commands.some(c => c.name === 'start')))
})

test('saved tests, replays and a failed read each return to a usable screen',async t => {
  const {page,action,capture} = await results(t,{board:board(row('One',{trace:recording()}),row('Two'))})
  await page.locator('.setup').first().click()
  await page.getByRole('dialog').waitFor()
  await page.keyboard.press('Escape')
  await action('replay').click()
  await page.locator('.playback').waitFor()
  await page.getByRole('button',{name:'Results'}).click()
  await page.locator('.ranking').waitFor()
  await action('home').click()
  const reply = await holdNextReply(page,'board')
  await action('board').click()
  await reply.wait()
  await capture('results-loading')
  await reply.fail('Gauge couldn’t identify this computer’s hardware. Check again in a moment.')
  await page.getByRole('heading',{name:'Couldn’t open Results'}).waitFor()
  await capture('results-error')
})

test('live readings follow one card and stop when the sensor does',async t => {
  const {page,capture} = await results(t,{manualClock:true,board:board(row('One'))})
  const read = () => page.locator('.live').innerText()
  assert.match(await read(),/GPU memory\s+[\d.]+ of 12\.0\sGiB/)
  await page.evaluate(() => { window.data.machine.at += 2000; window.data.machine.gpus[0].utilization = 77 })
  await page.clock.runFor(2100)
  assert.match(await read(),/77%/)
  assert.equal(await page.locator('.live .signal svg').isVisible(),true)
  await page.evaluate(() => { window.data.machine.at += 2000; window.data.machine.gpus[0].name = 'Another card' })
  await page.clock.runFor(2100)
  assert.match(await read(),/GPU memory\s+Unavailable/)
  assert.match(await read(),/No reading for/)
  assert.doesNotMatch(await read(),/77%|°C/)
  await capture('results-stale')
})

test('a running test draws the recorder’s readings and holds still while the reply is timed',async t => {
  const {page,action} = await open(browser)
  t.after(() => page.close())
  await action('test').click()
  await page.locator('.working .live').waitFor()
  const stage = (name,gpu) => page.evaluate(([name,gpu]) => {
    const machine = gpu === undefined ? undefined : structuredClone(window.data.machine)
    if (machine) { machine.at = Date.now()+gpu; machine.gpus[0].utilization = gpu }
    window.stage = {stage:name,fraction:null,job:'test',...(machine && {machine})}
  },[name,gpu])
  await stage('load',63)
  await page.locator('.live #load').filter({hasText:'63%'}).waitFor()
  await stage('prompt')
  await page.locator('.live-note').filter({hasText:'can’t slow the reply'}).waitFor()
  const before = await page.evaluate(() => window.commands.filter(c => c.name === 'sample').length)
  await page.waitForTimeout(2300)
  assert.equal(await page.evaluate(() => window.commands.filter(c => c.name === 'sample').length),before)
  assert.equal(await page.locator('.live #load').innerText(),'63%')
})

test('the table keeps its order, labels and targets from a wide window to 200% zoom',async t => {
  const {page,capture} = await results(t,{index:indexFixture(),board:board(
    row('A file with a rather long published name',{samples:3,answers:3,coding:[['OpenCode',4,2,900]],trace:recording()}),
    row('Two',{answers:2,trace:recording(4000)}),row('Three',{answers:0,vram:null}))})
  await page.locator('.film-strip').nth(1).waitFor()
  for (const [width,height] of [[1280,860],[1000,800],[640,800],[480,540],[320,360],[240,270]]) {
    await page.setViewportSize({width,height})
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),`Page scrolls sideways at ${width}`)
    const small = await page.locator('.board button').evaluateAll(all => all.filter(b => {
      const r = b.getBoundingClientRect(), after = b.matches('.setup') ? 20 : 0
      return r.height+after < 44 || (!b.matches('.setup') && r.width < 44) || r.right > innerWidth
    }).map(b => b.textContent))
    assert.deepEqual(small,[],`Small target at ${width}`)
    if (width !== 1000) await capture('results-'+width)
  }
  // The heading, three setups and the divider above setups without this measurement.
  assert.equal(await page.getByRole('row').count(),5)
  assert.equal(await page.getByRole('columnheader').count(),7)
})

test('sensor reads never overlap and a failed fit check says so',async t => {
  const {page,action,capture,close} = await open(browser,{board:board(row('One')),index:indexFixture()})
  t.after(close)
  const fit = await holdNextReply(page,'browse')
  await action('board').click()
  await fit.wait()
  const since = await page.evaluate(() => {
    const names = window.commands.map(c => c.name)
    return names.slice(names.lastIndexOf('board'))
  })
  assert.deepEqual(since,['board','browse'])
  await fit.fail('Index unavailable')
  await page.getByText('Gauge couldn’t check which other files fit. Open Results again to retry.').waitFor()
  assert.equal(await page.locator('.ranking tbody tr').count(),1)
  await capture('results-fit-unknown')
})
