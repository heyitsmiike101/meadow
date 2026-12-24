// Pure layout for the folder map, no DOM. A folder's scene fits a circle of radius 1 round its hub at 0,0.
export const isDir = (n) => Array.isArray(n.c)
const TAU = Math.PI * 2
const WEEK = 7 * 86400

// Per folder: notes at any depth, how many changed this week, and the latest change.
export function summarize(root, now) {
  const info = new Map()
  const walk = (node) => {
    const sum = { count: 0, recent: 0, m: 0 }
    for (const n of node.c || []) {
      const s = isDir(n) ? walk(n) : { count: 1, recent: now - n.m < WEEK ? 1 : 0, m: n.m || 0 }
      sum.count += s.count
      sum.recent += s.recent
      sum.m = Math.max(sum.m, s.m)
    }
    info.set(node, sum)
    return sum
  }
  walk(root)
  return info
}

// Loose files ring the hub closely; subfolders sit on wider rings outside them.
export function layoutFolder(node, info) {
  const kids = node.c || []
  const items = []
  const files = kids.filter((n) => !isDir(n))
  let edge = files.length ? 2 : 4 // the folders keep clear of the hub and its name
  for (let i = 0, ring = 0; i < files.length; ring++) {
    const R = 3.4 + ring * 1.5
    const n = Math.min(files.length - i, Math.floor((TAU * R) / 1.35))
    for (let k = 0; k < n; k++, i++) {
      // half a step off, so that a lone file is not under the hub's name
      const a = n === 1 ? Math.PI : -Math.PI / 2 + ((k + 0.5) / n) * TAU + ring * 0.21
      items.push({ node: files[i], dir: false, x: Math.cos(a) * R, y: Math.sin(a) * R, r: 0.5 })
    }
    edge = R + 0.5
  }
  const dirs = kids
    .map((n, i) => ({ node: n, i }))
    .filter((d) => isDir(d.node))
    .map((d) => ({ ...d, dir: true, count: info.get(d.node).count }))
  // gently, so that one huge folder does not crowd out the rest
  for (const d of dirs) d.r = 1.5 + 0.5 * Math.log2(1 + d.count)
  const bySize = [...dirs].sort((a, b) => b.count - a.count || a.i - b.i)
  const GAP = 1.5
  const width = (d, R) => 2 * Math.asin(Math.min(1, (d.r + GAP / 2) / R))
  for (let from = 0, ring = 0; from < bySize.length; ring++) {
    const big = bySize[from].r
    let R = Math.max(5.5, edge + GAP + big)
    let to = from
    if (dirs.length <= 16) {
      to = dirs.length
      while (bySize.reduce((s, d) => s + width(d, R), 0) > TAU) R *= 1.04
    } else {
      for (let used = 0; to < bySize.length && used + width(bySize[to], R) <= TAU; to++) used += width(bySize[to], R)
    }
    // rings are filled by size; round each ring the folders keep their listed order
    const row = bySize.slice(from, to).sort((a, b) => a.i - b.i)
    const slack = (TAU - row.reduce((s, d) => s + width(d, R), 0)) / row.length
    let a = -width(row[0], R) / 2 + ring * 0.4
    for (const d of row) {
      const w = width(d, R)
      d.x = Math.cos(a + w / 2) * R
      d.y = Math.sin(a + w / 2) * R
      a += w + slack
    }
    edge = R + big
    from = to
  }
  items.push(...dirs)
  // a floor, so that a nearly empty folder is not blown up to fill the screen
  const extent = items.reduce((e, it) => Math.max(e, Math.hypot(it.x, it.y) + it.r), 5.6)
  for (const it of items) {
    it.x /= extent
    it.y /= extent
    it.r /= extent
  }
  return { items, unit: 1 / extent }
}

// Everything inside a folder as flat dots in its unit circle, at the places its own scene will use,
// so that flying in only spreads them out. kind: 0 file, 1 changed this week, 2 folder, 3 the marked file.
export function preview(node, layout, now, mark, max = 2500) {
  const out = []
  const queue = [[node, 0, 0, 1]]
  for (let q = 0; q < queue.length && out.length < max * 3; q++) {
    const [dir, ox, oy, s] = queue[q]
    for (const it of layout(dir).items) {
      const x = ox + it.x * s
      const y = oy + it.y * s
      if (it.dir) queue.push([it.node, x, y, s * it.r * INSET])
      out.push(x, y, it.dir ? 2 : it.node === mark ? 3 : now - it.node.m < WEEK ? 1 : 0)
    }
  }
  return Float32Array.from(out)
}

// how much of its circle a folder's contents take
export const INSET = 0.92
