// Builds test-output\Meadow-e2e.exe: same source, plus a debugging port from MEADOW_E2E_PORT.
// Uses a patched copy of Wails through a separate go.mod, so the shipped exe never has the port.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, cpSync, existsSync, copyFileSync, chmodSync, mkdirSync } from 'node:fs'
import { join, basename } from 'node:path'
const root = join(import.meta.dirname, '..'), out = join(root, 'test-output')
const go = (...a) => execFileSync('go', a, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim()
const mod = go('list', '-m', '-f', '{{.Dir}}', 'github.com/wailsapp/wails/v2')
const copy = join(out, 'wails-e2e', basename(mod)), rel = 'internal/frontend/desktop/windows/frontend.go'
if (!existsSync(copy)) { mkdirSync(join(out, 'wails-e2e'), { recursive: true }); cpSync(mod, copy, { recursive: true }) }
const code = readFileSync(join(mod, rel), 'utf8').replaceAll('\r\n', '\n'), mark = '\tif len(disableFeatues) > 0 {'
if (code.split(mark).length !== 2) throw Error('Wails source changed: fix the patch point')
const osImport = /^\t"os"$/m.test(code) ? '' : '\n\t"os"'
chmodSync(join(copy, rel), 0o666)
writeFileSync(join(copy, rel), code.replace('import (', 'import (' + osImport)
  .replace(mark, '\tif p := os.Getenv("MEADOW_E2E_PORT"); p != "" {\n\t\tchromium.AdditionalBrowserArgs = append(chromium.AdditionalBrowserArgs, "--remote-debugging-port="+p)\n\t}\n\tif a := os.Getenv("MEADOW_E2E_ARGS"); a != "" {\n\t\tchromium.AdditionalBrowserArgs = append(chromium.AdditionalBrowserArgs, strings.Fields(a)...)\n\t}\n' + mark))
const modfile = join(out, 'e2e.mod')
copyFileSync(join(root, 'go.mod'), modfile); copyFileSync(join(root, 'go.sum'), join(out, 'e2e.sum'))
go('mod', 'edit', `-replace=github.com/wailsapp/wails/v2=${copy}`, modfile)
go('build', `-modfile=${modfile}`, '-tags', 'desktop,production', '-ldflags', '-w -s -H windowsgui', '-o', join(out, 'Meadow-e2e.exe'), '.')
console.log('built test-output/Meadow-e2e.exe')
