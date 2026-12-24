import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, nextSave } from './helper.mjs'

const h = harness()

test('the toolbar has its buttons in order', async () => {
  const page = await h.open('word\n')
  const order = await page.locator('.note-toolbar button').evaluateAll((all) => all.map((b) => b.dataset.md))
  assert.deepEqual(order, ['bold', 'italic', 'strike', 'h1', 'h2', 'h3', 'text', 'bullet', 'number', 'task', 'quote', 'codeblock', 'code', 'link', 'image'])
})

const marks = { bold: '**word**\n', italic: '*word*\n', strike: '~~word~~\n', code: '`word`\n' }
const blocks = { h1: '# word\n', h2: '## word\n', h3: '### word\n', bullet: '- word\n', number: '1. word\n', task: '- [ ] word\n', quote: '> word\n', codeblock: '```\nword\n```\n' }

for (const [name, expected] of Object.entries({ ...marks, ...blocks })) {
  test(`toolbar: ${name}`, async () => {
    const page = await h.open('word\n')
    if (marks[name]) await page.keyboard.press('Shift+End')
    await page.click(`.note-toolbar [data-md="${name}"]`)
    assert.equal(await nextSave(page), expected)
    assert.equal(await page.locator(`.note-toolbar [data-md="${name}"]`).getAttribute('aria-pressed'), 'true')
  })
}

test('toolbar: paragraph turns a heading and a to-do back into text', async () => {
  const page = await h.open('## word\n')
  await page.click('.note-toolbar [data-md="text"]')
  assert.equal(await nextSave(page), 'word\n')
  await page.click('.note-toolbar [data-md="task"]')
  assert.equal(await nextSave(page, 2), '- [ ] word\n')
  await page.click('.note-toolbar [data-md="bullet"]')
  assert.equal(await nextSave(page, 3), '- word\n')
})

test('toolbar: Link and Img', async () => {
  const page = await h.open('word\n')
  await page.keyboard.press('Shift+End')
  await page.click('.note-toolbar [data-md="link"]')
  await page.fill('#link-url', 'https://example.com')
  await page.keyboard.press('Enter')
  assert.equal(await nextSave(page), '[word](https://example.com)\n')
  await page.keyboard.press('End')
  await page.click('.note-toolbar [data-md="image"]')
  await page.fill('#link-url', 'pics/a.png')
  await page.keyboard.press('Enter')
  assert.match(await nextSave(page, 2), /!\[\]\(pics\/a\.png\)/)
  assert.equal(await page.locator('.note-rich img:not(.ProseMirror-separator)').getAttribute('src'), '/local-image?doc=1&src=pics%2Fa.png')
})

test('shortcuts: Ctrl+B, Ctrl+E, Ctrl+Shift+digit, Ctrl+K refuses javascript:', async () => {
  const page = await h.open('word\n')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Control+b')
  assert.equal(await nextSave(page), '**word**\n')
  await page.keyboard.press('Control+b')
  await page.keyboard.press('Control+e')
  assert.equal(await nextSave(page, 2), '`word`\n')
  await page.keyboard.press('Control+e')
  await page.keyboard.press('Control+Shift+Digit2')
  assert.equal(await nextSave(page, 3), '## word\n')
  await page.keyboard.press('Control+k')
  await page.fill('#link-url', 'javascript:alert(1)')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#toast:text("not allowed")')
  assert.equal(await page.locator('.note-rich a').count(), 0)
})

test('floating bar appears over a selection and formats it', async () => {
  const page = await h.open('word\n')
  assert.equal(await page.locator('#float-bar').isVisible(), false)
  await page.keyboard.press('Shift+End')
  await page.click('#float-bar [data-md="italic"]')
  assert.equal(await nextSave(page), '*word*\n')
})
