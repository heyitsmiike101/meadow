package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestTwoDocumentsSaveIndependently(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	one, two := filepath.Join(dir, "one.md"), filepath.Join(dir, "two.md")
	write(t, one, "caf\xE9\r\n")
	write(t, two, "\xEF\xBB\xBFtwo\n")
	a, _ := testApp(t, one)
	a.GetInitial()
	d := a.OpenFile(two)
	a.SetDirty(1, true)
	a.SetDirty(d.ID, true)
	if r := a.Save(d.ID, "deux é\n", false); !r.OK {
		t.Fatalf("%+v", r)
	}
	if read(t, one) != "caf\xE9\r\n" || read(t, two) != "\xEF\xBB\xBFdeux é\n" || !a.docs[1].dirty {
		t.Fatalf("%q %q", read(t, one), read(t, two))
	}
	if r := a.Save(1, "thé\n", false); !r.OK || read(t, one) != "th\xE9\r\n" || read(t, two) != "\xEF\xBB\xBFdeux é\n" {
		t.Fatalf("%+v %q", r, read(t, one))
	}
}

func TestUnknownAndDirtyDocuments(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, _ := testApp(t, one)
	a.GetInitial()
	a.SetDirty(99, true)
	saved := false
	a.host.saveFile = func(string, string) string { saved = true; return two }
	if r := a.Save(99, "x", true); r.OK || r.Error == "" {
		t.Fatalf("%+v", r)
	}
	if a.SaveAs(99, "x").Error == "" || saved || a.Reload(99).Error == "" || a.CloseFile(99) == "" || a.OpenLink(99, "two.md") == "" {
		t.Fatal("unknown id accepted")
	}
	if read(t, one) != "one" || read(t, two) != "two" {
		t.Fatal("written")
	}

	a.SetDirty(1, true)
	if a.CloseFile(1) == "" || a.docs[1] == nil {
		t.Fatal("a dirty document was closed")
	}
	a.SetDirty(1, false)
	if msg := a.CloseFile(1); msg != "" || a.Save(1, "x", true).OK {
		t.Fatal(msg)
	}
	if d := a.NewFile(); d.ID != 2 || d.Path != "" {
		t.Fatalf("ids are never reused: %+v", d)
	}
}

func TestOpenFileAlreadyOpen(t *testing.T) {
	t.Parallel()
	one, _ := files(t)
	a, _ := testApp(t, one)
	a.GetInitial()
	a.SetDirty(1, true)
	write(t, one, "theirs")
	other := filepath.Join(filepath.Dir(one), ".", "one.md")
	if d := a.OpenFile(other); !d.Already || d.ID != 1 || d.Path != one || d.Text != "" || !a.docs[1].dirty || len(a.docs) != 1 {
		t.Fatalf("%+v", d)
	}
	if r := a.Save(1, "mine", false); !r.Conflict {
		t.Fatalf("opening again must not forget the conflict: %+v", r)
	}
}

func TestSaveAsOntoAnotherTab(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, _ := testApp(t, one)
	a.GetInitial()
	a.OpenFile(two)
	blank := a.NewFile().ID
	a.SetDirty(blank, true)
	if !a.jsAsks.Load() {
		t.Fatal("a dirty blank document")
	}
	a.host.saveFile = func(string, string) string { return two }
	for _, id := range []int{1, blank} {
		if d := a.SaveAs(id, "x"); d.Error != "That file is open in another tab." || d.ID != id || read(t, two) != "two" {
			t.Fatalf("%+v", d)
		}
	}
	free := filepath.Join(filepath.Dir(one), "three.md")
	a.host.saveFile = func(string, string) string { return free }
	if d := a.SaveAs(blank, "3"); d.Error != "" || d.ID != blank || read(t, free) != "3" || a.jsAsks.Load() {
		t.Fatalf("%+v", d)
	}
}

// A good save of one tab must not hide the failed save of another.
func TestClosingRemembersEachFailedSave(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, f := testApp(t, one)
	a.GetInitial()
	id := a.OpenFile(two).ID
	a.beforeClose()
	write(t, one, "theirs")
	a.Save(1, "mine", false)
	if r := a.Save(id, "fine", false); !r.OK {
		t.Fatalf("%+v", r)
	}
	a.ConfirmClose()
	if len(f.quit) != 0 {
		t.Fatal("closed with an unsaved document")
	}
}

func TestExternalChangeNamesTheDocument(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, f := testApp(t, one)
	a.GetInitial()
	id := a.OpenFile(two).ID
	a.checkExternal()
	write(t, two, "changed by others")
	a.checkExternal()
	a.checkExternal()
	if !slices.Equal(f.ids, []int{id}) {
		t.Fatal(f.ids)
	}
}

func TestScanTree(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, d := range []string{"b/deep/deeper", "empty/inner", ".git", "node_modules", "A"} {
		mkdir(t, filepath.Join(root, d))
	}
	for _, f := range []string{"z.md", "x.txt", "b/deep/deeper/d.md", "empty/inner/y.txt", ".git/g.md", "node_modules/n.md", ".h.md", "A/a.md"} {
		write(t, filepath.Join(root, f), "x")
	}
	var shape func(n *Node) string
	shape = func(n *Node) string {
		if n.C == nil {
			if n.M == 0 {
				t.Error("no time", n.N)
			}
			return n.N
		}
		s := n.N + "("
		for _, c := range n.C {
			s += shape(c) + " "
		}
		return s + ")"
	}
	a, _ := testApp(t, "")
	got := a.ScanTree(root)
	want := filepath.Base(root) + "(A(a.md ) b(deep(deeper(d.md ) ) ) z.md )"
	if got.Error != "" || got.Truncated || got.Files != 3 || got.Folders != 4 || shape(got.Tree) != want {
		t.Fatalf("%+v %s", got, shape(got.Tree))
	}
	if c := scanTree(root, 2, scanDepth, scanTime); !c.Truncated || c.Files != 2 {
		t.Fatalf("file cap: %+v", c)
	}
	if c := scanTree(root, scanFiles, 1, scanTime); !c.Truncated || c.Files != 2 {
		t.Fatalf("depth cap: %+v", c)
	}
	if c := scanTree(root, scanFiles, scanDepth, -time.Second); !c.Truncated || c.Files != 0 {
		t.Fatalf("time cap: %+v", c)
	}
	if c := a.ScanTree(filepath.Join(root, "missing")); c.Error == "" || c.Tree == nil {
		t.Fatalf("%+v", c)
	}
	if err := os.Symlink(root, filepath.Join(root, "A", "up")); err != nil {
		if !junction(filepath.Join(root, "A", "up"), root) {
			t.Log("no link to test loops with:", err)
			return
		}
	}
	t.Cleanup(func() { os.Remove(filepath.Join(root, "A", "up")) })
	if c := a.ScanTree(root); c.Truncated || c.Files != 3 {
		t.Fatalf("loop followed: %+v", c)
	}
}
