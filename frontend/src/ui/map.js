// The folder map: a 2D canvas for light and motion, a thin HTML layer for breadcrumb, readout and states.
// Names from the disk are only ever written with textContent or fillText.
import { INSET, isDir, layoutFolder, preview, summarize } from './map-layout.js'

const TAU = Math.PI * 2
const GREEN = '29,185,84'
// one calm hue per top-level folder, carried by everything inside it
const TINTS = [GREEN, '80,176,196', '122,154,226', '166,138,216', '210,138,168', '214,164,104', '146,184,108']
const FLIGHT = 650
const GROW = 900
const FONT = 'system-ui, "Segoe UI", sans-serif'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const mix = (a, b, p) => a + (b - a) * p
const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(2 - 2 * p, 3) / 2)
const plain = (name) => name.replace(/\.(md|markdown|mdown|mkd)$/i, '')
const lighten = (rgb, p) => rgb.split(',').map((v) => Math.round(mix(+v, 255, p))).join(',')

function ago(m, now) {
  const days = Math.floor((now - m) / 86400)
  if (days < 1) return 'changed today'
  if (days < 2) return 'changed yesterday'
  if (days < 45) return `changed ${days} days ago`
  if (days < 700) return `changed ${Math.round(days / 30)} months ago`
  return `changed ${Math.round(days / 365)} years ago`
}

export function createMap({ element, scan, onOpen, onMenu, onLeave }) {
  const el = (tag, cls, parent = root) => {
    const node = parent.appendChild(document.createElement(tag))
    if (cls) node.className = cls
    return node
  }
  const root = element.appendChild(document.createElement('div'))
  root.className = 'mm'
  root.hidden = true
  const sky = el('canvas')
  const canvas = el('canvas')
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'application')
  canvas.setAttribute('aria-label', 'Folder map. Arrow keys move between items, Enter opens, Backspace goes up a level, Escape goes back.')
  const crumbs = el('nav', 'mm-crumbs')
  const read = el('div', 'mm-read')
  const readName = el('b', '', read)
  const readInfo = el('small', '', read)
  const msg = el('div', 'mm-msg')
  const note = el('div', 'mm-note')
  const live = el('div', 'mm-live')
  live.setAttribute('aria-live', 'polite')
  const ctx = canvas.getContext('2d')
  const still = matchMedia('(prefers-reduced-motion: reduce)')

  const sprites = new Map()
  const widths = new Map()
  const layouts = new Map()
  const previews = new Map()
  let visible = false
  let rootPath = ''
  let token = 0
  let data = null // the last Tree
  let info = null
  let mark = null // the node of the file being edited
  let tints = new Map() // top-level folder -> hue
  let chain = [] // the folders from the root to the one on screen
  let flight = null
  let born = 0
  let view = { z: 1, x: 0, y: 0 }
  let w = 0
  let h = 0
  let dpr = 1
  let hits = [] // where the current scene's items were last drawn
  let hover = null
  let focus = null
  let labels = null // label places, kept while only drift moves things
  let crumbBox = null
  let raf = 0
  let timer = 0
  let frames = 0
  let clickTimer = 0

  const now = () => Date.now() / 1000
  const layout = (node) => {
    let l = layouts.get(node)
    if (!l) layouts.set(node, (l = layoutFolder(node, info)))
    return l
  }
  const contents = (node) => {
    let p = previews.get(node)
    if (!p) previews.set(node, (p = preview(node, layout, now(), mark)))
    return p
  }
  const folderName = (node, i) => (i ? node.n : data.name || node.n || rootPath)

  function pathOf(node) {
    const sep = rootPath.includes('\\') ? '\\' : '/'
    const names = chain.slice(1).map((n) => n.n)
    if (node) names.push(node.n)
    if (!names.length) return rootPath
    return (rootPath.endsWith(sep) ? rootPath : rootPath + sep) + names.join(sep)
  }

  function find(path) {
    if (!data?.tree || !path) return null
    const fold = rootPath.includes('\\') ? (s) => s.toLowerCase().replace(/\//g, '\\') : (s) => s
    const base = fold(rootPath).replace(/[\\/]$/, '')
    if (!fold(path).startsWith(base)) return null
    let node = data.tree
    for (const part of fold(path).slice(base.length).split(/[\\/]/).filter(Boolean)) {
      node = node?.c?.find((n) => fold(n.n) === part)
    }
    return node && !isDir(node) ? node : null
  }

  function glow(rgb) {
    let c = sprites.get(rgb)
    if (c) return c
    c = document.createElement('canvas')
    c.width = c.height = 128
    const g = c.getContext('2d')
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
    for (const [at, a] of [[0, 0.85], [0.16, 0.42], [0.45, 0.11], [1, 0]]) grad.addColorStop(at, `rgba(${rgb},${a})`)
    g.fillStyle = grad
    g.fillRect(0, 0, 128, 128)
    sprites.set(rgb, c)
    return c
  }
  function light(rgb, x, y, r, alpha) {
    if (alpha <= 0.01 || x + r < 0 || y + r < 0 || x - r > w || y - r > h) return
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = Math.min(1, alpha)
    ctx.drawImage(glow(rgb), x - r, y - r, r * 2, r * 2)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }
  function circle(x, y, r, color, width) {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, TAU)
    if (width) {
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.stroke()
    } else {
      ctx.fillStyle = color
      ctx.fill()
    }
  }

  function starfield() {
    sky.width = Math.round(w * dpr)
    sky.height = Math.round(h * dpr)
    const g = sky.getContext('2d')
    g.scale(dpr, dpr)
    const haze = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.62)
    haze.addColorStop(0, 'rgba(29,185,84,.055)')
    haze.addColorStop(0.55, 'rgba(70,110,150,.022)')
    haze.addColorStop(1, 'rgba(15,16,18,0)')
    g.fillStyle = haze
    g.fillRect(0, 0, w, h)
    let seed = 7
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    for (let i = Math.min(700, (w * h) / 3800); i > 0; i--) {
      const big = next() > 0.95
      g.fillStyle = `rgba(200,214,230,${(big ? 0.3 : 0.07) + next() * 0.16})`
      g.fillRect(next() * w, next() * h, big ? 1.6 : 1, big ? 1.6 : 1)
    }
  }

  // ---- where a scene sits: screen = centre + unit position * stretch * scale
  function rest(node) {
    const aspect = w / h
    const sx = clamp(aspect * 0.9, 1, 1.75)
    const sy = clamp(0.9 / aspect, 1, 1.55)
    let mx = 0.9
    let my = 0.9
    for (const it of layout(node).items) {
      mx = Math.max(mx, Math.abs(it.x) * sx + it.r)
      my = Math.max(my, Math.abs(it.y) * sy + it.r)
    }
    const s = Math.max(20, Math.min((w / 2 - (w < 600 ? 12 : 40)) / mx, (h / 2 - 58) / my))
    return { x: w / 2, y: h / 2, s, sx, sy }
  }
  const zoomed = (t, v) => ({ ...t, x: w / 2 + (t.x - w / 2) * v.z + v.x, y: h / 2 + (t.y - h / 2) * v.z + v.y, s: t.s * v.z })

  // The scenes to draw now. In a flight the deeper folder grows out of its circle in the higher one.
  function scenes(t) {
    const p0 = flight ? clamp((t - flight.t0) / FLIGHT, 0, 1) : 1
    if (p0 >= 1) flight = null
    if (!flight) {
      const node = chain[chain.length - 1]
      return [{ node, depth: chain.length - 1, t: zoomed(rest(node), view), alpha: 1, text: 1, main: true }]
    }
    const { path, from, out } = flight
    const p = out ? 1 - ease(p0) : ease(p0) // 0: the higher folder at rest, 1: the deeper one
    const to = path.length - 1
    const A = rest(path[from])
    const D = rest(path[to])
    let cx = 0
    let cy = 0
    let k = 1
    for (let i = from; i < to; i++) {
      const it = layout(path[i]).items.find((o) => o.node === path[i + 1])
      cx += k * it.x * (i === from ? A.sx : 1)
      cy += k * it.y * (i === from ? A.sy : 1)
      k *= it.r * INSET
    }
    const s = Math.exp(mix(Math.log(A.s * k), Math.log(D.s), p))
    const deep = { x: mix(A.x + cx * A.s, D.x, p), y: mix(A.y + cy * A.s, D.y, p), s, sx: mix(1, D.sx, p), sy: mix(1, D.sy, p) }
    const high = { x: deep.x - (cx * s) / k, y: deep.y - (cy * s) / k, s: s / k, sx: A.sx, sy: A.sy }
    const q = ease(p0)
    const v = { z: mix(flight.view.z, 1, q), x: flight.view.x * (1 - q), y: flight.view.y * (1 - q) }
    return [
      { node: path[from], depth: from, t: zoomed(high, v), alpha: 1 - p, text: clamp(1 - p * 2.4, 0, 1), skip: path[from + 1], main: out },
      { node: path[to], depth: to, t: zoomed(deep, v), alpha: clamp(0.25 + p * 1.5, 0, 1), text: clamp(p * 1.8 - 0.7, 0, 1), main: !out },
    ]
  }

  const tintOf = (scene, it) => {
    const top = scene.depth ? (flight ? flight.path : chain)[1] : it?.dir ? it.node : null
    return tints.get(top) || GREEN
  }

  // screen places of a scene's items, with the opening growth and the slow drift
  function place(scene, t, motion) {
    const { t: T, depth, node } = scene
    const items = layout(node).items
    const age = motion && !depth && born ? t - born : GROW
    return items.map((it, i) => {
      const delay = (it.dir ? i % 12 : 4 + (i % 24) / 2) * 25
      const g = age >= GROW ? 1 : 1 - Math.pow(1 - clamp((age - delay) / 500, 0, 1), 3)
      const drift = motion ? 2.2 : 0
      return {
        it,
        g,
        x: T.x + it.x * T.sx * T.s * g + Math.sin(t / 2600 + i * 2.4) * drift,
        y: T.y + it.y * T.sy * T.s * g + Math.cos(t / 3100 + i * 1.7) * drift,
        r: it.dir ? Math.max(2, it.r * T.s * g) : clamp(layout(node).unit * T.s * 0.2, 2, 6.5) * g,
      }
    })
  }

  // a link bows the same way round every time, so that the map reads as slowly turning
  function curve(ax, ay, b) {
    const dx = b.x - ax
    const dy = b.y - ay
    return [ax, ay, ax + dx / 2 - dy * 0.14, ay + dy / 2 + dx * 0.14, b.x, b.y]
  }

  function drawScene(scene, placed, t, motion) {
    const { t: T, alpha, node, main } = scene
    const unit = layout(node).unit * T.s
    const hot = main ? hover || focus : null
    const dim = (p) => (!hot || p.it === hot ? 1 : p.it.dir === hot.dir ? 0.7 : 0.35)
    const off = (x, y, r) => x + r < 0 || y + r < 0 || x - r > w || y - r > h
    const second = now()
    const fileLinks = placed.filter((p) => !p.it.dir).length <= 40

    for (const p of placed) {
      if (p.it.node === scene.skip || (!p.it.dir && !fileLinks && p.it !== hot)) continue
      const tint = tintOf(scene, p.it)
      // stopping at a folder's ring, not running across its contents
      const cut = p.it.dir ? Math.max(0, 1 - p.r / (Math.hypot(p.x - T.x, p.y - T.y) || 1)) : 1
      const c = curve(T.x, T.y, { x: T.x + (p.x - T.x) * cut, y: T.y + (p.y - T.y) * cut })
      ctx.strokeStyle = `rgba(${tint},${alpha * (p.it === hot ? 0.85 : (p.it.dir ? (placed.length > 40 ? 0.2 : 0.46) : 0.16) * dim(p))})`
      ctx.lineWidth = p.it === hot ? 2 : p.it.dir ? 1.4 : 1
      ctx.beginPath()
      ctx.moveTo(c[0], c[1])
      ctx.quadraticCurveTo(c[2], c[3], c[4], c[5])
      ctx.stroke()
      if (!motion || !p.it.dir) continue
      // more light flows towards folders changed this week
      const recent = info.get(p.it.node).recent
      const n = placed.length > 80 ? Math.min(1, recent) : 2 + Math.min(4, Math.ceil(recent / 3))
      for (let i = 0; i < n; i++) {
        const u = (t / (recent ? 3400 : 7000) + i / n + p.it.x * 7) % 1
        const q = u < 0 ? u + 1 : u
        const v = 1 - q
        light(tint, v * v * c[0] + 2 * v * q * c[2] + q * q * c[4], v * v * c[1] + 2 * v * q * c[3] + q * q * c[5], recent ? 13 : 9, alpha * dim(p) * Math.sin(Math.PI * q) * 1.4)
      }
    }

    for (const p of placed) {
      const { it, x, y, r } = p
      if (!it.dir || it.node === scene.skip || off(x, y, r * 2)) continue
      const tint = tintOf(scene, it)
      const a = alpha * dim(p) * p.g
      const sum = info.get(it.node)
      circle(x, y, r, `rgba(15,16,18,${0.8 * alpha * p.g})`) // links to outer rings pass behind
      light(tint, x, y, r * (placed.length > 40 ? 1.1 : 1.55), a * (it === hot ? 0.55 : sum.recent ? 0.46 : 0.28))
      if (placed.length <= 40 || it === hot) ctx.setLineDash([3, 7])
      ctx.lineDashOffset = motion ? -t / 240 : 0
      circle(x, y, r, `rgba(${tint},${a * (it === hot ? 0.95 : 0.5)})`, it === hot ? 1.5 : 1)
      ctx.setLineDash([])
      // its contents, as tiny squares: cheap, and already where they will be after flying in
      const dots = contents(it.node)
      const s = r * INSET
      const size = clamp(s / (16 + Math.sqrt(dots.length / 3) * 2), 1.6, 4.2)
      const step = r < 30 ? 6 : 3
      const styles = [`rgba(${tint},${a * 0.8})`, `rgba(${lighten(tint, 0.6)},${a})`, `rgba(${tint},${a})`, `rgba(255,255,255,${alpha})`]
      let last = -1
      for (let i = 0; i < dots.length; i += step) {
        const kind = dots[i + 2]
        const d = kind === 2 ? size * 1.6 : kind ? size * 1.3 : size
        if (kind !== last) ctx.fillStyle = styles[(last = kind)]
        const px = x + dots[i] * s
        const py = y + dots[i + 1] * s
        // squares are much cheaper, and at a few pixels nobody can tell
        if (d < 3.2) ctx.fillRect(px - d / 2, py - d / 2, d, d)
        else {
          ctx.beginPath()
          ctx.arc(px, py, d / 2, 0, TAU)
          ctx.fill()
        }
        if (kind === 3) circle(px, py, d + 2, styles[3], 1)
      }
      light(tint, x, y, clamp(r * 0.3, 5, 34), a * 0.7)
      circle(x, y, clamp(r * 0.055, 1.6, 5), `rgba(${lighten(tint, 0.5)},${a})`)
    }

    for (const p of placed) {
      const { it, x, y, r } = p
      if (it.dir || off(x, y, 20)) continue
      const tint = tintOf(scene, it)
      const age = second - it.node.m
      const a = alpha * dim(p) * p.g
      if (age < 7 * 86400 || it === hot) light(tint, x, y, r * (age < 86400 || it === hot ? 5.5 : 4), a * 0.75)
      const color = age < 7 * 86400 ? lighten(tint, 0.6) : tint
      const solid = a * (age < 30 * 86400 || it === hot ? 1 : 0.62)
      if (r < 2.5) {
        ctx.fillStyle = `rgba(${color},${solid})`
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      } else circle(x, y, it === hot ? r * 1.35 : r, `rgba(${color},${solid})`)
      if (it.node === mark) circle(x, y, r + 5, `rgba(255,255,255,${alpha})`, 1.6)
    }

    if (main && focus) {
      const f = placed.find((p) => p.it === focus)
      if (f) circle(f.x, f.y, f.it.dir ? f.r + 4 : f.r + 8, `rgba(${lighten(GREEN, 0.45)},0.95)`, 2)
    }

    const tint = tintOf(scene)
    const pulse = motion || (!data?.tree && !still.matches) ? Math.sin(t / (data ? 1300 : 380)) : 0
    const hub = clamp(unit * 0.85, 9, 34)
    light(tint, T.x, T.y, hub * (3.4 + pulse * 0.3), alpha * 0.75)
    circle(T.x, T.y, hub * 0.62, `rgba(15,16,18,${alpha * 0.92})`)
    circle(T.x, T.y, hub * 0.62, `rgba(${tint},${alpha})`, 1.6)
    circle(T.x, T.y, hub * (0.25 + pulse * 0.025), `rgba(${lighten(tint, 0.55)},${alpha})`)
    circle(T.x, T.y, hub * (0.95 + pulse * 0.05), `rgba(${tint},${alpha * 0.3})`, 1)
    return hub
  }

  function measure(text, font) {
    const key = font + text
    let v = widths.get(key)
    if (v === undefined) {
      ctx.font = font
      widths.set(key, (v = ctx.measureText(text).width))
    }
    return v
  }
  function fit(text, font, max) {
    if (measure(text, font) <= max) return text
    let n = text.length
    while (n > 1 && measure(text.slice(0, n) + '…', font) > max) n -= Math.ceil(n / 12)
    return text.slice(0, n) + '…'
  }

  // Greedy placing: hub, then the pointed-at item, folders by size, files newest first. A label that
  // would cover another label or a folder is left out; zooming in makes room for it.
  function placeLabels(scene, placed, hub) {
    const cells = new Map()
    const out = []
    const each = (b, fn) => {
      for (let i = Math.floor(b[0] / 80); i <= Math.floor(b[2] / 80); i++) {
        for (let j = Math.floor(b[1] / 80); j <= Math.floor(b[3] / 80); j++) if (fn(i * 4096 + j)) return true
      }
      return false
    }
    const block = (b) => each(b, (key) => void (cells.get(key) || cells.set(key, []).get(key)).push(b))
    const free = (b) => !each(b, (key) => cells.get(key)?.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]))
    const add = (p, text, font, color, dx, dy, width, height) => {
      const x = p.x + dx
      const y = p.y + dy
      const box = [x - 2, y - height / 2, x + width + 2, y + height / 2]
      if (box[0] < 4 || box[2] > w - 4 || box[1] < 2 || box[3] > h - 2 || !free(box)) return false
      block(box)
      out.push({ p, text, font, color, dx, dy })
      return true
    }
    const T = scene.t
    if (crumbBox) block(crumbBox)
    const hubAt = { x: T.x, y: T.y }
    block([T.x - hub, T.y - hub, T.x + hub, T.y + hub])
    const title = `600 ${w < 600 ? 14 : 17}px ${FONT}`
    const name = fit(folderName(scene.node, scene.depth), title, Math.min(280, w * 0.6))
    add(hubAt, name, title, '#f2f4f6', -measure(name, title) / 2, hub + 13, measure(name, title), 22)

    const hot = hover || focus
    const rank = (p) => (p.it === hot ? 4e10 : p.it.node === mark ? 3e10 : p.it.dir ? 2e10 + p.it.count : p.it.node.m)
    const order = placed.map((p) => [rank(p), p]).sort((a, b) => b[0] - a[0])
    for (const p of placed) {
      if (p.it.dir) block([p.x - p.r * 0.72, p.y - p.r * 0.72, p.x + p.r * 0.72, p.y + p.r * 0.72])
      else block([p.x - p.r, p.y - p.r, p.x + p.r, p.y + p.r])
    }
    let n = 0
    for (const [, p] of order) {
      if (n > 220) break
      const { it, r } = p
      const strong = it === hot || it.node === mark
      if (it.dir) {
        if (r < 11 && !strong) continue
        const font = `600 ${r > 60 ? 14 : 12}px ${FONT}`
        const text = fit(it.node.n, font, clamp(r * 2.6, 140, 240))
        const tw = measure(text, font)
        const color = `rgb(${lighten(tintOf(scene, it), 0.72)})`
        // below the circle, else above it, else across its foot
        const dy = [r + 11, -r - 11, r * 0.62].find((y) => add(p, text, font, color, -tw / 2, y, tw, 16))
        if (dy === undefined) continue
        n++
        const sum = `${it.count} ${it.count === 1 ? 'note' : 'notes'}`
        const small = `11px ${FONT}`
        if (r > 34 && dy > 0) add(p, sum, small, '#8a909c', -measure(sum, small) / 2, dy + 16, measure(sum, small), 13)
      } else {
        const font = `${strong ? '600 ' : ''}12px ${FONT}`
        const text = fit(plain(it.node.n), font, strong ? 300 : 170)
        const tw = measure(text, font)
        const color = strong ? '#ffffff' : '#c3c8d1'
        const right = [r + 7, 0]
        const left = [-r - 7 - tw, 0]
        const tries = p.x >= T.x ? [right, left] : [left, right]
        tries.push([-tw / 2, r + 10], [-tw / 2, -r - 10])
        if (tries.some(([dx, dy]) => add(p, text, font, color, dx, dy, tw, 15))) n++
      }
    }
    return out
  }

  function drawLabels(list, placed, alpha) {
    if (alpha <= 0.02) return
    const at = new Map(placed.map((p) => [p.it, p]))
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = 'rgba(15,16,18,.88)'
    ctx.lineWidth = 3.5
    const hot = hover || focus
    let font = ''
    for (const l of list) {
      const p = l.p.it ? at.get(l.p.it) : l.p
      if (!p) continue
      if (l.font !== font) ctx.font = font = l.font
      ctx.globalAlpha = alpha * (hot && l.p.it && l.p.it !== hot ? 0.6 : 1)
      ctx.strokeText(l.text, p.x + l.dx, p.y + l.dy)
      ctx.fillStyle = l.color
      ctx.fillText(l.text, p.x + l.dx, p.y + l.dy)
    }
    ctx.globalAlpha = 1
  }

  const awake = () => visible && !document.hidden && document.hasFocus()

  function paint(t = performance.now()) {
    raf = 0
    if (!visible || !w || !h) return
    frames++
    const motion = !still.matches
    // no frames follow while the window is in the background: go straight to the end
    if ((born || flight) && !awake()) {
      born = 0
      flight = labels = null
    }
    if (born && t - born >= GROW) {
      born = 0
      labels = null
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!data?.tree) {
      // scanning, or nothing to show: the hub alone
      const r = 26
      const p = !data && motion ? Math.sin(t / 380) : 0
      light(GREEN, w / 2, h / 2, r * (3.4 + p * 0.8), data ? 0.35 : 0.8)
      circle(w / 2, h / 2, r * (0.55 + p * 0.06), `rgba(${GREEN},${data ? 0.5 : 1})`, 1.6)
      circle(w / 2, h / 2, r * 0.22, `rgb(${lighten(GREEN, 0.55)})`)
    } else {
      const busy = flight || born
      for (const scene of scenes(t)) {
        const placed = place(scene, t, motion)
        const hub = drawScene(scene, placed, t, motion)
        if (busy || flight) drawLabels(placeLabels(scene, placed, hub), placed, scene.text)
        else drawLabels((labels ||= placeLabels(scene, placed, hub)), placed, 1)
        if (scene.main) hits = placed
      }
      // the last flight frame left no places behind
      if (busy && !flight) labels = null
    }
    schedule()
  }

  // Full rate while something moves on purpose, about 30 a second for the ambient drift, else nothing.
  function schedule() {
    if (raf || timer || still.matches || !awake() || (data && !data.tree)) return
    if (flight || born) raf = requestAnimationFrame(paint)
    else {
      timer = setTimeout(() => {
        timer = 0
        raf ||= requestAnimationFrame(paint)
      }, 28)
    }
  }
  function stop() {
    cancelAnimationFrame(raf)
    clearTimeout(timer)
    raf = timer = 0
  }
  // one frame as soon as possible, whatever the loop is doing
  function draw() {
    labels = null
    if (!visible) return
    clearTimeout(timer)
    timer = 0
    raf ||= requestAnimationFrame(paint)
  }
  const wake = () => {
    stop()
    if (visible && !document.hidden) draw()
  }

  function resize() {
    if (!visible) return
    const nw = root.clientWidth
    const nh = root.clientHeight
    const nd = Math.min(2, window.devicePixelRatio || 1)
    if (nw !== w || nh !== h || nd !== dpr) {
      w = nw
      h = nh
      dpr = nd
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      if (w && h) starfield()
      measureCrumbs()
      // at once: a resized canvas is blank until painted
      labels = null
      stop()
      paint()
    }
  }
  const observer = new ResizeObserver(resize)

  function rested() {
    born = 0
    flight = labels = null
    stop()
    paint()
  }

  function measureCrumbs() {
    crumbBox = crumbs.hidden ? null : [0, 0, crumbs.offsetLeft + crumbs.offsetWidth + 6, crumbs.offsetTop + crumbs.offsetHeight + 4]
  }
  function buildCrumbs() {
    crumbs.textContent = ''
    crumbs.hidden = !data?.tree
    chain.forEach((node, i) => {
      if (i) el('span', '', crumbs).textContent = '/'
      const b = el('button', '', crumbs)
      b.type = 'button'
      b.textContent = b.title = folderName(node, i)
      if (i === chain.length - 1) b.setAttribute('aria-current', 'page')
      b.onclick = () => {
        go(chain.slice(0, i + 1))
        canvas.focus()
      }
    })
    measureCrumbs()
  }

  function describe(it) {
    const count = it.dir ? it.count : 0
    return it.dir ? `${count} ${count === 1 ? 'note' : 'notes'}` : ago(it.node.m, now())
  }
  function readout() {
    const it = hover || focus
    read.hidden = !it
    if (!it) return
    readName.textContent = it.node.n
    readInfo.textContent = describe(it) + (it.node === mark ? ' · open now' : '')
  }
  function setHover(it) {
    if (it === hover) return
    hover = it
    canvas.style.cursor = it ? 'pointer' : ''
    readout()
    draw()
  }
  function setFocus(it) {
    focus = it
    hover = null
    if (it) live.textContent = `${it.dir ? 'Folder ' : ''}${it.node.n}, ${describe(it)}`
    readout()
    draw()
  }

  // fly from the folder on screen to another one above or below it
  function go(next, keyboard) {
    const prev = chain
    if (next.length === prev.length) return
    const out = next.length < prev.length
    const path = out ? prev : next
    chain = next
    flight = still.matches || !awake() ? null : { t0: performance.now(), path, from: Math.min(next.length, prev.length) - 1, out, view }
    view = { z: 1, x: 0, y: 0 }
    born = 0
    hits = []
    hover = focus = null
    canvas.style.cursor = ''
    buildCrumbs()
    readout()
    live.textContent = `Folder ${folderName(chain[chain.length - 1], chain.length - 1)}`
    // by keyboard, coming back up lands on the folder just left
    if (keyboard && out) setFocus(layout(chain[chain.length - 1]).items.find((it) => it.node === prev[chain.length]) || null)
    draw()
  }
  const up = (keyboard) => chain.length > 1 && go(chain.slice(0, -1), keyboard)
  function activate(it, keyboard) {
    if (!it.dir) return onOpen(pathOf(it.node))
    go([...chain, it.node], keyboard)
  }

  // ---- pointer
  const pointers = new Map()
  let drag = null
  let used = null // where and when an item was last clicked
  const local = (e) => {
    const b = canvas.getBoundingClientRect()
    return [e.clientX - b.left, e.clientY - b.top]
  }
  function hit(x, y) {
    let best = null
    let near = Infinity
    for (const p of hits) {
      const d = Math.hypot(x - p.x, y - p.y)
      // a file's target reaches past its small dot; folders end at their ring
      const reach = p.it.dir ? p.r : Math.max(11, p.r + 6)
      const score = p.it.dir ? d / Math.max(1, p.r) + 0.5 : d / reach
      if (d <= reach && score < near) {
        best = p.it
        near = score
      }
    }
    if (best || !labels) return best
    for (const l of labels) {
      const p = l.p.it && hits.find((o) => o.it === l.p.it)
      if (p && y > p.y + l.dy - 8 && y < p.y + l.dy + 8 && x > p.x + l.dx && x < p.x + l.dx + measure(l.text, l.font)) return p.it
    }
    return null
  }
  function zoom(factor, x, y) {
    const z = clamp(view.z * factor, 0.6, 9)
    const k = z / view.z
    view = { z, x: x - w / 2 - (x - w / 2 - view.x) * k, y: y - h / 2 - (y - h / 2 - view.y) * k }
    flight = null
    draw()
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    canvas.focus()
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, local(e))
    if (pointers.size === 1) drag = { at: local(e), moved: false }
    else drag.moved = true
  })
  canvas.addEventListener('pointermove', (e) => {
    const at = local(e)
    const before = pointers.get(e.pointerId)
    if (!before) return setHover(hit(...at))
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      pointers.set(e.pointerId, at)
      const [c, d] = [...pointers.values()]
      const span = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) || 1
      view.x += (c[0] + d[0] - a[0] - b[0]) / 2
      view.y += (c[1] + d[1] - a[1] - b[1]) / 2
      return zoom(span(c, d) / span(a, b), (c[0] + d[0]) / 2, (c[1] + d[1]) / 2)
    }
    if (!drag.moved && Math.hypot(at[0] - drag.at[0], at[1] - drag.at[1]) < 5) return
    drag.moved = true
    pointers.set(e.pointerId, at)
    view = { z: view.z, x: view.x + at[0] - before[0], y: view.y + at[1] - before[1] }
    canvas.style.cursor = 'grabbing'
    draw()
  })
  const release = (e) => {
    if (!pointers.delete(e.pointerId) || pointers.size || !drag) return
    const { moved } = drag
    drag = null
    canvas.style.cursor = hover ? 'pointer' : ''
    if (moved || e.type === 'pointercancel') return
    const [x, y] = local(e)
    // the second half of a double click on an item must not act on whatever flew in under it
    if (used && e.timeStamp - used.t < 350 && Math.hypot(x - used.x, y - used.y) < 8) return
    const it = hit(x, y)
    used = it ? { t: e.timeStamp, x, y } : null
    // the background waits a moment, so that a double click can recentre instead
    const second = clickTimer
    clearTimeout(clickTimer)
    clickTimer = 0
    if (it) return activate(it)
    if (second) {
      view = { z: 1, x: 0, y: 0 }
      draw()
    } else {
      clickTimer = setTimeout(() => {
        clickTimer = 0
        up()
      }, 240)
    }
  }
  canvas.addEventListener('pointerup', release)
  canvas.addEventListener('pointercancel', release)
  canvas.addEventListener('pointerleave', () => setHover(null))
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault()
    zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : e.ctrlKey ? 0.01 : 0.0015)), ...local(e))
  }, { passive: false })
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    // the menu key reports no useful place: use the focused item's
    const keyed = e.button !== 2 && !!focus
    const it = keyed ? focus : hit(...local(e))
    if (!it || it.dir) return
    let { clientX: x, clientY: y } = e
    if (keyed) ({ x, y } = at(pathOf(it.node)))
    onMenu(pathOf(it.node), x, y)
  })

  // ---- keyboard
  function move(dx, dy) {
    const from = hits.find((p) => p.it === focus) || { x: w / 2, y: h / 2 }
    let best = null
    let near = Infinity
    for (const p of hits) {
      const along = (p.x - from.x) * dx + (p.y - from.y) * dy
      const across = Math.abs((p.x - from.x) * dy - (p.y - from.y) * dx)
      if (p.it !== focus && along > 4 && along + across * 2 < near) {
        best = p
        near = along + across * 2
      }
    }
    if (!best) return
    // keep the focused item on screen when zoomed in
    if (view.z > 1 && (best.x < 40 || best.y < 60 || best.x > w - 40 || best.y > h - 40)) {
      view = { z: view.z, x: view.x + w / 2 - best.x, y: view.y + h / 2 - best.y }
    }
    setFocus(best.it)
  }
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
  root.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'Escape') {
      if (chain.length > 1) {
        up(true)
        canvas.focus()
      } else onLeave()
    } else if (e.key === 'Backspace') {
      up(true)
      canvas.focus()
    } else if (e.target !== canvas) return
    else if (ARROWS[e.key]) move(...ARROWS[e.key])
    else if (e.key === 'Enter' && focus) activate(focus, true)
    else return
    e.preventDefault()
    e.stopPropagation()
  })

  // ---- showing and hiding
  function load(tree, keep) {
    const names = keep ? chain.slice(1).map((n) => n.n) : []
    data = tree
    layouts.clear()
    previews.clear()
    hits = []
    hover = focus = flight = null
    mark = null
    const notes = tree.tree?.c?.length
    if (tree.error || !notes) data = { ...tree, tree: null }
    msg.textContent = tree.error || (notes ? '' : 'No markdown files here')
    msg.hidden = !msg.textContent
    note.textContent = tree.truncated ? 'Showing the first 20,000 files' : ''
    note.hidden = !tree.truncated
    chain = []
    if (data.tree) {
      info = summarize(data.tree, now())
      chain = [data.tree]
      tints = new Map(data.tree.c.filter(isDir).map((n, i) => [n, TINTS[i % TINTS.length]]))
      for (const name of names) {
        const next = chain[chain.length - 1].c.find((n) => isDir(n) && n.n === name)
        if (!next) break
        chain.push(next)
      }
    }
    buildCrumbs()
    readout()
  }

  async function show(path, { current = '' } = {}) {
    const keep = visible && path === rootPath
    const mine = ++token
    if (!keep) {
      rootPath = path
      data = null
      chain = []
      view = { z: 1, x: 0, y: 0 }
      flight = null
      hits = []
      hover = focus = null
      msg.textContent = 'Reading folder…'
      msg.hidden = false
      note.hidden = read.hidden = crumbs.hidden = true
      crumbBox = null
    }
    if (!visible) {
      visible = true
      root.hidden = false
      observer.observe(root)
      addEventListener('focus', wake)
      addEventListener('blur', rested)
      document.addEventListener('visibilitychange', wake)
      still.addEventListener('change', wake)
    }
    resize()
    canvas.focus()
    draw()
    let tree
    try {
      tree = await scan(path)
    } catch (err) {
      tree = { error: String(err?.message || err) }
    }
    if (mine !== token || !visible) return
    const first = !keep || !data?.tree
    load(tree, keep)
    mark = find(current)
    born = first && data.tree && !still.matches && awake() ? performance.now() : 0
    wake()
  }

  function hide() {
    if (!visible) return
    visible = false
    token++
    stop()
    clearTimeout(clickTimer)
    clickTimer = 0
    observer.disconnect()
    removeEventListener('focus', wake)
    removeEventListener('blur', rested)
    document.removeEventListener('visibilitychange', wake)
    still.removeEventListener('change', wake)
    root.hidden = true
    // give the memory back
    canvas.width = canvas.height = sky.width = sky.height = 0
    w = h = 0
    for (const m of [sprites, widths, layouts, previews]) m.clear()
    pointers.clear()
    data = info = mark = hover = focus = flight = labels = drag = null
    tints.clear()
    chain = []
    hits = []
    crumbs.textContent = live.textContent = ''
  }

  // where a path on screen is, for tests and the menu key
  function at(path) {
    const p = hits.find((o) => pathOf(o.it.node) === path)
    const b = canvas.getBoundingClientRect()
    return p ? { x: b.left + p.x, y: b.top + p.y, r: p.r } : null
  }

  return {
    show,
    hide,
    resize,
    get visible() { return visible },
    at,
    state: () => ({ path: chain.length ? pathOf() : '', frames, looping: !!(raf || timer), moving: !!(flight || born), zoom: view.z, pixels: canvas.width * canvas.height }),
  }
}
