package main

import (
	"path/filepath"
)

// The open documents (tabs), and how files reach them. A file is open at most
// once, so two tabs can never write over each other.

type openDoc struct {
	doc      *document
	dirty    bool
	notified [32]byte // disk content already reported as changed
}

// add makes d an open document and returns its id. a.mu must be held.
func (a *App) add(d *document) int {
	a.lastID++
	a.docs[a.lastID] = &openDoc{doc: d}
	return a.lastID
}

// find returns the id of the document open on path, or 0. a.mu must be held.
func (a *App) find(path string) int {
	for id, t := range a.docs {
		if sameFile(t.doc.path, path) {
			return id
		}
	}
	return 0
}

// updateAsks must follow every change of a document's dirty state or path.
// a.mu must be held.
func (a *App) updateAsks() {
	asks := false
	for _, t := range a.docs {
		asks = asks || t.dirty && t.doc.path == ""
	}
	a.jsAsks.Store(asks)
}

// docDir is the folder of an open document, "" for a blank one.
func (a *App) docDir(id int) (string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	t := a.docs[id]
	if t == nil || t.doc.path == "" {
		return "", t != nil
	}
	return filepath.Dir(t.doc.path), true
}

// NewFile opens a blank document.
func (a *App) NewFile() Doc {
	a.mu.Lock()
	defer a.mu.Unlock()
	return Doc{ID: a.add(newDocument("", a.recoveryDir()))}
}

// OpenFile opens one more document. For a file that is open already it returns
// that id without reading it again. On failure the returned Doc has only an
// error.
func (a *App) OpenFile(path string) Doc {
	if !filepath.IsAbs(path) {
		return Doc{Error: "Only markdown files can be opened here."}
	}
	path = filepath.Clean(path)
	a.mu.Lock()
	defer a.mu.Unlock()
	if id := a.find(path); id != 0 {
		a.active = id
		out := baseDoc(a.docs[id].doc.path)
		out.ID, out.Already = id, true
		return out
	}
	// A file from the command line or the Open dialog may be of any type, or new.
	asked := a.granted[path]
	if !asked && !isMarkdown(path) {
		return Doc{Error: "Only markdown files can be opened here."}
	}
	d, doc := loadDocument(path, a.recoveryDir())
	if !d.exists && !(asked && doc.IsNew) {
		if doc.Error == "" {
			doc.Error = "The file no longer exists."
		}
		return Doc{Error: doc.Error}
	}
	doc.ID = a.add(d)
	a.active = doc.ID
	a.warnStale(d)
	return doc
}

// CloseFile forgets a document; it returns an error text or "".
func (a *App) CloseFile(id int) string {
	a.mu.Lock()
	t := a.docs[id]
	switch {
	case t == nil:
		a.mu.Unlock()
		return notOpen
	case t.dirty:
		a.mu.Unlock()
		return "It has unsaved changes."
	}
	delete(a.docs, id)
	a.mu.Unlock()
	a.closeMu.Lock()
	delete(a.saveFailed, id)
	a.closeMu.Unlock()
	return ""
}

// PickFile is the native open dialog, starting in that document's folder; it
// returns the path or "".
func (a *App) PickFile(id int) string {
	dir, _ := a.docDir(id)
	path := a.host.openFile(dir)
	if path == "" {
		return ""
	}
	path = filepath.Clean(path)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.granted[path] = true
	return path
}

// openFromSystem takes a file the system sends to the running app (macOS, on a
// double click in Finder).
func (a *App) openFromSystem(path string) {
	if path != "" {
		a.take(path)
	}
}

// secondLaunch takes over from a later launch of the program (Windows).
func (a *App) secondLaunch(args []string, dir string) {
	// Before GetInitial the window is still on its way up.
	if a.take(launchPath(args, dir)) && a.jsReady.Load() {
		a.host.front()
	}
}

// take brings path ("" for none) into this window: as a tab, or before the
// frontend is ready as the first document or queued behind it. A closing window
// passes it to a new one instead, and take reports false.
func (a *App) take(path string) bool {
	if path != "" {
		if !filepath.IsAbs(path) {
			return false
		}
		path = filepath.Clean(path)
	}
	a.mu.Lock()
	ready := a.jsReady.Load()
	a.closeMu.Lock()
	leaving := a.closing || a.allowQuit
	a.closeMu.Unlock()
	if leaving {
		a.mu.Unlock()
		if err := a.host.spawn(path); err != nil && ready {
			a.host.alert("Could not open a new window: " + err.Error())
		}
		return false
	}
	if path != "" {
		a.granted[path] = true
		if !ready {
			a.hold(path)
		}
	}
	a.mu.Unlock()
	if ready && path != "" {
		a.host.emit("doc:open", path)
	}
	return true
}

// hold keeps a file that arrived before GetInitial. a.mu must be held.
func (a *App) hold(path string) {
	// Also how a new window hears about the file named on its own command line.
	if a.find(path) != 0 {
		return
	}
	for _, q := range a.queue {
		if sameFile(q, path) {
			return
		}
	}
	if t := a.docs[a.initial]; t != nil && t.doc.path == "" && !t.dirty {
		t.doc, _ = loadDocument(path, a.recoveryDir())
		return
	}
	a.queue = append(a.queue, path)
}
