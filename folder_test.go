package main

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"
)

func names(l Listing) (out []string) {
	for _, e := range l.Entries {
		if e.Dir {
			out = append(out, e.Name+"/")
		} else {
			out = append(out, e.Name)
		}
	}
	return out
}

func mkdir(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestListDirProblems(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, p := range []string{"", "relative", filepath.Join(root, "missing")} {
		if l := listDir(p); l.Error == "" || l.Entries == nil || len(l.Entries) != 0 {
			t.Fatalf("%q: %+v", p, l)
		}
	}
}

func TestListDirLarge(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for i := range 3000 {
		write(t, filepath.Join(root, "n"+strconv.Itoa(i)+".md"), "")
	}
	start := time.Now()
	l := listDir(root)
	if d := time.Since(start); len(l.Entries) != 3000 || d > 2*time.Second || l.Entries[10].Name != "n10.md" {
		t.Fatal(len(l.Entries), d, l.Entries[10].Name)
	}
}

func TestNaturalCompare(t *testing.T) {
	t.Parallel()
	got := []string{"b", "a10", "A2", "a02b", "a", "Éclair", "éclair 2"}
	slices.SortFunc(got, naturalCompare)
	if want := []string{"a", "A2", "a02b", "a10", "b", "Éclair", "éclair 2"}; !slices.Equal(got, want) {
		t.Fatalf("%q", got)
	}
}

func TestOpenFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	one, two := filepath.Join(dir, "one.md"), filepath.Join(dir, "two.md")
	write(t, one, "one")
	write(t, two, "two")
	write(t, filepath.Join(dir, "x.txt"), "x")
	mkdir(t, filepath.Join(dir, "folder.md"))
	a, _ := testApp(t, one)
	var title string
	a.host.setTitle = func(s string) { title = s }
	a.GetInitial()

	a.SetDirty(true)
	if d := a.OpenFile(two); d.Error == "" || d.Path != "" || a.doc.path != one {
		t.Fatalf("dirty: %+v", d)
	}
	a.SetDirty(false)
	for _, bad := range []string{filepath.Join(dir, "x.txt"), filepath.Join(dir, "folder.md"), filepath.Join(dir, "none.md"), "two.md", ""} {
		if d := a.OpenFile(bad); d.Error == "" || d.Path != "" || a.doc.path != one {
			t.Fatalf("%q: %+v", bad, d)
		}
	}
	a.notified = [32]byte{1}
	a.jsAsks.Store(true)
	d := a.OpenFile(two)
	if d.Error != "" || d.Text != "two" || d.Path != two || title != "two.md - Meadow" || a.notified != [32]byte{} || a.jsAsks.Load() {
		t.Fatalf("%+v %q", d, title)
	}
	if r := a.Save("changed", false); !r.OK || read(t, two) != "changed" || read(t, one) != "one" {
		t.Fatalf("%+v", r)
	}
}

func TestOpenWindow(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "a.md")
	write(t, path, "a")
	a, _ := testApp(t, "")
	var spawned []string
	a.host.spawn = func(p string) error { spawned = append(spawned, p); return nil }
	if a.OpenWindow(path) != "" || a.OpenWindow(path+".exe") == "" || a.OpenWindow("a.md") == "" || !slices.Equal(spawned, []string{path}) {
		t.Fatal(spawned)
	}
}

func TestPickFolderStartsBesideTheDocument(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "a.md")
	write(t, path, "a")
	a, _ := testApp(t, path)
	a.host.pickFolder = func(start string) string { return start }
	if got := a.PickFolder(""); got != filepath.Dir(path) {
		t.Fatal(got)
	}
	if got := a.PickFolder(`C:\x`); got != `C:\x` {
		t.Fatal(got)
	}
}

func TestPrefsMerge(t *testing.T) {
	t.Parallel()
	a, _ := testApp(t, "")
	a.SetPrefs(Prefs{Width: 1200, Height: 700})
	a.SetPrefs(Prefs{SidebarOpen: true, SidebarWidth: 300, SidebarRoot: `C:\Notes`})
	want := Prefs{Width: 1200, Height: 700, SidebarOpen: true, SidebarWidth: 300, SidebarRoot: `C:\Notes`}
	if p := a.GetPrefs(); p != want {
		t.Fatalf("the sidebar wiped the window: %+v", p)
	}
	a.host.winState = func() (int, int, bool, bool) { return 900, 600, false, false }
	a.rememberWindow()
	want.Width, want.Height = 900, 600
	if p := a.GetPrefs(); p != want {
		t.Fatalf("the window wiped the sidebar: %+v", p)
	}
	for in, out := range map[int]int{0: defaultSidebar, 10: minSidebar, 9000: maxSidebar} {
		a.SetPrefs(Prefs{SidebarWidth: in})
		if p := a.GetPrefs(); p.SidebarWidth != out || p.Width != 900 {
			t.Fatal(in, p)
		}
	}
}

func TestCancelClose(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "a.md")
	write(t, path, "a")
	a, f := testApp(t, path)
	a.closeWait = 50 * time.Millisecond
	a.GetInitial()
	a.beforeClose()
	a.CancelClose()
	if r := a.Save("b", false); !r.OK {
		t.Fatalf("%+v", r)
	}
	time.Sleep(200 * time.Millisecond)
	if len(f.asked) != 0 {
		t.Fatal("asked after the close was cancelled")
	}
	a.ConfirmClose()
	wait(t, f.quit)

	// It must not swallow the question a failed save raises.
	a, f = testApp(t, path)
	a.GetInitial()
	a.beforeClose()
	write(t, path, "theirs")
	a.Save("mine", false)
	a.CancelClose()
	wait(t, f.asked)
}

func TestHungSaveCanStillBeClosed(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "a.md")
	write(t, path, "a")
	a, f := testApp(t, path)
	a.closeWait, a.saveWait = 50*time.Millisecond, 200*time.Millisecond
	a.GetInitial()
	release, done := make(chan struct{}), make(chan struct{})
	a.doc.open = func(p string, flag int) (fileHandle, error) {
		<-release
		return openOSFile(p, flag)
	}
	a.beforeClose()
	go func() { a.Save("b", false); close(done) }()
	select {
	case <-f.asked:
	case <-time.After(3 * time.Second):
		t.Error("a stuck write leaves no way to close")
	}
	close(release)
	<-done
}
