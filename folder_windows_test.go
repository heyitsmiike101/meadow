package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
)

func attr(t *testing.T, path string, value uint32) {
	t.Helper()
	p, _ := syscall.UTF16PtrFromString(path)
	if err := syscall.SetFileAttributes(p, value); err != nil {
		t.Fatal(err)
	}
}

func TestListDirFilterAndOrder(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, d := range []string{"Zeta", "alpha", ".git", "node_modules", "secret", "sys"} {
		mkdir(t, filepath.Join(root, d))
	}
	for _, f := range []string{"note10.md", "Note2.MD", "apple.markdown", "picture.png", "a.txt", ".hidden.md", "gone.md", "node_modules.md"} {
		write(t, filepath.Join(root, f), "x")
	}
	attr(t, filepath.Join(root, "secret"), syscall.FILE_ATTRIBUTE_HIDDEN)
	attr(t, filepath.Join(root, "sys"), syscall.FILE_ATTRIBUTE_SYSTEM)
	attr(t, filepath.Join(root, "gone.md"), syscall.FILE_ATTRIBUTE_HIDDEN)

	l := listDir(root + `\`)
	want := []string{"alpha/", "Zeta/", "apple.markdown", "node_modules.md", "Note2.MD", "note10.md"}
	if l.Error != "" || !slices.Equal(names(l), want) {
		t.Fatalf("%q %v", l.Error, names(l))
	}
	if l.Path != root || l.Name != filepath.Base(root) || l.Parent != filepath.Dir(root) || l.Entries[0].Path != filepath.Join(root, "alpha") {
		t.Fatalf("%+v", l)
	}
}

// A junction back to the parent is listed as a folder and only followed when asked.
func TestListDirJunctionLoop(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, filepath.Join(root, "a.md"), "a")
	link := filepath.Join(root, "loop")
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", link, root).CombinedOutput(); err != nil {
		t.Skipf("no junction: %v %s", err, out)
	}
	t.Cleanup(func() { os.Remove(link) })
	for _, dir := range []string{root, link, filepath.Join(link, "loop")} {
		if got := names(listDir(dir)); !slices.Equal(got, []string{"loop/", "a.md"}) {
			t.Fatalf("%s: %v", dir, got)
		}
	}
}

func TestListDirDriveRoot(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	top := filepath.VolumeName(root) + `\`
	if l := listDir(top); l.Parent != "" || l.Name != top {
		t.Fatalf("%+v", l.Parent)
	}
}
