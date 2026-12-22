package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func openTemp(t *testing.T, content string) (*document, Doc) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "nöte with space.md")
	write(t, path, content)
	return loadDocument(path, t.TempDir())
}

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o666); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func recoveries(t *testing.T, d *document) int {
	t.Helper()
	entries, _ := os.ReadDir(d.recoveryDir)
	return len(entries)
}

func wantOK(t *testing.T, r SaveResult) {
	t.Helper()
	if !r.OK {
		t.Fatalf("save: %+v", r)
	}
}

func TestSaveKeepsBOMAndCRLF(t *testing.T) {
	t.Parallel()
	d, doc := openTemp(t, "\xEF\xBB\xBFa\r\nb\r\n")
	if doc.Text != "a\nb\n" || doc.ReadOnly || doc.Error != "" {
		t.Fatalf("%+v", doc)
	}
	wantOK(t, d.save("a\nlonger line\n", false))
	wantOK(t, d.save("a\n\n", false)) // shorter: must truncate
	if got := read(t, d.path); got != "\xEF\xBB\xBFa\r\n\r\n" {
		t.Fatalf("%q", got)
	}
	if recoveries(t, d) != 0 {
		t.Fatal("recovery copy left behind")
	}
	entries, _ := os.ReadDir(filepath.Dir(d.path))
	if len(entries) != 1 {
		t.Fatal("something was written beside the document")
	}
}

func TestUnchangedSaveDoesNotTouchFile(t *testing.T) {
	t.Parallel()
	d, doc := openTemp(t, "a\r\nb\n")
	old := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := os.Chtimes(d.path, old, old); err != nil {
		t.Fatal(err)
	}
	wantOK(t, d.save(doc.Text, false))
	fi, _ := os.Stat(d.path)
	if !fi.ModTime().Equal(old) {
		t.Fatal("mtime changed")
	}
}

func TestSaveConflict(t *testing.T) {
	t.Parallel()
	d, _ := openTemp(t, "one\n")
	write(t, d.path, "theirs\n")
	if _, changed := d.changedOnDisk(); !changed {
		t.Fatal("external change not seen")
	}
	if r := d.save("mine\n", false); r.OK || !r.Conflict {
		t.Fatalf("%+v", r)
	}
	if read(t, d.path) != "theirs\n" {
		t.Fatal("overwrote their change")
	}
	wantOK(t, d.save("mine\n", true))
	if read(t, d.path) != "mine\n" {
		t.Fatal("force did not write")
	}
	if _, changed := d.changedOnDisk(); changed {
		t.Fatal("own write reported as external")
	}
	os.Remove(d.path)
	if r := d.save("again\n", false); !r.Conflict {
		t.Fatalf("deleted: %+v", r)
	}
	wantOK(t, d.save("again\n", true))
}

func TestNewFile(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "new.md")
	d, doc := loadDocument(path, t.TempDir())
	if !doc.IsNew || doc.ReadOnly || doc.Error != "" {
		t.Fatalf("%+v", doc)
	}
	if _, err := os.Stat(path); err == nil {
		t.Fatal("created on load")
	}
	wantOK(t, d.save("hi\n", false))
	if read(t, path) != "hi\n" {
		t.Fatal("content")
	}

	other := filepath.Join(t.TempDir(), "race.md")
	d, _ = loadDocument(other, t.TempDir())
	write(t, other, "theirs")
	if r := d.save("mine", false); !r.Conflict || read(t, other) != "theirs" {
		t.Fatalf("%+v", r)
	}
}

func TestLoadRefusals(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	big := filepath.Join(dir, "big.md")
	write(t, big, "")
	if err := os.Truncate(big, maxFileSize+1); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{dir, big} {
		d, doc := loadDocument(path, t.TempDir())
		if doc.Error == "" || !doc.ReadOnly {
			t.Fatalf("%s: %+v", path, doc)
		}
		if r := d.save("x", true); r.OK {
			t.Fatal("saved a refused file")
		}
	}
	if fi, _ := os.Stat(big); fi.Size() != maxFileSize+1 {
		t.Fatal("damaged")
	}
	if _, doc := loadDocument("", t.TempDir()); doc != (Doc{}) {
		t.Fatalf("blank: %+v", doc)
	}
}

func TestReadOnlyAttribute(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "ro.md")
	write(t, path, "keep")
	if err := os.Chmod(path, 0o444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(path, 0o666) })
	d, doc := loadDocument(path, t.TempDir())
	if !doc.ReadOnly || doc.Text != "keep" {
		t.Fatalf("%+v", doc)
	}
	r := d.save("new", false)
	if r.OK || !strings.Contains(r.Error, d.recovery) || read(t, path) != "keep" {
		t.Fatalf("%+v", r)
	}
}

// failingFile writes half of the first write, then reports a full disk.
type failingFile struct {
	fileHandle
	failed *bool
}

func (f failingFile) WriteAt(p []byte, off int64) (int, error) {
	if !*f.failed {
		*f.failed = true
		n, _ := f.fileHandle.WriteAt(p[:len(p)/2], off)
		return n, errors.New("disk full")
	}
	return f.fileHandle.WriteAt(p, off)
}

func TestHalfFailedWriteRestores(t *testing.T) {
	t.Parallel()
	d, _ := openTemp(t, "original content\r\n")
	failed := false
	d.open = func(path string, flag int) (fileHandle, error) {
		f, err := openOSFile(path, flag)
		return failingFile{f, &failed}, err
	}
	r := d.save("completely different and much longer content\n", false)
	if r.OK || !strings.Contains(r.Error, "disk full") || !strings.Contains(r.Error, d.recovery) {
		t.Fatalf("%+v", r)
	}
	if got := read(t, d.path); got != "original content\r\n" {
		t.Fatalf("not restored: %q", got)
	}
	if read(t, d.recovery) != "completely different and much longer content\r\n" {
		t.Fatal("recovery content")
	}
}

func TestStaleRecoveryReported(t *testing.T) {
	t.Parallel()
	d, _ := openTemp(t, "disk")
	if err := writeRecovery(d.recovery, []byte("lost work")); err != nil {
		t.Fatal(err)
	}
	later, doc := loadDocument(d.path, d.recoveryDir)
	if later.stale != d.recovery || doc.Error != "" || doc.ReadOnly || doc.Text != "disk" {
		t.Fatalf("%+v", doc)
	}
	wantOK(t, later.save("more", false))
	if read(t, d.recovery) != "lost work" {
		t.Fatal("a later save removed the old recovery copy")
	}
}
