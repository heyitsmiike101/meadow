// Wails bindings, or an in-memory stand-in (window.__mock) in a plain browser.
const wails = () => window.go && window.go.main && window.go.main.App

const FAKE_TREE = {
  'C:\\Notes\\ideas.md': '# Ideas\n',
  'C:\\Notes\\Recipes\\bread.md': '# Bread\n',
}

const separator = (path) => (path.startsWith('/') ? '/' : '\\')

const parentOf = (path) => {
  const up = path.slice(0, path.lastIndexOf(separator(path)))
  return /^[A-Za-z]:$/.test(up) ? up + '\\' : up || '/'
}

// One level of the fake tree, shaped like Go's ListDir.
function listing(files, path) {
  const sep = separator(path)
  const base = path.endsWith(sep) ? path.slice(0, -1) : path
  const inside = base.toLowerCase() + sep
  const found = new Map()
  for (const file of Object.keys(files)) {
    if (!file.toLowerCase().startsWith(inside)) continue
    const [name, ...rest] = file.slice(inside.length).split(sep)
    found.set(name, { name, path: base + sep + name, dir: rest.length > 0 })
  }
  const top = /^[A-Za-z]:$/.test(base)
  if (!found.size) return { path, name: '', parent: '', entries: [], error: 'Cannot read this folder.' }
  const entries = [...found.values()].sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  return { path, name: top ? path : base.split(sep).pop(), parent: top ? '' : parentOf(base), entries, error: '' }
}

function createMock() {
  const listeners = {}
  const blank = { path: '', name: 'Untitled', dir: '', text: '', readOnly: false, error: '', isNew: true }
  const mock = {
    doc: { ...blank, ...(window.__mockDoc || {}) },
    disk: null,
    calls: [],
    saves: [],
    delay: 0,
    reloadDelay: 0,
    openDelay: 0,
    files: {}, // path -> text, the fake folder tree
    writes: [], // [path, text] of every successful Save
    dirty: false,
    pickNext: '',
    nextSave: null, // one-shot SaveResult override
    nextOpenLink: '',
    emit(name, data) { (listeners[name] || []).forEach((fn) => fn(data)) },
    external(text) { mock.disk = text; mock.emit('doc:external') },
    on(name, fn) { (listeners[name] ||= []).push(fn) },
  }
  mock.disk = mock.doc.text
  Object.assign(mock.files, window.__mockFiles || FAKE_TREE)
  if (mock.doc.path) mock.files[mock.doc.path] = mock.doc.text
  // kept across a reload of the page, like prefs.json
  const prefs = () => JSON.parse(sessionStorage.getItem('prefs') || 'null')
    || { width: 1000, height: 800, maximised: false, sidebarOpen: false, sidebarWidth: 240, sidebarRoot: '', ...(window.__mockPrefs || {}) }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const log = (name, ...args) => mock.calls.push([name, ...args])
  mock.api = {
    async GetInitial() { return { ...mock.doc } },
    async Save(text, force) {
      log('Save', text, force)
      await wait(mock.delay)
      const forced = mock.nextSave
      if (forced) { mock.nextSave = null; return forced }
      if (!force && mock.disk !== mock.doc.text) return { ok: false, conflict: true, error: '' }
      mock.disk = mock.doc.text = text
      mock.saves.push(text)
      // like Go, a save goes to whatever the current document is by now
      mock.writes.push([mock.doc.path, text])
      mock.files[mock.doc.path] = text
      mock.dirty = false
      return { ok: true, conflict: false, error: '' }
    },
    async SaveAs(text) {
      log('SaveAs', text)
      mock.doc = { ...blank, path: 'C:\\Notes\\Saved.md', name: 'Saved.md', dir: 'C:\\Notes', text, isNew: false }
      mock.disk = text
      return { ...mock.doc }
    },
    async OpenDialog() { log('OpenDialog') },
    async Reload() {
      log('Reload')
      mock.doc.text = mock.disk // adopted at once, as Go does
      const doc = { ...mock.doc }
      await wait(mock.reloadDelay)
      return doc
    },
    async OpenLink(href) { log('OpenLink', href); return mock.nextOpenLink },
    async SetDirty(v) { log('SetDirty', v); mock.dirty = v },
    async ConfirmClose() { log('ConfirmClose') },
    async CancelClose() { log('CancelClose') },
    async GetPrefs() { return prefs() },
    async SetPrefs(p) { log('SetPrefs', p); sessionStorage.setItem('prefs', JSON.stringify({ ...prefs(), ...p })) },
    async ListDir(path) { log('ListDir', path); return listing(mock.files, path) },
    async PickFolder(start) { log('PickFolder', start); return mock.pickNext },
    async OpenWindow(path) { log('OpenWindow', path); return '' },
    async OpenFile(path) {
      log('OpenFile', path)
      await wait(mock.openDelay)
      if (mock.dirty) return { ...blank, error: 'Not opened: the current document has unsaved changes.' }
      if (!(path in mock.files)) return { ...blank, error: 'The file no longer exists.' }
      mock.doc = { ...blank, path, name: path.split(separator(path)).pop(), dir: parentOf(path), text: mock.files[path], isNew: false }
      mock.disk = mock.doc.text
      return { ...mock.doc }
    },
  }
  return mock
}

const mock = wails() ? null : createMock()
if (mock) window.__mock = mock

const call = (name) => (...args) => (mock ? mock.api : wails())[name](...args)

export const bridge = {
  GetInitial: call('GetInitial'),
  Save: call('Save'),
  SaveAs: call('SaveAs'),
  OpenDialog: call('OpenDialog'),
  Reload: call('Reload'),
  OpenLink: call('OpenLink'),
  SetDirty: call('SetDirty'),
  ConfirmClose: call('ConfirmClose'),
  GetPrefs: call('GetPrefs'),
  SetPrefs: call('SetPrefs'),
  ListDir: call('ListDir'),
  PickFolder: call('PickFolder'),
  OpenFile: call('OpenFile'),
  OpenWindow: call('OpenWindow'),
  has: (name) => Boolean((mock ? mock.api : wails())[name]),
  call: (name, ...args) => call(name)(...args),
  on(name, fn) {
    if (mock) mock.on(name, fn)
    else window.runtime.EventsOn(name, fn)
  },
  setTitle(title) {
    document.title = title
    window.runtime?.WindowSetTitle?.(title)
  },
  quit() {
    if (mock) mock.emit('app:closing')
    else window.runtime.Quit()
  },
}
