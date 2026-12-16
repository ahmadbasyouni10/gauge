import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { open } from './browser.mjs'
import { browser } from './suite.mjs'

// Forced colors can erase a gradient and leave every mark in the DOM.
// Count painted pixels by column, using the canvas just above as the reference.
async function ink(locator) {
  const {x,y,width,height} = await locator.boundingBox()
  const clip = {x:Math.floor(x),y:Math.floor(y)-4,width:Math.ceil(width),height:height+4}
  const png = await locator.page().screenshot({clip})
  return locator.page().evaluate(async bytes=>{
    const bitmap = await createImageBitmap(new Blob([bytes],{type:'image/png'}))
    const {width,height} = bitmap
    const ctx = new OffscreenCanvas(width,height).getContext('2d')
    ctx.drawImage(bitmap,0,0)
    const pixels = new Uint32Array(ctx.getImageData(0,0,width,height).data.buffer)
    return Array.from({length:width},(_,x)=>{
      let count = 0
      for (let y=4;y<height;y++) if (pixels[y*width+x]!==pixels[0]) count++
      return count
    })
  },new Uint8Array(png))
}

for (const colorScheme of ['light','dark']) {
  test('replay keeps phases, prompt and token marks in forced '+colorScheme+' colors',async t=>{
    const data = JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url)))
    const trace = data.setup.last.trace
    const {page,action,close} = await open(browser,{data})
    t.after(close)
    await page.emulateMedia({forcedColors:'active',colorScheme})
    assert(await page.evaluate(()=>matchMedia('(forced-colors: active)').matches))
    await action('record').press('Enter')
    await action('replay').press('Enter')
    const slider = page.getByRole('slider',{name:'Replay time'})
    const jump = phase=>page.locator('button[data-phase='+phase+']').press('Enter')
    for (const width of [1220,320]) {
      await page.setViewportSize({width,height:820})
      await jump('load')
      for (let i=0;i<4;i++) await slider.press('PageUp')
      assert.match(await slider.getAttribute('aria-valuetext'),/Load report · 58%/)
      const rail = await ink(page.locator('.pulses'))
      const column = ms=>Math.round(rail.length*ms/trace.doneMs)
      const load = rail[column(trace.promptMs/2)]
      const read = rail[column((trace.promptMs+trace.tokenMs[0])/2)]
      assert(load>0 && read>load,'Loading and prompt reading must be distinguishable')
      assert(rail[column(Number(await slider.inputValue()))]>load,'The playhead must stand out on the track')
      const bars = await page.locator('.bus i').all()
      assert.equal(bars.length,2)
      for (const bar of bars) {
        const marks = await ink(bar)
        const pending = Math.max(...marks.slice(-8))
        assert(pending>0 && Math.max(...marks.slice(0,8))>pending,'Partial load progress')
      }
      await jump('read')
      assert.equal(Number(await slider.inputValue()),trace.promptMs)
      const batch = await ink(page.locator('.batch i'))
      assert(batch.some(n=>n>0) && batch.includes(0),'Prompt marks must be visible and separated')
      await jump('write')
      assert.equal(Number(await slider.inputValue()),trace.tokenMs[0])
      await slider.press('End')
      assert.match(await slider.getAttribute('aria-valuetext'),/Wrote · 128 tokens/)
      const end = await ink(page.locator('.pulses'))
      const x = column(trace.tokenMs[64])
      const mark = counts=>Math.max(...counts.slice(x-2,x+3))
      assert(mark(rail)>0 && mark(end)>mark(rail),'The same token must change when it arrives')
      const line = await page.locator('.signal path').evaluate(el=>getComputedStyle(el).stroke)
      const highlight = await page.locator('.pulses i.arrived').first().evaluate(el=>getComputedStyle(el).backgroundColor)
      assert.equal(line,highlight,'Recorded GPU use should follow the system highlight')
      assert(await slider.evaluate(el=>el===document.activeElement && getComputedStyle(el).outlineWidth==='2px'))
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
  })
}
