// The folder sidebar. Folders are listed one level at a time, when expanded.
import { keys } from './platform.js'

const $ = (id) => document.getElementById(id)
const MIN = 180
const MAX = 500
const DEFAULT = 240
const narrow = matchMedia('(max-width: 699px)')

// Windows paths use "\", Mac paths "/". Case and a trailing separator do not matter.
const separator = (path) => (path.startsWith('/') ? '/' : '\\')
const trim = (path) => path.replace(path.startsWith('/') ? /\/+$/ : /\\+$/, '')
const key = (path) => trim(String(path || '')).toLowerCase()
export const samePath = (a, b) => key(a) === key(b)

const icon = (cls, paths) => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
const CHEVRON = icon('tree-chevron', '<path d="M9 6l6 6-6 6"/>')
const FOLDER = icon('tree-icon', '<path d="M4 20a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1z"/>')
const FILE = icon('tree-icon', '<path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/>')

export function createSidebar({ bridge, onOpen, onPin, onNewWindow, onMenu, onDrag, onMap, onRoot, onLayout, focusEditor }) {
  const pane = $('sidebar')
  const tree = $('side-tree')
  const handle = $('side-resize')
  const toggleButton = $('sidebar-toggle')
  const lists = new Map() // folder key -> Listing
  const expanded = new Set() // folder keys, kept when the root moves
  let open = false // remembered
  let shown = false // on screen: a narrow window closes it without forgetting
  let width = DEFAULT
  let root = ''
  let file = ''
  let fileDir = ''
  let cursor = '' // the row the keyboard is on
  let generation = 0 // of the root
  let drawn = ''
  let started = false

  const save = () => bridge.SetPrefs({ sidebarOpen: open, sidebarWidth: width, sidebarRoot: root })

  async function list(path) {
    const result = await bridge.ListDir(path)
    lists.set(key(path), result)
    return result
  }

  // Make path the root. False if it cannot be listed.
  async function setRoot(path) {
    const mine = ++generation
    const result = await list(path)
    if (mine !== generation || result.error) return false
    root = result.path
    cursor = ''
    tree.scrollTop = 0
    onRoot()
    await Promise.all([...expanded].filter((k) => k.startsWith(key(root) + separator(root))).map((k) => list(lists.get(k)?.path || k)))
    render()
    return true
  }

  // The remembered folder, else the one holding the open file.
  async function show(remembered = root) {
    if (!(remembered && await setRoot(remembered)) && !(fileDir && await setRoot(fileDir))) render()
    else {
      save()
      await reveal()
    }
  }

  // Expand down to the open file and scroll it into view.
  async function reveal() {
    if (!shown || !root || !file) return
    const sep = separator(root)
    const under = key(root) + sep
    if (key(file).startsWith(under)) {
      const parts = file.slice(under.length).split(sep)
      let folder = trim(root)
      for (const part of parts.slice(0, -1)) {
        folder += sep + part
        expanded.add(key(folder))
        if (!lists.has(key(folder))) await list(folder)
      }
    }
    render()
    tree.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }

  // List the root and every expanded folder again; expansion and scroll stay.
  async function refresh() {
    if (!shown || !root) return
    const mine = generation
    const under = key(root) + separator(root)
    await Promise.all([root, ...[...expanded].filter((k) => k.startsWith(under))].map(async (path) => {
      const result = await bridge.ListDir(lists.get(key(path))?.path || path)
      if (mine === generation) lists.set(key(path), result)
    }))
    if (mine === generation) render()
  }

  function rows(path, level, out) {
    const listing = lists.get(key(path))
    if (!listing) return out
    if (listing.error || (!listing.entries.length && level > 1)) {
      out.push({ note: listing.error || 'No markdown files', level })
      return out
    }
    for (const entry of listing.entries) {
      const isOpen = entry.dir && expanded.has(key(entry.path))
      out.push({ ...entry, level, open: isOpen })
      if (isOpen) rows(entry.path, level + 1, out)
    }
    return out
  }

  function element(row) {
    const node = document.createElement('div')
    node.className = row.note ? 'tree-row tree-note' : 'tree-row'
    for (let i = 1; i < row.level; i++) node.append(Object.assign(document.createElement('span'), { className: 'tree-guide' }))
    const name = Object.assign(document.createElement('span'), { className: 'tree-name', textContent: row.note || row.name })
    if (row.note) {
      node.append(name)
      return node
    }
    node.insertAdjacentHTML('beforeend', row.dir ? CHEVRON + FOLDER : '<span class="tree-gap"></span>' + FILE)
    node.append(name)
    node.title = row.path
    node.dataset.path = row.path
    node.tabIndex = -1
    node.setAttribute('role', 'treeitem')
    node.setAttribute('aria-level', row.level)
    if (row.dir) {
      node.dataset.dir = '1'
      node.setAttribute('aria-expanded', String(row.open))
    }
    return node
  }

  const items = () => [...tree.querySelectorAll('[role="treeitem"]')]

  // One row is in the tab order; the open file is marked.
  function mark() {
    const all = items()
    for (const node of all) node.setAttribute('aria-selected', String(Boolean(file) && !node.dataset.dir && samePath(node.dataset.path, file)))
    const at = all.find((n) => samePath(n.dataset.path, cursor)) || all.find((n) => n.getAttribute('aria-selected') === 'true') || all[0]
    for (const node of all) node.tabIndex = node === at ? 0 : -1
  }

  function render() {
    const listing = lists.get(key(root))
    $('side-label').textContent = root ? listing?.name || root : 'No folder'
    $('side-name').title = root ? `Map of ${root} (${keys('Ctrl+Shift+M')})` : ''
    $('side-name').disabled = !root
    $('side-up').disabled = !listing?.parent
    $('side-empty').hidden = Boolean(root && listing?.entries.length)
    $('side-empty').textContent = !root ? 'Choose a folder to browse.' : listing?.error || 'No markdown files here.'
    const next = root ? rows(root, 1, []) : []
    const signature = JSON.stringify(next)
    if (signature !== drawn) { // unchanged rows stay, so a click in progress lands
      drawn = signature
      const top = tree.scrollTop
      const focused = tree.contains(document.activeElement)
      tree.replaceChildren(...next.map(element))
      tree.scrollTop = top
      mark()
      if (focused) tree.querySelector('[tabindex="0"]')?.focus({ preventScroll: true })
    } else mark()
  }

  function focusRow(node) {
    if (!node) return
    cursor = node.dataset.path
    mark()
    node.focus()
    node.scrollIntoView({ block: 'nearest' })
  }

  async function expand(path, value) {
    if (value) {
      expanded.add(key(path))
      if (!lists.has(key(path)) || lists.get(key(path)).error) await list(path)
    } else expanded.delete(key(path))
    render()
    if (value) list(path).then(render) // it may have changed since it was last open
  }

  function activate(node) {
    cursor = node.dataset.path
    if (node.dataset.dir) return expand(cursor, node.getAttribute('aria-expanded') !== 'true')
    const path = cursor
    if (narrow.matches) setShown(false)
    onOpen(path)
  }

  function setShown(value) {
    const hadFocus = pane.contains(document.activeElement)
    shown = value
    pane.hidden = !value
    toggleButton.setAttribute('aria-pressed', String(value))
    if (!value && hadFocus) focusEditor()
    onLayout()
  }

  async function toggle(value = !shown) {
    open = value
    setShown(value)
    save()
    if (!value) return
    if (!lists.has(key(root))) await show()
    else {
      await refresh()
      await reveal()
    }
  }

  function setWidth(value) {
    width = Math.round(Math.min(MAX, Math.max(MIN, value)))
    pane.style.width = width + 'px'
    handle.setAttribute('aria-valuenow', width)
    onLayout()
  }

  async function go(path) {
    if (path && await setRoot(path)) {
      save()
      await reveal()
    }
  }

  toggleButton.addEventListener('mousedown', (e) => e.preventDefault()) // the editor keeps focus
  toggleButton.addEventListener('click', () => toggle())
  const choose = async () => go(await bridge.PickFolder(root))
  $('side-name').addEventListener('mousedown', (e) => e.preventDefault())
  $('side-name').addEventListener('click', () => {
    if (narrow.matches) setShown(false)
    onMap()
  })
  $('side-collapse').addEventListener('click', () => toggle(false))
  $('side-refresh').addEventListener('click', refresh)
  $('side-choose').addEventListener('click', choose)
  $('side-up').addEventListener('click', () => {
    const parent = lists.get(key(root))?.parent
    if (!parent) return
    expanded.add(key(root)) // where we were stays open
    go(parent)
  })

  tree.addEventListener('click', (e) => {
    const node = e.target.closest('[role="treeitem"]')
    if (!node) return
    if ((e.ctrlKey || e.metaKey) && !node.dataset.dir) return onNewWindow(node.dataset.path)
    focusRow(node)
    activate(node)
  })
  const fileRow = (e) => e.target.closest('[role="treeitem"]:not([data-dir])')
  tree.addEventListener('dblclick', (e) => {
    const node = fileRow(e)
    if (node && !e.ctrlKey && !e.metaKey) onPin(node.dataset.path)
  })
  tree.addEventListener('contextmenu', (e) => {
    const node = fileRow(e)
    e.preventDefault()
    if (node) onMenu(node.dataset.path, e.clientX, e.clientY)
  })
  tree.addEventListener('pointerdown', (e) => {
    const node = fileRow(e)
    if (node && e.pointerType !== 'touch') onDrag(e, node.dataset.path, node.querySelector('.tree-name').textContent)
  })
  tree.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault() }) // no autoscroll
  tree.addEventListener('auxclick', (e) => {
    const node = e.target.closest('[role="treeitem"]')
    if (node && e.button === 1 && !node.dataset.dir) onNewWindow(node.dataset.path)
  })
  tree.addEventListener('keydown', (e) => {
    const node = e.target.closest('[role="treeitem"]')
    if (!node || e.ctrlKey || e.metaKey || e.altKey) return
    const all = items()
    const at = all.indexOf(node)
    const level = Number(node.getAttribute('aria-level'))
    const state = node.getAttribute('aria-expanded')
    const actions = {
      ArrowDown: () => focusRow(all[at + 1]),
      ArrowUp: () => focusRow(all[at - 1]),
      Home: () => focusRow(all[0]),
      End: () => focusRow(all.at(-1)),
      ArrowRight: () => {
        if (state === 'false') expand(node.dataset.path, true)
        else if (state === 'true' && Number(all[at + 1]?.getAttribute('aria-level')) > level) focusRow(all[at + 1])
      },
      ArrowLeft: () => {
        if (state === 'true') expand(node.dataset.path, false)
        else focusRow(all.slice(0, at).findLast((n) => Number(n.getAttribute('aria-level')) < level))
      },
      Enter: () => activate(node),
      ' ': () => activate(node),
      Escape: () => { if (narrow.matches) toggle(false); else focusEditor() },
    }
    if (!actions[e.key]) return
    e.preventDefault()
    e.stopPropagation()
    actions[e.key]()
  })

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('is-dragging')
    const left = pane.getBoundingClientRect().left
    const move = (ev) => setWidth(ev.clientX - left)
    const done = () => {
      handle.classList.remove('is-dragging')
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('lostpointercapture', done)
      save()
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('lostpointercapture', done)
  })
  handle.addEventListener('dblclick', () => { setWidth(DEFAULT); save() })
  handle.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -10, ArrowRight: 10 }[e.key]
    if (!step) return
    e.preventDefault()
    setWidth(width + step)
    save()
  })
  addEventListener('focus', () => refresh())

  return {
    toggle,
    refresh,
    choose,
    // the folder the map shows: the sidebar's, else the open file's
    folder: () => root || fileDir,
    async init() {
      const prefs = await bridge.GetPrefs()
      open = Boolean(prefs.sidebarOpen)
      root = ''
      setWidth(prefs.sidebarWidth || DEFAULT)
      setShown(open)
      started = true
      if (open) await show(prefs.sidebarRoot)
      else root = prefs.sidebarRoot || ''
    },
    // The window's document changed.
    setFile(path, dir) {
      if ((path || '') === file) return
      file = path || ''
      fileDir = dir || fileDir
      cursor = ''
      if (!started || !shown) return
      if (!root) { if (file) show() }
      else {
        mark()
        reveal()
      }
    },
  }
}
