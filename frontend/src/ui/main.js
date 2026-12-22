import { Editor, Extension, InputRule } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { createExtensions } from '../md/schema.js'
import { createEngine, loadDocument } from '../md/engine.js'
import { bridge } from './bridge.js'
import { highlightPlugin, findPlugin, findKey, searchDoc, searchText } from './plugins.js'
import { nodeViews, imageUrl } from './views.js'
import { STARTER, besideDiagram, closeDiagram, diagramPlugin, isDiagram, openDiagram } from './diagram.js'
import { createSidebar, samePath } from './sidebar.js'
import { MAC, keys } from './platform.js'

const $ = (id) => document.getElementById(id)
const scroller = $('scroll')
const host = $('editor')
const raw = $('raw')
const rawWrap = $('rawwrap')
const backdrop = $('raw-backdrop')
const toolbar = document.querySelector('.note-toolbar')
const AUTOSAVE_MS = 800

let meta = { path: '', name: 'Untitled', readOnly: false, error: '' }
let view = 'formatted'
let saved = '' // text last loaded from or written to disk
let editorText = '' // markdown that matches the editor's doc, unless editorChanged
let editorChanged = false
let base = { doc: null, text: '' } // last parse: an equal doc (undo) gives this text back exactly
let version = 0 // counts edits
let conflict = false
let dirtySent = false
let ready = false
let saveTimer = 0
let saveChain = Promise.resolve(true)
let dirtyCall = Promise.resolve()
let switching = false // the window is changing files: no edits
let loads = 0 // documents put on screen
let openSeq = 0 // the latest file picked in the sidebar wins
let opening = Promise.resolve()
let closeBlocked = false // a close already stopped at this conflict
let sidebar = null

// ---------------------------------------------------------------- editor

// "[] " or "[x] " at the start of a plain line makes a to-do (inside a list item the schema does it).
const TaskShortcut = Extension.create({
  name: 'taskShortcut',
  addInputRules() {
    return [new InputRule({
      find: /^\[([ xX]?)\]\s$/,
      handler: ({ state, range, match, chain }) => {
        const $from = state.doc.resolve(range.from)
        if ($from.parent.type.name !== 'paragraph' || ($from.depth > 1 && $from.node(-1).type.name === 'listItem')) return null
        const done = chain().deleteRange(range).toggleTaskList()
        if (match[1].toLowerCase() === 'x') done.toggleChecked()
        done.run()
      },
    })]
  },
})

const editor = new Editor({
  element: host,
  extensions: [...createExtensions({ imageSrc: imageUrl }), TaskShortcut],
  editorProps: {
    attributes: { class: 'note-rich', 'aria-label': 'Document', role: 'textbox', 'aria-multiline': 'true' },
    handleTextInput: (v, from, to, text) => { if (text === '/') armSlash(from); return false },
    handlePaste: (v, event) => handlePaste(event),
    handleDrop: (v, event) => {
      if (!event.dataTransfer?.files?.length) return false
      toast('Files cannot be dropped into the document.')
      return true
    },
    transformPasted: (slice) => new Slice(dropLocalImages(slice.content), slice.openStart, slice.openEnd),
  },
  onTransaction: ({ transaction }) => {
    if (transaction.docChanged) {
      editorChanged = true
      changed()
      if (!$('findbar').hidden) refreshFindSoon()
    }
    updateChrome()
  },
  onFocus: () => updateChrome(),
  onBlur: () => setTimeout(updateChrome, 100),
})
editor.view.setProps({ nodeViews: { ...editor.extensionManager.nodeViews, ...nodeViews } })
editor.registerPlugin(highlightPlugin)
editor.registerPlugin(findPlugin)
editor.registerPlugin(diagramPlugin, (own, rest) => [own, ...rest])
const engine = createEngine(editor.schema)

// ---------------------------------------------------------------- document state

function currentText() {
  if (view === 'raw') return raw.value
  if (editorChanged) {
    const { doc } = editor.state
    editorText = base.doc && doc.eq(base.doc) ? base.text : engine.serialize(doc)
    editorChanged = false
  }
  return editorText
}

function setSaveState(state) {
  const node = $('save-state')
  node.dataset.state = state
  node.textContent = { saved: 'Saved', saving: 'Saving…', unsaved: 'Not saved' }[state]
}

function setDirty(value) {
  if (dirtySent === value) return
  dirtySent = value
  dirtyCall = bridge.SetDirty(value)
}

function changed() {
  version++
  if (!ready || meta.readOnly || meta.error) return
  setDirty(true)
  const auto = meta.path && !conflict
  setSaveState(auto ? 'saving' : 'unsaved')
  clearTimeout(saveTimer)
  if (auto) saveTimer = setTimeout(() => flush(), AUTOSAVE_MS)
}

// Everything that asks Go about the current document runs one after another:
// saves, reloads and file switches. Resolves to a boolean.
function queue(task) {
  saveChain = saveChain.then(task).catch((err) => {
    setSaveState('unsaved')
    toast('Could not save: ' + (err?.message || err))
    return false
  })
  return saveChain
}

// Saves run one after another, never two at once.
function flush(options = {}) {
  clearTimeout(saveTimer)
  return queue(() => doSave(options))
}

async function doSave({ force = false }) {
  if (!meta.path || meta.readOnly || meta.error) return false
  if (conflict && !force) return false // also while closing: never write over it
  const text = currentText()
  const at = version
  if (text === saved && !force) {
    if (!conflict) { setSaveState('saved'); setDirty(false) }
    return true
  }
  setSaveState('saving')
  const result = await bridge.Save(text, force)
  if (result.ok) {
    saved = text
    showConflict(false)
    if (at === version) { setSaveState('saved'); setDirty(false) } else changed()
    return true
  }
  setSaveState('unsaved')
  if (result.conflict) showConflict(true)
  else toast('Could not save: ' + (result.error || 'unknown error'))
  return false
}

async function saveAs() {
  if (meta.error) return false
  clearTimeout(saveTimer)
  return queue(writeAs)
}

async function writeAs() {
  if (meta.error) return false
  const text = currentText()
  const before = meta.path
  const doc = await bridge.SaveAs(text)
  if (doc.error) { toast(doc.error); return false }
  if (!doc.path || doc.path === before) {
    if (before && currentText() !== saved) changed() // cancelled: autosave carries on
    return false
  }
  meta = { ...meta, ...doc, readOnly: false }
  saved = text
  showConflict(false)
  applyMeta()
  sidebar.refresh()
  if (currentText() === saved) { setSaveState('saved'); setDirty(false) } else changed()
  return true
}

function saveNow() {
  if (meta.readOnly || meta.error) return
  if (!meta.path) return saveAs()
  return flush()
}

function applyMeta() {
  bridge.setTitle(meta.path ? `${meta.name} - Meadow` : 'Meadow')
  $('ro-chip').hidden = !meta.readOnly
  $('message').hidden = !meta.error
  $('message').textContent = meta.error || ''
  const locked = Boolean(meta.readOnly || meta.error)
  editor.setEditable(!locked, false)
  raw.readOnly = locked
  $('save-state').hidden = locked
  sidebar.setFile(meta.path, meta.dir)
  updateChrome()
}

// Put a Doc from Go on screen.
function load(doc, { keepScroll = false } = {}) {
  const at = keepScroll ? scrollRatio() : 0
  ready = false
  loads++
  switching = false
  clearTimeout(saveTimer)
  meta = doc
  saved = editorText = doc.text || ''
  showConflict(false)
  closeSlash()
  const parsed = engine.parse(saved).doc
  loadDocument(editor, parsed)
  base = { doc: editor.state.doc, text: saved }
  editorChanged = false
  raw.value = saved
  applyMeta()
  setSaveState('saved')
  setDirty(false)
  ready = true
  if (keepScroll) setScrollRatio(at)
  else {
    focusStart()
    scroller.scrollTop = 0
    raw.setSelectionRange(0, 0)
    raw.scrollTop = 0
  }
  if (!$('findbar').hidden) refreshFind()
}

// Caret in the first ordinary text block (not in Properties), without scrolling.
function focusStart() {
  if (meta.error) return
  if (view === 'raw') return raw.focus({ preventScroll: true })
  const { state } = editor
  let at = null
  state.doc.descendants((node, pos) => {
    if (at !== null) return false
    if (node.isTextblock && node.type.name !== 'rawBlock' && !isDiagram(node)) at = pos + 1
    return at === null
  })
  const selection = at === null ? TextSelection.atStart(state.doc) : TextSelection.create(state.doc, at)
  editor.view.dispatch(state.tr.setSelection(besideDiagram(state.doc, selection)))
  editor.view.focus() // writes the caret to the page too, without scrolling
}

// ---------------------------------------------------------------- views

const activeScroller = () => (view === 'raw' ? raw : scroller)

function scrollRatio() {
  const node = activeScroller()
  const range = node.scrollHeight - node.clientHeight
  return range > 0 ? node.scrollTop / range : 0
}

function setScrollRatio(ratio) {
  const node = activeScroller()
  node.scrollTop = ratio * (node.scrollHeight - node.clientHeight)
}

function setView(next) {
  if (next === view || meta.error) return
  const ratio = scrollRatio()
  closeSlash()
  if (next === 'raw') {
    raw.value = currentText()
    view = 'raw'
  } else {
    const text = raw.value
    const stale = editorChanged || text !== editorText
    view = 'formatted'
    if (stale) {
      // one transaction, so undo still works and untouched source stays attached
      const doc = engine.parse(text).doc
      const wasReady = ready
      ready = false
      editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, doc.content))
      ready = wasReady
      base = { doc: editor.state.doc, text }
      editorText = text
      editorChanged = false
    }
  }
  const isRaw = view === 'raw'
  scroller.hidden = isRaw
  rawWrap.hidden = !isRaw
  $('view-raw').setAttribute('aria-pressed', String(isRaw))
  $('view-formatted').setAttribute('aria-pressed', String(!isRaw))
  if (isRaw) {
    const line = raw.value.lastIndexOf('\n', Math.round(ratio * raw.value.length) - 1) + 1
    raw.setSelectionRange(line, line)
    raw.focus({ preventScroll: true })
  } else {
    setScrollRatio(ratio)
    caretToTop()
    editor.view.dom.focus({ preventScroll: true })
  }
  setScrollRatio(ratio)
  updateChrome()
  if (!$('findbar').hidden) refreshFind()
}

// After coming from raw, the caret sits where the reader is, so typing does not jump away.
function caretToTop() {
  const box = editor.view.dom.getBoundingClientRect()
  const top = scroller.getBoundingClientRect().top
  const found = editor.view.posAtCoords({ left: box.left + 30, top: Math.max(box.top, top) + 40 })
  if (!found) return
  const { state } = editor
  editor.view.dispatch(state.tr.setSelection(besideDiagram(state.doc, TextSelection.near(state.doc.resolve(found.pos)))))
}

// ---------------------------------------------------------------- commands

const inPlainBlock = () => ['codeBlock', 'rawBlock'].includes(editor.state.selection.$from.parent.type.name)
const taskItem = () => {
  const { $from } = editor.state.selection
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'listItem') return $from.node(d).attrs.checked !== null
  }
  return false
}

const chain = () => editor.chain().focus()
const heading = (level) => chain().toggleHeading({ level }).run()

const COMMANDS = {
  bold: () => chain().toggleBold().run(),
  italic: () => chain().toggleItalic().run(),
  strike: () => chain().toggleStrike().run(),
  code: () => chain().toggleCode().run(),
  h1: () => heading(1),
  h2: () => heading(2),
  h3: () => heading(3),
  text: () => chain().clearNodes().run(),
  bullet: () => (taskItem() && editor.isActive('bulletList') ? chain().toggleTaskList().run() : chain().toggleBulletList().run()),
  number: () => chain().toggleOrderedList().run(),
  task: () => chain().toggleTaskList().run(),
  quote: () => chain().toggleBlockquote().run(),
  codeblock: () => chain().toggleCodeBlock().run(),
  mermaid: () => insertDiagram(),
  table: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  divider: () => chain().setHorizontalRule().run(),
  link: () => openLinkDialog('link'),
  image: () => openLinkDialog('image'),
}

function run(name) {
  if (view !== 'formatted' || switching || meta.readOnly || meta.error) return
  const type = editor.state.selection.$from.parent.type.name
  if (type === 'rawBlock' || (type === 'codeBlock' && name !== 'codeblock')) return
  COMMANDS[name]()
}

function isOn(name) {
  switch (name) {
    case 'bold': case 'italic': case 'strike': case 'code': case 'link': return editor.isActive(name)
    case 'h1': case 'h2': case 'h3': return editor.isActive('heading', { level: Number(name[1]) })
    case 'bullet': return editor.isActive('bulletList') && !taskItem()
    case 'number': return editor.isActive('orderedList')
    case 'task': return taskItem()
    case 'quote': return editor.isActive('blockquote')
    case 'codeblock': return editor.isActive('codeBlock')
    default: return false
  }
}

// A starter diagram in place of the empty line, or below a line with text; its code is selected, ready to type over.
function insertDiagram() {
  const { state } = editor
  const { $from } = state.selection
  const node = state.schema.nodes.codeBlock.create({ language: 'mermaid' }, state.schema.text(STARTER))
  const around = $from.node(-1)
  const index = $from.index(-1)
  const swap = !$from.parent.content.size && around.canReplaceWith(index, index + 1, node.type)
  if (!swap && !around.canReplaceWith(index + 1, index + 1, node.type)) return toast('A diagram does not fit here.')
  const at = swap ? $from.before() : $from.after()
  const tr = swap ? state.tr.replaceWith(at, $from.after(), node) : state.tr.insert(at, node)
  tr.setSelection(TextSelection.create(tr.doc, at + 1, at + 1 + STARTER.length))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
}

function openLinkDialog(kind) {
  const dialog = $('link-dialog')
  const input = $('link-url')
  const existing = kind === 'link' && editor.isActive('link') ? editor.getAttributes('link').href : ''
  $('link-label').textContent = kind === 'image' ? 'Image address (web link or file beside this document)' : 'Link address'
  $('link-remove').hidden = !existing
  input.value = existing || ''
  input.placeholder = kind === 'image' ? 'https:// or pictures/photo.png' : 'https://'
  dialog.returnValue = ''
  dialog.onclose = () => {
    const url = input.value.trim()
    const answer = dialog.returnValue
    if (answer === 'remove') chain().extendMarkRange('link').unsetLink().run()
    else if (answer === 'ok' && /^\s*(javascript|data|vbscript):/i.test(url)) toast('That kind of address is not allowed.')
    else if (answer === 'ok' && url) {
      if (kind === 'image') chain().insertContent({ type: 'image', attrs: { src: url } }).run()
      else if (existing) chain().extendMarkRange('link').setLink({ href: url }).run()
      else if (editor.state.selection.empty) chain().insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }).run()
      else chain().setLink({ href: url }).run()
    } else editor.commands.focus(null, { scrollIntoView: false })
  }
  dialog.showModal()
  input.select()
}

function topBlock() {
  const { $from } = editor.state.selection
  if (!$from.depth) return null
  return { from: $from.before(1), node: $from.node(1), index: $from.index(0) }
}

function moveBlock(dir) {
  const block = topBlock()
  if (!block) return
  const { state } = editor
  const other = state.doc.maybeChild(block.index + dir)
  if (!other) return
  const at = dir < 0 ? block.from - other.nodeSize : block.from + other.nodeSize
  const offset = state.selection.from - block.from
  const tr = state.tr.delete(block.from, block.from + block.node.nodeSize).insert(at, block.node)
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + offset)))
  editor.view.dispatch(tr.scrollIntoView())
}

function duplicateBlock() {
  const block = topBlock()
  if (!block) return
  // a fresh copy, so it is not taken for the original's source text
  const copy = editor.schema.nodeFromJSON(block.node.toJSON())
  editor.view.dispatch(editor.state.tr.insert(block.from + block.node.nodeSize, copy))
}

// ---------------------------------------------------------------- paste

function dropLocalImages(fragment) {
  const out = []
  fragment.forEach((node) => {
    if (node.type.name === 'image' && /^(data|blob|file|cid):/i.test(node.attrs.src || '')) {
      toast('Pasted images are not supported.')
      return
    }
    out.push(node.isLeaf ? node : node.copy(dropLocalImages(node.content)))
  })
  return Fragment.fromArray(out)
}

function handlePaste(event) {
  const data = event.clipboardData
  if (!data) return false
  const types = [...data.types]
  const text = data.getData('text/plain')
  if (!text && [...data.items].some((item) => item.type.startsWith('image/'))) {
    toast('Pasted images are not supported.')
    return true
  }
  const asMarkdown = text && (!types.includes('text/html') || types.includes('vscode-editor-data'))
  if (!asMarkdown || inPlainBlock()) return false
  // rebuilt from JSON so pasted blocks carry no stored source
  const doc = editor.schema.nodeFromJSON(engine.parse(text.replace(/\r\n?/g, '\n')).doc.toJSON())
  const open = (node) => (node?.type.name === 'paragraph' ? 1 : 0)
  const slice = new Slice(dropLocalImages(doc.content), open(doc.firstChild), open(doc.lastChild))
  editor.view.dispatch(editor.state.tr.replaceSelection(slice).scrollIntoView())
  return true
}

// ---------------------------------------------------------------- slash menu

const BLOCKS = [
  ['text', 'Text', 'Plain paragraph'],
  ['h1', 'Heading 1', 'Big'],
  ['h2', 'Heading 2', 'Smaller'],
  ['h3', 'Heading 3', 'Smaller still'],
  ['bullet', 'Bulleted list', '• item'],
  ['number', 'Numbered list', '1. item'],
  ['task', 'To-do list', '☐ task'],
  ['quote', 'Quote', 'Indented'],
  ['codeblock', 'Code block', '```'],
  ['mermaid', 'Diagram', 'Mermaid'],
  ['table', 'Table', '3 x 3, Tab moves'],
  ['divider', 'Divider', 'Horizontal rule'],
  ['link', 'Link', 'Ctrl+K'],
]
let slash = null // { from, items, active }

function armSlash(from) {
  const { $from } = editor.state.selection
  const before = $from.parent.textBetween(0, $from.parentOffset, '\n', ' ')
  if (inPlainBlock() || (before && !/\s$/.test(before))) return
  slash = { from, items: BLOCKS, active: 0 }
}

function closeSlash() {
  slash = null
  $('slash-menu').hidden = true
}

function updateSlash() {
  if (!slash) return
  const { state } = editor
  const { from, empty } = state.selection
  const to = state.doc.content.size
  if (from <= slash.from && !$('slash-menu').hidden) return closeSlash()
  if (from <= slash.from) return // the "/" is not in the document yet
  if (!empty || slash.from >= to || state.doc.textBetween(slash.from, slash.from + 1) !== '/') return closeSlash()
  const query = state.doc.textBetween(slash.from + 1, from, '\n', ' ').toLowerCase()
  const items = BLOCKS.filter(([key, label]) => label.toLowerCase().includes(query) || key.startsWith(query))
  if (!items.length || query.startsWith(' ') || query.length > 20) return closeSlash()
  if (query !== slash.query) slash.active = 0
  Object.assign(slash, { items, query })
  renderSlash()
}

function renderSlash() {
  const menu = $('slash-menu')
  menu.replaceChildren(...slash.items.map(([key, label, hint], i) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'option')
    button.setAttribute('aria-selected', String(i === slash.active))
    button.dataset.block = key
    if (i === slash.active) button.className = 'is-active'
    const name = document.createElement('span')
    name.textContent = label
    const note = document.createElement('span')
    note.className = 'hint'
    note.textContent = keys(hint)
    button.append(name, note)
    button.addEventListener('mousedown', (e) => e.preventDefault())
    button.addEventListener('click', () => chooseSlash(key))
    return button
  }))
  menu.hidden = false
  const at = editor.view.coordsAtPos(slash.from)
  place(menu, at.left, at.bottom + 4, at.top - 4)
  menu.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
}

function chooseSlash(key) {
  const from = slash.from
  closeSlash()
  editor.chain().focus().deleteRange({ from, to: editor.state.selection.from }).run()
  run(key)
}

// ---------------------------------------------------------------- floating bars, menu, toast

// Fixed position below `top`, or above `flip` when there is no room.
function place(node, left, top, flip) {
  const { offsetWidth: w, offsetHeight: h } = node
  if (top + h > innerHeight - 8 && flip !== undefined) top = flip - h
  node.style.left = Math.max(8, Math.min(left, innerWidth - w - 8)) + 'px'
  node.style.top = Math.max(8, top) + 'px'
}

let mouseDown = false

function updateFloatBars() {
  const floatBar = $('float-bar')
  const tableBar = $('table-bar')
  const { selection } = editor.state
  const usable = view === 'formatted' && editor.isEditable && (editor.view.hasFocus() || floatBar.contains(document.activeElement) || tableBar.contains(document.activeElement))
  const stage = $('stage').getBoundingClientRect()
  const onScreen = (y) => y > stage.top && y < stage.bottom
  const showFloat = usable && !mouseDown && !slash && !selection.empty && selection instanceof TextSelection && !inPlainBlock()
  floatBar.hidden = true
  if (showFloat) {
    const from = editor.view.coordsAtPos(selection.from)
    if (onScreen(from.top)) {
      floatBar.hidden = false
      place(floatBar, from.left, from.top - floatBar.offsetHeight - 6)
      for (const b of floatBar.querySelectorAll('button')) b.classList.toggle('is-on', isOn(b.dataset.md))
    }
  }
  tableBar.hidden = true
  if (usable && floatBar.hidden && editor.isActive('table')) {
    let node = editor.view.domAtPos(selection.from).node
    node = (node.nodeType === 1 ? node : node.parentElement).closest('table')
    const box = node?.getBoundingClientRect()
    if (box && box.bottom > stage.top && box.top < stage.bottom) {
      tableBar.hidden = false
      place(tableBar, box.left, Math.max(stage.top + 4, box.top - tableBar.offsetHeight - 4))
    }
  }
}

function updateChrome() {
  if (!editor?.view) return
  const locked = view !== 'formatted' || meta.readOnly || Boolean(meta.error)
  const type = locked ? '' : editor.state.selection.$from.parent.type.name
  for (const button of toolbar.querySelectorAll('button')) {
    const name = button.dataset.md
    const on = !locked && isOn(name)
    button.disabled = locked || type === 'rawBlock' || (type === 'codeBlock' && name !== 'codeblock')
    button.classList.toggle('is-on', on)
    button.setAttribute('aria-pressed', String(on))
  }
  updateSlash()
  updateFloatBars()
}

let toastTimer = 0
function toast(message) {
  const node = $('toast')
  node.textContent = message
  node.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { node.hidden = true }, 4000)
}

function showConflict(value) {
  conflict = value
  if (!value) closeBlocked = false
  $('conflict').hidden = !value
}

function closeMenu() {
  $('more-menu').hidden = true
  $('more').setAttribute('aria-expanded', 'false')
}

function openMenu() {
  const items = [
    ['Open…', 'Ctrl+O', () => bridge.OpenDialog()],
    ['Save as…', 'Ctrl+Shift+S', saveAs],
    ['Find', 'Ctrl+F', openFind],
  ]
  if (bridge.has('ShowInFolder') && meta.path) items.push(['Show in folder', '', () => bridge.call('ShowInFolder')])
  showMenu(items)
  $('more').setAttribute('aria-expanded', 'true')
  const at = $('more').getBoundingClientRect()
  place($('more-menu'), at.right - $('more-menu').offsetWidth, at.bottom + 4)
}

function showMenu(items) {
  const menu = $('more-menu')
  menu.replaceChildren(...items.map(([label, shortcut, action]) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'menuitem')
    const name = document.createElement('span')
    name.textContent = label
    const hint = document.createElement('span')
    hint.className = 'hint'
    hint.textContent = keys(shortcut)
    button.append(name, hint)
    button.addEventListener('click', () => { closeMenu(); action() })
    return button
  }))
  menu.hidden = false
  menu.querySelector('button').focus()
}

// ---------------------------------------------------------------- find

let find = { hits: [], current: 0 }
let findTimer = 0

function openFind() {
  if (meta.error) return
  $('findbar').hidden = false
  const { from, to } = editor.state.selection
  const picked = view === 'raw' ? raw.value.slice(raw.selectionStart, raw.selectionEnd) : editor.state.doc.textBetween(from, to, '\n')
  if (picked && !picked.includes('\n')) $('find-input').value = picked
  $('find-input').focus()
  $('find-input').select()
  refreshFind()
}

function closeFind() {
  const hit = find.hits[find.current]
  $('findbar').hidden = true
  backdrop.hidden = true
  backdrop.replaceChildren()
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { hits: [] }))
  find = { hits: [], current: 0 }
  if (view === 'raw') {
    const top = raw.scrollTop
    if (hit) raw.setSelectionRange(hit.from, hit.to)
    raw.focus({ preventScroll: true })
    raw.scrollTop = top
  } else {
    if (hit) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, hit.from, hit.to)))
    editor.view.dom.focus({ preventScroll: true })
  }
}

function refreshFindSoon() {
  clearTimeout(findTimer)
  findTimer = setTimeout(() => { if (!$('findbar').hidden) refreshFind(false) }, 200)
}

function refreshFind(reveal = true) {
  const query = $('find-input').value
  const hits = view === 'raw' ? searchText(raw.value, query) : searchDoc(editor.state.doc, query)
  find = { hits, current: Math.min(find.current, Math.max(0, hits.length - 1)) }
  showFind(reveal)
}

function showFind(reveal = true) {
  const { hits, current } = find
  $('find-count').textContent = hits.length ? `${current + 1} of ${hits.length}` : $('find-input').value ? 'No results' : ''
  $('find-prev').disabled = $('find-next').disabled = !hits.length
  if (view === 'raw') {
    editor.view.dispatch(editor.state.tr.setMeta(findKey, { hits: [] }))
    // a textarea cannot show a highlight while unfocused: paint it on a copy underneath
    const hit = hits[current]
    backdrop.hidden = !hit
    if (!hit) return backdrop.replaceChildren()
    const mark = document.createElement('mark')
    mark.textContent = raw.value.slice(hit.from, hit.to)
    backdrop.replaceChildren(raw.value.slice(0, hit.from), mark, raw.value.slice(hit.to) + ' ')
    if (reveal) raw.scrollTop = mark.offsetTop - raw.clientHeight / 2
    backdrop.scrollTop = raw.scrollTop
  } else {
    backdrop.hidden = true
    editor.view.dispatch(editor.state.tr.setMeta(findKey, { hits, current }))
    if (reveal) host.querySelector('.find-hit.is-current')?.scrollIntoView({ block: 'center' })
  }
}

function step(dir) {
  if (!find.hits.length) return
  find.current = (find.current + dir + find.hits.length) % find.hits.length
  showFind()
}

// ---------------------------------------------------------------- events

const keepFocus = (e) => e.preventDefault()
for (const bar of [toolbar, $('float-bar'), $('table-bar')]) bar.addEventListener('mousedown', keepFocus)
for (const bar of [toolbar, $('float-bar')]) {
  bar.addEventListener('click', (e) => {
    const button = e.target.closest('button[data-md]')
    if (button) run(button.dataset.md)
  })
}
$('table-bar').addEventListener('click', (e) => {
  const button = e.target.closest('button[data-table]')
  if (button) chain()[button.dataset.table]().run()
})

$('view-formatted').addEventListener('click', () => setView('formatted'))
$('view-raw').addEventListener('click', () => setView('raw'))
$('more').addEventListener('click', () => ($('more-menu').hidden ? openMenu() : closeMenu()))
$('conflict-keep').addEventListener('click', () => flush({ force: true }))
$('conflict-load').addEventListener('click', () => {
  clearTimeout(saveTimer)
  queue(async () => {
    const doc = await bridge.Reload()
    if (doc.error) toast(doc.error)
    else load(doc, { keepScroll: true })
    return !doc.error
  })
})
$('find-input').addEventListener('input', () => { find.current = 0; refreshFind() })
$('find-next').addEventListener('click', () => step(1))
$('find-prev').addEventListener('click', () => step(-1))
$('find-close').addEventListener('click', closeFind)

raw.addEventListener('input', () => {
  changed()
  if (!$('findbar').hidden) refreshFindSoon()
})
raw.addEventListener('scroll', () => { backdrop.scrollTop = raw.scrollTop })
scroller.addEventListener('scroll', () => { closeSlash(); updateFloatBars() })
addEventListener('resize', () => updateFloatBars())

host.addEventListener('mousedown', () => { mouseDown = true })
addEventListener('mouseup', () => {
  if (!mouseDown) return
  mouseDown = false
  setTimeout(updateFloatBars)
})
addEventListener('mousedown', (e) => {
  if (!$('more-menu').hidden && !$('more-menu').contains(e.target) && e.target !== $('more')) closeMenu()
  if (slash && !$('slash-menu').contains(e.target)) closeSlash()
}, true)

// Links: a click places the caret, Ctrl+click opens.
function linkHref(anchor) {
  const node = editor.state.doc.nodeAt(editor.view.posAtDOM(anchor, 0))
  return node?.marks.find((m) => m.type.name === 'link')?.attrs.href ?? anchor.getAttribute('href')
}
for (const type of ['click', 'auxclick']) {
  host.addEventListener(type, async (e) => {
    const anchor = e.target.closest?.('a')
    if (!anchor) return
    e.preventDefault()
    if (type !== 'click' || !(e.ctrlKey || e.metaKey)) return
    const error = await bridge.OpenLink(linkHref(anchor) || '')
    if (error) toast(error)
  }, true)
}
host.addEventListener('diagram-link', async (e) => {
  const error = await bridge.OpenLink(e.detail)
  if (error) toast(error)
})
host.addEventListener('diagram-menu', ({ detail: { pos, x, y } }) => {
  if (!editor.isEditable) return
  showMenu([
    ['Edit diagram', '', () => openDiagram(editor.view, pos)],
    ['Delete diagram', '', () => {
      const node = editor.state.doc.nodeAt(pos)
      if (isDiagram(node)) chain().deleteRange({ from: pos, to: pos + node.nodeSize }).run()
    }],
  ])
  place($('more-menu'), x, y, y)
})
host.addEventListener('mouseover', (e) => {
  const anchor = e.target.closest?.('a')
  if (anchor) host.title = `${keys('Ctrl+click')} to open ${anchor.getAttribute('href') || 'link'}`
  else host.removeAttribute('title')
})

// Tab never leaves the editor; lists and tables have already had their turn.
host.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || e.defaultPrevented) return
  e.preventDefault()
  if (!e.shiftKey && editor.isEditable && inPlainBlock()) editor.view.dispatch(editor.state.tr.insertText('  '))
})

const TURN_INTO = { Digit0: 'text', Digit1: 'h1', Digit2: 'h2', Digit3: 'h3', Digit4: 'task', Digit5: 'bullet', Digit6: 'number', Digit7: 'quote', Digit8: 'codeblock' }

function handleKey(e) {
  // On a Mac, Control with a letter edits text (Control+K, Control+E): only Cmd is ours.
  const mod = (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey) && !e.altKey
  const key = e.key.toLowerCase()
  if (document.querySelector('dialog[open]')) return mod && (['s', 'o', 'f', 'w'].includes(key) || (e.shiftKey && key === 'e'))
  if (slash && !$('slash-menu').hidden) {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (move) {
      slash.active = (slash.active + move + slash.items.length) % slash.items.length
      renderSlash()
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') { chooseSlash(slash.items[slash.active][0]); return true }
    if (e.key === 'Escape') { closeSlash(); return true }
  }
  if (e.key === 'Escape') {
    if (!$('more-menu').hidden) { closeMenu(); $('more').focus(); return true }
    if (!$('findbar').hidden) { closeFind(); return true }
    return view === 'formatted' && editor.view.hasFocus() && closeDiagram(editor.view)
  }
  if (e.key === 'Enter' && e.target === $('find-input')) { step(e.shiftKey ? -1 : 1); return true }
  if (!$('more-menu').hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    const items = [...$('more-menu').children]
    items[(items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
    return true
  }
  const inEditor = view === 'formatted' && editor.view.dom.contains(e.target) && editor.isEditable
  if (inEditor && e.altKey && e.shiftKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    moveBlock(e.key === 'ArrowUp' ? -1 : 1)
    return true
  }
  // Control+Shift+number on a Mac: Cmd+Shift+3, 4 and 5 take screenshots.
  if (MAC && inEditor && e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && TURN_INTO[e.code]) {
    run(TURN_INTO[e.code])
    return true
  }
  if (!mod) return false
  if (key === 'e' && e.shiftKey) { sidebar.toggle(); return true }
  if (key === 's') { act(e.shiftKey ? 'saveAs' : 'save'); return true }
  if (key === 'o' && !e.shiftKey) { act('open'); return true }
  if (key === 'f' && !e.shiftKey) { openFind(); return true }
  if (key === 'w' && !e.shiftKey) { bridge.quit(); return true }
  if (e.key === '/') { setView(view === 'raw' ? 'formatted' : 'raw'); return true }
  if (!inEditor) return false
  if (!e.shiftKey) {
    if (key === 'k') { run('link'); return true }
    if (key === 'e') { run('code'); return true }
    if (key === 'd') { duplicateBlock(); return true }
    if (key === 'u') return true // markdown has no underline
    return false
  }
  if (key === 'x') { run('strike'); return true }
  if (TURN_INTO[e.code]) { run(TURN_INTO[e.code]); return true }
  return false
}

// The Mac File menu has the same three keys. Whichever of key and menu comes
// second within a moment is the same key press, and is dropped.
const FILE_ACTIONS = { open: () => bridge.OpenDialog(), save: () => saveNow(), saveAs: () => saveAs() }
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

// ---------------------------------------------------------------- switching files

// While the file changes nothing typed may be lost or saved into the next one.
function lock() {
  switching = true
  closeSlash()
  editor.setEditable(false, false)
  raw.readOnly = true
}

// A file picked in the sidebar replaces this window's document, once it is saved.
function openFile(path) {
  const seq = ++openSeq
  opening = opening.then(() => (seq === openSeq ? switchTo(path, seq) : false))
    .catch((err) => { toast('Could not open: ' + (err?.message || err)); return false })
  return opening
}

async function switchTo(path, seq) {
  if (closing) return false
  if (samePath(path, meta.path)) { focusStart(); return true }
  let discard = false
  if (!meta.path && !meta.readOnly && !meta.error && currentText() !== saved) {
    const answer = await askToSave('Save this document first?')
    if (answer === 'save') { if (!await saveAs()) return false }
    else if (answer === 'discard') discard = true
    else return false
  }
  return queue(async () => {
    if (seq !== openSeq) return false
    if (meta.path && !meta.readOnly && !meta.error) {
      do {
        if (!await doSave({})) return false // failed or conflict: stay
      } while (currentText() !== saved)
    }
    lock()
    let doc = null
    try {
      if (discard) setDirty(false)
      await dirtyCall
      doc = await bridge.OpenFile(path)
      if (!doc.path) { toast(doc.error || 'Could not open the file.'); return false }
      load(doc)
      return true
    } finally {
      if (switching) { // still the old document
        switching = false
        applyMeta()
        if (currentText() !== saved) changed()
      }
    }
  })
}

async function openInNewWindow(path) {
  const error = await bridge.OpenWindow(path)
  if (error) toast(error)
}

sidebar = createSidebar({
  bridge,
  onOpen: openFile,
  onNewWindow: openInNewWindow,
  onLayout: () => updateFloatBars(),
  focusEditor: () => (view === 'raw' ? raw : editor.view.dom).focus({ preventScroll: true }),
})

// ---------------------------------------------------------------- Go events

let asked = null // the answer the save question is waiting for

function askToSave(question) {
  const dialog = $('close-dialog')
  if (dialog.open) return asked
  dialog.querySelector('p').textContent = question
  dialog.returnValue = ''
  asked = new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue || 'cancel')
    dialog.showModal()
  })
  return asked
}

// Tell Go this close is off, so its "close anyway?" fallback does not fire. A
// second try at the same conflict is left to the fallback, so it cannot get stuck.
async function abandonClose() {
  if (conflict) {
    if (closeBlocked) return
    closeBlocked = true
    toast('Not closed: choose which version to keep first.')
  }
  if (bridge.has('CancelClose')) await bridge.call('CancelClose')
}

let closing = false
async function onClosing() {
  if (closing) return
  closing = true
  try {
    if (meta.readOnly || meta.error) return await bridge.ConfirmClose()
    if (!meta.path) {
      if (currentText() === saved) return await bridge.ConfirmClose()
      // stop the close timeout while the user decides
      if (bridge.has('CancelClose')) await bridge.call('CancelClose')
      const answer = await askToSave('Save this document before closing?')
      if (answer === 'discard' || (answer === 'save' && await saveAs())) await bridge.ConfirmClose()
      return
    }
    // on failure say nothing more: Go asks "close anyway?" after a failed save
    do {
      if (!await flush()) return await abandonClose()
    } while (currentText() !== saved)
    await bridge.ConfirmClose()
  } finally {
    closing = false
  }
}

function onExternal() {
  const at = loads // an event about a document no longer shown is dropped
  return queue(async () => {
    if (!meta.path || at !== loads) return true
    const stale = () => {
      clearTimeout(saveTimer)
      showConflict(true)
      setSaveState('unsaved')
      return false
    }
    // Reload() tells Go the disk content is known, so never call it over unsaved edits.
    if (currentText() !== saved) return stale()
    const edits = version
    const doc = await bridge.Reload()
    if (doc.error) { toast(doc.error); return false }
    if (edits !== version) return stale()
    if (doc.text !== saved || doc.readOnly !== meta.readOnly) load(doc, { keepScroll: true })
    return true
  })
}

async function start() {
  for (const node of document.querySelectorAll('[title]')) node.title = keys(node.title)
  bridge.on('app:closing', onClosing)
  bridge.on('doc:external', onExternal)
  bridge.on('menu', (name) => { if (!document.querySelector('dialog[open]')) act(name, 'menu') })
  bridge.on('doc:replaced', (doc) => {
    if (doc.error && !doc.path) return toast(doc.error)
    load(doc)
  })
  try {
    const before = loads
    const doc = await bridge.GetInitial()
    // A file the system sent meanwhile (doc:replaced) is newer than this answer.
    if (loads === before) load(doc)
    else ready = true
  } catch (err) {
    meta = { ...meta, error: 'Could not open the document: ' + (err?.message || err) }
    applyMeta()
  }
  try {
    await sidebar.init()
  } catch (err) {
    toast('Could not show the folder: ' + (err?.message || err))
  }
  document.body.dataset.ready = 'true'
}

start()
