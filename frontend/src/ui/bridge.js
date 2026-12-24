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

// The tree ScanTree returns, built from the fake files.
function scan(files, root) {
  const top = listing(files, root)
  const counts = { folders: 0, files: 0 }
  const node = (path, name) => ({
    n: name,
    c: listing(files, path).entries.map((e) => {
      if (e.dir) { counts.folders++; return node(e.path, e.name) }
      counts.files++
      return { n: e.name, m: 1767225600 }
    }),
  })
  const tree = top.error ? null : node(top.path, top.name)
  return { path: root, name: top.name, error: top.error, truncated: false, ...counts, tree }
}

function createMock() {
  const listeners = {}
  const blank = { path: '', name: 'Untitled', dir: '', text: '', readOnly: false, error: '', isNew: true }
  const first = { ...blank, ...(window.__mockDoc || {}), id: 1 }
  let lastId = 1
  let lost = first.text // the "disk" of a first document without a path
  const mock = {
    docs: new Map([[1, first]]), // id -> Doc, the documents Go has open
    calls: [],
    saves: [],
    delay: 0,
    reloadDelay: 0,
    openDelay: 0,
    files: {}, // path -> text, the fake disk
    writes: [], // [path, text] of every successful Save
    pickNext: '', // the answer of the next folder or file dialog
    saveAsNext: '',
    nextSave: null, // one-shot SaveResult override
    nextOpenLink: '',
    emit(name, data) { (listeners[name] || []).forEach((fn) => fn(data)) },
    // what the first document has on disk
    get disk() { return first.path ? mock.files[first.path] : lost },
    set disk(text) { if (first.path) mock.files[first.path] = text; else lost = text },
    // another program writes the file of document `id`
    external(text, id = 1) {
      mock.files[mock.docs.get(id).path] = text
      mock.emit('doc:external', id)
    },
    on(name, fn) { (listeners[name] ||= []).push(fn) },
  }
  Object.assign(mock.files, window.__mockFiles || FAKE_TREE)
  if (first.path) mock.files[first.path] = first.text
  // kept across a reload of the page, like prefs.json
  const prefs = () => JSON.parse(sessionStorage.getItem('prefs') || 'null')
    || { width: 1000, height: 800, maximised: false, sidebarOpen: false, sidebarWidth: 240, sidebarRoot: '', ...(window.__mockPrefs || {}) }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const log = (name, ...args) => mock.calls.push([name, ...args])
  const openAt = (path) => [...mock.docs.values()].find((d) => d.path && d.path.toLowerCase() === path.toLowerCase())
  const gone = { ok: false, conflict: false, error: 'That document is not open.' }
  const named = (path) => ({ path, name: path.split(separator(path)).pop(), dir: parentOf(path) })
  mock.api = {
    async GetInitial() { return { ...first } },
    async NewFile() {
      log('NewFile')
      const doc = { ...blank, id: ++lastId }
      mock.docs.set(doc.id, doc)
      return { ...doc }
    },
    async OpenFile(path) {
      log('OpenFile', path)
      await wait(mock.openDelay)
      const found = openAt(path)
      if (found) return { ...found, already: true }
      if (!(path in mock.files)) return { ...blank, id: 0, error: 'The file no longer exists.' }
      const doc = { ...blank, ...named(path), id: ++lastId, text: mock.files[path], isNew: false }
      mock.docs.set(doc.id, doc)
      return { ...doc }
    },
    async CloseFile(id) {
      log('CloseFile', id)
      const doc = mock.docs.get(id)
      if (!doc) return gone.error
      if (doc.dirty) return 'It has unsaved changes.'
      mock.docs.delete(id)
      return ''
    },
    async Save(id, text, force) {
      log('Save', id, text, force)
      await wait(mock.delay)
      const forced = mock.nextSave
      if (forced) { mock.nextSave = null; return forced }
      const doc = mock.docs.get(id)
      if (!doc) return gone
      if (!force && mock.files[doc.path] !== doc.text) return { ok: false, conflict: true, error: '' }
      mock.files[doc.path] = doc.text = text
      mock.saves.push(text)
      mock.writes.push([doc.path, text])
      doc.dirty = false
      return { ok: true, conflict: false, error: '' }
    },
    async SaveAs(id, text) {
      log('SaveAs', id, text)
      const doc = mock.docs.get(id)
      const path = mock.saveAsNext || 'C:\\Notes\\Saved.md'
      if (!doc) return { ...blank, id: 0, error: gone.error }
      if (openAt(path) && openAt(path) !== doc) return { ...doc, error: 'That file is open in another tab.' }
      Object.assign(doc, named(path), { text, isNew: false, dirty: false })
      mock.files[path] = text
      return { ...doc }
    },
    async Reload(id) {
      log('Reload', id)
      const doc = mock.docs.get(id)
      if (doc.path) doc.text = mock.files[doc.path] // adopted at once, as Go does
      const out = { ...doc }
      await wait(mock.reloadDelay)
      return out
    },
    async PickFile(id) { log('PickFile', id); return mock.pickNext },
    async OpenLink(id, href) { log('OpenLink', id, href); return mock.nextOpenLink },
    async SetDirty(id, dirty) {
      log('SetDirty', id, dirty)
      if (mock.docs.has(id)) mock.docs.get(id).dirty = dirty
    },
    async ConfirmClose() { log('ConfirmClose') },
    async CancelClose() { log('CancelClose') },
    async GetPrefs() { return prefs() },
    async SetPrefs(p) { log('SetPrefs', p); sessionStorage.setItem('prefs', JSON.stringify({ ...prefs(), ...p })) },
    async ListDir(path) { log('ListDir', path); return listing(mock.files, path) },
    async ScanTree(root) { log('ScanTree', root); return scan(mock.files, root) },
    async PickFolder(start) { log('PickFolder', start); return mock.pickNext },
    async OpenWindow(path) { log('OpenWindow', path); return '' },
  }
  return mock
}

const mock = wails() ? null : createMock()
if (mock) window.__mock = mock

const call = (name) => (...args) => (mock ? mock.api : wails())[name](...args)

export const bridge = {
  GetInitial: call('GetInitial'),
  NewFile: call('NewFile'),
  OpenFile: call('OpenFile'),
  CloseFile: call('CloseFile'),
  Save: call('Save'),
  SaveAs: call('SaveAs'),
  Reload: call('Reload'),
  PickFile: call('PickFile'),
  OpenLink: call('OpenLink'),
  SetDirty: call('SetDirty'),
  ConfirmClose: call('ConfirmClose'),
  GetPrefs: call('GetPrefs'),
  SetPrefs: call('SetPrefs'),
  ListDir: call('ListDir'),
  ScanTree: call('ScanTree'),
  PickFolder: call('PickFolder'),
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
