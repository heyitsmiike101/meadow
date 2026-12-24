package main

import (
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"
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

func opened(f *fakeHost) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.opened)
}

func TestOpenFromSystemBeforeReady(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, f, spawned := opener(t, "")
	a.openFromSystem(one)
	a.openFromSystem(two)
	a.openFromSystem(two)
	a.openFromSystem(one)
	if len(opened(f)) != 0 {
		t.Fatal("sent before the frontend listens")
	}
	if d := a.GetInitial(); d.Path != one || d.Text != "one" || d.ID != 1 {
		t.Fatalf("%+v", d)
	}
	time.Sleep(5 * queueDelay)
	if !slices.Equal(opened(f), []string{two}) || len(*spawned) != 0 {
		t.Fatal(opened(f), *spawned)
	}
}

func TestSecondLaunch(t *testing.T) {
	t.Parallel()
	one, _ := files(t)
	dir := filepath.Dir(one)
	fresh := filepath.Join(dir, "fresh.md")
	a, f, spawned := opener(t, "")
	a.secondLaunch([]string{"one.md"}, dir) // before GetInitial: the blank document
	if d := a.GetInitial(); d.Path != one || f.fronts != 0 {
		t.Fatalf("%+v", d)
	}
	a.secondLaunch(nil, dir) // no file: only come forward
	a.secondLaunch([]string{"fresh.md"}, dir)
	if f.fronts != 2 || !slices.Equal(opened(f), []string{fresh}) || len(*spawned) != 0 {
		t.Fatal(f.fronts, opened(f), *spawned)
	}
	// A file named on a command line may not exist yet.
	if d := a.OpenFile(fresh); d.Error != "" || !d.IsNew || d.ID != 2 {
		t.Fatalf("%+v", d)
	}
	if d := a.OpenFile(fresh); !d.Already || d.ID != 2 {
		t.Fatalf("%+v", d)
	}

	a.beforeClose()
	a.secondLaunch([]string{one}, dir)
	a.secondLaunch(nil, dir)
	if f.fronts != 2 || !slices.Equal(*spawned, []string{one, ""}) {
		t.Fatal(f.fronts, *spawned)
	}
}

func TestOpenFromSystemWhenReady(t *testing.T) {
	t.Parallel()
	one, two := files(t)
	a, f, spawned := opener(t, "")
	a.GetInitial()
	a.SetDirty(1, true) // blank with text: the files become tabs beside it
	a.openFromSystem("relative.md")
	a.openFromSystem(one)
	a.openFromSystem(two)
	if !slices.Equal(opened(f), []string{one, two}) || a.docs[1].doc.path != "" || len(*spawned) != 0 {
		t.Fatal(opened(f), *spawned)
	}
}

func TestOpenFromSystemWhileClosing(t *testing.T) {
	t.Parallel()
	one, _ := files(t)
	a, f, spawned := opener(t, "")
	a.GetInitial()
	a.beforeClose()
	a.openFromSystem(one)
	if !slices.Equal(*spawned, []string{one}) || len(opened(f)) != 0 {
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
	for range 20 {
		a, f, spawned := opener(t, "")
		var wg sync.WaitGroup
		var first Doc
		wg.Go(func() { first = a.GetInitial() })
		for _, p := range all {
			wg.Go(func() { a.openFromSystem(p) })
		}
		wg.Wait()
		var got []string
		for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
			got = opened(f)
			if first.Path != "" {
				got = append(got, first.Path)
			}
			if len(got) >= len(all) || time.Now().After(deadline) {
				break
			}
		}
		slices.Sort(got)
		if !slices.Equal(got, all) || len(*spawned) != 0 {
			t.Fatal(got, *spawned)
		}
	}
}
