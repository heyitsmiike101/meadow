// One or two groups side by side, each with a tab strip and its documents. This file only arranges
// documents; opening, saving and closing them is the shell's job.
import { startDrag } from './drag.js'
import { samePath } from './sidebar.js'

const PLUS = '<svg class="note-toolbar-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'
const CROSS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
const MIN_WIDTH = 260
const HANDLE = 5

const folderName = (dir) => String(dir || '').split(/[\\/]/).filter(Boolean).pop() || ''

// on: { active(), show(), newFile(), close(doc), menu(doc, x, y), dropFile(path, target) }
export function createGroups(host, on) {
  const groups = [] // left to right
  let current = null // the active group
  let ratio = 0.5 // of the left group
  let reported = null

  const handle = document.createElement('div')
  handle.className = 'split-handle'
  handle.tabIndex = 0
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-orientation', 'vertical')
  handle.setAttribute('aria-label', 'Width of the left side')

  const docs = () => groups.flatMap((g) => g.tabs)
  const active = () => current?.shown || null
  const groupOf = (doc) => groups.find((g) => g.tabs.includes(doc))

  function report() {
    if (active() === reported) return
    reported = active()
    on.active()
  }

  // ---------------------------------------------------------------- one group

  function createGroup(index) {
    const el = document.createElement('div')
    el.className = 'group'
    el.innerHTML = `<div class="strip"><div class="tabs" role="tablist"></div><button type="button" class="icon-btn tab-new" aria-label="New blank document" title="New (Ctrl+N)">${PLUS}</button></div><div class="group-body"></div>`
    const group = { el, strip: el.firstChild, list: el.querySelector('.tabs'), body: el.lastChild, tabs: [], shown: null }
    el.addEventListener('pointerdown', () => use(group), true)
    el.addEventListener('focusin', () => use(group))
    const plus = el.querySelector('.tab-new')
    plus.addEventListener('mousedown', (e) => e.preventDefault())
    plus.addEventListener('click', () => on.newFile())
    group.strip.addEventListener('wheel', (e) => {
      if (group.list.scrollWidth <= group.list.clientWidth) return
      e.preventDefault()
      group.list.scrollLeft += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
    }, { passive: false })
    groups.splice(index, 0, group)
    arrange()
    return group
  }

  function removeGroup(group) {
    groups.splice(groups.indexOf(group), 1)
    group.el.remove()
    if (current === group) current = groups[0]
    arrange()
  }

  // Two groups get a divider between them; one group has the whole width.
  function arrange() {
    const wanted = groups.length > 1 ? [groups[0].el, handle, groups[1].el] : groups.map((g) => g.el)
    for (const node of [...host.children]) if (!wanted.includes(node)) node.remove()
    wanted.forEach((node, i) => { if (host.children[i] !== node) host.insertBefore(node, host.children[i] || null) })
    layout()
  }

  function use(group) {
    if (current === group) return
    current = group
    mark()
    report()
  }

  function mark() {
    for (const g of groups) g.el.classList.toggle('is-active', g === current)
    for (const doc of docs()) doc.el.classList.toggle('is-active', doc === active())
  }

  // ---------------------------------------------------------------- tabs

  function createTab(doc) {
    const tab = document.createElement('div')
    tab.className = 'tab'
    tab.id = 'tab-' + doc.id
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', doc.el.id)
    tab.innerHTML = `<span class="tab-name"></span><span class="tab-dir"></span><button type="button" class="tab-close" tabindex="-1">${CROSS}</button>`
    doc.el.setAttribute('aria-labelledby', tab.id)
    const close = tab.querySelector('.tab-close')
    close.addEventListener('pointerdown', (e) => e.stopPropagation())
    close.addEventListener('click', (e) => { e.stopPropagation(); on.close(doc) })
    tab.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault() }) // no autoscroll
    tab.addEventListener('pointerdown', (e) => startDrag(e, {
      label: tab.querySelector('.tab-name').textContent,
      hit: (x, y) => hit(x, y, { doc }),
    }))
    tab.addEventListener('click', () => activate(doc))
    tab.addEventListener('dblclick', () => { doc.preview = false; render() })
    tab.addEventListener('auxclick', (e) => { if (e.button === 1) on.close(doc) })
    tab.addEventListener('contextmenu', (e) => { e.preventDefault(); on.menu(doc, e.clientX, e.clientY) })
    tab.addEventListener('keydown', (e) => {
      const tabs = groupOf(doc).tabs
      const at = tabs.indexOf(doc)
      const next = { ArrowLeft: tabs[(at - 1 + tabs.length) % tabs.length], ArrowRight: tabs[(at + 1) % tabs.length], Home: tabs[0], End: tabs.at(-1) }[e.key]
      if (next) {
        activate(next, { focus: false })
        next.tab.focus()
      } else if (e.key === 'Delete') on.close(doc)
      else if (e.key === 'Enter' || e.key === ' ') activate(doc)
      else return
      e.preventDefault()
    })
    return tab
  }

  function paintTab(doc, group, twins) {
    const { meta, tab } = doc
    const name = meta.path ? meta.name : 'Untitled'
    const unsaved = doc.writable() && doc.saveState !== 'saved'
    tab.querySelector('.tab-name').textContent = name
    tab.querySelector('.tab-dir').textContent = twins.has(name) ? folderName(meta.dir) : ''
    tab.title = meta.path || name
    tab.querySelector('.tab-close').setAttribute('aria-label', `Close ${name}${unsaved ? ' (not saved)' : ''}`)
    tab.classList.toggle('is-preview', doc.preview)
    tab.classList.toggle('is-unsaved', unsaved)
    tab.setAttribute('aria-selected', String(doc === group.shown))
    tab.tabIndex = doc === group.shown ? 0 : -1
  }

  function reveal(group) {
    const tab = group.shown?.tab
    if (!tab) return
    const list = group.list.getBoundingClientRect()
    const box = tab.getBoundingClientRect()
    if (box.left < list.left) group.list.scrollLeft -= list.left - box.left
    else if (box.right > list.right) group.list.scrollLeft += box.right - list.right
  }

  // Titles, marks and order of every strip.
  function render() {
    const names = docs().map((d) => (d.meta.path ? d.meta.name : ''))
    const twins = new Set(names.filter((n, i) => n && names.indexOf(n) !== i))
    for (const group of groups) {
      group.tabs.forEach((doc, i) => {
        if (group.list.children[i] !== doc.tab) group.list.insertBefore(doc.tab, group.list.children[i] || null)
        paintTab(doc, group, twins)
      })
      while (group.list.children.length > group.tabs.length) group.list.lastChild.remove()
    }
    mark()
  }

  // ---------------------------------------------------------------- moving documents

  // Put a document's DOM in front in its group.
  function front(group, doc) {
    if (group.shown === doc) return
    group.shown?.keepScroll()
    if (group.shown) group.shown.el.hidden = true
    group.shown = doc
    if (!doc) return
    doc.el.hidden = false
    doc.restoreScroll()
  }

  function activate(doc, { focus = true } = {}) {
    const group = groupOf(doc)
    if (!group) return
    current = group
    front(group, doc)
    render()
    reveal(group)
    on.show()
    report()
    if (focus) doc.focus()
  }

  // Take a document out of its group; the group goes with its last tab (unless it is the only one).
  function detach(doc) {
    const group = groupOf(doc)
    const at = group.tabs.indexOf(doc)
    doc.keepScroll()
    group.tabs.splice(at, 1)
    doc.tab.remove()
    if (group.shown === doc) {
      group.shown = null
      const next = group.tabs[Math.min(at, group.tabs.length - 1)]
      if (next) front(group, next)
    }
    if (!group.tabs.length && groups.length > 1) removeGroup(group)
  }

  function attach(doc, group, index) {
    const after = group.tabs.indexOf(group.shown) + 1
    group.tabs.splice(index ?? (after || group.tabs.length), 0, doc)
    doc.el.hidden = group.shown !== doc
    group.body.append(doc.el)
  }

  // The group a target names, made if it is missing: { group } or { side: 'left' | 'right' }, else the active one.
  function resolve({ group, side } = {}) {
    if (group && groups.includes(group)) return group
    if (!side) return current
    if (groups.length > 1) return groups[side === 'left' ? 0 : 1]
    return groups[0].tabs.length ? createGroup(side === 'left' ? 0 : 1) : groups[0]
  }

  // Add a new document and show it.
  function add(doc, group, index, options) {
    doc.tab = createTab(doc)
    attach(doc, group, index)
    activate(doc, options)
  }

  function remove(doc) {
    detach(doc)
    doc.destroy()
    render()
    report()
  }

  // Move an open document; its DOM goes along, so undo, caret, view and unsaved text survive.
  function move(doc, target, index) {
    const from = groupOf(doc)
    const to = resolve(target)
    doc.preview = false
    if (from === to) {
      const at = from.tabs.indexOf(doc)
      if (index !== undefined && index !== at && index !== at + 1) {
        from.tabs.splice(at, 1)
        from.tabs.splice(index > at ? index - 1 : index, 0, doc)
      }
      return activate(doc)
    }
    detach(doc)
    attach(doc, to, index)
    activate(doc)
  }

  const canMove = (doc, side) => {
    const group = groupOf(doc)
    if (groups.length > 1) return group !== groups[side === 'left' ? 0 : 1]
    return group.tabs.length > 1
  }

  // ---------------------------------------------------------------- dropping

  const box = (left, top, width, height) => ({ left, top, width, height })
  const inside = (r, x, y) => x >= r.left && x < r.right && y >= r.top && y < r.bottom

  // Where a dragged tab ({doc}) or sidebar file ({path}) would land at this point.
  function hit(x, y, what) {
    const doc = what.doc || docs().find((d) => d.meta.path && samePath(d.meta.path, what.path))
    const drop = (target, index) => () => (doc ? move(doc, target, index) : on.dropFile(what.path, { ...target, index }))
    for (const group of groups) {
      const strip = group.strip.getBoundingClientRect()
      if (!inside(strip, x, y)) continue
      const boxes = group.tabs.map((d) => d.tab.getBoundingClientRect())
      let index = boxes.findIndex((b) => x < b.left + b.width / 2)
      if (index < 0) index = boxes.length
      const end = boxes.length ? boxes.at(-1).right : strip.left
      const at = index < boxes.length ? boxes[index].left : end
      return { box: box(Math.max(strip.left, Math.min(at, strip.right - 2) - 1), strip.top, 2, strip.height), drop: drop({ group }, index) }
    }
    const all = host.getBoundingClientRect()
    if (!inside(all, x, y)) return null
    const under = groups.find((g) => inside(g.el.getBoundingClientRect(), x, y))
    if (!under) return null
    const fraction = (x - all.left) / all.width
    const side = fraction < 1 / 3 ? 'left' : fraction > 2 / 3 ? 'right' : ''
    const body = (group) => group.body.getBoundingClientRect()
    if (!side) {
      if (what.doc && groupOf(doc) === under) return null
      const r = body(under)
      return { box: box(r.left, r.top, r.width, r.height), drop: drop({ group: under }) }
    }
    if (doc && !canMove(doc, side)) return null
    if (groups.length > 1) {
      const r = body(groups[side === 'left' ? 0 : 1])
      return { box: box(r.left, r.top, r.width, r.height), drop: drop({ side }) }
    }
    const r = body(groups[0])
    // nothing to split beside an empty window
    if (!groups[0].tabs.length) return { box: box(r.left, r.top, r.width, r.height), drop: drop({ group: groups[0] }) }
    return { box: box(side === 'left' ? r.left : r.left + r.width / 2, r.top, r.width / 2, r.height), drop: drop({ side }) }
  }

  // ---------------------------------------------------------------- the divider

  function layout() {
    if (groups.length < 2) {
      if (groups[0]) groups[0].el.style.flex = ''
    } else {
      const width = host.clientWidth - HANDLE
      // narrow windows keep a divider that still moves
      const min = width >= 2 * MIN_WIDTH + 40 ? MIN_WIDTH : width * 0.3
      groups[0].el.style.flex = `0 0 ${Math.round(Math.min(width - min, Math.max(min, ratio * width)))}px`
      groups[1].el.style.flex = ''
      handle.setAttribute('aria-valuenow', Math.round(ratio * 100))
    }
    for (const group of groups) reveal(group)
  }

  function setRatio(value) {
    ratio = Math.min(0.85, Math.max(0.15, value))
    layout()
    on.show({ resized: true })
  }

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('is-dragging')
    const { left, width } = host.getBoundingClientRect()
    const move = (ev) => setRatio((ev.clientX - left) / width)
    const done = () => {
      handle.classList.remove('is-dragging')
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('lostpointercapture', done)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('lostpointercapture', done)
  })
  handle.addEventListener('dblclick', () => setRatio(0.5))
  handle.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -0.03, ArrowRight: 0.03 }[e.key]
    if (!step) return
    e.preventDefault()
    setRatio(ratio + step)
  })
  new ResizeObserver(layout).observe(host)

  current = createGroup(0)
  mark()

  return {
    docs,
    active,
    groupOf,
    resolve,
    add,
    remove,
    move,
    canMove,
    activate,
    render,
    startFileDrag: (event, path, label) => startDrag(event, { label, hit: (x, y) => hit(x, y, { path }) }),
    tabsOf: (doc) => [...groupOf(doc).tabs],
    cycle(dir) {
      const tabs = current.tabs
      if (tabs.length) activate(tabs[(tabs.indexOf(current.shown) + dir + tabs.length) % tabs.length])
    },
    focusSide(index) {
      const group = groups[Math.min(index, groups.length - 1)]
      if (group.shown) activate(group.shown)
    },
    moveAcross() {
      const doc = active()
      if (!doc) return
      const side = groups.indexOf(current) === 1 ? 'left' : 'right'
      if (canMove(doc, side)) move(doc, { side })
    },
    get split() { return groups.length > 1 },
  }
}
