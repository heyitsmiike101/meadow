// One open document: its editor, its DOM and everything about saving it. Nothing here is shared between
// documents, so a save, a reload or a conflict can only ever touch the one it belongs to.
import { Editor } from '@tiptap/core'
import { Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { createExtensions } from '../md/schema.js'
import { createEngine, loadDocument } from '../md/engine.js'
import { bridge } from './bridge.js'
import { highlightPlugin, findPlugin } from './plugins.js'
import { nodeViewsFor, imageUrl } from './views.js'
import { besideDiagram, diagramPlugin, isDiagram, openDiagram } from './diagram.js'
import { TaskShortcut, chain, dropLocalImages, handlePaste, inPlainBlock } from './commands.js'
import { toast, contextMenu } from './ui.js'
import { keys } from './platform.js'

const AUTOSAVE_MS = 800

const TEMPLATE = `
  <div class="bar conflict" role="alert" hidden>
    <span>This file changed on disk.</span>
    <button type="button" class="conflict-load">Load the disk version</button>
    <button type="button" class="conflict-keep">Keep mine</button>
  </div>
  <div class="doc-stage">
    <div class="scroll"><div class="editor column"></div></div>
    <div class="rawwrap" hidden>
      <div class="raw-backdrop" aria-hidden="true" hidden></div>
      <textarea class="raw" aria-label="Raw markdown" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea>
    </div>
    <div class="message" role="alert" hidden></div>
  </div>`

// shell: { changed(doc), chrome(doc), edited(doc), saved(), popups }
export function createDocument(info, shell) {
  const id = info.id
  const el = document.createElement('div')
  el.className = 'doc'
  el.id = 'doc-' + id
  el.setAttribute('role', 'tabpanel')
  el.innerHTML = TEMPLATE
  const part = (name) => el.querySelector('.' + name)
  const scroller = part('scroll')
  const host = part('editor')
  const raw = part('raw')
  const rawWrap = part('rawwrap')
  const backdrop = part('raw-backdrop')

  let meta = info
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
  let locked = false // being closed: no edits
  let saveState = 'saved'
  let kept = { scroll: 0, raw: 0 } // scroll places while off screen
  let self = null

  // ---------------------------------------------------------------- editor

  const editor = new Editor({
    element: host,
    extensions: [...createExtensions({ imageSrc: (src) => imageUrl(src, id) }), TaskShortcut],
    editorProps: {
      attributes: { class: 'note-rich', 'aria-label': 'Document', role: 'textbox', 'aria-multiline': 'true' },
      handleTextInput: (v, from, to, text) => { if (text === '/') shell.popups.armSlash(editor, from); return false },
      handlePaste: (v, event) => handlePaste(editor, engine, event),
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
        shell.edited(self)
      }
      shell.chrome(self)
    },
    onFocus: () => shell.chrome(self),
    onBlur: () => setTimeout(() => shell.chrome(self), 100),
  })
  editor.view.setProps({ nodeViews: { ...editor.extensionManager.nodeViews, ...nodeViewsFor(id) } })
  editor.registerPlugin(highlightPlugin)
  editor.registerPlugin(findPlugin)
  editor.registerPlugin(diagramPlugin, (own, rest) => [own, ...rest])
  const engine = createEngine(editor.schema)

  // ---------------------------------------------------------------- state

  function currentText() {
    if (view === 'raw') return raw.value
    if (editorChanged) {
      const { doc } = editor.state
      editorText = base.doc && doc.eq(base.doc) ? base.text : engine.serialize(doc)
      editorChanged = false
    }
    return editorText
  }

  const sealed = () => locked || meta.readOnly || Boolean(meta.error)
  const writable = () => !meta.readOnly && !meta.error

  function setSaveState(state) {
    saveState = state
    shell.changed(self)
  }

  function setDirty(value) {
    if (dirtySent === value) return
    dirtySent = value
    dirtyCall = bridge.SetDirty(id, value)
  }

  function changed() {
    version++
    if (!ready || !writable()) return
    self.preview = false // an edited tab stays
    setDirty(true)
    const auto = meta.path && !conflict
    setSaveState(auto ? 'saving' : 'unsaved')
    clearTimeout(saveTimer)
    if (auto) saveTimer = setTimeout(() => flush(), AUTOSAVE_MS)
  }

  // Everything that asks Go about this document runs one after another:
  // saves, reloads and closing. Resolves to a boolean.
  function queue(task) {
    saveChain = saveChain.then(() => (self.dead ? true : task())).catch((err) => {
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
    if (!meta.path || !writable()) return false
    if (conflict && !force) return false // also while closing: never write over it
    const text = currentText()
    const at = version
    if (text === saved && !force) {
      if (!conflict) { setSaveState('saved'); setDirty(false) }
      return true
    }
    setSaveState('saving')
    const result = await bridge.Save(id, text, force)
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

  async function writeAs() {
    if (meta.error) return false
    const text = currentText()
    const before = meta.path
    const doc = await bridge.SaveAs(id, text)
    if (doc.error) { toast(doc.error); return false }
    if (!doc.path || doc.path === before) {
      if (before && currentText() !== saved) changed() // cancelled: autosave carries on
      return false
    }
    meta = { ...meta, ...doc, id, readOnly: false }
    saved = text
    self.preview = false
    showConflict(false)
    applyMeta()
    shell.saved()
    if (currentText() === saved) { setSaveState('saved'); setDirty(false) } else changed()
    return true
  }

  function saveAs() {
    if (meta.error) return Promise.resolve(false)
    clearTimeout(saveTimer)
    return queue(writeAs)
  }

  function saveNow() {
    if (!writable()) return
    if (!meta.path) return saveAs()
    return flush()
  }

  function showConflict(value) {
    conflict = value
    if (!value) self.closeBlocked = false
    part('conflict').hidden = !value
  }

  function applyMeta() {
    part('message').hidden = !meta.error
    part('message').textContent = meta.error || ''
    editor.setEditable(!sealed(), false)
    raw.readOnly = sealed()
    shell.changed(self)
  }

  // Put a Doc from Go on screen.
  function load(doc, { keepScroll = false } = {}) {
    const onScreen = !el.hidden && el.isConnected
    const at = keepScroll && onScreen ? scrollRatio() : 0
    ready = false
    clearTimeout(saveTimer)
    meta = { ...doc, id }
    saved = editorText = doc.text || ''
    showConflict(false)
    const parsed = engine.parse(saved).doc
    loadDocument(editor, parsed)
    base = { doc: editor.state.doc, text: saved }
    editorChanged = false
    raw.value = saved
    applyMeta()
    setSaveState('saved')
    setDirty(false)
    ready = true
    if (keepScroll && onScreen) setScrollRatio(at)
    shell.edited(self)
    shell.chrome(self)
  }

  // Caret in the first ordinary text block (not in Properties), at the top. For a document just opened.
  function start() {
    if (meta.error) return
    scroller.scrollTop = 0
    raw.setSelectionRange(0, 0)
    raw.scrollTop = 0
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

  function focus() {
    if (meta.error) return
    if (view === 'raw') raw.focus({ preventScroll: true })
    else editor.view.focus()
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
    shell.popups.closeSlash()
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
    shell.changed(self)
    shell.chrome(self)
    shell.edited(self)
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

  // ---------------------------------------------------------------- disk and closing

  function reload() {
    clearTimeout(saveTimer)
    return queue(async () => {
      const doc = await bridge.Reload(id)
      if (doc.error) toast(doc.error)
      else load(doc, { keepScroll: true })
      return !doc.error
    })
  }

  function external() {
    return queue(async () => {
      if (!meta.path) return true
      const stale = () => {
        clearTimeout(saveTimer)
        showConflict(true)
        setSaveState('unsaved')
        return false
      }
      // Reload() tells Go the disk content is known, so never call it over unsaved edits.
      if (currentText() !== saved) return stale()
      const edits = version
      const doc = await bridge.Reload(id)
      if (doc.error) { toast(doc.error); return false }
      if (edits !== version) return stale()
      if (doc.text !== saved || doc.readOnly !== meta.readOnly) load(doc, { keepScroll: true })
      return true
    })
  }

  // Save, then have Go forget the document. False if it has to stay open.
  function release() {
    return queue(async () => {
      if (meta.path && writable()) {
        do {
          if (!await doSave({})) return false // failed or conflict: stay
        } while (currentText() !== saved)
      }
      locked = true
      applyMeta()
      setDirty(false)
      await dirtyCall
      const error = id ? await bridge.CloseFile(id) : ''
      if (!error) return true
      toast(error)
      locked = false
      applyMeta()
      if (currentText() !== saved) changed()
      return false
    })
  }

  // ---------------------------------------------------------------- events

  part('conflict-keep').addEventListener('click', () => flush({ force: true }))
  part('conflict-load').addEventListener('click', reload)
  raw.addEventListener('input', () => {
    changed()
    shell.edited(self)
  })
  raw.addEventListener('scroll', () => { backdrop.scrollTop = raw.scrollTop })
  scroller.addEventListener('scroll', () => { shell.popups.closeSlash(); shell.popups.updateFloatBars() })
  host.addEventListener('mousedown', () => shell.popups.press())

  // Links: a click places the caret, Ctrl+click opens.
  async function follow(href) {
    const error = await bridge.OpenLink(id, href)
    if (error) toast(error)
  }
  function linkHref(anchor) {
    const node = editor.state.doc.nodeAt(editor.view.posAtDOM(anchor, 0))
    return node?.marks.find((m) => m.type.name === 'link')?.attrs.href ?? anchor.getAttribute('href')
  }
  for (const type of ['click', 'auxclick']) {
    host.addEventListener(type, (e) => {
      const anchor = e.target.closest?.('a')
      if (!anchor) return
      e.preventDefault()
      if (type === 'click' && (e.ctrlKey || e.metaKey)) follow(linkHref(anchor) || '')
    }, true)
  }
  host.addEventListener('diagram-link', (e) => follow(e.detail))
  host.addEventListener('diagram-menu', ({ detail: { pos, x, y } }) => {
    if (!editor.isEditable) return
    contextMenu([
      ['Edit diagram', '', () => openDiagram(editor.view, pos)],
      ['Delete diagram', '', () => {
        const node = editor.state.doc.nodeAt(pos)
        if (isDiagram(node)) chain(editor).deleteRange({ from: pos, to: pos + node.nodeSize }).run()
      }],
    ], x, y)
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
    if (!e.shiftKey && editor.isEditable && inPlainBlock(editor)) editor.view.dispatch(editor.state.tr.insertText('  '))
  })

  self = {
    id,
    el,
    editor,
    raw,
    backdrop,
    stage: part('doc-stage'),
    preview: false,
    dead: false,
    closing: null, // the promise while the tab is being closed
    closeBlocked: false, // a window close already stopped at this conflict
    get meta() { return meta },
    get view() { return view },
    get saveState() { return saveState },
    get conflict() { return conflict },
    sealed,
    writable,
    // text on screen that is not on disk
    modified: () => writable() && currentText() !== saved,
    // an Untitled nobody typed in: the first file opened takes its place
    blank: () => !meta.path && writable() && currentText() === saved,
    load,
    start,
    focus,
    setView,
    flush,
    saveNow,
    saveAs,
    external,
    release,
    keepScroll() {
      if (!el.hidden && el.isConnected) kept = { scroll: scroller.scrollTop, raw: raw.scrollTop }
    },
    restoreScroll() {
      scroller.scrollTop = kept.scroll
      raw.scrollTop = backdrop.scrollTop = kept.raw
    },
    destroy() {
      self.dead = true
      clearTimeout(saveTimer)
      editor.destroy()
      el.remove()
    },
  }
  return self
}
