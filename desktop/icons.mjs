// Render the same vector mark at the device's native icon sizes.
import { chromium } from 'playwright'
import { readFile, writeFile } from 'node:fs/promises'

const path = new URL('src-tauri/icons/', import.meta.url)
const source = await readFile(new URL('gauge.svg', path), 'utf8')
const sizes = [16, 24, 32, 48, 64, 128, 256]
const browser = await chromium.launch({channel: process.env.GAUGE_BROWSER})
try {
  const page = await browser.newPage()
  const data = await page.evaluate(async ({sizes, source}) => {
    return Promise.all(sizes.map(async size => {
      const img = new Image()
      img.src = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
        source.replaceAll('="128"', '="' + size + '"'))
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      canvas.getContext('2d').drawImage(img, 0, 0)
      return canvas.toDataURL().split(',')[1]
    }))
  }, {sizes: [...sizes, 1024], source})
  await writeFile(new URL('1024x1024.png', path), Buffer.from(data.pop(), 'base64'))
  const images = data.map(base64 => Buffer.from(base64, 'base64'))
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let next = header.length
  images.forEach((png, i) => {
    const offset = 6 + i * 16
    header[offset] = header[offset + 1] = sizes[i] % 256
    header.writeUInt16LE(1, offset + 4)
    header.writeUInt16LE(32, offset + 6)
    header.writeUInt32LE(png.length, offset + 8)
    header.writeUInt32LE(next, offset + 12)
    next += png.length
  })
  await writeFile(new URL('icon.ico', path), Buffer.concat([header, ...images]))
  await writeFile(new URL('128x128.png', path), images[sizes.indexOf(128)])
} finally {
  await browser.close()
}
