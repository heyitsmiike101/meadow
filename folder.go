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
	list, err := folderEntries(path)
	if err != nil {
		out.Error = "Cannot read this folder."
		return out
	}
	for _, e := range list {
		out.Entries = append(out.Entries, e.Entry)
	}
	return out
}

type listedEntry struct {
	Entry
	info os.FileInfo // from the listing: a link's own, not its target's
}

// folderEntries is what the sidebar and the map show of one folder: folders and
// markdown files, without dot names, node_modules and hidden or system entries.
// Folders come first. Only the listing is read.
func folderEntries(path string) ([]listedEntry, error) {
	// ReadDir returns what it could read along with the error.
	list, err := os.ReadDir(path)
	if err != nil && len(list) == 0 {
		return nil, err
	}
	var out []listedEntry
	for _, e := range list {
		name := e.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(path, name)
		hidden, dir := entryInfo(full, info)
		if hidden {
			continue
		}
		if dir && strings.EqualFold(name, "node_modules") || !dir && !isMarkdown(name) {
			continue
		}
		out = append(out, listedEntry{Entry{Name: name, Path: full, Dir: dir}, info})
	}
	slices.SortFunc(out, func(x, y listedEntry) int {
		if x.Dir != y.Dir {
			if x.Dir {
				return -1
			}
			return 1
		}
		return naturalCompare(x.Name, y.Name)
	})
	return out, nil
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
		a.mu.Lock()
		id := a.active
		a.mu.Unlock()
		start, _ = a.docDir(id)
	}
	return a.host.pickFolder(start)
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
