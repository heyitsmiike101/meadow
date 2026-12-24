import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, saves, nextSave, sleep } from './helper.mjs'

const h = harness()
const DOC = '---\na: 1\n---\n\n#  Odd   heading ##\n\n* star\n*   spaced\n\nSetext\n======\n\ntrailing  \nbreak\n\n\n\nend'

test('switching with no edits never changes the text or writes', async () => {
  const page = await h.open(DOC)
  for (let i = 0; i < 2; i++) {
    await page.click('#view-raw')
    assert.equal(await page.inputValue('.raw'), DOC)
    assert.equal(await page.evaluate(() => document.activeElement.className), 'raw')
    await page.keyboard.press('Control+/')
    assert.equal(await page.locator('.note-rich').isVisible(), true)
  }
  await page.keyboard.press('Control+s')
  await sleep(1000)
  assert.deepEqual(await saves(page), [])
})

test('raw is editable at once and the edit carries into formatted', async () => {
  const page = await h.open(DOC)
  await page.keyboard.press('Control+/')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' **more**')
  assert.equal(await nextSave(page), DOC + ' **more**')
  await page.click('#view-formatted')
  assert.equal(await page.locator('.note-rich strong:text("more")').count(), 1)
  await page.click('#view-raw')
  assert.equal(await page.inputValue('.raw'), DOC + ' **more**')
  // undo in the formatted view reaches back past the switch
  await page.click('#view-formatted')
  await page.keyboard.press('Control+z')
  assert.equal(await nextSave(page, 2), DOC)
})

test('unsaved formatted edits carry into raw', async () => {
  const page = await h.open('one\n\ntwo\n')
  await page.keyboard.type('zero ')
  await page.keyboard.press('Control+/')
  assert.equal(await page.inputValue('.raw'), 'zero one\n\ntwo\n')
  assert.equal(await nextSave(page), 'zero one\n\ntwo\n')
})

test('switching keeps roughly the same scroll place', async () => {
  const page = await h.open(Array.from({ length: 300 }, (_, i) => `Paragraph ${i}`).join('\n\n') + '\n')
  const ratio = (selector) => page.locator(selector).evaluate((n) => n.scrollTop / (n.scrollHeight - n.clientHeight))
  await page.locator('.scroll').evaluate((n) => { n.scrollTop = (n.scrollHeight - n.clientHeight) / 2 })
  await page.click('#view-raw')
  assert.ok(Math.abs(await ratio('.raw') - 0.5) < 0.05)
  await page.click('#view-formatted')
  await page.waitForTimeout(150)
  const back = await ratio('.scroll')
  assert.ok(Math.abs(back - 0.5) < 0.05, `formatted ratio ${back}`)
})

test('find: count, next and previous in both views', async () => {
  const page = await h.open('apple one\n\n' + 'filler\n\n'.repeat(80) + 'Apple two\n\n**apple** three\n')
  await page.keyboard.press('Control+f')
  await page.keyboard.type('apple')
  assert.equal(await page.locator('#find-count').innerText(), '1 of 3')
  assert.equal(await page.locator('.find-hit').count(), 3)
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('#find-count').innerText(), '2 of 3')
  assert.ok(await page.locator('.scroll').evaluate((n) => n.scrollTop > 100))
  await page.keyboard.press('Shift+Enter')
  await page.click('#find-prev')
  assert.equal(await page.locator('#find-count').innerText(), '3 of 3')
  await page.click('#view-raw')
  assert.equal(await page.locator('#find-count').innerText(), '3 of 3')
  assert.equal(await page.locator('.raw-backdrop mark').innerText(), 'apple')
  await page.click('#find-next')
  assert.equal(await page.locator('#find-count').innerText(), '1 of 3')
  await page.focus('#find-input')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#findbar').isVisible(), false)
  assert.deepEqual(await page.evaluate(() => { const r = document.querySelector('.raw'); return [r.selectionStart, r.selectionEnd] }), [0, 5])
  await sleep(1000)
  assert.deepEqual(await saves(page), [])
})

test('the More menu: Open, Save as, Find', async () => {
  const page = await h.open('x\n')
  await page.click('#more')
  assert.deepEqual(await page.locator('#more-menu button span:first-child').allInnerTexts(), ['Open…', 'Save as…', 'Find'])
  await page.click('#more-menu button:has-text("Open")')
  await page.keyboard.press('Control+o')
  await page.keyboard.press('Control+Shift+s')
  await page.waitForFunction(() => window.__mock.calls.filter((c) => c[0] === 'PickFile').length === 2 && window.__mock.calls.some((c) => c[0] === 'SaveAs'))
  await page.waitForFunction(() => document.title === 'Saved.md - Meadow')
})
