import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { checked, fixture, open } from './browser.mjs'
import { catalog } from './catalog-fixture.mjs'

// Match the planner case in fast_failure_does_not_beat_an_unknown_or_get_cleared_by_speed_tests.
// The 9B is installed. Its Quick failure puts the untested 4B on Home.
function offers() {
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
  return {initial,failed,saved,alternative}
}

const launches = page => page.evaluate(()=>window.commands.filter(c=>c.name==='start').map(({args:{offer}})=>
  [offer.job,offer.model,offer.modelBytes,offer.runtimeBytes]))

for (const route of ['reset','local-review']) {
  for (const gesture of ['double click','two separate clicks']) {
    test(`${route} cannot authorize the new action under the pointer · ${gesture}`,async t=>{
      const {initial,failed,saved,alternative} = offers()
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
      // Listen before the guard runs on document. If a layout change moves the
      // second control away, this is no longer exercising the critical path.
      await page.evaluate(()=>{
        window.hits=[]
        window.addEventListener('click',e=>window.hits.push(
          [e.target.closest('button')?.dataset.action,e.detail]
        ),true)
      })
      // In this layout the middle of Check alternatives becomes Download & test.
      // The start of the review link becomes Try it in chat.
      const at = fromResult ? {} : {position:{x:28,y:10}}
      if (gesture==='double click') {
        await trigger.dblclick({...at,delay:70})
      } else {
        // Independent clicks can both have detail 1 when a new element appears.
        const box = await trigger.boundingBox()
        const x = box.x+(at.position?.x ?? box.width/2)
        const y = box.y+(at.position?.y ?? box.height/2)
        await page.mouse.click(x,y)
        await page.waitForTimeout(100)
        await page.mouse.click(x,y)
      }
      assert.deepEqual(await page.evaluate(()=>window.hits),[
        [route,1],[fromResult ? 'test' : 'chat',gesture==='double click' ? 2 : 1],
      ])
      assert.deepEqual(await launches(page),before)
      const target = action(fromResult ? 'test' : 'chat')
      assert.equal(await target.innerText(),fromResult ? 'Download & test' : 'Try it in chat')
      if (gesture==='double click') {
        await target.press('Enter')
      } else {
        await page.waitForTimeout(750)
        await target.click(fromResult ? {} : {position:{x:28,y:34}})
      }
      const next = fromResult ? alternative.setup : saved
      assert.deepEqual(await launches(page),[...before,[fromResult ? 'test' : 'chat',next.model.id,next.modelBytes,0]])
    })
  }
}
