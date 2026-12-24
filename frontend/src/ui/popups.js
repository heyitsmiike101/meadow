// What follows the active editor: the toolbar state, the slash menu and the floating bars.
import { TextSelection } from '@tiptap/pm/state'
import { COMMANDS, chain, inPlainBlock, isOn } from './commands.js'
import { $, place } from './ui.js'
import { keys } from './platform.js'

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

// current() is the document the toolbar works on, or null.
export function createPopups(current) {
  const toolbar = document.querySelector('.note-toolbar')
  let slash = null // { editor, from, items, active }
  let mouseDown = false

  function run(name) {
    const doc = current()
    if (!doc || doc.view !== 'formatted' || doc.sealed()) return
    const type = doc.editor.state.selection.$from.parent.type.name
    if (type === 'rawBlock' || (type === 'codeBlock' && name !== 'codeblock')) return
    COMMANDS[name](doc.editor)
  }

  function closeSlash() {
    slash = null
    $('slash-menu').hidden = true
  }

  function armSlash(editor, from) {
    const { $from } = editor.state.selection
    const before = $from.parent.textBetween(0, $from.parentOffset, '\n', ' ')
    if (inPlainBlock(editor) || (before && !/\s$/.test(before))) return
    slash = { editor, from, items: BLOCKS, active: 0 }
  }

  function updateSlash() {
    if (!slash) return
    if (slash.editor !== current()?.editor) return closeSlash()
    const { state } = slash.editor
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
    const at = slash.editor.view.coordsAtPos(slash.from)
    place(menu, at.left, at.bottom + 4, at.top - 4)
    menu.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
  }

  function chooseSlash(key) {
    const { editor, from } = slash
    closeSlash()
    editor.chain().focus().deleteRange({ from, to: editor.state.selection.from }).run()
    run(key)
  }

  // True when the open slash menu took the key.
  function slashKey(e) {
    if (!slash || $('slash-menu').hidden) return false
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (move) {
      slash.active = (slash.active + move + slash.items.length) % slash.items.length
      renderSlash()
    } else if (e.key === 'Enter' || (e.key === 'Tab' && !e.ctrlKey)) chooseSlash(slash.items[slash.active][0])
    else if (e.key === 'Escape') closeSlash()
    else return false
    return true
  }

  function updateFloatBars() {
    const floatBar = $('float-bar')
    const tableBar = $('table-bar')
    const doc = current()
    floatBar.hidden = tableBar.hidden = true
    if (!doc) return
    const { editor } = doc
    const { selection } = editor.state
    const usable = doc.view === 'formatted' && editor.isEditable && (editor.view.hasFocus() || floatBar.contains(document.activeElement) || tableBar.contains(document.activeElement))
    const stage = doc.stage.getBoundingClientRect()
    const onScreen = (y) => y > stage.top && y < stage.bottom
    if (usable && !mouseDown && !slash && !selection.empty && selection instanceof TextSelection && !inPlainBlock(editor)) {
      const from = editor.view.coordsAtPos(selection.from)
      if (onScreen(from.top)) {
        floatBar.hidden = false
        place(floatBar, from.left, from.top - floatBar.offsetHeight - 6)
        for (const b of floatBar.querySelectorAll('button')) b.classList.toggle('is-on', isOn(editor, b.dataset.md))
      }
    }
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

  function update() {
    const doc = current()
    const locked = !doc || doc.view !== 'formatted' || doc.meta.readOnly || Boolean(doc.meta.error)
    const type = locked ? '' : doc.editor.state.selection.$from.parent.type.name
    for (const button of toolbar.querySelectorAll('button')) {
      const name = button.dataset.md
      const on = !locked && isOn(doc.editor, name)
      button.disabled = locked || type === 'rawBlock' || (type === 'codeBlock' && name !== 'codeblock')
      button.classList.toggle('is-on', on)
      button.setAttribute('aria-pressed', String(on))
    }
    updateSlash()
    updateFloatBars()
  }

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
    if (button && current()) chain(current().editor)[button.dataset.table]().run()
  })
  addEventListener('mouseup', () => {
    if (!mouseDown) return
    mouseDown = false
    setTimeout(updateFloatBars)
  })
  addEventListener('mousedown', (e) => {
    if (slash && !$('slash-menu').contains(e.target)) closeSlash()
  }, true)
  addEventListener('resize', () => updateFloatBars())

  return { run, update, updateFloatBars, armSlash, closeSlash, slashKey, press: () => { mouseDown = true } }
}
