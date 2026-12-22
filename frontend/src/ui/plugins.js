// Decoration plugins: code colouring and the find highlight. Neither changes the document.
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { tokens } from './highlight.js'

export const langOf = (node) => String(node.attrs.language || node.attrs.info || '').trim().split(/\s+/)[0]

const cache = new WeakMap() // code block node -> token ranges

function colour(doc) {
  const decos = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return !node.isTextblock
    let found = cache.get(node)
    if (!found) cache.set(node, (found = tokens(node.textContent, langOf(node))))
    for (const [from, to, cls] of found) decos.push(Decoration.inline(pos + 1 + from, pos + 1 + to, { class: cls }))
    return false
  })
  return DecorationSet.create(doc, decos)
}

export const highlightPlugin = new Plugin({
  state: {
    init: (_, state) => colour(state.doc),
    apply: (tr, old) => (tr.docChanged ? colour(tr.doc) : old),
  },
  props: { decorations(state) { return this.getState(state) } },
})

export const findKey = new PluginKey('find')

export const findPlugin = new Plugin({
  key: findKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, old) {
      const meta = tr.getMeta(findKey)
      if (!meta) return old.map(tr.mapping, tr.doc)
      return DecorationSet.create(tr.doc, meta.hits.map((h, i) =>
        Decoration.inline(h.from, h.to, { class: i === meta.current ? 'find-hit is-current' : 'find-hit' })))
    },
  },
  props: { decorations(state) { return this.getState(state) } },
})

// Case-insensitive matches inside each text block; inline atoms count as one character.
export function searchDoc(doc, query) {
  const needle = query.toLowerCase()
  const hits = []
  if (!needle) return hits
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    let text = ''
    node.forEach((child) => { text += child.isText ? child.text : ' ' })
    const hay = text.toLowerCase()
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
      hits.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length })
    }
    return false
  })
  return hits
}

export function searchText(text, query) {
  const needle = query.toLowerCase()
  const hay = text.toLowerCase()
  const hits = []
  if (!needle) return hits
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) hits.push({ from: i, to: i + needle.length })
  return hits
}
