// The one find bar, working on whichever document is active.
import { TextSelection } from '@tiptap/pm/state'
import { findKey, searchDoc, searchText } from './plugins.js'
import { $ } from './ui.js'

export function createFind(current) {
  let find = { hits: [], current: 0 }
  let timer = 0
  let marked = null // the document carrying the highlight

  const isOpen = () => !$('findbar').hidden

  function unmark() {
    if (marked && !marked.dead) {
      marked.backdrop.hidden = true
      marked.backdrop.replaceChildren()
      marked.editor.view.dispatch(marked.editor.state.tr.setMeta(findKey, { hits: [] }))
    }
    marked = null
  }

  function refresh(reveal = true) {
    const doc = current()
    if (marked !== doc) unmark()
    if (!doc) return
    const query = $('find-input').value
    const hits = doc.view === 'raw' ? searchText(doc.raw.value, query) : searchDoc(doc.editor.state.doc, query)
    find = { hits, current: Math.min(find.current, Math.max(0, hits.length - 1)) }
    show(reveal)
  }

  function show(reveal = true) {
    const doc = current()
    const { hits, current: at } = find
    marked = doc
    $('find-count').textContent = hits.length ? `${at + 1} of ${hits.length}` : $('find-input').value ? 'No results' : ''
    $('find-prev').disabled = $('find-next').disabled = !hits.length
    const { editor, raw, backdrop } = doc
    if (doc.view === 'raw') {
      editor.view.dispatch(editor.state.tr.setMeta(findKey, { hits: [] }))
      // a textarea cannot show a highlight while unfocused: paint it on a copy underneath
      const hit = hits[at]
      backdrop.hidden = !hit
      if (!hit) return backdrop.replaceChildren()
      const mark = document.createElement('mark')
      mark.textContent = raw.value.slice(hit.from, hit.to)
      backdrop.replaceChildren(raw.value.slice(0, hit.from), mark, raw.value.slice(hit.to) + ' ')
      if (reveal) raw.scrollTop = mark.offsetTop - raw.clientHeight / 2
      backdrop.scrollTop = raw.scrollTop
    } else {
      backdrop.hidden = true
      editor.view.dispatch(editor.state.tr.setMeta(findKey, { hits, current: at }))
      if (reveal) editor.view.dom.querySelector('.find-hit.is-current')?.scrollIntoView({ block: 'center' })
    }
  }

  function open() {
    const doc = current()
    if (!doc || doc.meta.error) return
    $('findbar').hidden = false
    const { from, to } = doc.editor.state.selection
    const picked = doc.view === 'raw' ? doc.raw.value.slice(doc.raw.selectionStart, doc.raw.selectionEnd) : doc.editor.state.doc.textBetween(from, to, '\n')
    if (picked && !picked.includes('\n')) $('find-input').value = picked
    $('find-input').focus()
    $('find-input').select()
    refresh()
  }

  function close() {
    const doc = current()
    const hit = marked === doc ? find.hits[find.current] : null
    $('findbar').hidden = true
    unmark()
    find = { hits: [], current: 0 }
    if (!doc) return
    if (doc.view === 'raw') {
      const top = doc.raw.scrollTop
      if (hit) doc.raw.setSelectionRange(hit.from, hit.to)
      doc.raw.focus({ preventScroll: true })
      doc.raw.scrollTop = top
    } else {
      const { editor } = doc
      if (hit) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, hit.from, hit.to)))
      editor.view.dom.focus({ preventScroll: true })
    }
  }

  function step(dir) {
    if (!find.hits.length) return
    find.current = (find.current + dir + find.hits.length) % find.hits.length
    show()
  }

  $('find-input').addEventListener('input', () => { find.current = 0; refresh() })
  $('find-next').addEventListener('click', () => step(1))
  $('find-prev').addEventListener('click', () => step(-1))
  $('find-close').addEventListener('click', close)

  return {
    open,
    close,
    step,
    isOpen,
    // after an edit, a view switch or another document coming to the front
    refresh: () => { if (isOpen()) refresh() },
    soon() {
      if (!isOpen()) return
      clearTimeout(timer)
      timer = setTimeout(() => { if (isOpen()) refresh(false) }, 200)
    },
  }
}
