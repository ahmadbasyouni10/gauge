import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'

async function launch(t, job, data, width = 1220, height = 820, colorScheme) {
  const ui = await open(browser,{data,manualClock:true,motion:'no-preference'})
  t.after(ui.close)
  const {page,action} = ui
  await page.setViewportSize({width,height})
  if (colorScheme) await page.emulateMedia({forcedColors:'active',colorScheme})
  if (job === 'xray') await action('setup').press('Enter')
  const start = await holdNextReply(page,'start')
  await action(job).press('Enter')
  await start.wait()
  await page.evaluate(job=>{window.stage={job,stage:'preflight',fraction:null}},job)
  await start.release()
  // The page rises into place once. No later step may move it again.
  await page.locator('.working').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)))
  const button = action('cancel')
  const original = await button.elementHandle()
  const box = await button.boundingBox()
  const advance = async (stage,fraction = null) => {
    await page.evaluate(state=>{window.stage=state},{job,stage,fraction})
    await page.clock.runFor(240)
  }
  const step = async (stage,fraction = null) => {
    await advance(stage,fraction)
    assert.deepEqual(await button.boundingBox(),box,stage)
    assert(await original.evaluate(el=>el.isConnected && el===document.activeElement),stage)
    assert.equal(await page.locator('progress').getAttribute('value'),fraction===null ? null : String(fraction))
  }
  const stops = () => page.evaluate(()=>window.commands.filter(c=>c.name==='stop').map(c=>c.args))
  await page.keyboard.press('Tab')
  assert(await original.evaluate(el=>el===document.activeElement))
  return {...ui,box,step,advance,stops}
}

async function progressReading(page) {
  const session = await page.context().newCDPSession(page)
  const {nodes} = await session.send('Accessibility.getFullAXTree')
  await session.detach()
  return nodes.find(n=>!n.ignored && n.role.value==='progressbar')
}

// A full-page capture can drop Edge's forced palette when it resizes the viewport.
async function viewport(page,name) {
  if (process.env.GAUGE_SHOTS) await page.screenshot({path:resolve(process.env.GAUGE_SHOTS,name+'-fixture.png')})
}

for (const [width,height,input,scheme] of [
  [320,380,'Space'],[320,640,'pointer','dark'],[610,410,'Space','light'],[1220,820,'pointer'],
]) {
  test('Cancel stays under a held '+input+' across job steps at '+width+' px',async t=>{
    const data = fixture()
    const {setup} = data
    const [file] = setup.model.files
    setup.model.files = [{...file,bytes:2**30},{...file,bytes:2**31,sha256:'a'.repeat(64)}]
    setup.installed = false
    setup.modelBytes = 2**31
    const {page,box,step,stops} = await launch(t,'test',data,width,height,scheme)
    assert(box.width>=24 && box.height>=24 && box.y+box.height+4<=height)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await step('runtime')
    await step('runtime',0)
    await step('runtime',0.4)
    await step('device')
    await step('file',2/3)
    const transfer = await progressReading(page)
    assert.equal(transfer.name.value,'Downloading the model')
    assert.match(transfer.description.value,/^66% of the 3\.0\sGiB model$/)
    if (scheme) {
      assert(await page.evaluate(()=>{
        const ring = getComputedStyle(document.activeElement)
        return matchMedia('(forced-colors:active)').matches && ring.outlineWidth==='2px' && ring.outlineOffset==='2px'
      }))
      const clip = await page.locator('progress').boundingBox()
      const pixels = await page.screenshot({clip})
      assert(await page.evaluate(async bytes=>{
        const bitmap = await createImageBitmap(new Blob([bytes],{type:'image/png'}))
        const {width,height} = bitmap
        const ctx = new OffscreenCanvas(width,height).getContext('2d')
        ctx.drawImage(bitmap,0,0)
        const sample = x=>ctx.getImageData(x,height/2,1,1).data.join(',')
        return sample(width/4)!==sample(3*width/4)
      },new Uint8Array(pixels)), 'The filled part must be visible in forced colors')
    }
    const prefix = 'job-'+width+(scheme ? '-forced-'+scheme : '')
    await viewport(page,prefix+'-transfer')
    if (input==='pointer') {
      await page.mouse.move(box.x+box.width/2,box.y+box.height-5)
      await page.mouse.down()
    } else await page.keyboard.down('Space')
    await step('verify')
    await step('runtime')
    await step('load')
    assert.equal(await page.getByRole('progressbar').count(),0)
    assert.doesNotMatch((await page.locator('.working > :not(.live)').allInnerTexts()).join('\n'),/%|GiB model/)
    await viewport(page,prefix+'-loading')
    if (input==='pointer') await page.mouse.up()
    else {
      await step('load',0.5)
      await step('prompt')
      await step('generate')
      await step('check',1/3)
      await page.keyboard.up('Space')
    }
    await page.getByRole('heading',{name:'Test cancelled'}).waitFor()
    assert.deepEqual(await stops(),[{sessionId:'1'}])
  })
}

for (const job of ['chat','xray']) {
  test(job+' startup keeps Cancel focused until the worker starts stopping',async t=>{
    const {page,step,advance,stops} = await launch(t,job,fixture(),320,380)
    await step('verify',0.6)
    await step('runtime')
    await step('load')
    assert.equal(await page.locator('h1').innerText(),job==='chat' ? 'Loading the model' : 'Recording a forward pass')
    await page.keyboard.down('Space')
    await advance('stopping')
    await page.keyboard.up('Space')
    assert.equal(await page.locator('[data-action="cancel"]').count(),0)
    assert.deepEqual(await stops(),[])
  })
}

test('only a new heading is announced and unchanged polls leave the page alone',async t=>{
  const data = fixture()
  data.setup.localCopyBytes = 2**30
  const {page,step,advance} = await launch(t,'test',data)
  await page.evaluate(()=>{
    window.words = []
    window.changes = 0
    const live = document.querySelector('#announce')
    new MutationObserver(()=>window.words.push(live.textContent)).observe(live,{childList:true})
    new MutationObserver(records=>window.changes+=records.length)
      .observe(document.querySelector('main'),{subtree:true,childList:true,characterData:true,attributes:true})
  })
  const quietPolls = async ()=>{
    const counts = ()=>page.evaluate(()=>[window.changes,window.commands.filter(c=>c.name==='status').length])
    const [writes,reads] = await counts()
    await page.clock.runFor(1200)
    assert.deepEqual(await counts(),[writes,reads+5])
  }
  await step('verify')
  await step('verify',0)
  await step('verify',0.5)
  await quietPolls()
  const copy = await progressReading(page)
  assert.equal(copy.name.value,'Copying and checking files')
  assert.equal(copy.description.value,'50% through the temporary copy and file check')
  await step('verify',0.501)
  await step('verify')
  await step('load')
  await step('load',0.7)
  await step('load')
  await step('generate')
  await quietPolls()
  assert.deepEqual(await page.evaluate(()=>window.words),[
    'Checking the model file','Copying and checking files','Checking the model file',
    'Loading the model','Measuring writing speed',
  ])
  await advance('saving')
  assert.equal(await page.locator('[data-action="cancel"]').count(),0)
})
