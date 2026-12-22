// Bundles src/ui/main.js and the css into frontend/dist. No CDN, no inline script.
import { build } from 'esbuild'
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(root, 'dist')

await mkdir(dist, { recursive: true })
for (const f of await readdir(dist)) {
  if (f !== '.gitkeep') await rm(path.join(dist, f), { recursive: true, force: true })
}
const common = { bundle: true, minify: true, charset: 'utf8', target: ['chrome120', 'safari16'], legalComments: 'none', logLevel: 'warning' }
await build({ ...common, entryPoints: [path.join(root, 'src/ui/main.js')], outfile: path.join(dist, 'app.js'), format: 'iife', define: { 'process.env.NODE_ENV': '"production"' } })
await build({ ...common, entryPoints: [path.join(root, 'src/ui/app.css')], outfile: path.join(dist, 'app.css') })
await copyFile(path.join(root, 'index.html'), path.join(dist, 'index.html'))
// Kept compressed; images.go unpacks it when a document has a diagram.
await copyFile(path.join(root, 'vendor/mermaid.min.js.gz'), path.join(dist, 'mermaid.min.js.gz'))

const size = async (f) => ((await stat(path.join(dist, f))).size / 1024).toFixed(0) + ' KB'
console.log(`dist: app.js ${await size('app.js')}, app.css ${await size('app.css')}`)
