import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, nextSave, saves, calls, caretAfter, sleep } from './helper.mjs'

const h = harness()

test('slash menu: filter, arrows, Enter, Escape', async () => {
  const page = await h.open('start\n')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  assert.deepEqual(await page.locator('#slash-menu button').evaluateAll((b) => b.map((x) => x.dataset.block)),
    ['text', 'h1', 'h2', 'h3', 'bullet', 'number', 'task', 'quote', 'codeblock', 'mermaid', 'table', 'divider', 'link'])
  await page.keyboard.type('head')
  assert.equal(await page.locator('#slash-menu button').count(), 3)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Title')
  assert.equal(await nextSave(page), 'start\n\n## Title\n')
  await page.keyboard.press('Enter')
  await page.keyboard.type('a /')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#slash-menu').isVisible(), false)
})

for (const [word, pattern] of [['divider', /^(---|\*\*\*)$/m], ['to-do', /- \[ \] x/], ['quote', /> x/], ['code', /```\nx\n```/], ['numbered', /1\. x/]]) {
  test(`slash menu inserts: ${word}`, async () => {
    const page = await h.open('')
    await page.keyboard.type('/' + word)
    await page.keyboard.press('Enter')
    await page.keyboard.type('x')
    assert.match(await nextSave(page), pattern)
  })
}

test('slash menu inserts a table; Tab moves between cells', async () => {
  const page = await h.open('')
  await page.keyboard.type('/table')
  await page.click('#slash-menu [data-block="table"]')
  await page.keyboard.type('a')
  await page.keyboard.press('Tab')
  await page.keyboard.type('b')
  const text = await nextSave(page)
  assert.match(text, /\|\s*a\s*\|\s*b\s*\|/)
})

test('markdown typing shortcuts', async () => {
  const page = await h.open('')
  const type = async (s) => page.keyboard.type(s)
  await type('# Title')
  await page.keyboard.press('Enter')
  await type('**bold** and `code`')
  await page.keyboard.press('Enter')
  await type('[] task')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await type('> said')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await type('1. num')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await type('- dot')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await type('---')
  await type('``` ')
  await type('x = 1')
  await page.keyboard.press('Control+s')
  const text = await nextSave(page)
  for (const part of ['# Title', '**bold** and `code`', '- [ ] task', '> said', '1. num', '- dot', '---', '```\nx = 1\n```']) {
    assert.ok(text.includes(part), `missing ${part} in ${JSON.stringify(text)}`)
  }
})

test('table: edit a cell changes only that row; row and column controls work', async () => {
  const source = 'Intro.\n\n| A    | B |\n|------|---|\n| one  | 2 |\n| three| 4 |\n'
  const page = await h.open(source)
  await caretAfter(page, 'one')
  await page.keyboard.type('!')
  const edited = await nextSave(page)
  assert.match(edited, /one!/)
  assert.match(edited, /\n\| three\| 4 \|\n$/)
  assert.ok(edited.startsWith('Intro.\n\n| A    | B |\n|------|---|\n'))
  await page.click('#table-bar [data-table="addRowAfter"]')
  await page.click('#table-bar [data-table="addColumnAfter"]')
  await page.waitForFunction(() => document.querySelectorAll('.note-rich tr').length === 4 && document.querySelectorAll('.note-rich tr:first-child > *').length === 3)
  await page.click('#table-bar [data-table="deleteColumn"]')
  await page.click('.note-rich td:has-text("4")')
  await page.click('#table-bar [data-table="deleteRow"]')
  await page.waitForFunction(() => document.querySelectorAll('.note-rich tr').length === 3)
  await page.click('#table-bar [data-table="deleteTable"]')
  assert.equal(await nextSave(page, 2), 'Intro.\n')
})

test('code blocks: highlighting, copy button, Tab stays inside', async () => {
  const page = await h.open('```python\ndef f():\n    pass\n```\n')
  assert.ok(await page.locator('.note-rich .hl-kw').count() >= 2)
  assert.equal(await page.locator('.code-lang').innerText(), 'PYTHON')
  await page.hover('.codewrap')
  await page.click('.code-copy')
  await page.waitForSelector('.code-copy:text("Copied")')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()).then((t) => t.replace(/\r/g, '')), 'def f():\n    pass')
  await caretAfter(page, 'pass', '.codewrap')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('.note-rich'))), true)
  assert.equal(await nextSave(page), '```python\ndef f():\n    pass  \n```\n')
})

test('raw blocks are editable as plain text and formatting is off inside them', async () => {
  const page = await h.open('---\nkey: 1\n---\n\nBody\n')
  await page.click('.rawblock code')
  assert.equal(await page.locator('.note-toolbar [data-md="bold"]').isDisabled(), true)
  await page.evaluate(() => {
    const code = document.querySelector('.rawblock code')
    const range = document.createRange()
    range.setStart(code.firstChild, code.textContent.indexOf('1') + 1)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
  })
  await page.keyboard.type('2')
  assert.equal(await nextSave(page), '---\nkey: 12\n---\n\nBody\n')
})

test('links: click places the caret, Ctrl+click opens, errors show as a toast', async () => {
  const page = await h.open('See [the site](https://example.com) now.\n')
  await page.click('.note-rich a')
  await sleep(100)
  assert.deepEqual(await calls(page, 'OpenLink'), [])
  await page.hover('.note-rich a')
  assert.match(await page.locator('.editor').getAttribute('title'), /Ctrl\+click/)
  await page.evaluate(() => { window.__mock.nextOpenLink = 'This link was blocked for safety.' })
  await page.click('.note-rich a', { modifiers: ['Control'] })
  await page.waitForSelector('#toast:text("blocked")')
  assert.deepEqual(await calls(page, 'OpenLink'), [['OpenLink', 1, 'https://example.com']])
  assert.deepEqual(await saves(page), [])
})

test('images: local ones go through /local-image, a broken one shows its alt text', async () => {
  const page = await h.open('![ok](a.png)\n\n![The missing one](missing.png)\n')
  page.allow = [/404/]
  await page.waitForSelector('.img-broken:text("The missing one")')
  assert.equal(await page.locator('.note-rich img:not(.ProseMirror-separator)').getAttribute('src'), '/local-image?doc=1&src=a.png')
})

test('paste: plain markdown is parsed, images are refused', async () => {
  const page = await h.open('')
  await page.evaluate(() => navigator.clipboard.writeText('## Pasted\r\n\r\n- [ ] a\r\n- **b**\r\n'))
  await page.keyboard.press('Control+v')
  assert.equal(await nextSave(page), '## Pasted\n\n- [ ] a\n- **b**\n')
  const paste = (items) => page.evaluate((list) => {
    const data = new DataTransfer()
    for (const [type, value] of list) {
      if (type === 'file') data.items.add(new File(['x'], 'shot.png', { type: value }))
      else data.setData(type, value)
    }
    document.querySelector('.note-rich').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, items)
  await paste([['file', 'image/png']])
  await page.waitForSelector('#toast:text("not supported")')
  await paste([['text/html', '<p>rich <b>bold</b><img src="data:image/png;base64,AAAA"><script>window.pwned=1</script></p>'], ['text/plain', 'rich bold']])
  const after = await nextSave(page, 2)
  assert.match(after, /rich \*\*bold\*\*/)
  assert.doesNotMatch(after, /data:|pwned/)
  assert.equal(await page.evaluate(() => window.pwned), undefined)
})
