package main

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeHost struct {
	mu     sync.Mutex
	events []string
	opened []string // doc:open paths
	ids    []int    // doc:external ids
	fronts int
	quit   chan struct{}
	asked  chan string
	answer bool
}

func testApp(t *testing.T, path string) (*App, *fakeHost) {
	t.Helper()
	f := &fakeHost{quit: make(chan struct{}, 4), asked: make(chan string, 4)}
	a := newApp(t.TempDir(), path)
	a.host = host{
		emit: func(name string, data ...any) {
			f.mu.Lock()
			f.events = append(f.events, name)
			switch name {
			case "doc:open":
				f.opened = append(f.opened, data[0].(string))
			case "doc:external":
				f.ids = append(f.ids, data[0].(int))
			}
			f.mu.Unlock()
		},
		front:    func() { f.fronts++ },
		quit:     func() { f.quit <- struct{}{} },
		confirm:  func(m string) bool { f.asked <- m; return f.answer },
		alert:    func(string) {},
		openFile: func(string) string { return "" },
		saveFile: func(string, string) string { return "" },
		spawn:    func(string) error { return nil },
	}
	return a, f
}

func (f *fakeHost) count(name string) (n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, e := range f.events {
		if e == name {
			n++
		}
	}
	return n
}

func wait[T any](t *testing.T, c chan T) {
	t.Helper()
	select {
	case <-c:
	case <-time.After(closeTimeout + 3*time.Second):
		t.Fatal("timed out")
	}
}

func TestClose(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "a.md")
	write(t, path, "a")

	a, f := testApp(t, path)
	if a.beforeClose() {
		t.Fatal("must close at once when the frontend never loaded")
	}

	a, f = testApp(t, path)
	a.GetInitial()
	if !a.beforeClose() || !a.beforeClose() {
		t.Fatal("must wait for the frontend")
	}
	a.ConfirmClose()
	wait(t, f.quit)
	if a.beforeClose() {
		t.Fatal("still blocking after ConfirmClose")
	}

	// A failed save asks; "no" keeps the window and ignores a late confirm.
	a, f = testApp(t, path)
	a.GetInitial()
	a.beforeClose()
	write(t, path, "theirs")
	if r := a.Save(1, "mine", false); !r.Conflict {
		t.Fatalf("%+v", r)
	}
	wait(t, f.asked)
	time.Sleep(20 * time.Millisecond)
	a.ConfirmClose()
	if len(f.quit) != 0 {
		t.Fatal("closed despite the user saying no")
	}
}

func TestCloseTimeout(t *testing.T) {
	t.Parallel()
	a, f := testApp(t, "")
	f.answer = true
	a.GetInitial()
	a.beforeClose()
	wait(t, f.asked)
	wait(t, f.quit)
}

func TestBlankWithTextWaitsForTheUser(t *testing.T) {
	t.Parallel()
	a, f := testApp(t, "")
	a.GetInitial()
	a.SetDirty(1, true)
	if !a.beforeClose() || !a.beforeClose() {
		t.Fatal("must wait")
	}
	time.Sleep(closeTimeout + time.Second)
	if len(f.asked) != 0 {
		t.Fatal("asked over the frontend's own question")
	}
	if f.count("app:closing") != 2 {
		t.Fatal("every attempt must reach the frontend", f.count("app:closing"))
	}
}

func TestStaleRecoveryAlert(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "a.md")
	write(t, path, "disk")
	a, _ := testApp(t, path)
	alerts := make(chan string, 4)
	a.host.alert = func(m string) { alerts <- m }
	stale := newDocument(path, a.recoveryDir()).recovery
	if err := writeRecovery(stale, []byte("lost")); err != nil {
		t.Fatal(err)
	}
	a.GetInitial()
	a.Reload(1)
	m := <-alerts
	kept := m[strings.LastIndex(m, "\n")+1:]
	if data, err := os.ReadFile(kept); err != nil || string(data) != "lost" {
		t.Fatal("the alert must name the kept copy", m, err)
	}
	// The next run must not report it again, and must not remove it.
	b := newApp(a.dataDir, path)
	b.host = a.host
	b.GetInitial()
	time.Sleep(50 * time.Millisecond)
	if len(alerts) != 0 {
		t.Fatal("reported twice")
	}
	if _, err := os.Stat(kept); err != nil {
		t.Fatal(err)
	}
}

func TestSaveAsAndOpen(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	old := filepath.Join(dir, "old.md")
	write(t, old, "caf\xE9\r\n")
	a, _ := testApp(t, old)

	if d := a.SaveAs(1, "x"); d.Path != old || d.Error != "" || d.Text != "x" {
		t.Fatalf("cancel: %+v", d)
	}
	a.host.saveFile = func(string, string) string { return filepath.Join(dir, "copy") }
	d := a.SaveAs(1, "café 😀\n")
	if d.Error != "" || d.Path != filepath.Join(dir, "copy.md") || read(t, d.Path) != "café 😀\r\n" || read(t, old) != "caf\xE9\r\n" {
		t.Fatalf("%+v", d)
	}

	bin := filepath.Join(dir, "bin.md")
	write(t, bin, "a\x00b")
	a, _ = testApp(t, bin)
	a.host.saveFile = func(string, string) string { return bin }
	if d := a.SaveAs(1, "x"); d.Error == "" || read(t, bin) != "a\x00b" {
		t.Fatalf("lossy file overwritten: %+v", d)
	}

	// Whatever the Open dialog returns can be opened, markdown or not.
	txt := filepath.Join(dir, "notes.txt")
	write(t, txt, "plain")
	a, _ = testApp(t, "")
	a.host.openFile = func(string) string { return txt }
	if d := a.OpenFile(txt); d.Error == "" {
		t.Fatal("not asked for")
	}
	if d := a.OpenFile(a.PickFile(1)); d.Error != "" || d.Text != "plain" {
		t.Fatalf("%+v", d)
	}
}

func TestExternalChangeReportedOnce(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "a.md")
	write(t, path, "one")
	a, f := testApp(t, path)
	a.checkExternal()
	later := time.Now().Add(time.Minute)
	os.Chtimes(path, later, later) // touched, same content
	a.checkExternal()
	if f.count("doc:external") != 0 {
		t.Fatal("false alarm")
	}
	write(t, path, "two two")
	a.checkExternal()
	a.checkExternal()
	if f.count("doc:external") != 1 {
		t.Fatal(f.count("doc:external"))
	}
	if d := a.Reload(1); d.Text != "two two" {
		t.Fatalf("%+v", d)
	}
	os.Remove(path)
	if d := a.Reload(1); d.Error == "" || d.IsNew {
		t.Fatalf("deleted: %+v", d)
	}
}

func TestPrefs(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if p := loadPrefs(dir); p != (Prefs{Width: defaultWidth, Height: defaultHeight, SidebarWidth: defaultSidebar}) {
		t.Fatalf("%+v", p)
	}
	a, _ := testApp(t, "")
	a.dataDir = dir
	a.SetPrefs(Prefs{Width: 1200, Height: 700, Maximised: true})
	if p := a.GetPrefs(); p != (Prefs{Width: 1200, Height: 700, Maximised: true, SidebarWidth: defaultSidebar}) {
		t.Fatalf("%+v", p)
	}
	a.host.winState = func() (int, int, bool, bool) { return 1920, 1080, true, false }
	a.rememberWindow()
	if p := a.GetPrefs(); p != (Prefs{Width: 1200, Height: 700, Maximised: true, SidebarWidth: defaultSidebar}) {
		t.Fatalf("maximised must keep the normal size: %+v", p)
	}
	write(t, filepath.Join(dir, "prefs.json"), "{garbage")
	if p := a.GetPrefs(); p.Width != defaultWidth {
		t.Fatalf("%+v", p)
	}
}

func TestLongPath(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for range 6 {
		dir = filepath.Join(dir, "a-rather-long-folder-name-to-pass-the-old-limit")
	}
	if err := os.MkdirAll(dir, 0o777); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "n.md")
	write(t, path, "long")
	d, doc := loadDocument(path, t.TempDir())
	if doc.Text != "long" {
		t.Fatalf("%+v", doc)
	}
	wantOK(t, d.save("longer", false))
}
