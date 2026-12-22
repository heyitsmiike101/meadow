package main

import (
	"cmp"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The folder sidebar: listing, choosing and switching files. Nothing here
// writes into a browsed folder.

// Entry is one row of a folder listing.
type Entry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Dir  bool   `json:"dir"`
}

// Listing is one folder, one level deep.
type Listing struct {
	Path    string  `json:"path"`
	Name    string  `json:"name"`
	Parent  string  `json:"parent"` // "" at the top
	Entries []Entry `json:"entries"`
	Error   string  `json:"error"`
}

// ListDir lists the folders and markdown files in path. It never recurses, so a
// link or junction that points back up cannot loop.
func (a *App) ListDir(path string) Listing { return listDir(path) }

func listDir(path string) Listing {
	out := Listing{Entries: []Entry{}}
	if path == "" || !filepath.IsAbs(path) {
		out.Error = "No folder."
		return out
	}
	path = filepath.Clean(path)
	out.Path, out.Name = path, filepath.Base(path)
	if parent := filepath.Dir(path); parent != path {
		out.Parent = parent
	} else {
		out.Name = path // a drive or share root
	}
	// ReadDir returns what it could read along with the error.
	list, err := os.ReadDir(path)
	if err != nil && len(list) == 0 {
		out.Error = "Cannot read this folder."
		return out
	}
	for _, e := range list {
		name := e.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		hidden, dir := entryInfo(filepath.Join(path, name), info)
		if hidden {
			continue
		}
		if dir && strings.EqualFold(name, "node_modules") || !dir && !isMarkdown(name) {
			continue
		}
		out.Entries = append(out.Entries, Entry{Name: name, Path: filepath.Join(path, name), Dir: dir})
	}
	slices.SortFunc(out.Entries, func(x, y Entry) int {
		if x.Dir != y.Dir {
			if x.Dir {
				return -1
			}
			return 1
		}
		return naturalCompare(x.Name, y.Name)
	})
	return out
}

// naturalCompare ignores case and orders runs of digits by value: 2 before 10.
func naturalCompare(a, b string) int {
	x, y := a, b
	for x != "" && y != "" {
		if isDigit(x[0]) && isDigit(y[0]) {
			i, j := digits(x), digits(y)
			m, n := strings.TrimLeft(x[:i], "0"), strings.TrimLeft(y[:j], "0")
			if c := cmp.Or(cmp.Compare(len(m), len(n)), cmp.Compare(m, n)); c != 0 {
				return c
			}
			x, y = x[i:], y[j:]
			continue
		}
		r, i := utf8.DecodeRuneInString(x)
		s, j := utf8.DecodeRuneInString(y)
		if c := cmp.Compare(unicode.ToLower(r), unicode.ToLower(s)); c != 0 {
			return c
		}
		x, y = x[i:], y[j:]
	}
	return cmp.Or(cmp.Compare(len(x), len(y)), cmp.Compare(a, b))
}

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

func digits(s string) (n int) {
	for n < len(s) && isDigit(s[n]) {
		n++
	}
	return n
}

// PickFolder asks for a folder; "" if cancelled.
func (a *App) PickFolder(start string) string {
	if start == "" {
		start = a.docDir()
	}
	return a.host.pickFolder(start)
}

// OpenFile makes path this window's document. On failure the returned Doc has
// only an error and the current document stays.
func (a *App) OpenFile(path string) Doc {
	if !filepath.IsAbs(path) || !isMarkdown(path) {
		return Doc{Error: "Only markdown files can be opened here."}
	}
	path = filepath.Clean(path)
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.dirty {
		return Doc{Error: "Not opened: the current document has unsaved changes."}
	}
	d, doc := loadDocument(path, a.recoveryDir())
	if !d.exists {
		if doc.Error == "" {
			doc.Error = "The file no longer exists."
		}
		return Doc{Error: doc.Error}
	}
	a.doc, a.dirty, a.notified = d, false, [32]byte{}
	a.jsAsks.Store(false)
	a.warnStale()
	a.host.setTitle(windowTitle(path))
	return doc
}

// OpenWindow opens path in a new Meadow; it returns an error text or "".
func (a *App) OpenWindow(path string) string {
	if fi, err := os.Stat(path); !filepath.IsAbs(path) || !isMarkdown(path) || err != nil || !fi.Mode().IsRegular() {
		return "Cannot open that file."
	}
	if err := a.host.spawn(path); err != nil {
		return "Could not open a new window: " + err.Error()
	}
	return ""
}
