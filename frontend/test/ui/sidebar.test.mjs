import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, out, saves, calls, sleep } from './helper.mjs'

const h = harness()

const TREE = {
  'C:\\Work\\Notes\\note.md': 'first note\n',
  'C:\\Work\\Notes\\item 2.md': '# Second\n\nbody\n',
  'C:\\Work\\Notes\\item 10.md': '# Tenth\n',
  'C:\\Work\\Notes\\Recipes\\bread.md': '# Bread\n',
  'C:\\Work\\Notes\\Recipes\\Soups\\leek.md': '# Leek soup\n',
  'C:\\Work\\Plans\\spring.md': '# Spring\n',
}

async function open({ prefs = { sidebarOpen: true, sidebarRoot: 'C:\\Work\\Notes' }, files = TREE, doc = {}, viewport } = {}) {
  const current = { path: 'C:\\Work\\Notes\\note.md', name: 'note.md', dir: 'C:\\Work\\Notes', ...doc }
  const context = { prefs, files }
  const page = await h.open(files[current.path] || '', current, viewport)
  await page.addInitScript((c) => { window.__mockPrefs = c.prefs; window.__mockFiles = c.files }, context)
  await page.reload()
  await page.waitForSelector('body[data-ready]')
  return page
}

const row = (page, name) => page.locator(`#side-tree [role="treeitem"]:has(.tree-name:text-is("${name}"))`)
const names = (page) => page.locator('#side-tree .tree-name').allInnerTexts()
const writes = (page) => page.evaluate(() => window.__mock.writes)
const set = (page, values) => page.evaluate((v) => Object.assign(window.__mock, v), values)
const shows = (page, name) => page.waitForFunction((n) => document.title === `${n} - Meadow`, name)
const doc = '.doc.is-active'
const editorText = (page) => page.locator(`${doc} .note-rich`).innerText()
const inEditor = (page) => page.evaluate(() => document.activeElement.classList.contains('note-rich'))

test('closed on first run; toggling is remembered and keeps the editor focus', async () => {
  const page = await open({ prefs: {} })
  assert.equal(await page.locator('#sidebar').isVisible(), false)
  assert.deepEqual(await calls(page, 'ListDir'), [], 'nothing is listed while closed')
  await page.click('#sidebar-toggle')
  await row(page, 'note.md').waitFor()
  assert.equal(await inEditor(page), true)
  assert.equal(await page.locator('#side-name').innerText(), 'Notes', "the open file's folder")
  await page.keyboard.press('Control+Shift+E')
  assert.equal(await page.locator('#sidebar').isVisible(), false)
  await page.keyboard.press('Control+Shift+E')
  assert.equal(await inEditor(page), true)
  await page.reload()
  await page.waitForSelector('body[data-ready]')
  await row(page, 'note.md').waitFor()
  await page.click('#side-collapse')
  await page.reload()
  await page.waitForSelector('body[data-ready]')
  assert.equal(await page.locator('#sidebar').isVisible(), false)
})

test('folders first, natural order, lazy expand, open file marked and revealed', async () => {
  const page = await open({ doc: { path: 'C:\\Work\\Notes\\Recipes\\Soups\\leek.md', name: 'leek.md', dir: 'C:\\Work\\Notes\\Recipes\\Soups' } })
  await row(page, 'leek.md').waitFor()
  assert.deepEqual(await names(page), ['Recipes', 'Soups', 'leek.md', 'bread.md', 'item 2.md', 'item 10.md', 'note.md'])
  assert.equal(await row(page, 'leek.md').getAttribute('aria-selected'), 'true')
  assert.equal(await row(page, 'leek.md').getAttribute('aria-level'), '3')
  assert.equal(await row(page, 'leek.md').getAttribute('title'), 'C:\\Work\\Notes\\Recipes\\Soups\\leek.md')
  await row(page, 'Recipes').click()
  assert.equal(await row(page, 'Recipes').getAttribute('aria-expanded'), 'false')
  assert.equal(await row(page, 'bread.md').count(), 0)
})

test('unsaved edits are saved after another file opens, with the caret at its top', async () => {
  const page = await open()
  await page.keyboard.type('edited ')
  await row(page, 'item 2.md').click()
  await shows(page, 'item 2.md')
  await page.waitForFunction(() => window.__mock.writes.length === 1)
  assert.deepEqual(await writes(page), [['C:\\Work\\Notes\\note.md', 'edited first note\n']])
  assert.equal(await row(page, 'item 2.md').getAttribute('aria-selected'), 'true')
  await page.keyboard.type('Z')
  await page.waitForFunction(() => window.__mock.writes.length === 2)
  assert.deepEqual((await writes(page))[1], ['C:\\Work\\Notes\\item 2.md', '# ZSecond\n\nbody\n'])
})

test('a failed save does not stop another file opening; its tab stays unsaved', async () => {
  const page = await open()
  await set(page, { nextSave: { ok: false, conflict: false, error: 'disk full' } })
  await page.keyboard.type('x')
  await page.waitForSelector('#toast:has-text("disk full")')
  await row(page, 'item 2.md').click()
  await shows(page, 'item 2.md')
  assert.equal(await page.locator('.tab.is-unsaved .tab-name').innerText(), 'note.md')
  await page.locator('.tab', { hasText: 'note.md' }).click()
  assert.match(await editorText(page), /xfirst note/)
  assert.equal(await page.locator(`${doc} .note-rich`).getAttribute('contenteditable'), 'true')
})

test('a conflict stays with its own file while others open', async () => {
  const page = await open()
  await set(page, { disk: 'theirs\n' })
  await page.keyboard.type('x')
  await page.waitForSelector('.conflict:not([hidden])')
  await row(page, 'item 2.md').click()
  await shows(page, 'item 2.md')
  assert.equal(await page.locator(`${doc} .conflict`).isVisible(), false)
  assert.deepEqual(await writes(page), [])
  await page.locator('.tab', { hasText: 'note.md' }).click()
  await page.click(`${doc} .conflict-keep`)
  await page.waitForFunction(() => window.__mock.writes.length === 1)
  assert.deepEqual(await writes(page), [['C:\\Work\\Notes\\note.md', 'xfirst note\n']])
})

test('a slow save of one file never lands in another', async () => {
  const page = await open()
  await set(page, { delay: 700, openDelay: 300 })
  await page.keyboard.type('one ')
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'Save')) // autosave in flight
  await page.keyboard.type('two ')
  await row(page, 'item 2.md').click()
  await page.locator(`${doc} .note-rich`).focus() // back in the old file while the new one is on its way
  await page.keyboard.type('three ') // belongs to the old file
  await shows(page, 'item 2.md')
  await page.keyboard.type('new ')
  await sleep(2500) // past any pending autosave
  const all = await writes(page)
  const last = (name) => all.filter(([path]) => path === `C:\\Work\\Notes\\${name}`).at(-1)[1]
  assert.equal(last('note.md'), 'one two three first note\n')
  assert.equal(last('item 2.md'), '# new Second\n\nbody\n')
  assert.deepEqual([...new Set((await calls(page, 'Save')).map((c) => c[1]))], [1, 2])
})

test('quick clicks: the last one wins', async () => {
  const page = await open()
  await set(page, { openDelay: 300 })
  await row(page, 'item 2.md').click()
  await row(page, 'item 10.md').click()
  await row(page, 'Recipes').click()
  await row(page, 'bread.md').click()
  await shows(page, 'bread.md')
  await sleep(500)
  assert.equal(await page.title(), 'bread.md - Meadow')
  assert.equal(await editorText(page), 'Bread')
  assert.equal((await calls(page, 'OpenFile')).some((c) => c[1].endsWith('item 10.md')), false, 'superseded before it began')
  assert.deepEqual(await page.locator('.tab-name').allInnerTexts(), ['note.md', 'bread.md'])
  assert.deepEqual(await saves(page), [])
})

test('undo never brings the previous file back, formatted or raw', async () => {
  const page = await open()
  await page.keyboard.type('typed ')
  await row(page, 'item 2.md').click()
  await shows(page, 'item 2.md')
  await page.keyboard.press('Control+z')
  assert.equal(await editorText(page), 'Second\n\nbody')
  await page.click('#view-raw')
  await page.keyboard.type('raw ')
  await row(page, 'item 10.md').click()
  await shows(page, 'item 10.md')
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z')
  assert.equal(await page.inputValue(`${doc} .raw`), '# Tenth\n')
  await page.click('#view-formatted')
  await page.keyboard.press('Control+z')
  assert.equal(await editorText(page), 'Tenth')
})

test('a file that is gone leaves the current one', async () => {
  const page = await open()
  await page.evaluate(() => { delete window.__mock.files['C:\\Work\\Notes\\item 2.md'] })
  await row(page, 'item 2.md').click()
  await page.waitForSelector('#toast:has-text("no longer exists")')
  assert.equal(await page.title(), 'note.md - Meadow')
  assert.equal(await page.locator(`${doc} .note-rich`).getAttribute('contenteditable'), 'true')
})

test('a blank document with text keeps its tab, and asks when it is closed', async () => {
  const blank = { path: '', name: 'Untitled', dir: '', isNew: true }
  const page = await open({ doc: blank })
  await page.locator('.tab', { hasText: 'Untitled' }).click() // the folder map is in front at first
  await page.keyboard.type('draft')
  await row(page, 'item 2.md').click()
  await shows(page, 'item 2.md')
  assert.deepEqual(await page.locator('.tab-name').allInnerTexts(), ['Untitled', 'item 2.md'])
  await page.locator('.tab', { hasText: 'Untitled' }).click()
  await page.keyboard.press('Control+w')
  assert.equal(await page.locator('#close-dialog p').innerText(), 'Save this document before closing?')
  await page.click('#close-dialog button[value="cancel"]')
  await sleep(200) // the dialog reports its answer on the next frame
  assert.equal(await editorText(page), 'draft')
  await page.keyboard.press('Control+w')
  await page.click('#close-dialog button[value="discard"]')
  await shows(page, 'item 2.md')
  assert.deepEqual(await page.locator('.tab-name').allInnerTexts(), ['item 2.md'])
  assert.deepEqual(await writes(page), [])
})

test('Ctrl+click and middle click open a new window', async () => {
  const page = await open()
  await row(page, 'item 2.md').click({ modifiers: ['Control'] })
  await row(page, 'item 10.md').click({ button: 'middle' })
  assert.deepEqual((await calls(page, 'OpenWindow')).map((c) => c[1].split('\\').pop()), ['item 2.md', 'item 10.md'])
  assert.deepEqual(await calls(page, 'OpenFile'), [])
})

test('up to the parent keeps what was open; choose folder', async () => {
  const page = await open()
  await row(page, 'Recipes').click()
  await page.click('#side-up')
  await row(page, 'Plans').waitFor()
  assert.equal(await page.locator('#side-name').innerText(), 'Work')
  assert.equal(await row(page, 'Notes').getAttribute('aria-expanded'), 'true')
  assert.equal(await row(page, 'Recipes').getAttribute('aria-expanded'), 'true')
  assert.equal(await row(page, 'note.md').getAttribute('aria-selected'), 'true')
  assert.equal((await calls(page, 'SetPrefs')).at(-1)[1].sidebarRoot, 'C:\\Work')
  await set(page, { pickNext: 'C:\\Work\\Plans' })
  await page.click('#side-choose')
  await row(page, 'spring.md').waitFor()
  assert.deepEqual(await names(page), ['spring.md'])
})

test('a remembered folder that is gone falls back to the file folder', async () => {
  const page = await open({ prefs: { sidebarOpen: true, sidebarRoot: 'D:\\Gone' } })
  await row(page, 'note.md').waitFor()
  assert.equal(await page.locator('#side-name').innerText(), 'Notes')
})

test('window focus refreshes and keeps expansion and scroll', async () => {
  const files = { ...TREE }
  for (let i = 0; i < 80; i++) files[`C:\\Work\\Notes\\z${i}.md`] = 'z\n'
  const page = await open({ files })
  await row(page, 'Recipes').click()
  await page.locator('#side-tree').evaluate((n) => { n.scrollTop = 600 })
  await page.evaluate(() => {
    window.__mock.files['C:\\Work\\Notes\\Recipes\\new.md'] = 'n\n'
    window.dispatchEvent(new Event('focus'))
  })
  await row(page, 'new.md').waitFor({ state: 'attached' })
  assert.equal(await row(page, 'Recipes').getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('#side-tree').evaluate((n) => n.scrollTop), 600)
})

test('keyboard: arrows move, expand, collapse; Enter opens', async () => {
  const page = await open()
  await row(page, 'Recipes').waitFor()
  await row(page, 'note.md').focus()
  await page.keyboard.press('Home')
  const at = () => page.evaluate(() => document.activeElement.querySelector('.tree-name')?.textContent)
  assert.equal(await at(), 'Recipes')
  await page.keyboard.press('ArrowRight')
  await row(page, 'bread.md').waitFor()
  await page.keyboard.press('ArrowRight')
  assert.equal(await at(), 'Soups')
  await page.keyboard.press('ArrowDown')
  assert.equal(await at(), 'bread.md')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await at(), 'Recipes')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await row(page, 'Recipes').getAttribute('aria-expanded'), 'false')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowDown')
  assert.equal(await at(), 'item 2.md')
  assert.equal(await page.locator('#side-tree [tabindex="0"]').count(), 1)
  await page.keyboard.press('Enter')
  await shows(page, 'item 2.md')
  assert.equal(await inEditor(page), true)
})

test('resize: drag within 180-500, double click resets, remembered', async () => {
  const page = await open()
  const width = async () => (await page.locator('#sidebar').boundingBox()).width
  assert.equal(await width(), 240)
  const drag = async (x) => {
    const box = await page.locator('#side-resize').boundingBox()
    await page.mouse.move(box.x + 3, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(x, box.y + 200, { steps: 4 })
    await page.mouse.up()
  }
  await drag(360)
  assert.equal(await width(), 360)
  await drag(900)
  assert.equal(await width(), 500)
  await drag(20)
  assert.equal(await width(), 180)
  assert.equal((await calls(page, 'SetPrefs')).at(-1)[1].sidebarWidth, 180)
  await page.locator('#side-resize').dblclick()
  assert.equal(await width(), 240)
})

test('narrow window: overlays the document and closes after a pick, still remembered open', async () => {
  const page = await open({ viewport: { width: 480, height: 800 } })
  await row(page, 'item 2.md').waitFor()
  assert.equal((await page.locator('#stage').boundingBox()).width, 480, 'the document keeps its width')
  await row(page, 'item 2.md').click()
  await shows(page, 'item 2.md')
  assert.equal(await page.locator('#sidebar').isVisible(), false)
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('prefs'))?.sidebarOpen ?? true), true)
  await page.click('#sidebar-toggle')
  assert.equal(await page.locator('#sidebar').isVisible(), true)
})

test('screenshots', async () => {
  const long = 'Quarterly planning notes for the community garden volunteers.md'
  const files = {
    'C:\\Demo\\Garden\\Planting plan.md': '# Planting plan\n\nWhat goes where this spring.\n\n## Beds\n\n- [x] Measure the beds\n- [ ] Order compost\n\n| Plant | Spacing |\n| --- | --- |\n| Tomato | 60 cm |\n',
    'C:\\Demo\\Garden\\Seed list.md': 'x\n',
    ['C:\\Demo\\Garden\\' + long]: 'x\n',
    'C:\\Demo\\Garden\\Meetings\\2026\\Spring\\Kickoff.md': 'x\n',
    'C:\\Demo\\Garden\\Meetings\\2026\\Autumn.md': 'x\n',
    'C:\\Demo\\Garden\\Meetings\\Index.md': 'x\n',
    'C:\\Demo\\Garden\\Recipes\\Green soup.md': 'x\n',
  }
  const doc = { path: 'C:\\Demo\\Garden\\Planting plan.md', name: 'Planting plan.md', dir: 'C:\\Demo\\Garden' }
  for (const [width, height] of [[1000, 800], [1920, 1080], [480, 800]]) {
    const page = await open({ files, doc, prefs: { sidebarOpen: true, sidebarRoot: 'C:\\Demo\\Garden' }, viewport: { width, height } })
    for (const name of ['Meetings', '2026', 'Spring']) await row(page, name).click()
    await page.mouse.move(width - 5, height - 5)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.screenshot({ path: `${out}sidebar-${width}x${height}.png` })
  }
})
