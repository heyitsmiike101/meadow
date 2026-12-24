import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, saves, calls, nextSave, sleep, caretAfter } from './helper.mjs'

const h = harness()
const DOC = `---
title: Sample
---

# Heading

First paragraph with *stars* kept.

- [ ] one
- [x] two

Last   paragraph   with   spaces.
`

test('opens formatted with the caret ready; typing saves only the changed block', async () => {
  const page = await h.open(DOC)
  assert.equal(await page.locator('#view-formatted').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.title(), 'note.md - Meadow')
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('note-rich')), true)
  assert.equal(await page.evaluate(() => document.querySelector('.scroll').scrollTop), 0)
  assert.match(await page.locator('.rawblock[data-raw="frontmatter"]').innerText(), /properties[\s\S]*title: Sample/i)
  await sleep(1100)
  assert.deepEqual(await saves(page), [], 'opening writes nothing')
  await page.keyboard.type('My ')
  assert.equal(await nextSave(page), DOC.replace('# Heading', '# My Heading'))
  await page.waitForSelector('#save-state:text("Saved")')
  assert.deepEqual((await calls(page, 'SetDirty')).map((c) => c[2]), [true, false])
})

test('clicking a checkbox changes just that box', async () => {
  const page = await h.open(DOC)
  await page.locator('li[data-checked] input').first().click()
  assert.equal(await nextSave(page), DOC.replace('- [ ] one', '- [x] one'))
})

test('undo back to the start saves the original text; redo brings the edit back', async () => {
  const page = await h.open(DOC)
  await caretAfter(page, 'First paragraph with')
  await page.keyboard.type(' Added.')
  const edited = await nextSave(page)
  assert.match(edited, /kept\. Added\./)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  assert.equal(await nextSave(page, 2), DOC)
  await page.keyboard.press('Control+y')
  await page.keyboard.press('Control+y')
  assert.equal(await nextSave(page, 3), edited)
})

test('Ctrl+S saves at once and saves never overlap', async () => {
  const page = await h.open('alpha\n')
  await page.evaluate(() => { window.__mock.delay = 600 })
  await page.keyboard.type('1')
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => window.__mock.calls.some((c) => c[0] === 'Save'), null, { timeout: 500 })
  await page.keyboard.type('2')
  await sleep(100)
  assert.equal((await calls(page, 'Save')).length, 1)
  assert.equal(await nextSave(page, 2), '12alpha\n')
  assert.deepEqual(await saves(page), ['1alpha\n', '12alpha\n'])
})

test('a failed save says Not saved and shows the reason', async () => {
  const page = await h.open('alpha\n')
  await page.evaluate(() => { window.__mock.nextSave = { ok: false, conflict: false, error: 'disk full' } })
  await page.keyboard.type('x')
  await page.waitForSelector('#toast:text("disk full")')
  assert.equal(await page.locator('#save-state').innerText(), 'Not saved')
})

test('a 300 KB document opens quickly and typing stays smooth', async () => {
  const block = '## Section\n\nSome ordinary text with **bold**, `code` and a [link](https://example.com) in it, long enough to wrap.\n\n- item one\n- item two\n\n'
  const big = block.repeat(Math.ceil(300000 / block.length))
  const start = Date.now()
  const page = await h.open(big)
  const opened = Date.now() - start
  const typing = Date.now()
  await page.keyboard.type('abcdefghij')
  const perKey = (Date.now() - typing) / 10
  console.log(`300 KB: opened in ${opened} ms, ${perKey.toFixed(0)} ms per key`)
  assert.ok(opened < 6000, `opened in ${opened} ms`)
  assert.ok(perKey < 150, `${perKey} ms per key`)
  assert.equal(await nextSave(page), big.replace('## Section', '## abcdefghijSection'))
})
