import test from 'node:test'
import assert from 'node:assert/strict'
import { isDir, layoutFolder, preview, summarize } from '../src/ui/map-layout.js'

const NOW = 1_800_000_000
const file = (n, days = 100) => ({ n, m: NOW - days * 86400 })
const files = (count) => Array.from({ length: count }, (_, i) => file(`n${i}.md`))
const dir = (n, c) => ({ n, c })
const lay = (root) => {
  const info = summarize(root, NOW)
  return layoutFolder(root, info)
}
function apart(items) {
  for (const [i, a] of items.entries()) {
    assert.ok(Math.hypot(a.x, a.y) + a.r <= 1.000001, 'inside the unit circle')
    assert.ok(Math.hypot(a.x, a.y) > a.r, 'clear of the hub')
    for (const b of items.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r, `${a.node.n} overlaps ${b.node.n}`)
  }
}

test('no sibling circles overlap, whatever the mix', () => {
  for (const [folders, loose] of [[1, 0], [2, 1], [7, 5], [10, 30], [11, 0], [90, 12], [600, 0]]) {
    const root = dir('r', [...Array.from({ length: folders }, (_, i) => dir(`d${i}`, files(1 + ((i * 37) % 90) ** (i % 5 === 0 ? 2 : 1)))), ...files(loose)])
    const { items } = lay(root)
    assert.equal(items.length, folders + loose)
    apart(items)
  }
})

test('the same tree gives the same map', () => {
  const make = () => dir('r', [dir('a', files(20)), dir('b', [dir('c', files(3))]), ...files(9)])
  const plain = (l) => l.items.map((i) => [i.node.n, i.x, i.y, i.r])
  assert.deepEqual(plain(lay(make())), plain(lay(make())))
})

test('one file, an empty folder, 600 files', () => {
  assert.equal(lay(dir('r', files(1))).items.length, 1)
  assert.deepEqual(lay(dir('r', [])).items, [])
  assert.deepEqual(lay({ n: 'r' }).items, [])
  const many = lay(dir('r', files(600)))
  assert.equal(many.items.length, 600)
  apart(many.items)
})

test('counts and recent changes add up through deep nesting', () => {
  let root = dir('leaf', [file('new.md', 1), file('old.md', 400)])
  for (let i = 0; i < 24; i++) root = dir(`l${i}`, [root, file(`f${i}.md`)])
  const info = summarize(root, NOW)
  assert.deepEqual(info.get(root), { count: 26, recent: 1, m: NOW - 86400 })
  const layouts = (n) => layoutFolder(n, info)
  const dots = preview(root, layouts, NOW, root.c[1])
  assert.ok(dots.length / 3 >= 50 && dots.every(Number.isFinite))
  const kinds = dots.filter((_, i) => i % 3 === 2)
  assert.equal(kinds.filter((k) => k === 1).length, 1) // the file changed this week
  assert.equal(kinds.filter((k) => k === 3).length, 1) // the marked file
  assert.equal(kinds.filter((k) => k === 2).length, 24)
  assert.ok(isDir(root) && !isDir(root.c[1]))
})

test('a preview is bounded', () => {
  const root = dir('r', Array.from({ length: 50 }, (_, i) => dir(`d${i}`, files(400))))
  const info = summarize(root, NOW)
  assert.ok(preview(root, (n) => layoutFolder(n, info), NOW, null, 1000).length / 3 < 1500)
})
