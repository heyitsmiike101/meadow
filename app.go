package main

import (
	"context"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	wr "github.com/wailsapp/wails/v2/pkg/runtime"
)

const (
	closeTimeout = 5 * time.Second  // the frontend has not answered
	saveTimeout  = 20 * time.Second // a write is stuck (network, cloud)
	queueDelay   = 100 * time.Millisecond

	notOpen = "That document is not open."
)

// host is everything App asks of the window and the system, so tests can fake it.
type host struct {
	emit     func(name string, data ...any)
	front    func() // shows the window and brings it forward
	quit     func()
	confirm  func(message string) bool // "close anyway?"
	alert    func(message string)
	openFile func(dir string) string // native dialog, "" if cancelled
	saveFile func(dir, name string) string
	// pickFolder is the native folder dialog, "" if cancelled.
	pickFolder func(start string) string
	winState   func() (width, height int, maximised, minimised bool)
	browser    func(url string) error
	reveal     func(path string) error
	spawn      func(path string) error
}

// App is bound to the frontend.
type App struct {
	dataDir string
	host    host
	ctx     context.Context
	jsReady atomic.Bool
	// jsAsks: a blank document with text, so the frontend asks about saving
	// and may take as long as the user does.
	jsAsks atomic.Bool

	mu      sync.Mutex // guards the fields below and all document I/O but the watch's reads
	docs    map[int]*openDoc
	lastID  int             // ids are never reused
	initial int             // the document GetInitial returns
	active  int             // last used: where PickFolder starts by default
	queue   []string        // files that arrived before GetInitial
	granted map[string]bool // the user named these: any file type, and may be new
	warned  map[string]bool // recovery copies already reported

	prefsMu sync.Mutex // one read-modify-write of prefs.json at a time

	closeMu    sync.Mutex // guards the closing state
	closing    bool
	asking     bool
	allowQuit  bool
	saveFailed map[int]bool // by id: one tab's good save says nothing about another's
	declined   bool
	timer      *time.Timer

	closeWait, saveWait time.Duration // closeTimeout, saveTimeout; tests shorten them
}

func newApp(dataDir, path string) *App {
	a := &App{dataDir: dataDir, closeWait: closeTimeout, saveWait: saveTimeout,
		docs: map[int]*openDoc{}, granted: map[string]bool{}, warned: map[string]bool{}, saveFailed: map[int]bool{}}
	d, _ := loadDocument(path, a.recoveryDir())
	a.initial = a.add(d)
	a.host = a.wailsHost()
	return a
}

func (a *App) recoveryDir() string { return filepath.Join(a.dataDir, "recovery") }

func windowTitle(path string) string {
	if path == "" {
		return "Meadow"
	}
	return filepath.Base(path) + " - Meadow"
}

// current re-reads an open file and makes that its document. A file that can
// no longer be read leaves the document as it was. a.mu must be held.
func (a *App) current(id int) Doc {
	t := a.docs[id]
	d, doc := loadDocument(t.doc.path, a.recoveryDir())
	doc.ID = id
	if t.doc.exists && !d.exists {
		if doc.Error == "" {
			doc.Error = "The file was deleted or moved."
		}
		doc.IsNew = false
		return doc
	}
	t.doc, t.dirty, t.notified = d, false, [32]byte{}
	a.updateAsks()
	a.warnStale(d)
	return doc
}

// warnStale reports a leftover recovery copy once: it is renamed so that later
// opens of the file no longer match it. a.mu must be held.
func (a *App) warnStale(d *document) {
	if d.stale == "" || a.warned[d.stale] {
		return
	}
	found := d.stale
	kept := strings.Replace(found, "."+pathKey(d.path)+".", ".unsaved-", 1)
	if os.Rename(found, kept) == nil {
		d.stale = kept
	}
	a.warned[found], a.warned[d.stale] = true, true
	go a.host.alert("An earlier save of this file did not finish. The unsaved copy is at\n" + d.stale)
}

// GetInitial returns the document to show at startup.
func (a *App) GetInitial() Doc {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.jsReady.Store(true)
	if a.docs[a.initial] == nil {
		a.initial = a.add(newDocument("", a.recoveryDir()))
	}
	a.active = a.initial
	doc := a.current(a.initial)
	if queued := a.queue; len(queued) > 0 {
		a.queue = nil
		// Late enough that the frontend has this answer first.
		time.AfterFunc(queueDelay, func() {
			for _, path := range queued {
				a.host.emit("doc:open", path)
			}
		})
	}
	return doc
}

// Reload re-reads a document from disk.
func (a *App) Reload(id int) Doc {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.docs[id] == nil {
		return Doc{Error: notOpen}
	}
	return a.current(id)
}

// Save writes the text back to that document's file.
func (a *App) Save(id int, text string, force bool) SaveResult {
	a.slowCloseTimer() // the write may hang: still offer to close, later
	a.mu.Lock()
	res := failed(notOpen)
	if t := a.docs[id]; t != nil {
		a.active = id
		res = t.doc.save(text, force)
		if res.OK {
			t.dirty = false
			a.updateAsks()
		}
	}
	a.mu.Unlock()
	a.afterSave(id, res.OK, res.Error)
	return res
}

// SaveAs asks for a file and writes the document's text there. Cancelling
// returns the document unchanged, with the given text and no error.
func (a *App) SaveAs(id int, text string) Doc {
	a.pauseCloseTimer()
	defer a.resumeCloseTimer()

	a.mu.Lock()
	t := a.docs[id]
	var old *document
	if t != nil {
		old = t.doc
	}
	a.mu.Unlock()
	if t == nil {
		a.afterSave(id, false, notOpen)
		return Doc{Error: notOpen}
	}
	dir, name := "", "Untitled.md"
	if old.path != "" {
		dir, name = filepath.Dir(old.path), filepath.Base(old.path)
	}
	same := baseDoc(old.path)
	same.ID, same.Text = id, text
	path := a.host.saveFile(dir, name)
	if path == "" {
		return same
	}
	if filepath.Ext(path) == "" {
		path += ".md"
		// The dialog did not confirm overwriting this name.
		if _, err := os.Stat(path); err == nil {
			same.Error = "Not saved: " + path + " already exists."
			return same
		}
	}

	a.mu.Lock()
	doc, res := a.saveTo(id, path, text)
	a.mu.Unlock()
	if doc == nil { // refused before writing
		same.Error = res.Error
		return same
	}
	a.afterSave(id, res.OK, res.Error)
	if !res.OK {
		same.Error = res.Error
		return same
	}
	out := baseDoc(path)
	out.ID, out.Text = id, text
	return out
}

// saveTo is the writing half of SaveAs; a nil document means nothing was
// tried. a.mu must be held, so that no tab can take the path meanwhile.
func (a *App) saveTo(id int, path, text string) (*document, SaveResult) {
	t := a.docs[id] // looked up again: the dialog was open in between
	if t == nil {
		return nil, failed(notOpen)
	}
	old := t.doc
	// Its text is incomplete, so writing it back over the original would damage it.
	if old.lossy != "" && (pathKey(path) == pathKey(old.path) || sameFile(path, old.path)) {
		return nil, failed("Not saved. " + old.lossy + " Choose a different name.")
	}
	if other := a.find(path); other != 0 && other != id {
		return nil, failed("That file is open in another tab.")
	}
	doc, res := saveCopy(old, path, text, a.recoveryDir())
	if res.OK {
		t.doc, t.dirty, t.notified, a.active = doc, false, [32]byte{}, id
		a.updateAsks()
	}
	return doc, res
}

// saveCopy writes text to path, keeping the old encoding when it can hold the
// text and using UTF-8 otherwise.
func saveCopy(old *document, path, text, recoveryDir string) (*document, SaveResult) {
	d := newDocument(path, recoveryDir)
	d.format = old.format
	if _, _, err := Encode(text, d.format); err != nil {
		d.format.Enc, d.format.BOM = UTF8, false
	}
	return d, d.save(text, true) // the dialog already confirmed overwriting
}

func sameFile(a, b string) bool {
	if a == b {
		return true
	}
	if a == "" || b == "" {
		return false
	}
	x, errX := os.Stat(a)
	y, errY := os.Stat(b)
	if errX != nil && errY != nil {
		return pathKey(a) == pathKey(b) // neither written yet, or both gone
	}
	return errX == nil && errY == nil && os.SameFile(x, y)
}

// OpenLink follows a link from a document; it returns an error text or "".
func (a *App) OpenLink(id int, href string) string {
	dir, ok := a.docDir(id)
	if !ok {
		return notOpen
	}
	kind, target, err := classifyLink(href, dir)
	if err == nil {
		switch kind {
		case linkBrowser:
			err = a.host.browser(target)
		case linkMarkdown:
			a.host.emit("doc:open", target)
		case linkReveal:
			err = a.host.reveal(target)
		}
	}
	if err != nil {
		return err.Error()
	}
	return ""
}

// GetPrefs returns the remembered window state.
func (a *App) GetPrefs() Prefs { return loadPrefs(a.dataDir) }

// SetPrefs stores the sidebar state, and the window state if p has one.
func (a *App) SetPrefs(p Prefs) {
	a.prefsMu.Lock()
	defer a.prefsMu.Unlock()
	cur := loadPrefs(a.dataDir)
	cur.SidebarOpen, cur.SidebarWidth, cur.SidebarRoot = p.SidebarOpen, p.SidebarWidth, p.SidebarRoot
	if p.Width > 0 {
		cur.Width, cur.Height, cur.Maximised = p.Width, p.Height, p.Maximised
	}
	_ = savePrefs(a.dataDir, cur)
}

// SetDirty records whether the frontend holds unsaved changes of a document.
func (a *App) SetDirty(id int, dirty bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if t := a.docs[id]; t != nil {
		t.dirty = dirty
		a.updateAsks()
	}
}

// watch polls the files and reports changes made by others, once per content.
func (a *App) watch(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			a.checkExternal()
		}
	}
}

func (a *App) checkExternal() {
	a.mu.Lock()
	ids := slices.Sorted(maps.Keys(a.docs))
	a.mu.Unlock()
	for _, id := range ids {
		if a.changedByOthers(id) {
			a.host.emit("doc:external", id)
		}
	}
}

// changedByOthers reads without the lock, so a slow file (cloud, network) never
// holds up a save. The answer is dropped if the document was saved or reloaded
// meanwhile; the next tick looks again.
func (a *App) changedByOthers(id int) bool {
	a.mu.Lock()
	t := a.docs[id]
	if t == nil {
		a.mu.Unlock()
		return false
	}
	d := t.doc
	before := *d
	a.mu.Unlock()

	probe := before
	hash, changed := probe.changedOnDisk()

	a.mu.Lock()
	defer a.mu.Unlock()
	if a.docs[id] != t || t.doc != d || d.stamp != before.stamp || d.hash != before.hash || d.exists != before.exists {
		return false
	}
	d.stamp = probe.stamp
	if !changed || hash == t.notified {
		return false
	}
	t.notified = hash
	return true
}

// Closing: the first close request asks the frontend to flush; it answers with
// ConfirmClose. No answer or a failed save asks the user.

func (a *App) beforeClose() (prevent bool) {
	ready := a.jsReady.Load() // no a.mu: never block the window thread on file I/O

	a.closeMu.Lock()
	defer a.closeMu.Unlock()
	if a.allowQuit || !ready {
		a.rememberWindow()
		return false
	}
	// Ask again on every attempt: the user may have cancelled the frontend's
	// question, and the frontend ignores repeats while it is still answering.
	if !a.closing {
		a.closing, a.declined = true, false
		clear(a.saveFailed)
		a.startCloseTimer()
	}
	if !a.asking {
		go a.host.emit("app:closing")
	}
	return true
}

func (a *App) startCloseTimer() { a.setCloseTimer(a.closeWait) } // closeMu held

func (a *App) setCloseTimer(after time.Duration) { // closeMu held
	if a.timer != nil {
		a.timer.Stop()
	}
	if a.jsAsks.Load() {
		return
	}
	a.timer = time.AfterFunc(after, func() {
		a.askClose("Meadow has not been able to confirm that your changes are saved.")
	})
}

func (a *App) pauseCloseTimer() {
	a.closeMu.Lock()
	defer a.closeMu.Unlock()
	if a.timer != nil {
		a.timer.Stop()
	}
}

func (a *App) slowCloseTimer() {
	a.closeMu.Lock()
	defer a.closeMu.Unlock()
	if a.closing && !a.asking {
		a.setCloseTimer(a.saveWait)
	}
}

// CancelClose abandons a close the frontend will not finish by itself: the user
// is deciding, or has to. After a failed save the question is already on its way.
func (a *App) CancelClose() {
	a.closeMu.Lock()
	defer a.closeMu.Unlock()
	if a.asking || len(a.saveFailed) > 0 || a.allowQuit {
		return
	}
	if a.timer != nil {
		a.timer.Stop()
	}
	a.closing, a.declined = false, false
}

func (a *App) resumeCloseTimer() {
	a.closeMu.Lock()
	defer a.closeMu.Unlock()
	if a.closing && !a.asking {
		a.startCloseTimer()
	}
}

func (a *App) afterSave(id int, ok bool, message string) {
	a.closeMu.Lock()
	closing := a.closing
	if closing && !ok {
		a.saveFailed[id] = true
	}
	if ok {
		delete(a.saveFailed, id)
	}
	a.closeMu.Unlock()
	if closing && !ok {
		go a.askClose(message)
	} else {
		a.resumeCloseTimer()
	}
}

func (a *App) askClose(reason string) {
	a.closeMu.Lock()
	if !a.closing || a.asking || a.allowQuit {
		a.closeMu.Unlock()
		return
	}
	a.asking = true
	a.closeMu.Unlock()

	yes := a.host.confirm(reason + "\n\nClose anyway and lose unsaved changes?")

	a.closeMu.Lock()
	a.asking = false
	if yes {
		a.allowQuit = true
	} else {
		a.closing, a.declined = false, true
	}
	a.closeMu.Unlock()
	if yes {
		a.host.quit()
	}
}

// ConfirmClose is called once the frontend has flushed.
func (a *App) ConfirmClose() {
	a.closeMu.Lock()
	// Ignore a late or wrong answer after a failed save or a "don't close".
	if len(a.saveFailed) > 0 || (a.declined && !a.closing) {
		a.closeMu.Unlock()
		return
	}
	a.allowQuit = true
	if a.timer != nil {
		a.timer.Stop()
	}
	a.closeMu.Unlock()
	a.host.quit()
}

func (a *App) rememberWindow() {
	if a.host.winState == nil {
		return
	}
	w, h, maximised, minimised := a.host.winState()
	if minimised {
		return
	}
	a.prefsMu.Lock()
	defer a.prefsMu.Unlock()
	p := loadPrefs(a.dataDir)
	p.Maximised = maximised
	if !maximised {
		p.Width, p.Height = w, h
	}
	_ = savePrefs(a.dataDir, p)
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	go a.watch(ctx)
}

func (a *App) wailsHost() host {
	return host{
		emit: func(name string, data ...any) { wr.EventsEmit(a.ctx, name, data...) },
		// Restores a minimised window too; a maximised one stays maximised.
		front: func() { wr.WindowShow(a.ctx) },
		quit:  func() { wr.Quit(a.ctx) },
		confirm: func(msg string) bool {
			r, err := wr.MessageDialog(a.ctx, wr.MessageDialogOptions{
				Type: wr.QuestionDialog, Title: "Meadow", Message: msg, DefaultButton: "No",
				// Windows always shows Yes and No; macOS shows only what is listed.
				Buttons: []string{"Yes", "No"}, CancelButton: "No",
			})
			return err == nil && r == "Yes"
		},
		alert: func(msg string) {
			_, _ = wr.MessageDialog(a.ctx, wr.MessageDialogOptions{Type: wr.ErrorDialog, Title: "Meadow", Message: msg})
		},
		openFile: func(dir string) string {
			p, err := wr.OpenFileDialog(a.ctx, wr.OpenDialogOptions{DefaultDirectory: existingDir(dir), Filters: fileFilters()})
			if err != nil {
				return ""
			}
			return p
		},
		saveFile: func(dir, name string) string {
			p, err := wr.SaveFileDialog(a.ctx, wr.SaveDialogOptions{
				DefaultDirectory: existingDir(dir), DefaultFilename: name, Filters: fileFilters(),
			})
			if err != nil {
				return ""
			}
			return p
		},
		pickFolder: func(start string) string {
			p, err := wr.OpenDirectoryDialog(a.ctx, wr.OpenDialogOptions{DefaultDirectory: existingDir(start)})
			if err != nil {
				return ""
			}
			return p
		},
		winState: func() (int, int, bool, bool) {
			w, h := wr.WindowGetSize(a.ctx)
			return w, h, wr.WindowIsMaximised(a.ctx), wr.WindowIsMinimised(a.ctx)
		},
		browser: openInBrowser,
		reveal:  revealFile,
		spawn:   spawnWindow,
	}
}

func existingDir(dir string) string {
	if fi, err := os.Stat(dir); dir == "" || err != nil || !fi.IsDir() {
		return ""
	}
	return dir
}
