// The folder map on its own page: map.js bundled in memory, driven in the installed Edge with a made-up tree.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium, webkit } from 'playwright-core'

const src = fileURLToPath(new URL('../../src/ui/', import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let browser
let js
let css
let pages = []

before(async () => {
  const bundle = async (options) => (await build({ bundle: true, write: false, ...options })).outputFiles[0].text
  js = await bundle({ stdin: { contents: "import { createMap } from './map.js'; window.createMap = createMap", resolveDir: src } })
  css = await bundle({ entryPoints: [src + 'map.css'] })
  browser = await (process.env.UI_BROWSER === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'msedge' }))
})
after(() => browser?.close())
afterEach(async () => {
  const done = pages.splice(0)
  const problems = done.flatMap((p) => p.problems)
  await Promise.all(done.map((p) => p.close()))
  assert.deepEqual(problems, [])
})

async function open(root = 'C:\\Vault', options = {}, context = {}) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, ...context })
  pages.push(page)
  page.problems = []
  page.on('console', (m) => m.type() === 'error' && page.problems.push(m.text()))
  page.on('pageerror', (e) => page.problems.push(String(e)))
  await page.setContent('<!doctype html><style>html,body{margin:0}#m{position:fixed;inset:0}</style><div id="m"></div>')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: js })
  await page.evaluate(() => {
    const m = Date.now() / 1000 - 3 * 86400
    const file = (n) => ({ n, m })
    window.tree = { n: 'Vault', c: [{ n: 'Alpha', c: [{ n: 'Deep', c: [file('bottom.md')] }, file('one.md'), file('two.md')] }, { n: 'Beta', c: [file('three.md')] }, file('root.md'), file('<img src=x onerror=alert(1)>.md')] }
    window.log = []
    window.answer = (root) => ({ path: root, name: 'Vault', error: '', truncated: false, tree })
    window.map = createMap({
      element: document.getElementById('m'),
      scan: async (root) => window.answer(root),
      onOpen: (p) => log.push(['open', p]),
      onMenu: (p, x, y) => log.push(['menu', p, Math.round(x), Math.round(y)]),
      onLeave: () => log.push(['leave']),
    })
  })
  if (options.show !== false) {
    await page.evaluate((r) => map.show(r, { current: '' }), root)
    await settle(page)
  }
  return page
}
const settle = (page) => page.waitForFunction(() => !map.state().moving)
const state = (page) => page.evaluate(() => map.state())
const log = (page) => page.evaluate(() => window.log.splice(0))
const at = (page, path) => page.evaluate((p) => map.at(p), path)
// folders are clicked above their middle, where no name lies
async function click(page, path, options) {
  const p = await at(page, path)
  assert.ok(p, `${path} is on the map`)
  await page.mouse.click(p.x, p.y - (p.r > 20 ? p.r / 2 : 0), options)
  return p
}
const level = async (page, path) => {
  await page.waitForFunction((p) => map.state().path === p && !map.state().moving, path)
}

test('grows out of the hub, then drifts', async () => {
  const page = await open('C:\\Vault', { show: false })
  await page.evaluate(() => map.show('C:\\Vault'))
  await page.waitForFunction(() => map.state().moving && map.at('C:\\Vault\\Alpha'))
  const early = await at(page, 'C:\\Vault\\Alpha')
  await settle(page)
  const late = await at(page, 'C:\\Vault\\Alpha')
  const far = (p) => Math.hypot(p.x - 600, p.y - 400)
  assert.ok(far(late) > far(early) + 40)
  const { frames } = await state(page)
  await sleep(1000)
  const drawn = (await state(page)).frames - frames
  assert.ok(drawn > 5 && drawn <= 36, `ambient motion is capped near 30 fps, drew ${drawn}`)
})

test('a window in the background shows the whole map, not the first frame of its growth', async () => {
  const page = await open('C:\\Vault', { show: false })
  await page.evaluate(() => { document.hasFocus = () => false; map.show('C:\\Vault') })
  await page.waitForFunction(() => map.at('C:\\Vault\\Alpha'))
  const p = await at(page, 'C:\\Vault\\Alpha')
  assert.ok(Math.hypot(p.x - 600, p.y - 400) > 100)
})

for (const [root, sep] of [['C:\\Vault', '\\'], ['C:\\', '\\'], ['/home/vault', '/'], ['/', '/']]) {
  test(`into a folder, open a file, breadcrumb back (root ${root})`, async () => {
    const base = root.endsWith(sep) ? root : root + sep
    const page = await open(root)
    await click(page, base + 'Alpha')
    await level(page, base + 'Alpha')
    await click(page, `${base}Alpha${sep}one.md`)
    assert.deepEqual(await log(page), [['open', `${base}Alpha${sep}one.md`]])
    await page.getByRole('button', { name: 'Vault' }).click()
    await level(page, root)
    await click(page, base + 'root.md')
    assert.deepEqual(await log(page), [['open', base + 'root.md']])
  })
}

test('usable while flying, and a double click on a folder does not bounce back', async () => {
  const page = await open()
  await click(page, 'C:\\Vault\\Alpha', { clickCount: 2 })
  await sleep(400)
  assert.equal((await state(page)).path, 'C:\\Vault\\Alpha')
  await settle(page)
  // the empty background goes one level out
  await page.mouse.click(1180, 780)
  await level(page, 'C:\\Vault')
})

test('right click asks for a menu, and names stay text', async () => {
  const page = await open()
  const p = await click(page, 'C:\\Vault\\root.md', { button: 'right' })
  const [[kind, path, x, y]] = await log(page)
  assert.deepEqual([kind, path], ['menu', 'C:\\Vault\\root.md'])
  assert.ok(Math.abs(x - p.x) < 4 && Math.abs(y - p.y) < 4)
  const odd = await at(page, 'C:\\Vault\\<img src=x onerror=alert(1)>.md')
  await page.mouse.move(odd.x, odd.y)
  assert.equal(await page.locator('.mm-read b').textContent(), '<img src=x onerror=alert(1)>.md')
  assert.equal(await page.locator('.mm-read small').textContent(), 'changed 3 days ago')
  assert.equal(await page.locator('img').count(), 0)
})

test('keyboard: arrows, Enter, Backspace and Escape', async () => {
  const page = await open()
  assert.match(await page.locator('canvas[tabindex]').getAttribute('aria-label'), /Folder map/)
  const spoken = () => page.locator('[aria-live]').textContent()
  // press towards the item until it is the one announced
  const reach = async (path, want) => {
    let from = { x: 600, y: 400 }
    for (let i = 0; i < 8 && !want.test(await spoken()); i++) {
      const to = await at(page, path)
      const dx = to.x - from.x
      const dy = to.y - from.y
      await page.keyboard.press(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : dy > 0 ? 'ArrowDown' : 'ArrowUp')
      const name = (await spoken()).replace(/^Folder /, '').split(', ')[0]
      from = (await at(page, path.slice(0, path.lastIndexOf('\\') + 1) + name)) || from
    }
    assert.match(await spoken(), want)
  }
  await reach('C:\\Vault\\Alpha', /^Folder Alpha, 3 notes$/)
  await page.keyboard.press('Enter')
  await level(page, 'C:\\Vault\\Alpha')
  await reach('C:\\Vault\\Alpha\\one.md', /^one\.md/)
  await page.keyboard.press('Enter')
  assert.deepEqual(await log(page), [['open', 'C:\\Vault\\Alpha\\one.md']])
  await page.keyboard.press('Backspace')
  await level(page, 'C:\\Vault')
  assert.match(await spoken(), /^Folder Alpha/) // lands on the folder just left
  await page.keyboard.press('Enter')
  await level(page, 'C:\\Vault\\Alpha')
  await page.keyboard.press('Escape')
  await level(page, 'C:\\Vault')
  assert.deepEqual(await log(page), [])
  await page.keyboard.press('Escape')
  assert.deepEqual(await log(page), [['leave']])
})

test('wheel zooms, drag pans without clicking, a rescan keeps the place, double click recentres', async () => {
  const page = await open()
  const before = await at(page, 'C:\\Vault\\root.md')
  await page.mouse.move(before.x, before.y)
  await page.mouse.wheel(0, -500)
  await page.waitForFunction(() => map.state().zoom > 1.5)
  const zoomed = await at(page, 'C:\\Vault\\root.md')
  assert.ok(Math.hypot(zoomed.x - before.x, zoomed.y - before.y) < 12, 'zooms about the pointer')
  await page.mouse.move(1100, 700)
  await page.mouse.down()
  await page.mouse.move(1000, 640, { steps: 4 })
  await page.mouse.up()
  const moved = await at(page, 'C:\\Vault\\root.md')
  assert.ok(Math.abs(moved.x - zoomed.x + 100) < 8 && Math.abs(moved.y - zoomed.y + 60) < 8)
  await sleep(300)
  const { zoom } = await state(page)
  await page.evaluate(() => map.show('C:\\Vault'))
  assert.equal((await state(page)).zoom, zoom)
  await page.mouse.dblclick(1190, 790)
  await page.waitForFunction(() => map.state().zoom === 1)
  assert.equal((await state(page)).path, 'C:\\Vault')
})

test('hide stops the loop and frees the canvas; show starts afresh', async () => {
  const page = await open()
  await click(page, 'C:\\Vault\\Alpha')
  await page.evaluate(() => map.hide())
  const gone = await state(page)
  assert.deepEqual([gone.looping, gone.pixels, gone.path], [false, 0, ''])
  assert.equal(await page.evaluate(() => map.visible), false)
  await sleep(400)
  assert.equal((await state(page)).frames, gone.frames)
  await page.evaluate(() => map.show('C:\\Vault'))
  await level(page, 'C:\\Vault')
})

test('a window without focus stops drawing', async () => {
  const page = await open()
  await page.evaluate(() => {
    document.hasFocus = () => false
    dispatchEvent(new Event('blur'))
  })
  const { frames, looping } = await state(page)
  await sleep(300)
  assert.deepEqual([(await state(page)).frames, looping], [frames, false])
  await page.evaluate(() => {
    delete document.hasFocus
    dispatchEvent(new Event('focus'))
  })
  await page.waitForFunction((n) => map.state().frames > n + 3, frames)
})

test('reduced motion: one still frame per change, no flights', async () => {
  const page = await open('C:\\Vault', {}, { reducedMotion: 'reduce' })
  const { frames } = await state(page)
  await sleep(300)
  assert.deepEqual([(await state(page)).frames, (await state(page)).looping], [frames, false])
  await click(page, 'C:\\Vault\\Alpha')
  assert.equal((await state(page)).moving, false)
  assert.equal((await state(page)).path, 'C:\\Vault\\Alpha')
})

test('scanning, empty, error, truncated, and an older scan is ignored', async () => {
  const page = await open('C:\\Vault', { show: false })
  const msg = page.locator('.mm-msg')
  await page.evaluate(() => {
    const good = window.answer
    window.answer = (root) => (root === 'slow' ? new Promise((r) => { window.finish = () => r(good(root)) }) : good(root))
    window.good = good
    map.show('slow')
  })
  assert.equal(await msg.textContent(), 'Reading folder…')
  await page.evaluate(() => map.show('C:\\Vault'))
  await page.evaluate(() => finish())
  await level(page, 'C:\\Vault')
  const show = (tree) => page.evaluate(async (t) => {
    window.answer = (root) => ({ ...good(root), ...t })
    map.hide()
    await map.show('C:\\Vault')
  }, tree)
  await show({ tree: { n: 'Vault', c: [] } })
  assert.equal(await msg.textContent(), 'No markdown files here')
  await show({ error: 'That folder could not be read.' })
  assert.equal(await msg.textContent(), 'That folder could not be read.')
  await show({ truncated: true })
  assert.equal(await page.locator('.mm-note').textContent(), 'Showing the first 20,000 files')
  assert.equal(await msg.isVisible(), false)
  await page.evaluate(async () => {
    window.answer = () => { throw new Error('gone') }
    map.hide()
    await map.show('C:\\Vault')
  })
  assert.equal(await msg.textContent(), 'gone')
  await page.keyboard.press('Escape')
  assert.deepEqual(await log(page), [['leave']])
})
