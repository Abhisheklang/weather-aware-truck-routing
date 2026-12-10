import { chromium } from 'playwright-core'

const EXE = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell'
const OUT = process.env.HOME + '/workspace/spotter-assessment/captures'
const URL = 'http://127.0.0.1:5173/'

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


async function openPopup(page) {
  // Checkpoints are numbered pin markers now; click one to open its
  // popup. Fall back to overlay paths if no pin takes the click.
  const pins = page.locator('.leaflet-marker-icon')
  const pn = await pins.count()
  for (let i = 0; i < pn; i++) {
    try {
      await pins.nth(i).click({ timeout: 1200 })
      await page.waitForSelector('.leaflet-popup', { timeout: 700 })
      return true
    } catch { /* try the next pin */ }
  }
  const paths = page.locator('.leaflet-overlay-pane path')
  const n = await paths.count()
  for (let i = n - 1; i >= 0; i--) {
    try {
      await paths.nth(i).click({ timeout: 1200, force: true })
      await page.waitForSelector('.leaflet-popup', { timeout: 700 })
      return true
    } catch { /* try the next path */ }
  }
  return false
}

function setHour(page, value) {
  return page.evaluate((v) => {
    document.querySelector(`.hour-block[data-hour="${v}"]`)?.click()
  }, value)
}

// ---------- Desktop ----------
const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } })
await addTileRelay(ctx)
const page = await ctx.newPage()
await page.goto(URL, { waitUntil: 'networkidle' })
await page.waitForSelector('.leaflet-tile-loaded', { timeout: 20000 }).catch(() => {})
await page.waitForTimeout(2500)
await page.screenshot({ path: `${OUT}/01-empty-state.png` })
console.log('01 empty state done')

await page.click('text=Try a sample route')
await page.waitForSelector('.card', { timeout: 60000 })
await page.waitForTimeout(3500) // tiles + draw-in animation settle
await page.screenshot({ path: `${OUT}/02-sample-result-map.png` })
console.log('02 sample result done')

const popupOk = await openPopup(page)
await page.waitForTimeout(600)
await page.screenshot({ path: `${OUT}/03-checkpoint-popup.png` })
console.log('03 popup done, opened =', popupOk)
await page.keyboard.press('Escape')
await page.mouse.click(1100, 120) // dismiss popup by clicking empty map

await setHour(page, 24)
await page.waitForTimeout(900)
await page.screenshot({ path: `${OUT}/04-heatmap-slider-24h.png` })
console.log('04 heatmap 24h done')

await page.locator('.compare').scrollIntoViewIfNeeded()
await page.waitForTimeout(500)
await page.locator('.compare').screenshot({ path: `${OUT}/05-comparison-table.png` })
console.log('05 comparison done')
await page.locator('.risk-legend').scrollIntoViewIfNeeded()
await page.waitForTimeout(400)
await page.locator('.risk-legend').screenshot({ path: `${OUT}/09-risk-legend.png` })
console.log('09 risk legend done')

await page.locator('.sidebar').evaluate((el) => { el.scrollTop = 0 })
await page.getByRole('button', { name: '+6 hours' }).click()
await page.waitForSelector('.loading-state', { timeout: 5000 }).catch(() => {})
await page.waitForSelector('.card', { timeout: 60000 })
await page.waitForTimeout(2500)
await page.screenshot({ path: `${OUT}/06-shifted-departure-plus-6h.png` })
console.log('06 shifted done')

// Hour strip smoothness probe: step 0..48 quickly, measure frame times.
await page.evaluate(() => {
  window.__times = []
  window.__running = true
  let last = performance.now()
  const loop = (t) => {
    window.__times.push(t - last)
    last = t
    if (window.__running) requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
})
for (let h = 0; h <= 48; h++) {
  await setHour(page, h)
  await page.waitForTimeout(16)
}
await page.waitForTimeout(300)
const frameStats = await page.evaluate(() => {
  window.__running = false
  const times = window.__times
  const sorted = [...times].sort((a, b) => a - b)
  return {
    frames: times.length,
    medianMs: Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10,
    p95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)] * 10) / 10,
    over33ms: times.filter((t) => t > 33).length,
  }
})
console.log('slider frame stats:', JSON.stringify(frameStats))
await ctx.close()

// ---------- Phone width ----------
const pctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
await addTileRelay(pctx)
const ppage = await pctx.newPage()
// 'load' rather than 'networkidle': relayed tiles can keep the
// network busy past the networkidle timeout in this sandbox.
await ppage.goto(URL, { waitUntil: 'load' })
await ppage.waitForTimeout(2500)
await ppage.screenshot({ path: `${OUT}/07-phone-empty.png` })
console.log('07 phone empty done')
await ppage.click('text=Try a sample route')
await ppage.waitForSelector('.card', { timeout: 60000 })
await ppage.waitForTimeout(3000)
await ppage.screenshot({ path: `${OUT}/08-phone-result.png` })
const overflow = await ppage.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
console.log('08 phone result done, horizontal overflow =', overflow)
await pctx.close()

await browser.close()
console.log('ALL SHOTS DONE')
