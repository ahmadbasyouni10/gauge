import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, open, screenshot } from './browser.mjs'
import { browser } from './suite.mjs'

// Check the composited image. The canvas can contain the level when a full-page
// screenshot taken during resize shows only an empty card behind it.
async function checkLevel(page, png, fraction) {
  const {drawn, filled, expected} = await page.evaluate(async ({bytes,fraction})=>{
    const {bodies} = await import('/solid.js')
    const {rest} = await import('/meter.js')
    const image = await createImageBitmap(new Blob([bytes],{type:'image/png'}))
    const ctx = new OffscreenCanvas(image.width,image.height).getContext('2d')
    ctx.drawImage(image,0,0)
    const box = document.querySelector('.instrument .assembly canvas').getBoundingClientRect()
    const {w,h,d,room} = bodies.card, {yaw,pitch} = rest.card
    const scale = Math.min(box.width/room[0],box.height/room[1])
    // Read columns of the shroud between the two fans, up from the bottom of the glass.
    const columns = [144,148,152,164,168,172].map(at=>{
      const across = (at-w/2)*Math.cos(yaw)-d/2*Math.sin(yaw), back = -d/2*Math.cos(yaw)-(at-w/2)*Math.sin(yaw)
      const bottom = box.top+box.height/2+scale*(h/2*Math.cos(pitch)-back*Math.sin(pitch))
      const height = Math.round(scale*h*Math.cos(pitch))
      const {data} = ctx.getImageData(Math.round(box.left+box.width/2+scale*across),Math.round(bottom)-height,1,height)
      const blue = Array.from({length:height},(_,y)=>data[4*y+2]>data[4*y]+30)
      const level = height-blue.indexOf(true)
      return {level,filled:blue.filter(Boolean).length/level}
    }).sort((a,b)=>a.level-b.level)
    // The surface seen from above adds a fixed band over the waterline.
    const band = d*Math.sin(pitch)/Math.cos(yaw)
    return {drawn:columns[3].level,filled:columns[3].filled,expected:scale*(fraction*h*Math.cos(pitch)+band)}
  },{bytes:new Uint8Array(png),fraction})
  // Thin line work on the shroud crosses the liquid.
  assert(Math.abs(drawn-expected)<=2 && filled>.75,
    `Expected ${expected.toFixed(1)} px of liquid at the measured level, drew ${drawn} (${filled})`)
}

for (const motion of ['reduce','no-preference']) {
  test('Home keeps the recorded level below the fold after resizing with motion '+motion,async t=>{
    const data = fixture()
    const {used,total} = data.machine.gpus[0]
    const {page,capture,close} = await open(browser,{data,motion})
    t.after(close)
    const canvas = page.locator('.instrument .assembly canvas')
    for (const [width,height] of [[800,700],[610,410],[480,540],[610,410]]) {
      await page.setViewportSize({width,height})
      if (width===800) continue
      const box = await canvas.boundingBox()
      // The smallest window shows the top of the stage, never the liquid.
      assert(width===480 ? box.y+box.height/2>=height : box.y>=height,'The liquid should be below the fold')
      await checkLevel(page,await screenshot(page),used/total)
      assert.equal(await page.evaluate(()=>scrollY),0)
      await capture(`home-meter-${motion}-${width}`)
    }
    await canvas.evaluate(el=>el.scrollIntoView({block:'center'}))
    await checkLevel(page,await page.screenshot(),used/total)
  })
}
