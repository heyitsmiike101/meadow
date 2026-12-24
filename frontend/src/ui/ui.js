// The small shared pieces of the shell: popup placing, menus, the toast and the save question.
import { keys } from './platform.js'

export const $ = (id) => document.getElementById(id)

// Fixed position below `top`, or above `flip` when there is no room.
export function place(node, left, top, flip) {
  const { offsetWidth: w, offsetHeight: h } = node
  if (top + h > innerHeight - 8 && flip !== undefined) top = flip - h
  node.style.left = Math.max(8, Math.min(left, innerWidth - w - 8)) + 'px'
  node.style.top = Math.max(8, top) + 'px'
}

let returnTo = null // where the focus was before the menu

export function closeMenu(refocus = false) {
  if ($('more-menu').hidden) return
  $('more-menu').hidden = true
  $('more').setAttribute('aria-expanded', 'false')
  if (refocus) returnTo?.focus({ preventScroll: true })
}

export function showMenu(items) {
  const menu = $('more-menu')
  if (menu.hidden) returnTo = document.activeElement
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
  menu.querySelector('button')?.focus()
}

// A right-click menu at the pointer.
export function contextMenu(items, x, y) {
  if (!items.length) return
  $('more').setAttribute('aria-expanded', 'false')
  showMenu(items)
  place($('more-menu'), x, y, y)
}

let toastTimer = 0
export function toast(message) {
  const node = $('toast')
  node.textContent = message
  node.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { node.hidden = true }, 4000)
}

let asked = null // the answer the save question is waiting for

export function askToSave(question) {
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
