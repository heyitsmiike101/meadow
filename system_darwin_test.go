package main

import (
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
)

func TestArgPathMac(t *testing.T) {
	t.Parallel()
	wd, _ := os.Getwd()
	for want, args := range map[string][]string{
		filepath.Join(wd, "a.md"): {"exe", "a.md"},
		"/x/y.md":                 {"exe", "-psn_0_1234", "/x/y.md"},
		"":                        {"exe", "-psn_0_1234"},
	} {
		if got := argPath(args); got != want {
			t.Errorf("%q: %q", args, got)
		}
	}
}

func TestListDirMac(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, d := range []string{"sub", "node_modules", ".git"} {
		mkdir(t, filepath.Join(root, d))
	}
	for _, f := range []string{"a.md", "hidden.md", "x.txt"} {
		write(t, filepath.Join(root, f), "x")
	}
	if err := syscall.Chflags(filepath.Join(root, "hidden.md"), ufHidden); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "sub"), filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	if got := names(listDir(root)); !slices.Equal(got, []string{"link/", "sub/", "a.md"}) {
		t.Fatal(got)
	}
	if l := listDir("/"); l.Parent != "" || l.Name != "/" {
		t.Fatalf("%+v", l.Parent)
	}
}

// Nothing a link points at is ever run: an app bundle is only shown in Finder.
func TestOpenLinkMac(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mkdir(t, filepath.Join(dir, "Tool.app"))
	mkdir(t, filepath.Join(dir, "folder.md"))
	write(t, filepath.Join(dir, "run.command"), "x")
	write(t, filepath.Join(dir, "b.md"), "x")
	for href, want := range map[string]string{
		"Tool.app": "reveal", "folder.md": "reveal", "run.command": "reveal", "b.md": "spawn",
	} {
		var got string
		a := newApp(t.TempDir(), filepath.Join(dir, "a.md"))
		a.host.spawn = func(string) error { got = "spawn"; return nil }
		a.host.reveal = func(string) error { got = "reveal"; return nil }
		a.host.browser = func(string) error { got = "browser"; return nil }
		if msg := a.OpenLink(href); msg != "" || got != want {
			t.Errorf("%q: %q %q", href, msg, got)
		}
	}
}
