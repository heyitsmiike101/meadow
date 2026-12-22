package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	wr "github.com/wailsapp/wails/v2/pkg/runtime"
)

const (
	closeTimeout = 5 * time.Second  // the frontend has not answered
	saveTimeout  = 20 * time.Second // a write is stuck (network, cloud)
)

// host is everything App asks of the window and the system, so tests can fake it.
type host struct {
	emit     func(name string, data ...any)
	setTitle func(title string)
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

	mu       sync.Mutex // guards the fields below and all document I/O
	doc      *document
	dirty    bool
	touched  bool
	notified [32]byte
	warned   string // recovery copy already reported

	prefsMu sync.Mutex // one read-modify-write of prefs.json at a time

	closeMu    sync.Mutex // guards the closing state
	closing    bool
	asking     bool
	allowQuit  bool
	saveFailed bool
	declined   bool
	timer      *time.Timer

	closeWait, saveWait time.Duration // closeTimeout, saveTimeout; tests shorten them
}

func newApp(dataDir, path string) *App {
	a := &App{dataDir: dataDir, closeWait: closeTimeout, saveWait: saveTimeout}
	a.doc, _ = loadDocument(path, a.recoveryDir())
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

func (a *App) docDir() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.doc.path == "" {
		return ""
	}
	return filepath.Dir(a.doc.path)
}

// current re-reads the open file and makes it the current document. A file
// that can no longer be read leaves the document as it was. a.mu must be held.
func (a *App) current() Doc {
	d, doc := loadDocument(a.doc.path, a.recoveryDir())
	if a.doc.exists && !d.exists {
		if doc.Error == "" {
			doc.Error = "The file was deleted or moved."
		}
		doc.IsNew = false
		return doc
	}
	a.doc, a.dirty, a.notified = d, false, [32]byte{}
	a.jsAsks.Store(false)
	a.warnStale()
	return doc
}

// warnStale reports a leftover recovery copy once: it is renamed so that later
// opens of the file no longer match it. a.mu must be held.
func (a *App) warnStale() {
	if a.doc.stale != "" && a.doc.stale != a.warned {
		a.warned = a.doc.stale
		kept := strings.Replace(a.warned, "."+pathKey(a.doc.path)+".", ".unsaved-", 1)
		if os.Rename(a.warned, kept) == nil {
			a.warned, a.doc.stale = kept, kept
		}
		go a.host.alert("An earlier save of this file did not finish. The unsaved copy is at\n" + a.warned)
	}
}

// GetInitial returns the document to show at startup.
func (a *App) GetInitial() Doc {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.jsReady.Store(true)
	return a.current()
}

// Reload re-reads the file from disk.
func (a *App) Reload() Doc {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.current()
}

// Save writes the text back to the current file.
func (a *App) Save(text string, force bool) SaveResult {
	a.slowCloseTimer() // the write may hang: still offer to close, later
	a.mu.Lock()
	res := a.doc.save(text, force)
	a.touched = true
	if res.OK {
		a.dirty = false
	}
	a.mu.Unlock()
	a.afterSave(res.OK, res.Error)
	return res
}

// SaveAs asks for a file and writes the text there. Cancelling returns the
// current document unchanged, with the given text and no error.
func (a *App) SaveAs(text string) Doc {
	a.pauseCloseTimer()
	defer a.resumeCloseTimer()

	a.mu.Lock()
	old := a.doc
	a.mu.Unlock()
	dir, name := "", "Untitled.md"
	if old.path != "" {
		dir, name = filepath.Dir(old.path), filepath.Base(old.path)
	}
	same := baseDoc(old.path)
	same.Text = text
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

	// Its text is incomplete, so writing it back over the original would damage it.
	if old.lossy != "" && pathKey(path) == pathKey(old.path) {
		same.Error = "Not saved. " + old.lossy + " Choose a different name."
		return same
	}

	a.mu.Lock()
	doc, res := saveCopy(old, path, text, a.recoveryDir())
	if res.OK {
		a.doc, a.dirty, a.touched, a.notified = doc, false, true, [32]byte{}
		a.jsAsks.Store(false)
	}
	a.mu.Unlock()
	a.afterSave(res.OK, res.Error)
	if !res.OK {
		same.Error = res.Error
		return same
	}
	a.host.setTitle(windowTitle(path))
	out := baseDoc(path)
	out.Text = text
	return out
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

// OpenDialog picks a file and opens it here if this window is blank and
// untouched, otherwise in a new window.
func (a *App) OpenDialog() {
	path := a.host.openFile(a.docDir())
	if path == "" {
		return
	}
	a.mu.Lock()
	if a.doc.path != "" || a.dirty || a.touched {
		a.mu.Unlock()
		if err := a.host.spawn(path); err != nil {
			a.host.alert("Could not open a new window: " + err.Error())
		}
		return
	}
	var doc Doc
	a.doc, doc = loadDocument(path, a.recoveryDir())
	a.warnStale()
	a.mu.Unlock()
	a.host.setTitle(windowTitle(path))
	a.host.emit("doc:replaced", doc)
}

// openFromSystem takes a file the system sends to the running app (macOS, on a
// double click in Finder). It becomes this window's document if the window is
// blank and untouched, and opens in a new window otherwise. Before the frontend
// is ready it only sets the document that GetInitial returns.
func (a *App) openFromSystem(path string) {
	if !filepath.IsAbs(path) {
		return
	}
	path = filepath.Clean(path)
	a.mu.Lock()
	a.closeMu.Lock()
	leaving := a.closing || a.allowQuit
	a.closeMu.Unlock()
	// Also how a new window hears about the file named on its own command line.
	if !leaving && a.doc.path != "" && sameFile(a.doc.path, path) {
		a.mu.Unlock()
		return
	}
	ready := a.jsReady.Load()
	if leaving || a.doc.path != "" || a.dirty || a.touched {
		a.mu.Unlock()
		if err := a.host.spawn(path); err != nil && ready {
			a.host.alert("Could not open a new window: " + err.Error())
		}
		return
	}
	var doc Doc
	a.doc, doc = loadDocument(path, a.recoveryDir())
	if ready {
		a.warnStale()
	}
	a.mu.Unlock()
	if ready {
		a.host.setTitle(windowTitle(path))
		a.host.emit("doc:replaced", doc)
	}
}

func sameFile(a, b string) bool {
	if a == b {
		return true
	}
	x, errX := os.Stat(a)
	y, errY := os.Stat(b)
	return errX == nil && errY == nil && os.SameFile(x, y)
}

// OpenLink follows a link from the document; it returns an error text or "".
func (a *App) OpenLink(href string) string {
	kind, target, err := classifyLink(href, a.docDir())
	if err == nil {
		switch kind {
		case linkBrowser:
			err = a.host.browser(target)
		case linkMarkdown:
			err = a.host.spawn(target)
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

// SetDirty records whether the frontend holds unsaved changes.
func (a *App) SetDirty(dirty bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.dirty = dirty
	a.touched = a.touched || dirty
	a.jsAsks.Store(dirty && a.doc.path == "")
}

// watch polls the file and reports changes made by others, once per content.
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
	hash, changed := a.doc.changedOnDisk()
	if changed && hash != a.notified {
		a.notified = hash
	} else {
		changed = false
	}
	a.mu.Unlock()
	if changed {
		a.host.emit("doc:external")
	}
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
		a.closing, a.saveFailed, a.declined = true, false, false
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
	if a.asking || a.saveFailed || a.allowQuit {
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

func (a *App) afterSave(ok bool, message string) {
	a.closeMu.Lock()
	closing := a.closing
	if closing && !ok {
		a.saveFailed = true
	}
	if ok {
		a.saveFailed = false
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
	if a.saveFailed || (a.declined && !a.closing) {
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
		emit:     func(name string, data ...any) { wr.EventsEmit(a.ctx, name, data...) },
		setTitle: func(t string) { wr.WindowSetTitle(a.ctx, t) },
		quit:     func() { wr.Quit(a.ctx) },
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
