import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, open, screenshot } from './browser.mjs'
import { browser } from './suite.mjs'

// Check the composited image. The canvas can contain copper when a full-page
// screenshot taken during resize shows only the bare card behind it.
async function checkLevel(page, png, fraction) {
  const {inside, above} = await page.evaluate(async ({bytes,fraction})=>{
    const image = await createImageBitmap(new Blob([bytes],{type:'image/png'}))
    const ctx = new OffscreenCanvas(image.width,image.height).getContext('2d')
    ctx.drawImage(image,0,0)
    const box = document.querySelector('canvas.medium').getBoundingClientRect()
    const width = Math.floor(box.width/2)
    const x = Math.round(box.left+box.width/4)
    const copper = depth=>{
      const y = Math.round(box.bottom-depth*box.height)
      const row = ctx.getImageData(x,y,width,1).data
      let count = 0
      for (let i=0;i<row.length;i+=4) {
        if (row[i]>row[i+1]+20 && row[i+1]>row[i+2]+10) count++
      }
      return count/width
    }
    return {inside:copper(fraction/2),above:copper(fraction*1.5)}
  },{bytes:new Uint8Array(png),fraction})
  assert(inside>.8 && above<.1, `Expected copper below the measured level (${inside}), bare card above (${above})`)
}

for (const motion of ['reduce','no-preference']) {
  test('Home keeps the recorded level below the fold after resizing with motion '+motion,async t=>{
    const data = fixture()
    const {used,total} = data.machine.gpus[0]
    const {page,close} = await open(browser,{data,motion})
    t.after(close)
    for (const [width,height] of [[800,700],[610,410],[480,540],[610,410]]) {
      await page.setViewportSize({width,height})
      if (width===800) continue
      const box = await page.locator('canvas.medium').boundingBox()
      assert(box.y>=height,'The entire chamber should be below the fold')
      await checkLevel(page,await screenshot(page),used/total)
      assert.equal(await page.evaluate(()=>scrollY),0)
    }
    await page.evaluate(()=>document.querySelector('canvas.medium').scrollIntoView({block:'center'}))
    await checkLevel(page,await page.screenshot(),used/total)
  })
}
