import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, out, caretAfter } from './helper.mjs'

const h = harness()
export const SAMPLE = `---
title: Garden plan
tags: [outdoors, spring]
---

# Garden plan

Some **bold**, *italic* and ~~dropped~~ ideas, a bit of \`inline code\` and a [seed catalogue](https://example.com).

## This week

- [x] Measure the beds
- [ ] Order compost
- [ ] Fix the gate, which sticks whenever it rains and needs the hinge moved up by about a finger

1. Clear weeds
2. Turn the soil

- Tomatoes
  - two kinds
- Beans

> Plant after the last frost.

\`\`\`python
def days_left(today, frost):  # rough guess
    return max(0, frost - today)
\`\`\`

| Plant | Spacing | Sun |
| --- | --- | --- |
| Tomato | 60 cm | Full |
| Lettuce | 25 cm | Part |

---

![A green marker](pics/marker.png)
`

for (const [width, height] of [[1000, 800], [1920, 1080], [480, 800], [3440, 1440]]) {
  test(`layout at ${width}x${height}`, async () => {
    const page = await h.open(SAMPLE, { name: 'garden.md' }, { width, height })
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.scroll').scrollWidth <= document.querySelector('.scroll').clientWidth)
    assert.ok(await fits(), 'no sideways scroll')
    const more = await page.locator('#more').boundingBox()
    assert.ok(more.x + more.width <= width)
    const column = await page.locator('.editor').boundingBox()
    assert.ok(column.width <= 948)
    if (width === 3440) return
    await page.screenshot({ path: `${out}formatted-${width}x${height}.png` })
    await page.click('#view-raw')
    await page.screenshot({ path: `${out}raw-${width}x${height}.png` })
  })
}

test('popups', async () => {
  const page = await h.open(SAMPLE, { name: 'garden.md' })
  await caretAfter(page, 'Turn the soil')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  await page.screenshot({ path: out + 'slash-menu.png' })
  await page.keyboard.press('Escape')
  await caretAfter(page, 'Lettuce')
  await page.keyboard.press('Shift+Home')
  await page.screenshot({ path: out + 'selection-bar.png' })
  await page.keyboard.press('End')
  await page.evaluate(() => window.__mock.external('changed elsewhere\n'))
  await page.keyboard.press('Control+f')
  await page.keyboard.type('to')
  await page.screenshot({ path: out + 'table-conflict-find.png' })
})
