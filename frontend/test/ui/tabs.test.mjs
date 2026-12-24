// Tabs and the left/right split.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, out, saves, calls, sleep } from './helper.mjs'

const h = harness()

const dir = 'C:\\Work\\Notes'
const at = (name) => `${dir}\\${name}`
const FILES = {
  [at('note.md')]: 'first note\n',
  [at('two.md')]: 'second\n',
  [at('three.md')]: 'third\n',
  [at('Recipes\\two.md')]: 'other two\n',
}

// note.md is open and the sidebar shows its folder.
async function open({ files = FILES, doc = {}, viewport = { width: 1200, height: 800 }, platform = 'Win32' } = {}) {
  const current = { path: at('note.md'), name: 'note.md', dir, ...doc }
  const page = await h.open(files[current.path] || '', current, viewport)
  await page.addInitScript((c) => {
    window.__platform = c.platform
    window.__mockFiles = c.files
    window.__mockPrefs = { sidebarOpen: true, sidebarRoot: 'C:\\Work\\Notes' }
  }, { files, platform })
  await page.reload()
  await page.waitForSelector('body[data-ready]')
  await row(page, 'three.md').waitFor()
  return page
}

const row = (page, name) => page.locator(`#side-tree [role="treeitem"][title$="Notes\\\\${name}"]`)
const tab = (page, name) => page.locator('.tab', { has: page.locator(`.tab-name:text-is("${name}")`) })
const group = (page, n) => page.locator('.group').nth(n)
const rich = (page, n) => group(page, n).locator('.doc:not([hidden]) .note-rich')
// the tab names of each group, the selected one marked with *
const layout = (page) => page.evaluate(() => [...document.querySelectorAll('.group')].map((g) =>
  [...g.querySelectorAll('.tab')].map((t) => (t.getAttribute('aria-selected') === 'true' ? '*' : '') + t.querySelector('.tab-name').textContent)))
const writes = (page) => page.evaluate(() => window.__mock.writes)
const lastWrite = async (page, name) => (await writes(page)).filter(([p]) => p === at(name)).at(-1)?.[1]
const written = (page, name, text) => page.waitForFunction(([p, t]) => window.__mock.files[p] === t, [at(name), text])
const menu = async (page, target, item) => {
  await target.click({ button: 'right' })
  await page.locator('#more-menu button', { hasText: new RegExp(`^${item}(Ctrl.*)?$`) }).click()
}
const entries = async (page, target) => {
  await target.click({ button: 'right' })
  const all = await page.locator('#more-menu button span:first-child').allInnerTexts()
  await page.keyboard.press('Escape')
  return all
}

// Pick up `source` and hold it at a fraction of `target`'s box.
async function hold(page, source, target, fx = 0.5, fy = 0.5) {
  const from = await source.boundingBox()
  const to = await target.boundingBox()
  await page.mouse.move(from.x + 20, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width * fx, to.y + to.height * fy, { steps: 6 })
}
const drag = async (page, ...args) => {
  await hold(page, ...args)
  await page.mouse.up()
}
const stage = (page) => page.locator('#stage')

test('a click previews, the next preview replaces it, editing or double click keeps it', async () => {
  const page = await open()
  await row(page, 'two.md').click()
  await tab(page, 'two.md').waitFor()
  assert.match(await tab(page, 'two.md').getAttribute('class'), /is-preview/)
  await row(page, 'three.md').click()
  await tab(page, 'three.md').waitFor()
  assert.deepEqual(await layout(page), [['note.md', '*three.md']])
  assert.equal((await calls(page, 'CloseFile')).length, 1)
  await page.keyboard.type('x')
  assert.doesNotMatch(await tab(page, 'three.md').getAttribute('class'), /is-preview/)
  await row(page, 'two.md').click()
  await tab(page, 'two.md').waitFor()
  await row(page, 'two.md').dblclick()
  assert.doesNotMatch(await tab(page, 'two.md').getAttribute('class'), /is-preview/)
  assert.deepEqual(await layout(page), [['note.md', 'three.md', '*two.md']])
  await row(page, 'note.md').click() // open already: just go there
  assert.deepEqual(await layout(page), [['*note.md', 'three.md', 'two.md']])
  assert.equal(await page.title(), 'note.md - Meadow')
  assert.equal(await row(page, 'note.md').getAttribute('aria-selected'), 'true')
})

test('two documents side by side each save under their own id and text', async () => {
  const page = await open()
  await menu(page, row(page, 'two.md'), 'Open to the right')
  await tab(page, 'two.md').waitFor()
  assert.deepEqual(await layout(page), [['*note.md'], ['*two.md']])
  await rich(page, 0).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' left')
  await rich(page, 1).click() // at once, before the first has autosaved
  await page.keyboard.press('End')
  await page.keyboard.type(' right')
  await written(page, 'note.md', 'first note left\n')
  await written(page, 'two.md', 'second right\n')
  const ids = new Set((await calls(page, 'Save')).map((c) => `${c[1]}:${c[2]}`))
  assert.deepEqual([...ids].sort(), ['1:first note left\n', '2:second right\n'])
})

test('moving a tab keeps its unsaved text, undo history and view', async () => {
  const page = await open()
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await page.evaluate(() => { window.__mock.delay = 3000 })
  await page.keyboard.type('typed ')
  await page.keyboard.press('Control+\\')
  assert.deepEqual(await layout(page), [['*note.md'], ['*two.md']])
  assert.equal(await rich(page, 1).innerText(), 'typed second')
  await page.keyboard.type('more ') // the caret came along
  assert.equal(await rich(page, 1).innerText(), 'typed more second')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z')
  assert.equal(await rich(page, 1).innerText(), 'second')
  await page.click('#view-raw')
  await menu(page, tab(page, 'two.md'), 'Move to the left')
  assert.deepEqual(await layout(page), [['note.md', '*two.md']])
  assert.equal(await page.locator('.doc.is-active .raw').isVisible(), true)
})

test('each tab keeps its own scroll place', async () => {
  const long = Array.from({ length: 200 }, (_, i) => `Line ${i}`).join('\n\n') + '\n'
  const page = await open({ files: { ...FILES, [at('note.md')]: long } })
  const top = () => page.locator('.doc.is-active .scroll').evaluate((n) => n.scrollTop)
  await page.locator('.doc.is-active .scroll').evaluate((n) => { n.scrollTop = 1500 })
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await tab(page, 'note.md').click()
  assert.ok(Math.abs(await top() - 1500) < 5)
  await page.keyboard.press('Control+\\')
  assert.ok(Math.abs(await top() - 1500) < 40, String(await top()))
})

test('dragging a file: left, middle and right of the document area; Esc cancels', async () => {
  const page = await open()
  await hold(page, row(page, 'two.md'), stage(page), 0.9)
  assert.equal(await page.locator('.drag-label').innerText(), 'two.md')
  assert.equal(await page.locator('.drop-zone').isVisible(), true)
  await page.screenshot({ path: out + 'tabs-mid-drag-1200x800.png' })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await page.locator('.drag-label, .drop-zone').count(), 0)
  assert.deepEqual(await calls(page, 'OpenFile'), [])
  await drag(page, row(page, 'two.md'), stage(page), 0.9)
  await tab(page, 'two.md').waitFor()
  assert.deepEqual(await layout(page), [['*note.md'], ['*two.md']])
  await drag(page, row(page, 'three.md'), stage(page), 0.4) // middle third, over the left group
  await tab(page, 'three.md').waitFor()
  assert.deepEqual(await layout(page), [['note.md', '*three.md'], ['*two.md']])
  assert.doesNotMatch(await tab(page, 'three.md').getAttribute('class'), /is-preview/)
})

test('dragging a file to the left makes the new group on the left', async () => {
  const page = await open()
  await drag(page, row(page, 'two.md'), stage(page), 0.1)
  await tab(page, 'two.md').waitFor()
  assert.deepEqual(await layout(page), [['*two.md'], ['*note.md']])
  await page.locator('.group').nth(1).waitFor()
})

test('dragging tabs reorders, splits and joins; the empty group goes', async () => {
  const page = await open()
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await row(page, 'three.md').dblclick()
  await tab(page, 'three.md').waitFor()
  await drag(page, tab(page, 'three.md'), tab(page, 'note.md'), 0.2)
  assert.deepEqual(await layout(page), [['*three.md', 'note.md', 'two.md']])
  await drag(page, tab(page, 'note.md'), stage(page), 0.9)
  assert.deepEqual(await layout(page), [['*three.md', 'two.md'], ['*note.md']])
  await drag(page, tab(page, 'note.md'), group(page, 0).locator('.strip'), 0.95)
  assert.deepEqual(await layout(page), [['three.md', 'two.md', '*note.md']])
  assert.equal(await page.locator('.split-handle').count(), 0)
  assert.deepEqual(await calls(page, 'CloseFile'), [])
})

test('the menus only offer what would do something', async () => {
  const page = await open()
  assert.deepEqual(await entries(page, tab(page, 'note.md')), ['Close', 'Open in new window'])
  assert.deepEqual(await entries(page, row(page, 'note.md')), ['Open in new window'])
  assert.deepEqual(await entries(page, row(page, 'two.md')), ['Open', 'Open to the left', 'Open to the right', 'Open in new window'])
  await menu(page, row(page, 'two.md'), 'Open to the left')
  await tab(page, 'two.md').waitFor()
  assert.deepEqual(await layout(page), [['*two.md'], ['*note.md']])
  assert.deepEqual(await entries(page, tab(page, 'two.md')), ['Close', 'Move to the right', 'Open in new window'])
  await menu(page, tab(page, 'two.md'), 'Open in new window')
  assert.deepEqual((await calls(page, 'OpenWindow')).map((c) => c[1]), [at('two.md')])
})

test('close others and close all; the last tab of a group takes the group', async () => {
  const page = await open()
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await menu(page, row(page, 'three.md'), 'Open to the right')
  await tab(page, 'three.md').waitFor()
  await tab(page, 'three.md').locator('.tab-close').click()
  await tab(page, 'three.md').waitFor({ state: 'detached' })
  assert.deepEqual(await layout(page), [['note.md', '*two.md']])
  await menu(page, tab(page, 'note.md'), 'Close others')
  await tab(page, 'two.md').waitFor({ state: 'detached' })
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await menu(page, tab(page, 'two.md'), 'Close all')
  await tab(page, 'note.md').waitFor({ state: 'detached' })
  assert.deepEqual(await layout(page), [[]])
  assert.equal(await page.locator('#map').isVisible(), true, 'nothing open: the folder map')
  assert.equal(await page.locator('.note-toolbar button:not(:disabled)').count(), 0)
  assert.equal(await page.locator('#save-state').isVisible(), false)
  assert.equal((await calls(page, 'CloseFile')).length, 4)
})

test('a middle click closes; closing saves first', async () => {
  const page = await open()
  await page.keyboard.type('x')
  await tab(page, 'note.md').click({ button: 'middle' })
  await tab(page, 'note.md').waitFor({ state: 'detached' })
  assert.equal(await lastWrite(page, 'note.md'), 'xfirst note\n')
})

test('a tab whose save fails or conflicts stays open and shows why', async () => {
  const page = await open()
  await page.evaluate(() => { window.__mock.nextSave = { ok: false, conflict: false, error: 'disk full' } })
  await page.keyboard.type('x')
  await page.keyboard.press('Control+w')
  await page.waitForSelector('#toast:has-text("disk full")')
  await sleep(100)
  assert.deepEqual(await layout(page), [['*note.md']])
  assert.deepEqual(await calls(page, 'CloseFile'), [])
  await page.evaluate(() => { window.__mock.disk = 'theirs\n' })
  await page.keyboard.type('y')
  await row(page, 'two.md').click()
  await tab(page, 'two.md').waitFor()
  await tab(page, 'note.md').locator('.tab-close').click({ force: true })
  await page.waitForSelector('#toast:has-text("choose which version")')
  assert.deepEqual(await layout(page), [['*note.md', 'two.md']])
  assert.equal(await page.locator('.doc.is-active .conflict').isVisible(), true)
  assert.equal(await page.locator('.doc.is-active .note-rich').getAttribute('contenteditable'), 'true')
})

test('closing the window saves every document and asks for each blank one', async () => {
  const page = await open()
  await page.keyboard.type('a ')
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await page.keyboard.type('b ')
  await page.keyboard.press('Control+n')
  await tab(page, 'Untitled').waitFor()
  await page.keyboard.type('draft')
  await tab(page, 'note.md').click()
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.locator('#close-dialog button[value="discard"]').click()
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'ConfirmClose'))
  assert.equal(await lastWrite(page, 'note.md'), 'a first note\n')
  assert.equal(await lastWrite(page, 'two.md'), 'b second\n')
  assert.equal((await calls(page, 'SaveAs')).length, 0)
})

test('one conflicting document stops the window closing and comes to the front; the others are saved', async () => {
  const page = await open()
  await page.evaluate(() => { window.__mock.disk = 'theirs\n' })
  await page.keyboard.type('x')
  await page.waitForSelector('.conflict:not([hidden])')
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await page.keyboard.type('b ')
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'CancelClose'))
  assert.deepEqual(await layout(page), [['*note.md', 'two.md']])
  assert.deepEqual(await writes(page), [[at('two.md'), 'b second\n']])
  assert.deepEqual(await calls(page, 'ConfirmClose'), [])
})

test('an outside change to a hidden tab reloads that one only', async () => {
  const page = await open()
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await page.evaluate(() => window.__mock.external('changed outside\n', 1))
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'Reload'))
  assert.equal(await page.locator('.doc.is-active .note-rich').innerText(), 'second')
  await tab(page, 'note.md').click()
  await page.locator('.doc.is-active .note-rich', { hasText: 'changed outside' }).waitFor()
  assert.deepEqual((await calls(page, 'Reload')).map((c) => c[1]), [1])
  assert.deepEqual(await saves(page), [])
})

test('the first file takes the place of an untouched Untitled; + makes a new one', async () => {
  const page = await open({ doc: { path: '', name: 'Untitled', dir: '' } })
  await row(page, 'two.md').click()
  await tab(page, 'two.md').waitFor()
  assert.deepEqual(await layout(page), [['*two.md']])
  await page.click('.tab-new')
  await tab(page, 'Untitled').waitFor()
  assert.deepEqual(await layout(page), [['two.md', '*Untitled']])
})

test('same names show their folder; the tooltip is the full path', async () => {
  const page = await open()
  await row(page, 'two.md').dblclick()
  await page.locator('#side-tree [role="treeitem"][data-dir]').click()
  await row(page, 'Recipes\\\\two.md').dblclick()
  await page.locator('.tab').nth(2).waitFor()
  assert.deepEqual(await page.locator('.tab-dir').allInnerTexts(), ['', 'Notes', 'Recipes'])
  assert.equal(await page.locator('.tab').nth(2).getAttribute('title'), at('Recipes\\two.md'))
})

test('keys: next, previous, focus a side, move across, close, new, map', async () => {
  const page = await open()
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await page.keyboard.press('Control+Tab')
  assert.deepEqual(await layout(page), [['*note.md', 'two.md']])
  await page.keyboard.press('Control+Shift+Tab')
  assert.deepEqual(await layout(page), [['note.md', '*two.md']])
  await page.keyboard.press('Control+\\')
  await page.keyboard.press('Control+1')
  assert.equal(await page.title(), 'note.md - Meadow')
  await page.keyboard.press('Control+2')
  assert.equal(await page.title(), 'two.md - Meadow')
  await page.keyboard.press('Control+n')
  await tab(page, 'Untitled').waitFor()
  await page.keyboard.press('Control+w')
  await tab(page, 'Untitled').waitFor({ state: 'detached' })
  await page.keyboard.press('Control+Shift+M')
  assert.equal(await page.locator('#map').isVisible(), true)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#map').isVisible(), false)
  await page.click('#side-name')
  assert.equal(await page.locator('#map').isVisible(), true)
  await page.click('#side-name')
  assert.equal(await page.locator('#map').isVisible(), false)
  // arrows along the strip
  await tab(page, 'note.md').click()
  await tab(page, 'note.md').focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.title(), 'note.md - Meadow', 'one tab on this side: it stays')
  await sleep(600) // past the key-and-menu double press guard
  await page.evaluate(() => { window.__mock.emit('menu', 'closeTab') })
  await tab(page, 'note.md').waitFor({ state: 'detached' })
})

test('on a Mac: Cmd+W closes a tab, Control+Tab still cycles', async () => {
  const page = await open({ platform: 'MacIntel' })
  await row(page, 'two.md').dblclick()
  await tab(page, 'two.md').waitFor()
  await page.keyboard.press('Control+Tab')
  assert.deepEqual(await layout(page), [['*note.md', 'two.md']])
  await page.keyboard.press('Meta+w')
  await tab(page, 'note.md').waitFor({ state: 'detached' })
})

test('divider: drag within limits, double click evens it', async () => {
  const page = await open()
  await menu(page, row(page, 'two.md'), 'Open to the right')
  await tab(page, 'two.md').waitFor()
  const widths = () => page.evaluate(() => [...document.querySelectorAll('.group')].map((g) => g.getBoundingClientRect().width))
  await drag(page, page.locator('.split-handle'), stage(page), 0.01).catch(() => {})
  assert.ok((await widths())[0] >= 259)
  await page.locator('.split-handle').dblclick()
  const [left, right] = await widths()
  assert.ok(Math.abs(left - right) < 8, `${left} ${right}`)
})

test('screenshots', async () => {
  const files = {
    ...FILES,
    [at('note.md')]: '# Planting plan\n\nWhat goes where this spring, and **when**.\n\n- [x] Measure the beds\n- [ ] Order compost\n',
    [at('two.md')]: '# Seed list\n\n| Plant | Spacing |\n| --- | --- |\n| Tomato | 60 cm |\n',
    [at('Quarterly planning notes for the garden volunteers.md')]: 'x\n',
  }
  for (const [width, height] of [[1920, 1080], [1000, 800], [420, 700]]) {
    const page = await open({ files, viewport: { width, height } })
    // a narrow window closes the sidebar after a pick
    const pick = async (name) => {
      if (!await page.locator('#sidebar').isVisible()) await page.click('#sidebar-toggle')
      await row(page, name).dblclick()
      await tab(page, name).waitFor()
    }
    if (width < 700) await page.click('#side-collapse')
    const shot = async (name) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll')
      await page.screenshot({ path: `${out}tabs-${name}-${width}x${height}.png` })
    }
    if (width < 700) {
      await page.click('#sidebar-toggle')
      await row(page, 'three.md').click()
      await tab(page, 'three.md').waitFor()
      await page.click('#sidebar-toggle')
      await row(page, 'Quarterly planning notes for the garden volunteers.md').click()
      await tab(page, 'Quarterly planning notes for the garden volunteers.md').waitFor()
    } else await pick('Quarterly planning notes for the garden volunteers.md')
    await tab(page, 'note.md').click()
    await page.keyboard.type('x')
    await shot('one-group')
    if (width < 700) await page.click('#sidebar-toggle')
    await row(page, 'two.md').click({ button: 'right' })
    await page.locator('#more-menu button', { hasText: 'Open to the right' }).click()
    await tab(page, 'two.md').waitFor()
    if (width < 700) await page.click('#side-collapse')
    await page.mouse.move(width - 5, height - 5)
    await shot('split')
    await hold(page, tab(page, 'note.md'), stage(page), 0.9, 0.5)
    await shot('mid-drag')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.keyboard.press('Control+Shift+M')
    await page.waitForTimeout(1200) // the map's opening animation
    await shot('map')
  }
})

test('a blank start shows the folder map; a file chosen on it gets a permanent tab', async () => {
  const page = await open({ doc: { path: '', name: 'Untitled', dir: '' } })
  await page.locator('#map').waitFor()
  assert.equal(await page.locator('.note-toolbar button:not(:disabled)').count(), 0)
  await sleep(1200) // the map draws itself in
  const name = () => page.evaluate(() => document.querySelector('.mm-read b')?.textContent || '')
  for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) {
    if (/two|three|note/.test(await name())) break
    await page.keyboard.press(key)
  }
  assert.match(await name(), /two|three|note/)
  await page.keyboard.press('Enter')
  await page.locator('#map').waitFor({ state: 'hidden' })
  const tabs = page.locator('.tab')
  assert.equal(await tabs.count(), 1, 'it took the place of the Untitled')
  assert.doesNotMatch(await tabs.getAttribute('class'), /is-preview/)
})

test('no folder known and nothing open: a hint with Choose folder', async () => {
  const page = await h.open('', { path: '', name: 'Untitled', dir: '' })
  assert.equal(await page.locator('#map').isVisible(), false)
  await page.keyboard.press('Control+w')
  await page.locator('#empty').waitFor()
  await page.evaluate(() => { window.__mock.pickNext = 'C:\\Notes' })
  await page.click('#empty-choose')
  await page.locator('#map').waitFor()
  assert.equal(await page.locator('#empty').isVisible(), false)
})
