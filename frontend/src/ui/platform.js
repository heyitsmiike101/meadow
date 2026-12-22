// What differs on a Mac: which key is "the" modifier, and how shortcuts are written.
export const MAC = /Mac/i.test(navigator.platform)

// Shortcuts are written the Windows way ("Ctrl+Shift+1") and rewritten for Mac.
// Cmd+Shift+3, 4 and 5 are the system's screenshots, so blocks use Control there.
export function keys(label) {
  if (!MAC) return label
  return label
    .replace(/Ctrl\+Shift\+(\d)/g, '⌃⇧$1')
    .replace(/Ctrl\+click/g, '⌘+click')
    .replace(/Ctrl\+/g, '⌘')
    .replace(/Shift\+/g, '⇧')
    .replace(/Alt\+/g, '⌥')
}
