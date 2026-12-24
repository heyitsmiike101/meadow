import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, nextSave, saves, calls, sleep, out } from './helper.mjs'

const h = harness()
const fence = (code) => '```mermaid\n' + code + '\n```\n'
const FLOW = 'flowchart LR\n  A[Garden] --> B[Gate]'
const drawn = (page, text, nth = 0) => page.waitForFunction(([t, n]) =>
  document.querySelectorAll('.diagram-view')[n]?.shadowRoot.querySelector('svg')?.textContent.includes(t), [text, nth])
const codeShown = (page) => page.locator('.diagram pre').first().isVisible()

test('a diagram shows as a drawing and opening it saves nothing', async () => {
  const page = await h.open('# Map\n\n' + fence(FLOW) + '\nAfter\n')
  await drawn(page, 'Garden')
  assert.equal(await codeShown(page), false)
  await page.screenshot({ path: out + 'diagram.png' })
  await sleep(1000)
  assert.deepEqual(await saves(page), [])
})

test('the library is not loaded without a diagram', async () => {
  const before = h.libraryLoads || 0
  await h.open('# Plain\n\n```js\nlet a\n```\n')
  await sleep(500)
  assert.equal(h.libraryLoads || 0, before)
})

test('Edit opens the code, the drawing follows, only the diagram is rewritten', async () => {
  const page = await h.open('*  odd   list\n\n' + fence(FLOW) + '\nAfter\n')
  await drawn(page, 'Garden')
  await page.hover('.diagram')
  await page.click('.diagram-edit')
  assert.equal(await codeShown(page), true)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.type(' --> C[Pond]')
  await drawn(page, 'Pond')
  await page.screenshot({ path: out + 'diagram-edit.png' })
  assert.equal(await nextSave(page), '*  odd   list\n\n' + fence(FLOW + ' --> C[Pond]') + '\nAfter\n')
  await page.click('.diagram-edit')
  assert.equal(await codeShown(page), false)
  await page.keyboard.press('Control+z')
  await drawn(page, 'Garden')
})

test('right-click offers Edit and Delete; double-click edits; Escape closes', async () => {
  const page = await h.open('Before\n\n' + fence(FLOW) + '\nAfter\n')
  await drawn(page, 'Garden')
  await page.click('.diagram-view', { button: 'right' })
  await page.click('#more-menu >> text=Edit diagram')
  assert.equal(await codeShown(page), true)
  await page.keyboard.press('Escape')
  assert.equal(await codeShown(page), false)
  await page.dblclick('.diagram-view')
  assert.equal(await codeShown(page), true)
  await page.keyboard.press('Escape')
  await page.click('.diagram-view', { button: 'right' })
  await page.click('#more-menu >> text=Delete diagram')
  assert.equal(await nextSave(page), 'Before\n\nAfter\n')
})

test('/mermaid inserts a starter ready to type over', async () => {
  const page = await h.open('')
  await page.keyboard.type('/mermaid')
  await page.keyboard.press('Enter')
  await drawn(page, 'Start')
  await page.keyboard.insertText('pie\n  "Cats" : 3\n  "Dogs" : 2')
  await drawn(page, 'Cats')
  assert.equal((await nextSave(page)).trim(), fence('pie\n  "Cats" : 3\n  "Dogs" : 2').trim())
})

test('broken code shows the reason and stays editable', async () => {
  const page = await h.open('Top\n\n' + fence('flowchart LR\n  A[[[ -->'))
  await page.waitForSelector('.diagram[data-broken]')
  assert.equal(await codeShown(page), true)
  assert.notEqual(await page.locator('.diagram-error').textContent(), '')
  await page.locator('.diagram code').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Escape')
  assert.deepEqual(await saves(page), [])
})

test('a stray key never replaces a diagram', async () => {
  const page = await h.open(fence(FLOW))
  await drawn(page, 'Garden')
  assert.equal(await codeShown(page), false) // it is the first block, but does not open by itself
  await page.keyboard.type('xyz')
  await page.click('.diagram-view')
  await page.keyboard.type('xyz')
  await sleep(1000)
  assert.deepEqual(await saves(page), [])
  await page.keyboard.press('Enter')
  assert.equal(await codeShown(page), true)
})

test('Backspace after a diagram selects it instead of joining text into its code', async () => {
  const page = await h.open('Top\n\n' + fence(FLOW) + '\nAfter\n')
  await drawn(page, 'Garden')
  await page.click('.note-rich > p:last-child')
  await page.keyboard.press('Home')
  await page.keyboard.press('Backspace')
  await sleep(1000)
  assert.deepEqual(await saves(page), [])
  await page.keyboard.press('Backspace')
  assert.equal(await nextSave(page), 'Top\n\nAfter\n')
})

test('a diagram cannot run script; its links open only with Ctrl+click', async () => {
  const page = await h.open('Top\n\n' + fence('flowchart LR\n  A["<img src=x onerror=window.pwned=1><script>window.pwned=1</script>Hi"] --> B[Site]\n  click A "javascript:window.pwned=1"\n  click B href "https://example.com/a"'))
  await drawn(page, 'Site')
  page.allow.push(/404/)
  await page.locator('.diagram-view a', { hasText: 'Site' }).click()
  assert.deepEqual(await calls(page, 'OpenLink'), [])
  await page.locator('.diagram-view a', { hasText: 'Site' }).click({ modifiers: ['Control'] })
  assert.equal((await calls(page, 'OpenLink'))[0][2], 'https://example.com/a')
  assert.equal(await page.evaluate(() => window.pwned), undefined)
  assert.equal(page.url(), h.url)
})

test('find opens a hidden match; raw and back keeps the text and the drawing', async () => {
  const text = 'Top\n\n' + fence(FLOW)
  const page = await h.open(text)
  await drawn(page, 'Garden')
  await page.keyboard.press('Control+f')
  await page.keyboard.type('Gate')
  await page.waitForSelector('.diagram .find-hit.is-current')
  assert.equal(await codeShown(page), true)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+/')
  assert.equal(await page.inputValue('.raw'), text)
  await page.fill('.raw', text.replace('Garden', 'Orchard'))
  await page.keyboard.press('Control+/')
  await drawn(page, 'Orchard')
})

const KINDS = {
  sequence: 'sequenceDiagram\n  Ann->>Bob: Hello',
  class: 'classDiagram\n  Animal <|-- Hello',
  state: 'stateDiagram-v2\n  [*] --> Hello',
  er: 'erDiagram\n  HELLO ||--o{ ORDER : places',
  gantt: 'gantt\n  dateFormat YYYY-MM-DD\n  section S\n  Hello :a1, 2026-01-01, 3d',
  mindmap: 'mindmap\n  root((Hello))\n    One',
  timeline: 'timeline\n  2026 : Hello',
  gitgraph: 'gitGraph\n  commit id: "Hello"',
  labels: 'flowchart TB\n  a[["Hello<br/>there"]] --> b[("Disk")]\n  subgraph s [Group]\n    b\n  end',
}
test('the common diagram kinds draw', async () => {
  const page = await h.open(Object.values(KINDS).map(fence).join('\n'), {}, { width: 1000, height: 6000 })
  for (const i of Object.keys(KINDS).keys()) await drawn(page, i === 3 ? 'HELLO' : 'Hello', i)
  assert.equal(await page.locator('.diagram[data-broken]').count(), 0)
  await page.screenshot({ path: out + 'diagram-kinds.png', fullPage: true })
})
