import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { checked, fixture, gestureHits, open } from './browser.mjs'
import { catalog, indexFixture } from './catalog-fixture.mjs'

// Match the planner case in fast_failure_does_not_beat_an_unknown_or_get_cleared_by_speed_tests.
// The 9B is installed. Its Quick failure puts the 4B on Home.
function offers(ready) {
  const initial = fixture()
  const {machine,setup} = initial
  machine.appsKnown = true
  setup.last = null
  initial.history = []
  const failed = checked('cooked')
  const {platform,arch,threads,gpus} = machine
  failed.environment = {status:'stable',platform,arch,threads,driver:gpus[0].driver}
  const saved = {...setup,last:failed,checkRunId:failed.id,failedChecks:true,timing:'responsive'}
  const model = catalog.models.find(row=>row.id==='q35-4')
  const modelBytes = model.files.reduce((sum,file)=>sum+file.bytes,0)
  const download = {...setup,model,installed:false,modelBytes,diskNeeded:setup.diskNeeded+modelBytes,
    gpuNeeded:modelBytes+896*1024**2,loadingRam:modelBytes+384*1024**2}
  const alternative = {...initial,setup:download,history:[failed],ruledOutChat:1,
    localReviewId:failed.id,reviewable:{[failed.id]:saved.model.id}}
  if (ready) {
    const passed = {...checked(),id:'passed-4b',title:model.title,quant:model.quant,
      identity:model.files.map(f=>f.sha256).join('.')}
    Object.assign(download,{modelBytes:0,installed:true,last:passed,checkRunId:passed.id})
    alternative.history.push(passed)
    alternative.localReviewId=null
  }
  return {initial,failed,saved,alternative}
}

const launches = page => page.evaluate(()=>window.commands.filter(c=>c.name==='start').map(({args:{offer}})=>
  [offer.job,offer.model,offer.modelBytes,offer.runtimeBytes]))

for (const [route,job,label] of [
  ['reset','test','Download & test'],
  ['reset','chat','Open chat'],
  ['local-review','test','Test again'],
]) {
  for (const gesture of ['double click','two separate clicks']) {
    test(`${route} cannot authorize ${label} under the pointer · ${gesture}`,async t=>{
      const {initial,failed,saved,alternative} = offers(job==='chat')
      const fromResult = route==='reset'
      const {page,action,close} = await open(browser,{data:fromResult ? initial : alternative})
      t.after(close)
      await page.setViewportSize({width:375,height:640})
      if (fromResult) {
        await action('test').press('Enter')
        await action('cancel').waitFor()
        await page.evaluate(({run,offer})=>{
          window.stage={stage:'complete',run}
          Object.assign(window.data,offer)
        },{run:failed,offer:alternative})
      } else {
        await page.evaluate(setup=>{
          Object.assign(window.data,{setup,localReviewId:null})
        },saved)
      }
      const trigger = action(route)
      await trigger.waitFor()
      const before = await launches(page)
      // The center of Check alternatives becomes Download & test, or Open
      // chat when the result has been scrolled. The review link becomes Test again.
      if (fromResult) await page.evaluate(y=>window.scrollBy(0,y),job==='chat' ? 126 : 24)
      const at = {position:{x:28,y:job==='chat' ? 18 : fromResult ? 6 : 10}}
      assert.deepEqual(await gestureHits(trigger,gesture,at),[
        [route,1],[job,gesture==='double click' ? 2 : 1],
      ])
      assert.deepEqual(await launches(page),before)
      const target = action(job)
      assert.equal(await target.innerText(),label)
      if (gesture==='double click') {
        await target.press('Enter')
      } else {
        await page.waitForTimeout(750)
        await target.click(fromResult ? {} : {position:{x:28,y:20}})
      }
      const next = fromResult ? alternative.setup : saved
      assert.deepEqual(await launches(page),[...before,[job,next.model.id,next.modelBytes,0]])
    })
  }
}

const sample = JSON.parse(readFileSync(new URL('publisher-files.json',import.meta.url)))

for (const gesture of ['double click','two separate clicks']) {
  test(`opening the index details cannot enable daily GitHub access · ${gesture}`,async t=>{
    const {page,action,close} = await open(browser,{index:indexFixture()})
    t.after(close)
    await page.setViewportSize({width:320,height:370})
    await action('explore').press('Enter')
    await page.locator('select[data-filter=section]').selectOption('runtime')
    await page.locator('[data-index=view][data-id=hot]').press('Enter')
    await page.evaluate(()=>window.scrollTo(0,190))
    const trigger = page.locator('[data-index=counts]')
    const at = gesture==='double click' ? {} : {position:{x:10,y:24}}
    assert.deepEqual(await gestureHits(trigger,gesture,at),[['counts',1],['checkbox',gesture==='double click'?2:1]])
    const checkbox = page.getByRole('dialog').getByRole('checkbox')
    assert(!(await checkbox.isChecked()))
    const saved = ()=>page.evaluate(()=>localStorage.getItem('indexDaily'))
    assert.equal(await saved(),null)
    if (gesture==='double click') await checkbox.press('Space')
    else await page.locator('label.check:has(input[data-daily])').click()
    assert.equal(await saved(),'yes')
    await checkbox.dblclick({delay:70})
    assert.equal(await saved(),null)
    await page.keyboard.press('Escape')
    await action('home').press('Enter')
    await action('explore').press('Enter')
    await page.locator('[data-index=about]').waitFor()
    assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='reserve_refresh'||c.args?.refreshId)),[])
  })
}

for (const [from,to] of [['sizes','refresh'],['sizes','latest'],['back','project'],['find','submit'],['find-terms','checkbox'],['switch','switch']]) {
  for (const gesture of ['double click','two separate clicks']) {
    test(`${from} cannot authorize a publisher ${to} under the pointer · ${gesture}`,async t=>{
      const {page,action,close} = await open(browser,{index:indexFixture()})
      t.after(close)
      await page.setViewportSize({width:320,height:from==='sizes' ? 480 : from==='find-terms' ? 344 : 420})
      await page.evaluate(sample=>{
        const bridge=window.__TAURI__.core
        const invoke=bridge.invoke
        window.online=[]
        bridge.invoke=async (name,args)=>{
          if (name==='reserve_refresh') return String(window.online.length+1)
          if (name!=='discover') return invoke(name,args)
          const {query,refreshId}=args
          if (refreshId) window.online.push(query)
          if (query.kind==='trending' || query.kind==='recent') return sample.projects
          if (!refreshId) return null
          return [sample.files,sample.tiny,sample.other].find(r=>r.data.value.repo===query.repo)
        }
      },sample)
      const online=()=>page.evaluate(()=>window.online)
      await action('explore').click()
      const find=page.locator('[data-index=find]')
      await find.waitFor()
      const dialog=page.getByRole('dialog')
      let trigger, target, query
      if (from==='sizes') {
        await page.locator('[data-index=model][data-id=q35-08]').click()
        trigger=dialog.locator('[data-index=sizes]')
        await trigger.scrollIntoViewIfNeeded()
        target=dialog.locator(`[data-publish=${to}]`)
        const {repo,revision}=sample.tiny.data.value
        query=to==='latest' ? {kind:'files',repo} : {kind:'revision',repo,revision}
      } else if (from==='switch') {
        await find.press('Enter')
        trigger=target=dialog.locator('[data-publish=switch]')
        query={kind:'trending'}
      } else if (from==='back') {
        await find.click()
        const projects=dialog.locator('[data-publish=project]')
        await projects.last().click()
        await dialog.locator('.publisher-files').waitFor()
        assert.deepEqual(await online(),[{kind:'files',repo:sample.other.data.value.repo}])
        trigger=dialog.locator('[data-publish=back]')
        target=projects.first()
        query={kind:'files',repo:sample.files.data.value.repo}
      } else if (from==='find-terms') {
        await page.getByRole('searchbox').fill('unlisted model')
        trigger=page.locator('[data-index=find-terms]')
        await trigger.evaluate(el=>window.scrollBy(0,el.getBoundingClientRect().top-207))
        target=dialog.getByRole('checkbox')
      } else {
        trigger=find
        await page.evaluate(()=>window.scrollTo(0,30))
        target=dialog.locator('button[type=submit]')
        query={kind:'trending'}
      }
      const before=await online()
      if (from==='switch') before.push({kind:'recent'})
      const at=from==='sizes' ? {position:{x:60,y:to==='refresh' ? 4 : 22}}
        : to==='checkbox' && gesture==='two separate clicks' ? {position:{x:9,y:24}} : {}
      assert.deepEqual(await gestureHits(trigger,gesture,at),[[from,1],[to,gesture==='double click'?2:1]])
      assert.deepEqual(await online(),before)
      if (to==='checkbox') {
        assert(!await target.isChecked())
        assert.equal(await page.evaluate(()=>localStorage.getItem('hubDaily')),null)
        if (gesture==='double click') await target.press('Space')
        else await dialog.locator('label.check').click()
        assert.equal(await page.evaluate(()=>localStorage.getItem('hubDaily')),'yes')
        await dialog.locator('label.check').click()
        assert.equal(await page.evaluate(()=>localStorage.getItem('hubDaily')),null)
        assert.deepEqual(await online(),[])
        return
      }
      if (gesture==='double click') {
        await target.press('Enter')
      } else {
        await page.waitForTimeout(750)
        await target.click()
      }
      await page.waitForFunction(n=>window.online.length>n,before.length)
      assert.deepEqual(await online(),[...before,query])
    })
  }
}
