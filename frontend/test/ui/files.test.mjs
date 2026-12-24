import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, saves, calls, nextSave, sleep } from './helper.mjs'

const h = harness()

test('conflict: bar, then Keep mine forces the save', async () => {
  const page = await h.open('mine\n')
  await page.evaluate(() => { window.__mock.disk = 'theirs\n' })
  await page.keyboard.type('x')
  await page.waitForSelector('.conflict:not([hidden])')
  assert.equal(await page.locator('#save-state').innerText(), 'Not saved')
  await page.keyboard.type('y')
  await sleep(1100)
  assert.equal((await calls(page, 'Save')).length, 1, 'no more autosaves while in conflict')
  await page.click('.conflict-keep')
  assert.equal(await nextSave(page), 'xymine\n')
  await page.waitForSelector('.conflict', { state: 'hidden' })
})

test('conflict: Load the disk version', async () => {
  const page = await h.open('mine\n')
  await page.keyboard.type('x')
  await page.evaluate(() => window.__mock.external('theirs\n'))
  await page.waitForSelector('.conflict:not([hidden])')
  assert.deepEqual(await calls(page, 'Reload'), [], 'unsaved edits: Go must not adopt the disk content')
  await page.click('.conflict-load')
  await page.waitForSelector('.note-rich p:text("theirs")')
  await sleep(1100)
  assert.deepEqual(await saves(page), [])
})

test('an outside change with no local edits reloads quietly and keeps the place', async () => {
  const doc = Array.from({ length: 200 }, (_, i) => `Line ${i}`).join('\n\n') + '\n'
  const page = await h.open(doc)
  await page.locator('.scroll').evaluate((n) => { n.scrollTop = 1500 })
  await page.evaluate((t) => window.__mock.external(t), doc.replace('Line 0', 'Changed outside'))
  await page.waitForSelector('.note-rich p:text("Changed outside")')
  assert.ok(Math.abs(await page.locator('.scroll').evaluate((n) => n.scrollTop) - 1500) < 40)
  assert.equal(await page.locator('.conflict').isVisible(), false)
  assert.deepEqual(await saves(page), [])
})

test('closing flushes pending edits, then confirms', async () => {
  const page = await h.open('text\n')
  await page.keyboard.type('last ')
  await page.keyboard.press('Control+w') // closes the tab, saving it
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'CloseFile'))
  await page.locator('.tab').waitFor({ state: 'detached' })
  await page.keyboard.press('Control+w') // nothing open: closes the window
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'ConfirmClose'))
  assert.deepEqual(await saves(page), ['last text\n'])
})

test('closing with no edits confirms and writes nothing', async () => {
  const page = await h.open('text\n')
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'ConfirmClose'))
  assert.deepEqual(await calls(page, 'Save'), [])
})

test('closing while the save fails does not confirm', async () => {
  const page = await h.open('text\n')
  await page.evaluate(() => { window.__mock.disk = 'other\n' })
  await page.keyboard.type('x')
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.waitForSelector('.conflict:not([hidden])')
  await sleep(300)
  assert.deepEqual(await calls(page, 'ConfirmClose'), [])
})

const blank = { path: '', name: 'Untitled', dir: '', isNew: true }

test('a blank document does not autosave; Ctrl+S is Save as', async () => {
  const page = await h.open('', blank)
  assert.equal(await page.title(), 'Meadow')
  await page.keyboard.type('new note')
  await sleep(1100)
  assert.deepEqual(await calls(page, 'Save'), [])
  assert.equal(await page.locator('#save-state').innerText(), 'Not saved')
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => document.title === 'Saved.md - Meadow')
  assert.equal((await calls(page, 'SaveAs'))[0][2], 'new note\n')
  await page.keyboard.type('!')
  assert.equal(await nextSave(page), 'new note!\n')
})

for (const [button, expected] of [['save', [1, 1]], ['discard', [0, 1]], ['cancel', [0, 0]]]) {
  test(`closing a blank document with content: ${button}`, async () => {
    const page = await h.open('', blank)
    await page.keyboard.type('draft')
    await page.evaluate(() => window.__mock.emit('app:closing'))
    await page.click(`#close-dialog button[value="${button}"]`)
    await sleep(200)
    assert.deepEqual([(await calls(page, 'SaveAs')).length, (await calls(page, 'ConfirmClose')).length], expected)
  })
}

test('an untouched blank document closes without asking', async () => {
  const page = await h.open('', blank)
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'ConfirmClose'))
})

test('read only: chip, no editing in either view', async () => {
  const page = await h.open('- [ ] locked\n', { readOnly: true })
  assert.equal(await page.locator('#ro-chip').isVisible(), true)
  assert.equal(await page.locator('.note-rich').getAttribute('contenteditable'), 'false')
  assert.equal(await page.locator('.note-toolbar [data-md="bold"]').isDisabled(), true)
  await page.click('li[data-checked] input')
  assert.equal(await page.locator('li[data-checked] input').isChecked(), false)
  await page.click('#view-raw')
  await page.keyboard.type('zzz')
  assert.equal(await page.inputValue('.raw'), '- [ ] locked\n')
  await sleep(1000)
  assert.deepEqual(await saves(page), [])
})

test('an error is shown in the middle and nothing is written', async () => {
  const page = await h.open('', { error: 'This file is not text.' })
  assert.equal(await page.locator('.message').innerText(), 'This file is not text.')
  await page.keyboard.press('Control+s')
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'ConfirmClose'))
  assert.deepEqual(await calls(page, 'Save'), [])
})

test('doc:open: the file takes the place of the untouched blank document', async () => {
  const page = await h.open('', blank)
  await page.evaluate(() => {
    window.__mock.files['C:\\n\\b.md'] = '# Opened\n'
    window.__mock.emit('doc:open', 'C:\\n\\b.md')
  })
  await page.waitForSelector('.note-rich h1:text("Opened")')
  assert.equal(await page.title(), 'b.md - Meadow')
  assert.equal(await page.locator('.tab').count(), 1)
})

test('hostile markdown runs nothing', async () => {
  const evil = [
    '<script>window.pwned = 1</script>',
    '<img src=x onerror="window.pwned = 2">',
    'Inline <img src=x onerror="window.pwned=3"> html <b onmouseover="window.pwned=4">b</b>',
    '[js](javascript:window.pwned=5) [data](data:text/html,<script>window.pwned=6</script>)',
    '![i](javascript:window.pwned=7)',
    '<svg onload="window.pwned=8"><script>window.pwned=9</script></svg>',
    '<iframe src="javascript:window.pwned=10"></iframe>',
    '[ref]: javascript:window.pwned=11',
    '[click][ref]',
    '',
  ].join('\n\n')
  const page = await h.open(evil)
  page.allow = [/404/, /Content Security Policy/]
  for (const link of await page.locator('.note-rich a').all()) {
    await link.click()
    await link.click({ modifiers: ['Control'] })
    await link.click({ button: 'middle' })
  }
  await sleep(300)
  assert.equal(await page.evaluate(() => window.pwned), undefined)
  assert.equal(await page.locator('.note-rich script, .note-rich iframe, .note-rich svg, .note-rich [onerror], .note-rich [onload], .note-rich b').count(), 0)
  assert.equal(await page.locator('.note-rich a[href^="javascript:"], .note-rich a[href^="data:"]').count(), 0)
  assert.equal(page.context().pages().length, 1)
  assert.equal(page.url().startsWith('http://127.0.0.1'), true)
  assert.deepEqual(await saves(page), [])
})

test('typing while a reload is in flight: the conflict holds, closing never writes over it', async () => {
  const page = await h.open('mine\n')
  await page.evaluate(() => { window.__mock.reloadDelay = 1500; window.__mock.external('theirs\n') })
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'Reload'))
  await page.keyboard.type('x')
  await sleep(1100)
  assert.deepEqual(await calls(page, 'Save'), [], 'no autosave while the reload is in flight')
  await page.waitForSelector('.conflict:not([hidden])')
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await sleep(300)
  assert.deepEqual(await calls(page, 'Save'), [])
  assert.deepEqual(await calls(page, 'ConfirmClose'), [])
  assert.equal((await calls(page, 'CancelClose')).length, 1)
  // a second try is left to Go's "close anyway?" question, so the window cannot get stuck
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await sleep(200)
  assert.equal((await calls(page, 'CancelClose')).length, 1)
  assert.deepEqual(await calls(page, 'Save'), [])
})

test('cancelling the close of a blank document tells Go; saving and closing still work', async () => {
  const page = await h.open('', blank)
  await page.keyboard.type('draft')
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.click('#close-dialog button[value="cancel"]')
  await sleep(200) // the dialog reports its answer on the next frame
  assert.equal((await calls(page, 'CancelClose')).length, 1)
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => document.title === 'Saved.md - Meadow')
  await page.evaluate(() => window.__mock.emit('app:closing'))
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'ConfirmClose'))
})
