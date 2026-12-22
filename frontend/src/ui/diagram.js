// Mermaid diagrams: a ```mermaid block shows as a drawing. The code stays an ordinary code block in the document;
// the drawing sits beside it in a shadow root, so it never reaches the file and Mermaid's CSS never reaches the page.
// The library (served by Go from mermaid.min.js.gz) loads when the first diagram comes on screen, and never otherwise.
import { Plugin, NodeSelection, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { langOf } from './plugins.js'

export const STARTER = 'flowchart LR\n  A[Start] --> B[Finish]'
export const isDiagram = (node) => node?.type.name === 'codeBlock' && langOf(node).toLowerCase() === 'mermaid'

const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif"
// The app's palette (app.css :root). Mermaid computes shades from these, so they are real colours, not vars.
const COLOURS = {
  darkMode: true, background: '#0f1012', fontFamily: FONT, fontSize: '14px',
  primaryColor: '#1b2a21', primaryBorderColor: '#1db954', primaryTextColor: '#e8e9ec',
  secondaryColor: '#26282d', secondaryBorderColor: '#4a4e57', secondaryTextColor: '#e8e9ec',
  tertiaryColor: '#17181b', tertiaryBorderColor: '#363940', tertiaryTextColor: '#e8e9ec',
  lineColor: '#a6abb5', textColor: '#e8e9ec', titleColor: '#e8e9ec',
  clusterBkg: '#17181b', clusterBorder: '#363940', edgeLabelBackground: '#0f1012',
  noteBkgColor: '#2e2716', noteBorderColor: '#f0b955', noteTextColor: '#e8e9ec',
  errorBkgColor: '#3a1f1e', errorTextColor: '#ff908a',
}
const MIN_SCALE = 0.65 // a wide drawing shrinks to fit down to this share of its size, then scrolls sideways

// ---------------------------------------------------------------- the library

let library = null
let bench = null // off-screen box where Mermaid measures text

function loadLibrary() {
  return (library ||= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = '/mermaid.js'
    script.onload = () => {
      window.mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
        theme: 'base', look: 'classic', fontFamily: FONT, themeVariables: COLOURS,
        // what a diagram's own %%{init}%% line may not change
        secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges',
          'themeCSS', 'fontFamily', 'altFontFamily', 'dompurifyConfig'],
      })
      bench = document.createElement('div')
      bench.className = 'diagram-bench'
      document.body.append(bench)
      resolve(window.mermaid)
    }
    script.onerror = () => {
      library = null
      script.remove()
      reject(new Error('The diagram library did not load.'))
    }
    document.head.append(script)
  }))
}

// One at a time: Mermaid keeps state between calls. Finished drawings are reused.
const drawings = new Map()
let drawing = Promise.resolve()
let serial = 0

function draw(code) {
  const job = drawing.then(async () => {
    if (drawings.has(code)) return drawings.get(code)
    const mermaid = await loadLibrary()
    try {
      const { svg } = await mermaid.render('meadow-diagram-' + ++serial, code, bench)
      if (drawings.size >= 40) drawings.delete(drawings.keys().next().value)
      drawings.set(code, svg)
      return svg
    } finally {
      bench.replaceChildren()
    }
  })
  drawing = job.catch(() => {})
  return job
}

// ---------------------------------------------------------------- the drawing in a block

const CSS = `:host{all:initial;display:block;font:14px/1.5 ${FONT};color:#a6abb5;cursor:default;user-select:none;-webkit-user-select:none}
.view{overflow-x:auto;overscroll-behavior-x:contain;min-height:28px;text-align:center}
.view svg{display:inline-block;height:auto;vertical-align:top}`

const seen = new WeakMap() // drawing element -> what to do when it first comes on screen
const watcher = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue
    watcher.unobserve(target)
    seen.get(target)?.()
  }
}, { rootMargin: '200px' })

const fire = (dom, name, detail) => dom.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }))

// Adds the drawing, the Edit button and the error line to a code block's element.
export function diagramParts({ dom, tools, pre, code, view, getPos }) {
  dom.classList.add('diagram')
  const picture = document.createElement('div')
  picture.className = 'diagram-view'
  picture.contentEditable = 'false'
  const root = picture.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CSS
  const box = document.createElement('div')
  box.className = 'view'
  root.append(style, box)
  const problem = document.createElement('div')
  problem.className = 'diagram-error'
  problem.contentEditable = 'false'
  problem.setAttribute('role', 'status')
  const edit = document.createElement('button')
  edit.type = 'button'
  edit.className = 'diagram-edit'
  edit.addEventListener('mousedown', (e) => e.preventDefault())
  edit.addEventListener('click', () => (openAt(view.state) === getPos() ? closeDiagram(view) : openDiagram(view, getPos())))
  tools.append(edit)
  pre.after(problem, picture)

  picture.addEventListener('click', (e) => {
    const link = e.composedPath().find((n) => n.localName === 'a')
    if (link) {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) fire(dom, 'diagram-link', link.getAttribute('href') || link.getAttribute('xlink:href') || '')
      return
    }
    if (view.editable) selectNode(view, getPos())
  })
  picture.addEventListener('auxclick', (e) => e.preventDefault())
  picture.addEventListener('dblclick', () => openDiagram(view, getPos()))
  picture.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    fire(dom, 'diagram-menu', { pos: getPos(), x: e.clientX, y: e.clientY })
  })

  let shown = null // the code on screen
  let started = false
  let timer = 0
  const paint = async () => {
    const text = code()
    if (text === shown) return
    shown = text
    let svg = ''
    let why = ''
    if (text.trim()) {
      if (!box.firstChild) box.textContent = 'Drawing…'
      try {
        svg = await draw(text)
      } catch (err) {
        why = String(err?.message || err || 'This diagram could not be drawn.').trim()
      }
      if (shown !== text) return // newer code is already being drawn
    }
    problem.textContent = why
    dom.toggleAttribute('data-broken', Boolean(why))
    if (why) {
      if (!box.querySelector('svg')) box.replaceChildren()
      return
    }
    if (!svg) {
      box.textContent = 'Empty diagram'
      return
    }
    box.innerHTML = svg
    const el = box.querySelector('svg')
    const width = el?.viewBox?.baseVal?.width
    if (width) Object.assign(el.style, { width: '100%', maxWidth: Math.ceil(width) + 'px', minWidth: Math.ceil(width * MIN_SCALE) + 'px' })
  }
  seen.set(picture, () => { started = true; paint() })
  watcher.observe(picture)

  return {
    changed() {
      if (!started || code() === shown) return
      clearTimeout(timer)
      timer = setTimeout(paint, 300)
    },
    owns: (target) => picture.contains(target) || problem.contains(target),
    destroy() {
      clearTimeout(timer)
      watcher.unobserve(picture)
    },
  }
}

// ---------------------------------------------------------------- open and closed
// A diagram shows its code while the caret is in it. There is no other state to keep.

function openAt({ selection }) {
  const { $from, $to } = selection
  return selection instanceof TextSelection && $from.sameParent($to) && isDiagram($from.parent) ? $from.before() : null
}

function selectNode(view, pos) {
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
  view.focus()
}

export function openDiagram(view, pos) {
  if (!view.editable || !isDiagram(view.state.doc.nodeAt(pos))) return
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)))
  view.focus()
}

export function closeDiagram(view) {
  const pos = openAt(view.state)
  if (pos === null) return false
  selectNode(view, pos)
  return true
}

// For a caret the app places by itself: never inside a diagram, which would open it.
export function besideDiagram(doc, selection) {
  return isDiagram(selection.$from.parent) ? NodeSelection.create(doc, selection.$from.before()) : selection
}

const picked = ({ selection }) => selection instanceof NodeSelection && isDiagram(selection.node)

export const diagramPlugin = new Plugin({
  props: {
    decorations(state) {
      const pos = openAt(state)
      return pos === null ? null
        : DecorationSet.create(state.doc, [Decoration.node(pos, pos + state.selection.$from.parent.nodeSize, { class: 'is-editing' })])
    },
    // A stray key must not replace a selected diagram; Backspace and Delete still remove it.
    handleKeyPress: (view) => picked(view.state),
    handleKeyDown(view, e) {
      const { state } = view
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false
      if (e.key === 'Enter' && picked(state)) {
        openDiagram(view, state.selection.from)
        return true
      }
      // Next to a diagram these keys select it, rather than pull the text into its hidden code.
      const back = e.key === 'Backspace'
      const { $from, empty } = state.selection
      const block = $from.parent
      if ((!back && e.key !== 'Delete') || !empty || !block.isTextblock || isDiagram(block)) return false
      if ($from.parentOffset !== (back ? 0 : block.content.size)) return false
      const edge = back ? $from.before() : $from.after()
      const $edge = state.doc.resolve(edge)
      const next = back ? $edge.nodeBefore : $edge.nodeAfter
      if (!isDiagram(next)) return false
      const tr = state.tr
      let at = back ? edge - next.nodeSize : edge
      if (!block.content.size) {
        tr.delete($from.before(), $from.after())
        if (!back) at -= block.nodeSize
      }
      view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, at)).scrollIntoView())
      return true
    },
  },
})
