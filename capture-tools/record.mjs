import { chromium } from 'playwright-core'
import fs from 'node:fs'

const EXE = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell'
const OUT = process.env.HOME + '/workspace/spotter-assessment/captures'
const TMP = '/tmp/spotter-video'
fs.rmSync(TMP, { recursive: true, force: true })

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] })
async function addTileRelay(ctx) {
  // This sandbox's Chromium cannot reach tile hosts through its proxy
  // (CONNECT fails), while Node fetch can. Relay tile images only;
  // the app itself is untouched and a normal browser loads tiles
  // directly from Esri.
  await ctx.route('**server.arcgisonline.com/**', async (route) => {
    try {
      const resp = await fetch(route.request().url(), { headers: { 'User-Agent': 'spotter-assessment-capture/1.0' } })
      const buf = Buffer.from(await resp.arrayBuffer())
      await route.fulfill({ status: resp.status, contentType: 'image/png', body: buf })
    } catch { await route.abort() }
  })
}

const ctx = await browser.newContext({
  viewport: { width: 1440, height: 950 },
  recordVideo: { dir: TMP, size: { width: 1440, height: 950 } },
})
await addTileRelay(ctx)
const page = await ctx.newPage()
const video = page.video()

// 'load' rather than 'networkidle': relayed tiles can keep the
// network busy past the networkidle timeout in this sandbox.
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'load' })
await page.waitForTimeout(3000) // empty state, map settled

await page.click('text=Try a sample route')
await page.waitForSelector('.card', { timeout: 60000 })
await page.waitForTimeout(4000) // routes drawn in, tiles settled

// Open a checkpoint popup (checkpoints are numbered pin markers).
const pins = page.locator('.leaflet-marker-icon')
const pn = await pins.count()
let opened = false
for (let i = 0; i < pn && !opened; i++) {
  try {
    await pins.nth(i).click({ timeout: 1200 })
    await page.waitForSelector('.leaflet-popup', { timeout: 700 })
    opened = true
  } catch { /* next */ }
}
if (!opened) {
  const paths = page.locator('.leaflet-overlay-pane path')
  const n = await paths.count()
  for (let i = n - 1; i >= 0; i--) {
    try {
      await paths.nth(i).click({ timeout: 1200, force: true })
      await page.waitForSelector('.leaflet-popup', { timeout: 700 })
      break
    } catch { /* next */ }
  }
}
await page.waitForTimeout(3500)
await page.mouse.click(1150, 130) // dismiss popup
await page.waitForTimeout(800)

// Step through the hour strip by hand, block by block.
for (let h = 0; h <= 30; h += 2) {
  await page.evaluate((v) => {
    document.querySelector(`.hour-block[data-hour="${v}"]`)?.click()
  }, h)
  await page.waitForTimeout(160)
}
await page.waitForTimeout(1200)

// Play the forecast animation.
await page.click('.play-btn')
await page.waitForTimeout(7000)
await page.click('.play-btn') // pause
await page.waitForTimeout(800)

// Shift departure by +6 hours and watch the answer reload.
await page.getByRole('button', { name: '+6 hours' }).click()
await page.waitForSelector('.card', { timeout: 60000 })
await page.waitForTimeout(4000)

await ctx.close()
const src = await video.path()
fs.copyFileSync(src, `${OUT}/flow-recording.webm`)
console.log('video saved from', src)
await browser.close()
console.log('RECORDING DONE')
