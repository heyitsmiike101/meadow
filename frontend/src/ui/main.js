// The shell: toolbar, menus, find bar, keys, the folder map, opening and closing documents.
import { bridge } from './bridge.js'
import { createDocument } from './document.js'
import { createGroups } from './groups.js'
import { createSidebar, samePath } from './sidebar.js'
import { createMap } from './map.js'
import { createPopups } from './popups.js'
import { createFind } from './find.js'
import { cancelDrag } from './drag.js'
import { duplicateBlock, moveBlock } from './commands.js'
import { closeDiagram } from './diagram.js'
import { $, askToSave, closeMenu, contextMenu, place, showMenu, toast } from './ui.js'
import { MAC, keys } from './platform.js'

let sidebar = null
let map = null
let closing = false // the window is closing
let previewSeq = 0 // the latest file clicked in the sidebar wins

const groups = createGroups($('groups'), {
  active: () => activeChanged(),
  show: ({ resized } = {}) => (resized ? popups.updateFloatBars() : hideMap()),
  newFile: () => newFile(),
  close: (doc) => closeTab(doc),
  menu: (doc, x, y) => tabMenu(doc, x, y),
  dropFile: (path, target) => open(path, target),
})

// The document the toolbar works on: none while the map covers it.
const editing = () => (map?.visible ? null : groups.active())
const popups = createPopups(editing)
const find = createFind(() => groups.active())

const shell = {
  popups,
  changed(doc) {
    if (!doc.tab) return
    groups.render()
    if (doc === groups.active()) header()
  },
  chrome(doc) { if (doc === groups.active()) popups.update() },
  edited(doc) { if (doc === groups.active()) find.soon() },
  saved: () => sidebar.refresh(),
}

// ---------------------------------------------------------------- what follows the active document

function header() {
  const doc = groups.active()
  const meta = doc?.meta
  const title = meta?.path ? `${meta.name} - Meadow` : 'Meadow'
  if (document.title !== title) bridge.setTitle(title)
  $('ro-chip').hidden = !meta?.readOnly
  $('save-state').hidden = !doc || !doc.writable()
  if (doc) {
    $('save-state').dataset.state = doc.saveState
    $('save-state').textContent = { saved: 'Saved', saving: 'Saving…', unsaved: 'Not saved' }[doc.saveState]
  }
  for (const [button, view] of [['view-formatted', 'formatted'], ['view-raw', 'raw']]) {
    $(button).disabled = !doc
    $(button).setAttribute('aria-pressed', String(doc?.view === view))
  }
  if (meta?.path) sidebar?.setFile(meta.path, meta.dir)
  else sidebar?.setFile('', '')
}

function activeChanged() {
  popups.closeSlash()
  closeMenu()
  header()
  popups.update()
  find.refresh()
  if (!groups.active()) showEmpty()
}

// ---------------------------------------------------------------- the folder map

function showMap() {
  const root = sidebar.folder()
  if (!root) return false
  popups.closeSlash()
  if (find.isOpen()) find.close()
  if (document.activeElement?.closest('.doc')) document.activeElement.blur() // no typing under the map
  $('empty').hidden = true
  $('map').hidden = false
  map.show(root, { current: groups.active()?.meta.path || '' })
  popups.update()
  return true
}

function hideMap() {
  $('empty').hidden = Boolean(groups.docs().length)
  if (!map?.visible) return
  map.hide()
  $('map').hidden = true
  popups.update()
}

// Nothing is open: the folder's map, or a hint when there is no folder.
function showEmpty() {
  if (find.isOpen()) find.close()
  if (showMap()) return
  hideMap()
  $('empty').hidden = false
}

function toggleMap() {
  if (!map.visible) return showMap() || toast('Choose a folder first.')
  if (!groups.active()) return
  hideMap()
  groups.active().focus()
}

// ---------------------------------------------------------------- opening

let opening = Promise.resolve() // files are opened one after another

function inTurn(task) {
  opening = opening.then(() => (closing ? false : task())).catch((err) => {
    toast('Could not open: ' + (err?.message || err))
    return false
  })
  return opening
}

const byPath = (path) => groups.docs().find((d) => d.meta.path && samePath(d.meta.path, path))

async function addDocument(info, { preview = false, ...target } = {}) {
  const doc = createDocument(info, shell)
  doc.preview = preview
  const group = groups.resolve(target)
  // the new tab takes the place of an untouched Untitled, or of the last preview
  const spare = group.tabs.filter((d) => !d.closing)
  const old = spare.find((d) => d.blank()) || (preview && spare.find((d) => d.preview))
  groups.add(doc, group, target.index ?? (old ? group.tabs.indexOf(old) : undefined))
  doc.load(info)
  doc.preview = preview
  groups.render()
  if (!map?.visible) doc.start()
  if (old) await discard(old)
}

// Close a tab that has nothing to lose.
async function discard(doc) {
  if (await doc.release()) groups.remove(doc)
}

// Open a file in a tab, or go to the tab it already has. options: { preview, side, group, index }
function open(path, options = {}) {
  const seq = options.preview ? ++previewSeq : 0
  return inTurn(async () => {
    if (seq && seq !== previewSeq) return false
    let doc = byPath(path)
    await doc?.closing
    doc = byPath(path)
    if (!doc) {
      const info = await bridge.OpenFile(path)
      if (info.already) doc = groups.docs().find((d) => d.id === info.id)
      else if (info.id) {
        await addDocument(info, options)
        return true
      }
      if (!doc) { toast(info.error || 'Could not open the file.'); return false }
    }
    if (!options.preview) doc.preview = false
    if (options.side || options.group) groups.move(doc, options, options.index)
    else groups.activate(doc)
    groups.render()
    return true
  })
}

function newFile() {
  return inTurn(async () => {
    const info = await bridge.NewFile()
    if (!info.id) return toast(info.error || 'Could not make a new document.')
    const doc = createDocument(info, shell)
    groups.add(doc, groups.resolve())
    doc.load(info)
    doc.start()
  })
}

async function openDialog() {
  const path = await bridge.PickFile(groups.active()?.id || 0)
  if (path) await open(path)
}

async function openInNewWindow(path, doc = byPath(path)) {
  if (doc?.modified() && !await doc.flush()) return // it would show older text
  const error = await bridge.OpenWindow(path)
  if (error) toast(error)
}

// ---------------------------------------------------------------- closing

// Save a tab and close it. Resolves to false when it has to stay open.
function closeTab(doc) {
  if (!doc) return Promise.resolve(false)
  doc.closing ||= (async () => {
    if (doc.writable() && !doc.meta.path && doc.modified()) {
      groups.activate(doc)
      const answer = await askToSave('Save this document before closing?')
      if (answer === 'save') { if (!await doc.saveAs()) return false }
      else if (answer !== 'discard') return false
    }
    if (await doc.release()) {
      groups.remove(doc)
      return true
    }
    groups.activate(doc) // show why it stays
    if (doc.conflict) toast('Not closed: choose which version to keep first.')
    return false
  })().finally(() => { doc.closing = null })
  return doc.closing
}

async function closeTabs(docs) {
  for (const doc of docs) if (!await closeTab(doc)) return
}

// Tell Go this close is off, so its "close anyway?" fallback does not fire. A
// second try at the same conflict is left to the fallback, so it cannot get stuck.
async function abandonClose(doc) {
  groups.activate(doc)
  if (doc.conflict) {
    if (doc.closeBlocked) return
    doc.closeBlocked = true
    toast('Not closed: choose which version to keep first.')
  }
  await cancelClose()
}

const cancelClose = async () => { if (bridge.has('CancelClose')) await bridge.call('CancelClose') }

// Save every document with a file. False (and the close is off) if one of them will not.
async function saveAll() {
  let pending = groups.docs().filter((d) => d.meta.path && d.writable())
  while (pending.length) {
    // all of them, even if one fails, so a "close anyway" loses as little as possible
    const done = await Promise.all(pending.map((d) => d.flush()))
    const failed = pending.find((d, i) => !done[i])
    if (failed) {
      await abandonClose(failed)
      return false
    }
    pending = groups.docs().filter((d) => d.meta.path && d.modified())
  }
  return true
}

async function onClosing() {
  if (closing) return
  closing = true
  try {
    // on failure say nothing more: Go asks "close anyway?" after a failed save
    if (!await saveAll()) return
    for (const doc of groups.docs().filter((d) => !d.meta.path && d.modified())) {
      groups.activate(doc)
      await cancelClose() // stop the close timeout while the user decides
      const answer = await askToSave('Save this document before closing?')
      if (answer === 'discard') continue
      if (answer !== 'save' || !await doc.saveAs()) return
    }
    if (!await saveAll()) return
    await bridge.ConfirmClose()
  } finally {
    closing = false
  }
}

// ---------------------------------------------------------------- menus

function openMenu() {
  const doc = groups.active()
  const items = [['Open…', 'Ctrl+O', () => act('open')]]
  if (doc) items.push(['Save as…', 'Ctrl+Shift+S', () => act('saveAs')], ['Find', 'Ctrl+F', openFind])
  else items.push(['New', 'Ctrl+N', () => act('newFile')])
  if (bridge.has('ShowInFolder') && doc?.meta.path) items.push(['Show in folder', '', () => bridge.call('ShowInFolder')])
  showMenu(items)
  $('more').setAttribute('aria-expanded', 'true')
  const at = $('more').getBoundingClientRect()
  place($('more-menu'), at.right - $('more-menu').offsetWidth, at.bottom + 4)
}

// Right click on a file in the sidebar or on the map. Only what would do something.
function fileMenu(path, x, y) {
  const doc = byPath(path)
  const useful = (side) => (doc ? groups.canMove(doc, side) : true)
  const items = []
  if (!doc || doc !== groups.active() || doc.preview || map.visible) items.push(['Open', '', () => open(path)])
  const beside = groups.docs().some((d) => !d.blank()) // something to sit beside
  if (beside && useful('left')) items.push(['Open to the left', '', () => open(path, { side: 'left' })])
  if (beside && useful('right')) items.push(['Open to the right', '', () => open(path, { side: 'right' })])
  items.push(['Open in new window', '', () => openInNewWindow(path)])
  contextMenu(items, x, y)
}

function tabMenu(doc, x, y) {
  const tabs = groups.tabsOf(doc)
  const items = [['Close', 'Ctrl+W', () => closeTab(doc)]]
  if (tabs.length > 1) {
    items.push(['Close others', '', () => closeTabs(tabs.filter((d) => d !== doc))])
    items.push(['Close all', '', () => closeTabs(tabs)])
  }
  if (groups.canMove(doc, 'left')) items.push(['Move to the left', '', () => groups.move(doc, { side: 'left' })])
  if (groups.canMove(doc, 'right')) items.push(['Move to the right', '', () => groups.move(doc, { side: 'right' })])
  if (doc.meta.path) items.push(['Open in new window', '', () => openInNewWindow(doc.meta.path, doc)])
  contextMenu(items, x, y)
}

// ---------------------------------------------------------------- events

function setView(view) {
  hideMap()
  groups.active()?.setView(view)
}

function openFind() {
  hideMap()
  find.open()
}

$('view-formatted').addEventListener('click', () => setView('formatted'))
$('view-raw').addEventListener('click', () => setView('raw'))
$('more').addEventListener('click', () => ($('more-menu').hidden ? openMenu() : closeMenu()))
$('empty-choose').addEventListener('click', async () => {
  await sidebar.choose()
  if (!groups.docs().length) showEmpty()
})
addEventListener('mousedown', (e) => {
  if (!$('more-menu').contains(e.target) && e.target !== $('more')) closeMenu()
}, true)

const TURN_INTO = { Digit0: 'text', Digit1: 'h1', Digit2: 'h2', Digit3: 'h3', Digit4: 'task', Digit5: 'bullet', Digit6: 'number', Digit7: 'quote', Digit8: 'codeblock' }

function handleKey(e) {
  // On a Mac, Control with a letter edits text (Control+K, Control+E): only Cmd is ours.
  const mod = (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey) && !e.altKey
  const key = e.key.toLowerCase()
  const cycles = key === 'tab' && e.ctrlKey && !e.altKey && !e.metaKey // Control on a Mac too
  if (e.key === 'Escape' && cancelDrag()) return true
  if (document.querySelector('dialog[open]')) {
    return cycles || (mod && (['s', 'o', 'f', 'w', 'n', '\\', '1', '2'].includes(key) || (e.shiftKey && (key === 'e' || key === 'm'))))
  }
  if (popups.slashKey(e)) return true
  const doc = editing()
  if (e.key === 'Escape') {
    if (!$('more-menu').hidden) { closeMenu(true); return true }
    if (!$('findbar').hidden) { find.close(); return true }
    // inside the map Esc goes up its levels first
    if (map.visible) {
      if ($('map').contains(e.target) || !groups.active()) return false
      toggleMap()
      return true
    }
    return doc?.view === 'formatted' && doc.editor.view.hasFocus() && closeDiagram(doc.editor.view)
  }
  if (e.key === 'Enter' && e.target === $('find-input')) { find.step(e.shiftKey ? -1 : 1); return true }
  if (!$('more-menu').hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    const items = [...$('more-menu').children]
    items[(items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
    return true
  }
  if (cycles) { groups.cycle(e.shiftKey ? -1 : 1); return true }
  const inEditor = doc?.view === 'formatted' && doc.editor.view.dom.contains(e.target) && doc.editor.isEditable
  if (inEditor && e.altKey && e.shiftKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    moveBlock(doc.editor, e.key === 'ArrowUp' ? -1 : 1)
    return true
  }
  // Control+Shift+number on a Mac: Cmd+Shift+3, 4 and 5 take screenshots.
  if (MAC && inEditor && e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && TURN_INTO[e.code]) {
    popups.run(TURN_INTO[e.code])
    return true
  }
  if (!mod) return false
  if (key === 'e' && e.shiftKey) { sidebar.toggle(); return true }
  if (key === 'm' && e.shiftKey) { toggleMap(); return true }
  if (key === 's') { act(e.shiftKey ? 'saveAs' : 'save'); return true }
  if (key === 'o' && !e.shiftKey) { act('open'); return true }
  if (key === 'n' && !e.shiftKey) { act('newFile'); return true }
  if (key === 'f' && !e.shiftKey) { openFind(); return true }
  if (key === 'w' && !e.shiftKey) { act('closeTab'); return true }
  if (e.key === '\\') { hideMap(); groups.moveAcross(); return true }
  if ((key === '1' || key === '2') && !e.shiftKey) { groups.focusSide(Number(key) - 1); return true }
  if (e.key === '/') { if (groups.active()) setView(groups.active().view === 'raw' ? 'formatted' : 'raw'); return true }
  if (!inEditor) return false
  if (!e.shiftKey) {
    if (key === 'k') { popups.run('link'); return true }
    if (key === 'e') { popups.run('code'); return true }
    if (key === 'd') { duplicateBlock(doc.editor); return true }
    if (key === 'u') return true // markdown has no underline
    return false
  }
  if (key === 'x') { popups.run('strike'); return true }
  if (TURN_INTO[e.code]) { popups.run(TURN_INTO[e.code]); return true }
  return false
}

// The Mac File menu has the same keys. Whichever of key and menu comes second
// within a moment is the same key press, and is dropped.
const FILE_ACTIONS = {
  open: openDialog,
  save: () => groups.active()?.saveNow(),
  saveAs: () => groups.active()?.saveAs(),
  newFile,
  closeTab: () => (groups.active() ? closeTab(groups.active()) : bridge.quit()),
}
const acted = {}

function act(name, from = 'key') {
  const last = acted[name]
  if (last && last.from !== from && Date.now() - last.at < 500) return
  acted[name] = { from, at: Date.now() }
  FILE_ACTIONS[name]?.()
}

addEventListener('keydown', (e) => {
  if (e.isComposing || !handleKey(e)) return
  e.preventDefault()
  e.stopPropagation()
}, true)

for (const type of ['dragover', 'drop']) {
  addEventListener(type, (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() })
}

sidebar = createSidebar({
  bridge,
  onOpen: (path) => { hideMap(); return open(path, { preview: true }) },
  onPin: (path) => open(path),
  onNewWindow: (path) => openInNewWindow(path),
  onMenu: fileMenu,
  onDrag: (event, path, name) => groups.startFileDrag(event, path, name),
  onMap: toggleMap,
  onRoot: () => { if (map?.visible) showMap() },
  onLayout: () => popups.updateFloatBars(),
  focusEditor: () => groups.active()?.focus(),
})

map = createMap({
  element: $('map'),
  scan: (root) => bridge.ScanTree(root),
  onOpen: async (path) => { if (await open(path)) hideMap() },
  onMenu: fileMenu,
  onLeave: () => { if (groups.active()) toggleMap() },
})

async function start() {
  for (const node of document.querySelectorAll('[title]')) node.title = keys(node.title)
  bridge.on('app:closing', onClosing)
  bridge.on('doc:external', (id) => groups.docs().find((d) => d.id === id)?.external())
  bridge.on('menu', (name) => { if (!document.querySelector('dialog[open]')) act(name, 'menu') })
  // Files the system sends wait for the first document.
  let ready
  opening = new Promise((resolve) => { ready = resolve })
  bridge.on('doc:open', (path) => open(path))
  try {
    const info = await bridge.GetInitial()
    await addDocument(info)
  } catch (err) {
    await addDocument({ id: 0, path: '', name: 'Untitled', text: '', error: 'Could not open the document: ' + (err?.message || err) })
  }
  try {
    await sidebar.init()
  } catch (err) {
    toast('Could not show the folder: ' + (err?.message || err))
  }
  header()
  if (groups.active()?.blank()) showMap()
  ready()
  document.body.dataset.ready = 'true'
}

start()
