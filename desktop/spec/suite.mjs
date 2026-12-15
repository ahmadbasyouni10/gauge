import { after, beforeEach } from 'node:test'
import { launch } from './browser.mjs'

// A name filter can skip every test in a file. Launch only for a test that runs.
export let browser
beforeEach(async () => { browser ??= await launch() })
after(async () => { await browser?.close() })
