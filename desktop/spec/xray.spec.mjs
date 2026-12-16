import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { open } from './browser.mjs'

const operation = (stage, op, shape, layer = null, device = null) => ({ stage, op, shape, layer, device })
const graph = (nodes, omitted = 0) => ({ nodes, omitted })
const sample = {
  promptTokens: 6,
  prefill: graph([
    operation('embedding','GET_ROWS',[4096,6,1,1],null,'Host'),
    operation('attention','FLASH_ATTN_EXT',[64,14,6,1],0,'CUDA0'),
    operation('layout','VIEW',[24576,0,1,1],null,'CUDA0'),
    operation('experts','MUL_MAT_ID',[1024,2,6,1],3,'CUDA0'),
    operation('output','MUL_MAT',[151936,1,1,1],null,'Host'),
  ]),
  decode: graph([
    operation('embedding','GET_ROWS',[4096,1,1,1],null,'CPU'),
    operation('other','ADD',[64,14,1,1]),
  ]),
}

async function mount(data) {
  const handle = await open(browser)
  const { page } = handle
  await page.addStyleTag({url:'/xray.css'})
  await page.evaluate(async trace => {
    const {xrayView, Xray} = await import('/xray.js')
    const root = document.getElementById('workspace')
    root.innerHTML = xrayView(window.data,trace)
    window.viewer = new Xray(root,window.data,trace)
  }, data)
  return handle
}

test('Home opens a completed untimed recording through Setup details', async t => {
  const {page,action,capture,close} = await open(browser)
  t.after(close)
  await page.evaluate(trace=>{
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async (name,args) => {
      const reply = await invoke(name,args)
      if (name === 'start' && args.offer.job === 'xray') {
        window.stage = {stage:'complete',job:'xray',graph:trace}
      }
      return reply
    }
  },sample)
  await action('setup').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button',{name:'Run X-ray'}).press('Enter')
  const slider = page.getByRole('slider',{name:'Recorded operation'})
  await slider.waitFor()
  assert.equal(await dialog.isVisible(),false)
  assert.equal(await page.locator('.chat,.result').count(),0)
  assert.match(await page.locator('.xray .origin').innerText(),/Untimed run/i)
  assert.equal(await slider.getAttribute('max'),String(sample.prefill.nodes.length))
  await slider.press('ArrowRight')
  assert.match(await slider.getAttribute('aria-valuetext'),/Prefill.*Attention.*FLASH_ATTN_EXT/)
  await capture('xray-complete-fixture')
  await action('home').press('Enter')
  await action('test').waitFor()
  assert.equal(await slider.count(),0)
  const offers = await page.evaluate(()=>window.commands.filter(c=>c.name==='start').map(c=>c.args.offer))
  assert.equal(offers.length,1)
  assert.equal(offers[0].job,'xray')
  assert.equal(offers[0].modelBytes+offers[0].runtimeBytes,0)
})

test('X-ray pairs positions, preserves anonymous operations and switches between unequal passes', async () => {
  const {page, close, capture} = await mount(sample)
  const slider = page.getByRole('slider',{name:'Recorded operation'})
  const pair = page.locator('.xr-tensor')
  assert.equal(await slider.inputValue(),'1')
  assert.equal(await page.locator('.xr-stage h2').innerText(),'Embedding')
  assert.match(await pair.first().innerText(),/24,576 elements[\s\S]*Host/)
  assert.match(await pair.last().innerText(),/4,096 elements[\s\S]*CPU/)
  await capture('xray-embedding')
  await slider.focus()
  await page.keyboard.press('ArrowRight')
  assert.match(await slider.getAttribute('aria-valuetext'),/Layer 0.*64 by 14 by 6 by 1.*CUDA0/)
  assert.match(await pair.last().innerText(),/ADD[\s\S]*Unknown/)
  await page.getByRole('button',{name:'Next operation'}).click()
  assert.match(await slider.getAttribute('aria-valuetext'),/No layer label/)
  assert.match(await pair.first().innerText(),/Empty dimension[\s\S]*0 elements/)
  assert.match(await pair.last().innerText(),/No operation recorded/)
  await capture('xray-zero')
  await page.getByRole('combobox',{name:/by layer/}).selectOption({label:'Layer 3'})
  assert.equal(await page.locator('.xr-stage h2').innerText(),'Experts')
  await page.getByRole('combobox',{name:/by stage/}).selectOption({label:'Output'})
  assert.equal(await slider.inputValue(),'5')
  assert.equal(await page.getByRole('button',{name:'Next operation'}).isDisabled(),true)
  await page.getByRole('button',{name:'Next token',exact:true}).click()
  assert.equal(await slider.inputValue(),'2')
  assert.equal(await page.locator('.xr-stage h2').innerText(),'Unlabeled stage')
  assert.equal(await page.getByRole('combobox',{name:/by layer/}).count(),0)
  assert.match(await slider.getAttribute('aria-valuetext'),/Decode.*Operation 2 of 2.*ADD.*Buffer unknown/)
  assert.equal(await pair.last().getAttribute('data-active'),'true')
  await capture('xray-next-token-fixture')
  await page.getByRole('button',{name:'Previous operation'}).click()
  assert.equal(await slider.inputValue(),'1')
  await page.evaluate(() => window.viewer.dispose())
  await page.getByRole('button',{name:'Next operation'}).click()
  assert.equal(await slider.inputValue(),'1')
  await close()
})

test('X-ray reaches the last retained operation and discloses truncation', async () => {
  const nodes = Array.from({length:8192}, (_,i) => sample.prefill.nodes[i % 5])
  nodes[8191] = operation('layout','VIEW',[9007199254740991,8,1,1])
  const {page, close, capture} = await mount({...sample,prefill:graph(nodes,43)})
  const slider = page.getByRole('slider')
  await slider.press('End')
  assert.equal(await slider.inputValue(),'8192')
  assert.match(await page.locator('.xr-omitted').innerText(),/43 operations omitted/)
  assert.match(await page.locator('.xr-tensor').first().innerText(),/72,057,594,037,927,928 elements/)
  await capture('xray-partial')
  await slider.press('Home')
  assert.equal(await slider.inputValue(),'1')
  for (const [width,height] of [[1220,820],[940,720],[380,820],[320,820],[240,540]]) {
    await page.setViewportSize({width,height})
    const positions = await page.evaluate(() => {
      const range = document.querySelector('.xray input')
      return [1,2,3,4,5,2000].map(value => {
        range.value = value
        range.dispatchEvent(new Event('input', {bubbles:true}))
        return [document.querySelector('.xr-actions').getBoundingClientRect().top,
          document.documentElement.scrollWidth, document.querySelector('.xr-scale span:last-child').offsetHeight]
      })
    })
    const top = positions.map(p => p[0])
    assert.ok(Math.max(...top) - Math.min(...top) <= 1, 'Controls moved while stepping at '+width)
    assert.ok(positions.every(p => p[1] <= width && p[2] < 24), 'Clipped chart at '+width)
    if (width === 380) await capture('xray-narrow')
    if (width === 240) {
      const home = page.locator('.xray .toolbar [data-action="home"]')
      assert.ok(await home.evaluate(el=>el.scrollWidth<=el.clientWidth && el.offsetHeight<=48))
      await page.evaluate(()=>window.scrollTo(0,0))
      await capture('xray-240')
    }
  }
  await close()
})
