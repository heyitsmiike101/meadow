package main

import (
	"path/filepath"
	"slices"
	"sync"
	"testing"
)

func opener(t *testing.T, path string) (*App, *fakeHost, *[]string) {
	t.Helper()
	a, f := testApp(t, path)
	var mu sync.Mutex
	spawned := &[]string{}
	a.host.spawn = func(p string) error {
		mu.Lock()
		defer mu.Unlock()
		*spawned = append(*spawned, p)
		return nil
	}
	return a, f, spawned
}

func files(t *testing.T) (one, two string) {
	t.Helper()
	dir := t.TempDir()
	one, two = filepath.Join(dir, "one.md"), filepath.Join(dir, "two.md")
	write(t, one, "one")
	write(t, two, "two")
	return one, two
}

func TestOpenFromSystemBeforeReady(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, f, spawned := opener(t, "")
	a.openFromSystem(one)
	a.openFromSystem(two)
	if d := a.GetInitial(); d.Path != one || d.Text != "one" {
		t.Fatalf("%+v", d)
	}
	if f.count("doc:replaced") != 0 || !slices.Equal(*spawned, []string{two}) {
		t.Fatal(*spawned, f.events)
	}
}

func TestOpenFromSystemWhenReady(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, f, spawned := opener(t, "")
	a.GetInitial()
	a.openFromSystem("relative.md")
	a.openFromSystem(one)
	a.openFromSystem(one) // already here
	a.openFromSystem(two)
	if f.count("doc:replaced") != 1 || a.doc.path != one || !slices.Equal(*spawned, []string{two}) {
		t.Fatal(*spawned, f.events)
	}

	// A blank window with text keeps it.
	a, f, spawned = opener(t, "")
	a.GetInitial()
	a.SetDirty(true)
	a.openFromSystem(one)
	if f.count("doc:replaced") != 0 || a.doc.path != "" || !slices.Equal(*spawned, []string{one}) {
		t.Fatal(*spawned, f.events)
	}
}

func TestOpenFromSystemWhileClosing(t *testing.T) {
	t.Parallel()
	one, _ := files(t)
	a, _, spawned := opener(t, "")
	a.GetInitial()
	a.beforeClose()
	a.openFromSystem(one)
	if !slices.Equal(*spawned, []string{one}) {
		t.Fatal(*spawned)
	}
}

// Every file must end up somewhere, whatever order the events arrive in.
func TestOpenFromSystemRace(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	var all []string
	for _, n := range []string{"a", "b", "c", "d", "e", "f"} {
		p := filepath.Join(dir, n+".md")
		write(t, p, n)
		all = append(all, p)
	}
	for range 50 {
		a, _, spawned := opener(t, "")
		var wg sync.WaitGroup
		var first Doc
		wg.Go(func() { first = a.GetInitial() })
		for _, p := range all {
			wg.Go(func() { a.openFromSystem(p) })
		}
		wg.Wait()
		got := append(slices.Clone(*spawned), a.doc.path)
		slices.Sort(got)
		if !slices.Equal(got, all) {
			t.Fatal(got)
		}
		if first.Path != "" && first.Path != a.doc.path {
			t.Fatal("initial document replaced without the current one", first.Path, a.doc.path)
		}
	}
}
