// What the toolbar, the shortcuts, the slash menu and paste do to one editor.
import { Extension, InputRule } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { STARTER, isDiagram } from './diagram.js'
import { toast } from './ui.js'

// "[] " or "[x] " at the start of a plain line makes a to-do (inside a list item the schema does it).
export const TaskShortcut = Extension.create({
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

export const inPlainBlock = (editor) => ['codeBlock', 'rawBlock'].includes(editor.state.selection.$from.parent.type.name)

const taskItem = (editor) => {
  const { $from } = editor.state.selection
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'listItem') return $from.node(d).attrs.checked !== null
  }
  return false
}

export const chain = (editor) => editor.chain().focus()
const heading = (editor, level) => chain(editor).toggleHeading({ level }).run()

export const COMMANDS = {
  bold: (e) => chain(e).toggleBold().run(),
  italic: (e) => chain(e).toggleItalic().run(),
  strike: (e) => chain(e).toggleStrike().run(),
  code: (e) => chain(e).toggleCode().run(),
  h1: (e) => heading(e, 1),
  h2: (e) => heading(e, 2),
  h3: (e) => heading(e, 3),
  text: (e) => chain(e).clearNodes().run(),
  bullet: (e) => (taskItem(e) && e.isActive('bulletList') ? chain(e).toggleTaskList().run() : chain(e).toggleBulletList().run()),
  number: (e) => chain(e).toggleOrderedList().run(),
  task: (e) => chain(e).toggleTaskList().run(),
  quote: (e) => chain(e).toggleBlockquote().run(),
  codeblock: (e) => chain(e).toggleCodeBlock().run(),
  mermaid: (e) => insertDiagram(e),
  table: (e) => chain(e).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  divider: (e) => chain(e).setHorizontalRule().run(),
  link: (e) => openLinkDialog(e, 'link'),
  image: (e) => openLinkDialog(e, 'image'),
}

export function isOn(editor, name) {
  switch (name) {
    case 'bold': case 'italic': case 'strike': case 'code': case 'link': return editor.isActive(name)
    case 'h1': case 'h2': case 'h3': return editor.isActive('heading', { level: Number(name[1]) })
    case 'bullet': return editor.isActive('bulletList') && !taskItem(editor)
    case 'number': return editor.isActive('orderedList')
    case 'task': return taskItem(editor)
    case 'quote': return editor.isActive('blockquote')
    case 'codeblock': return editor.isActive('codeBlock')
    default: return false
  }
}

// A starter diagram in place of the empty line, or below a line with text; its code is selected, ready to type over.
function insertDiagram(editor) {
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

function openLinkDialog(editor, kind) {
  const dialog = document.getElementById('link-dialog')
  const input = document.getElementById('link-url')
  const existing = kind === 'link' && editor.isActive('link') ? editor.getAttributes('link').href : ''
  document.getElementById('link-label').textContent = kind === 'image' ? 'Image address (web link or file beside this document)' : 'Link address'
  document.getElementById('link-remove').hidden = !existing
  input.value = existing || ''
  input.placeholder = kind === 'image' ? 'https:// or pictures/photo.png' : 'https://'
  dialog.returnValue = ''
  dialog.onclose = () => {
    const url = input.value.trim()
    const answer = dialog.returnValue
    if (answer === 'remove') chain(editor).extendMarkRange('link').unsetLink().run()
    else if (answer === 'ok' && /^\s*(javascript|data|vbscript):/i.test(url)) toast('That kind of address is not allowed.')
    else if (answer === 'ok' && url) {
      if (kind === 'image') chain(editor).insertContent({ type: 'image', attrs: { src: url } }).run()
      else if (existing) chain(editor).extendMarkRange('link').setLink({ href: url }).run()
      else if (editor.state.selection.empty) chain(editor).insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }).run()
      else chain(editor).setLink({ href: url }).run()
    } else editor.commands.focus(null, { scrollIntoView: false })
  }
  dialog.showModal()
  input.select()
}

function topBlock(editor) {
  const { $from } = editor.state.selection
  if (!$from.depth) return null
  return { from: $from.before(1), node: $from.node(1), index: $from.index(0) }
}

export function moveBlock(editor, dir) {
  const block = topBlock(editor)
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

export function duplicateBlock(editor) {
  const block = topBlock(editor)
  if (!block) return
  // a fresh copy, so it is not taken for the original's source text
  const copy = editor.schema.nodeFromJSON(block.node.toJSON())
  editor.view.dispatch(editor.state.tr.insert(block.from + block.node.nodeSize, copy))
}

export function dropLocalImages(fragment) {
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

export function handlePaste(editor, engine, event) {
  const data = event.clipboardData
  if (!data) return false
  const types = [...data.types]
  const text = data.getData('text/plain')
  if (!text && [...data.items].some((item) => item.type.startsWith('image/'))) {
    toast('Pasted images are not supported.')
    return true
  }
  const asMarkdown = text && (!types.includes('text/html') || types.includes('vscode-editor-data'))
  if (!asMarkdown || inPlainBlock(editor)) return false
  // rebuilt from JSON so pasted blocks carry no stored source
  const doc = editor.schema.nodeFromJSON(engine.parse(text.replace(/\r\n?/g, '\n')).doc.toJSON())
  const open = (node) => (node?.type.name === 'paragraph' ? 1 : 0)
  const slice = new Slice(dropLocalImages(doc.content), open(doc.firstChild), open(doc.lastChild))
  editor.view.dispatch(editor.state.tr.replaceSelection(slice).scrollIntoView())
  return true
}
