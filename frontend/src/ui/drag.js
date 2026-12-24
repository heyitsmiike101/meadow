// Dragging a tab or a sidebar file with pointer events: HTML5 drag and drop is off in the Mac window.
const THRESHOLD = 5

let active = null // cancel() of the drag under way

// True when there was a drag to cancel.
export function cancelDrag() {
  if (!active) return false
  active()
  return true
}

// The click that ends a drag belongs to the drag, not to what it started on.
function swallowClick() {
  const stop = (e) => { e.stopPropagation(); e.preventDefault() }
  addEventListener('click', stop, { capture: true, once: true })
  setTimeout(() => removeEventListener('click', stop, { capture: true }), 0)
}

// Call on pointerdown. hit(x, y) -> { box, drop } or null: box is where the drop would go.
export function startDrag(event, { label, hit }) {
  if (event.button !== 0 || !event.isPrimary || active) return
  const from = { x: event.clientX, y: event.clientY }
  let chip = null
  let zone = null
  let target = null

  const show = (x, y) => {
    if (!chip) {
      chip = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'drag-label', textContent: label }))
      zone = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'drop-zone' }))
      document.body.classList.add('is-dragging-file')
      getSelection().removeAllRanges()
    }
    chip.style.left = Math.min(x + 12, innerWidth - chip.offsetWidth - 4) + 'px'
    chip.style.top = y + 14 + 'px'
    target = hit(x, y)
    zone.hidden = !target
    if (target) for (const side of ['left', 'top', 'width', 'height']) zone.style[side] = target.box[side] + 'px'
  }
  const move = (e) => {
    if (e.pointerId !== event.pointerId) return
    if (!chip && Math.hypot(e.clientX - from.x, e.clientY - from.y) < THRESHOLD) return
    active = cancel
    show(e.clientX, e.clientY)
  }
  const clear = () => {
    chip?.remove()
    zone?.remove()
    document.body.classList.remove('is-dragging-file')
    active = null
  }
  const stop = () => {
    removeEventListener('pointermove', move)
    removeEventListener('pointerup', up)
    removeEventListener('pointercancel', gone)
  }
  const up = (e) => {
    if (e.pointerId !== event.pointerId) return
    stop()
    if (!chip) return
    const dropped = target
    clear()
    swallowClick()
    dropped?.drop()
  }
  const gone = () => { stop(); clear() }
  // Esc: nothing moves, and the release that follows is not a click.
  function cancel() {
    clear()
    stop()
    addEventListener('pointerup', swallowClick, { capture: true, once: true })
  }
  addEventListener('pointermove', move)
  addEventListener('pointerup', up)
  addEventListener('pointercancel', gone)
}
