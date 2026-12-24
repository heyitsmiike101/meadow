// Drives the real app (test build from scripts/build-e2e.mjs, WebView2 over CDP) on a folder of COPIED .md files.
// Usage: node test/app.e2e.mjs <folder of copies>. Own data dir; stops only what it started.
import { chromium } from 'playwright-core'
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, statSync, mkdtempSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const dir = resolve(process.argv[2]), exe = resolve(import.meta.dirname, '../../test-output/Meadow-e2e.exe')
const shots = resolve(import.meta.dirname, '../../test-output')
const data = mkdtempSync(join(tmpdir(), 'meadow-e2e-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, what, ms = 12000) => { const t = Date.now(); for (;;) { try { const v = await f(); if (v) return v } catch {} if (Date.now() - t > ms) throw Error('timeout: ' + what); await sleep(60) } }
let port = 9341, n = 0
const instance = `meadow-e2e-${process.pid}` // no backslashes: it names a Windows mutex
const live = new Set()
async function open(file) {
  const p = port++, t = Date.now()
  const proc = spawn(exe, file ? [file] : [], { env: { ...process.env, LOCALAPPDATA: data, MEADOW_INSTANCE: instance, MEADOW_E2E_PORT: String(p) } })
  live.add(proc); proc.on('exit', () => live.delete(proc))
  const b = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${p}`), 'cdp')
  const page = await until(() => b.contexts()[0]?.pages()[0], 'page')
  const errors = []; page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => m.type() === 'error' && errors.push(m.text() + ' ' + m.location().url))
  await page.waitForSelector('.ProseMirror', { state: 'attached' }); await until(() => page.evaluate(() => document.querySelector('.ProseMirror').isContentEditable), 'editable')
  return { proc, page, errors, ms: Date.now() - t }
}
const close = async (a) => { // a normal WM_CLOSE, like clicking X
  execFileSync('taskkill', ['/PID', String(a.proc.pid)], { stdio: 'ignore' })
  await until(() => a.proc.exitCode !== null, 'window closes'); assert.deepEqual(a.errors, [])
}
const step = async (name, f) => { const r = await f(); console.log('ok', ++n, name, r ?? '') }
const F = (x) => join(dir, x), bytes = (x) => readFileSync(F(x))
const diff = (a, b) => { a = a.toString().split('\n'); b = b.toString().split('\n'); let i = 0, j = 0; while (i < a.length && a[i] === b[i]) i++; while (j < a.length - i && j < b.length - i && a.at(-1 - j) === b.at(-1 - j)) j++; return [a.slice(i, a.length - j), b.slice(i, b.length - j)] }
// The files the steps below edit, unless the folder has its own.
mkdirSync(F('sub'), { recursive: true })
for (const name of ['typing.md', 'notes.md', 'main.md', 'sub/other.md']) {
  if (!existsSync(F(name))) writeFileSync(F(name), '# ' + name + '\n\nA paragraph to type in.\n\n- one\n- two\n')
}
try {
  const mds = readdirSync(dir, { recursive: true }).filter((x) => x.endsWith('.md'))
  await step('open, switch views twice, close: nothing written', async () => {
    const out = []
    for (const f of mds) {
      const b0 = bytes(f), m0 = statSync(F(f)).mtimeMs, a = await open(F(f))
      for (let i = 0; i < 4; i++) { await a.page.keyboard.press('Control+/'); await sleep(80) }
      await sleep(1000); await close(a)
      assert.ok(b0.equals(bytes(f)), f); assert.equal(statSync(F(f)).mtimeMs, m0); out.push(`${f} ${a.ms}ms`)
    }
    return out.join(', ')
  })
  await step('type in formatted view, autosave changes only that paragraph', async () => {
    const f = 'typing.md', b0 = bytes(f), a = await open(F(f))
    await a.page.locator('.doc.is-active .ProseMirror > p').first().click(); await a.page.keyboard.press('End'); await a.page.keyboard.type(' modtest')
    await until(() => bytes(f).includes('modtest'), 'autosave')
    const [was, now] = diff(b0, bytes(f)); assert.equal(was.length, now.length); assert.ok(now.length <= 3)
    await a.page.screenshot({ path: join(shots, 'app-formatted.png') })
    for (let i = 0; i < 30 && !b0.equals(bytes(f)); i++) { await a.page.keyboard.press('Control+z'); await a.page.keyboard.press('Control+s'); await sleep(250) }
    assert.ok(b0.equals(bytes(f)), 'undo restores the exact bytes'); await close(a)
  })
  await step('edit CRLF file and close at once: flushed, CRLF kept', async () => {
    const f = mds.find((x) => x.includes('crlf')); if (!f) return 'SKIPPED, no CRLF copy'
    const a = await open(F(f)); await a.page.locator('.doc.is-active .ProseMirror > p').first().click(); await a.page.keyboard.press('End'); await a.page.keyboard.type(' flushtest'); await close(a)
    const t = bytes(f).toString(); assert.ok(t.includes('flushtest')); assert.ok(!/[^\r]\n/.test(t))
  })
  await step('raw view edits directly', async () => {
    const f = 'notes.md', b0 = bytes(f), a = await open(F(f))
    await a.page.keyboard.press('Control+/'); await a.page.locator('textarea').first().focus(); await a.page.keyboard.press('Control+Home'); await a.page.keyboard.type('rawtest ')
    await until(() => bytes(f).includes('rawtest'), 'autosave'); assert.equal(bytes(f).toString(), 'rawtest ' + b0.toString()); await close(a)
  })
  await step('a diagram draws, its code edits and saves', async () => {
    const f = 'diagram.md', code = '# D\n\n```mermaid\nflowchart LR\n  A[Garden] --> B[Gate]\n```\n'
    writeFileSync(F(f), code)
    const a = await open(F(f)), has = (t) => until(() => a.page.evaluate((x) => document.querySelector('.diagram-view').shadowRoot.querySelector('svg')?.textContent.includes(x), t), t)
    await has('Garden'); await a.page.dblclick('.diagram-view'); await a.page.keyboard.press('End'); await a.page.keyboard.press('Enter'); await a.page.keyboard.type('Gate2 --> C[Pond]')
    await has('Pond'); await a.page.screenshot({ path: join(shots, 'app-diagram.png') }); await close(a)
    assert.equal(bytes(f).toString(), code.replace('LR\n', 'LR\nGate2 --> C[Pond]\n'))
  })
  await step('external change reloads', async () => {
    const f = 'main.md', a = await open(F(f)); writeFileSync(F(f), bytes(f).toString() + '\nExternal line here.\n')
    await until(() => a.page.getByText('External line here.').count(), 'reload'); await close(a)
  })
  await step('sidebar: toggle, expand, switch file with unsaved edit, remembered', async () => {
    let a = await open(F('main.md')); await a.page.keyboard.press('Control+Shift+E')
    await a.page.getByRole('treeitem', { name: 'sub' }).first().click(); await a.page.getByRole('treeitem', { name: /other/ }).waitFor()
    await a.page.locator('.doc.is-active .ProseMirror > p').first().click(); await a.page.keyboard.press('End'); await a.page.keyboard.type(' switchtest')
    await a.page.getByRole('treeitem', { name: /other/ }).click()
    await until(() => bytes('main.md').includes('switchtest'), 'saved before switch'); await sleep(1200)
    assert.ok(!bytes('sub/other.md').includes('switchtest')); await a.page.screenshot({ path: join(shots, 'app-sidebar.png') }); await close(a)
    a = await open(F('main.md')); await a.page.getByRole('treeitem', { name: 'sub' }).first().waitFor(); await close(a)
  })
  await step('a second launch opens a tab in the running window; both sides save their own file', async () => {
    const a = await open(F('main.md')), p = (side) => a.page.locator('.group').nth(side).locator('.doc:not([hidden]) .ProseMirror > p').first()
    const second = spawn(exe, ['sub/other.md'], { cwd: dir, env: { ...process.env, LOCALAPPDATA: data, MEADOW_INSTANCE: instance } })
    live.add(second); await until(() => second.exitCode !== null, 'second launch exits'); live.delete(second)
    await a.page.getByRole('tab', { name: /other/ }).waitFor(); await a.page.keyboard.press('Control+\\')
    await until(() => a.page.locator('.group').count().then((n) => n === 2), 'split')
    await p(0).click(); await a.page.keyboard.press('End'); await a.page.keyboard.type(' leftedit')
    await p(1).click(); await a.page.keyboard.press('End'); await a.page.keyboard.type(' rightedit')
    await a.page.screenshot({ path: join(shots, 'app-split.png') }); await close(a)
    const l = bytes('main.md').toString(), r = bytes('sub/other.md').toString()
    assert.ok(l.includes('leftedit') && !l.includes('rightedit') && r.includes('rightedit') && !r.includes('leftedit'))
  })
  await step('no file: the folder map; click into a folder, open a file', async () => {
    const a = await open(''); await a.page.locator('#map canvas').last().waitFor(); await sleep(1500)
    await a.page.screenshot({ path: join(shots, 'app-map.png') })
    const place = await a.page.evaluate(() => ({ inner: innerHeight, outer: outerHeight, bar: document.querySelector('.topbar').getBoundingClientRect().top }))
    await a.page.locator('#map canvas').last().focus(); await a.page.keyboard.press('ArrowDown'); await a.page.keyboard.press('Escape'); await a.page.locator('.doc.is-active').waitFor()
    await close(a); return JSON.stringify(place)
  })
  console.log('ALL PASSED')
} catch (e) { console.error('FAILED', e); process.exitCode = 1 } finally { for (const p of live) p.kill(); setTimeout(() => process.exit(), 300) }
