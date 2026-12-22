// Typing and scrolling speed in the real app on a large file. Usage: node test/perf.e2e.mjs <copy of a large .md>
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
const p = spawn(resolve(import.meta.dirname, '../../test-output/Meadow-e2e.exe'), [resolve(process.argv[2])], { env: { ...process.env, MEADOW_E2E_PORT: '9391' } })
let b; for (let i = 0; i < 60 && !b; i++) { try { b = await chromium.connectOverCDP('http://127.0.0.1:9391') } catch { await new Promise((r) => setTimeout(r, 200)) } }
const page = b.contexts()[0].pages()[0]; await page.waitForSelector('.ProseMirror p')
console.log(await page.evaluate(async () => {
  const s = document.getElementById('scroll'), f = []; let t = performance.now()
  for (let i = 0; i < 120; i++) { s.scrollTop += 120; await new Promise(requestAnimationFrame); const n = performance.now(); f.push(n - t); t = n }
  f.sort((a, b) => a - b); return `scroll frame ms: median ${f[60].toFixed(1)}, p95 ${f[114].toFixed(1)}, scrolled ${s.scrollTop}` }))
await page.locator('.ProseMirror > p').first().click()
const t = Date.now(); for (let i = 0; i < 40; i++) await page.keyboard.type('a'); console.log('ms per key:', (Date.now() - t) / 40)
p.kill(); process.exit()
