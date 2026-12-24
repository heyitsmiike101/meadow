// Node views for code blocks, raw blocks and images.
import { langOf } from './plugins.js'
import { diagramParts, isDiagram } from './diagram.js'

const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

const RAW_LABELS = { frontmatter: 'Properties', html: 'HTML', math: 'Math', footnote: 'Footnote', refdef: 'Link reference' }

// Local pictures are found from the folder of the document `doc`.
export function imageUrl(src, doc) {
  if (!src) return ''
  if (/^(https:|data:image\/)/i.test(src) || src.startsWith('/local-image?')) return src
  return `/local-image?doc=${doc}&src=${encodeURIComponent(src)}`
}

function codeBlock(node, view, getPos) {
  let current = node
  const dom = el('div', 'codewrap')
  const tools = el('div', 'code-tools')
  tools.contentEditable = 'false'
  const lang = el('span', 'code-lang', langOf(node))
  const copy = el('button', 'code-copy', 'Copy')
  copy.type = 'button'
  copy.setAttribute('aria-label', 'Copy code')
  copy.addEventListener('mousedown', (e) => e.preventDefault())
  copy.addEventListener('click', async () => {
    let done = true
    try {
      await navigator.clipboard.writeText(current.textContent)
    } catch {
      // WKWebView may not offer the clipboard to the app's own URL scheme; Wails has its own.
      done = Boolean(await window.runtime?.ClipboardSetText?.(current.textContent))
    }
    copy.textContent = done ? 'Copied' : 'Failed'
    setTimeout(() => { copy.textContent = 'Copy' }, 1200)
  })
  tools.append(lang, copy)
  const pre = el('pre')
  const code = el('code')
  code.spellcheck = false
  pre.append(code)
  dom.append(tools, pre)
  const diagram = isDiagram(node) ? diagramParts({ dom, tools, pre, code: () => current.textContent, view, getPos }) : null
  return {
    dom,
    contentDOM: code,
    update(next) {
      if (next.type !== current.type || isDiagram(next) !== Boolean(diagram)) return false
      current = next
      lang.textContent = langOf(next)
      diagram?.changed()
      return true
    },
    stopEvent: (e) => tools.contains(e.target) || Boolean(diagram?.owns(e.target)),
    destroy: () => diagram?.destroy(),
    ignoreMutation: (m) => m.type !== 'selection' && !code.contains(m.target),
  }
}

function rawBlock(node) {
  const dom = el('div', 'rawblock')
  dom.dataset.raw = node.attrs.kind
  const label = el('span', 'rawblock-label', RAW_LABELS[node.attrs.kind] || 'Markdown')
  label.contentEditable = 'false'
  const pre = el('pre')
  const code = el('code')
  code.spellcheck = false
  pre.append(code)
  dom.append(label, pre)
  return {
    dom,
    contentDOM: code,
    ignoreMutation: (m) => m.type !== 'selection' && !code.contains(m.target),
  }
}

const image = (doc) => (node) => {
  const { src, alt, title } = node.attrs
  const dom = el('span')
  const img = el('img')
  img.alt = alt || ''
  if (title) img.title = title
  img.addEventListener('error', () => {
    dom.replaceChildren(el('span', 'img-broken', alt || src || 'Image'))
  })
  img.src = imageUrl(src, doc)
  dom.append(img)
  return { dom, ignoreMutation: () => true }
}

export const nodeViewsFor = (doc) => ({ codeBlock, rawBlock, image: image(doc) })
