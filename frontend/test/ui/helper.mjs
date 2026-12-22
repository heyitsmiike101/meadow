// Shared by the ui tests: serves frontend/dist, drives the installed Edge (the engine WebView2 uses).
// UI_BROWSER=webkit drives Playwright's WebKit (close to the Mac's WKWebView) instead.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import path from 'node:path'
import { after, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright-core'

const dist = fileURLToPath(new URL('../../dist/', import.meta.url))
export const out = fileURLToPath(new URL('../../../test-output/', import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }
const WEBKIT = process.env.UI_BROWSER === 'webkit'
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80"><rect width="240" height="80" rx="8" fill="#1f1f23"/><circle cx="40" cy="40" r="20" fill="#1db954"/></svg>'

export function harness() {
  const ctx = { pages: [] }
  before(async () => {
    ctx.server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x')
      if (url.pathname === '/local-image') {
        const src = url.searchParams.get('src') || ''
        ;(ctx.imageRequests ||= []).push(src)
        if (src.includes('missing') || src === 'x') return res.writeHead(404).end()
        return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(PICTURE)
      }
      if (url.pathname === '/mermaid.js') {
        ctx.libraryLoads = (ctx.libraryLoads || 0) + 1
        const packed = await readFile(path.join(dist, 'mermaid.min.js.gz'))
        return res.writeHead(200, { 'content-type': 'text/javascript' }).end(gunzipSync(packed))
      }
      const name = url.pathname === '/' ? 'index.html' : path.basename(url.pathname)
      if (name === 'favicon.ico') return res.writeHead(204).end()
      try {
        const body = await readFile(path.join(dist, name))
        res.writeHead(200, { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream' }).end(body)
      } catch {
        res.writeHead(404).end()
      }
    })
    await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r))
    ctx.url = `http://127.0.0.1:${ctx.server.address().port}/`
    ctx.browser = await (WEBKIT ? webkit.launch({ headless: true }) : chromium.launch({ channel: 'msedge', headless: true }))
  })
  after(async () => {
    await ctx.browser?.close()
    ctx.server?.close()
  })
  // every test: no console errors, no page errors, no native dialogs
  afterEach(async () => {
    const pages = ctx.pages.splice(0)
    const problems = pages.flatMap((p) => p.problems.filter((m) => !p.allow.some((a) => a.test(m))))
    await Promise.all(pages.map((p) => p.context().close()))
    assert.deepEqual(problems, [])
  })

  ctx.open = async (text = '', doc = {}, viewport = { width: 1000, height: 800 }, setup) => {
    const context = await ctx.browser.newContext({ viewport, ...(WEBKIT ? {} : { permissions: ['clipboard-read', 'clipboard-write'] }) })
    const page = await context.newPage()
    page.problems = []
    page.allow = []
    page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()) })
    page.on('pageerror', (e) => page.problems.push(String(e)))
    page.on('dialog', (d) => { page.problems.push('native dialog: ' + d.message()); d.dismiss() })
    await page.addInitScript((d) => { window.__mockDoc = d }, { path: 'C:\\Notes\\note.md', name: 'note.md', dir: 'C:\\Notes', text, isNew: false, ...doc })
    // The shortcuts depend on the system: Windows unless a test says otherwise.
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => window.__platform || 'Win32' }))
    if (setup) await page.addInitScript(setup)
    await page.goto(ctx.url)
    await page.waitForSelector('body[data-ready]')
    ctx.pages.push(page)
    return page
  }
  return ctx
}

export const saves = (page) => page.evaluate(() => window.__mock.saves)
export const calls = (page, name) => page.evaluate((n) => window.__mock.calls.filter((c) => c[0] === n), name)
export async function nextSave(page, count = 1) {
  await page.waitForFunction((n) => window.__mock.saves.length >= n, count)
  return (await saves(page)).at(-1)
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// put the caret at the end of the block holding `text`
export async function caretAfter(page, text, selector = '.note-rich') {
  await page.locator(`${selector} :text("${text}")`).first().click()
  await page.keyboard.press('End')
}
