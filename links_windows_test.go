package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func linkDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "sub dir"), 0o777); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"a.md", "b.MARKDOWN", "run.exe", "x.bat", "pic 1.png", "v.svg", "100%.png", "c#.md", `sub dir\n.md`} {
		write(t, filepath.Join(dir, f), "data")
	}
	return dir
}

func fileURL(path string) string {
	return (&url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(path)}).String()
}

func TestOpenLink(t *testing.T) {
	t.Parallel()
	dir := linkDir(t)
	in := func(name string) string { return filepath.Join(dir, name) }
	cases := []struct {
		href, browser, spawn, reveal string
		refused                      bool
	}{
		{href: ""},
		{href: "#heading"},
		{href: "https://example.com/a b?q=1#f", browser: "https://example.com/a%20b?q=1#f"},
		{href: "HTTP://example.com", browser: "http://example.com"},
		{href: "mailto:a@example.com", browser: "mailto:a@example.com"},
		{href: "a.md", spawn: in("a.md")},
		{href: "./a.md#part", spawn: in("a.md")},
		{href: "b.MARKDOWN", spawn: in("b.MARKDOWN")},
		{href: "sub%20dir/n.md", spawn: in(`sub dir\n.md`)},
		{href: "sub dir/../c%23.md", spawn: in("c#.md")},
		{href: in("a.md"), spawn: in("a.md")},
		{href: fileURL(in("a.md")), spawn: in("a.md")},
		{href: "run.exe", reveal: in("run.exe")},
		{href: "x.bat?.md", reveal: in("x.bat")},
		{href: "x%2Ebat", reveal: in("x.bat")},
		{href: "sub dir", reveal: in("sub dir")},
		{href: "a.md\n", spawn: in("a.md")}, // outer space is trimmed
		{href: "missing.md", refused: true},
		{href: "javascript:void(0)", refused: true},
		{href: "custom-scheme:thing", refused: true},
		{href: "data:text/plain,x", refused: true},
		{href: "http:nohost", refused: true},
		{href: `https://host\share`, refused: true},
		{href: `\\server\share\a.md`, refused: true},
		{href: "//server/share/a.md", refused: true},
		{href: "%5C%5Cserver%5Cshare%5Ca.md", refused: true},
		{href: "%2F%2Fserver/share", refused: true},
		{href: `\??\UNC\server\share\a`, refused: true},
		{href: "%5C%3F%3F%5CUNC%5Cserver", refused: true},
		{href: "file://server/share/a.md", refused: true},
		{href: "file:////server/share/a.md", refused: true},
		{href: "file:///%5C%5Cserver/share", refused: true},
		{href: "file:a.md", refused: true},
		{href: "a.md:stream", refused: true},
		{href: "a.md::$DATA", refused: true},
		{href: "a.md%3Astream", refused: true},
		{href: "C:a.md", refused: true},
		{href: "nul", refused: true},
		{href: "sub dir/COM1.txt", refused: true},
		{href: "run.exe.", refused: true},
		{href: "run.exe%20", refused: true},
		{href: "a%00.md", refused: true},
		{href: "a\t.md", refused: true},
	}
	for _, c := range cases {
		var browser, spawn, reveal string
		a := newApp(t.TempDir(), in("a.md"))
		a.host.browser = func(s string) error { browser = s; return nil }
		a.host.emit = func(_ string, data ...any) { spawn = data[0].(string) } // doc:open
		a.host.reveal = func(s string) error { reveal = s; return nil }
		msg := a.OpenLink(1, c.href)
		if (msg != "") != c.refused || browser != c.browser || spawn != c.spawn || reveal != c.reveal {
			t.Errorf("%q: msg=%q browser=%q spawn=%q reveal=%q", c.href, msg, browser, spawn, reveal)
		}
	}
}

func TestResolveOnNetworkShare(t *testing.T) {
	t.Parallel()
	doc := `\\srv\share\notes`
	for ref, want := range map[string]string{
		"img/a.png":       `\\srv\share\notes\img\a.png`,
		`..\..\..\a.png`:  `\\srv\share\a.png`,
		"/a.png":          `\\srv\share\a.png`,
		`\\other\s\a.png`: "",
	} {
		got, err := resolveLocal(ref, doc)
		if got != want || (err == nil) != (want != "") {
			t.Errorf("%q: %q %v", ref, got, err)
		}
	}
	if _, err := resolveLocal("a.png", ""); err == nil {
		t.Error("relative path with no document")
	}
}

func TestLocalImage(t *testing.T) {
	t.Parallel()
	dir := linkDir(t)
	h := imageHandler(func(id int) (string, bool) { return dir, id == 1 })
	for src, want := range map[string]int{
		"pic%201.png": 200, "pic 1.png": 200, "100%.png": 200, "v.svg": 200,
		fileURL(filepath.Join(dir, "v.svg")): 200,
		filepath.Join(dir, "v.svg"):          200,
		"missing.png":                        404,
		"a.md":                               403,
		"run.exe":                            403,
		"run.exe#.png":                       403,
		`\\server\share\a.png`:               403,
		"//server/share/a.png":               403,
		"https://example.com/a.png":          403,
		"a.md:x.png":                         403,
		"":                                   403,
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/local-image?doc=1&src="+url.QueryEscape(src), nil))
		if w.Code != want {
			t.Errorf("%q: %d want %d", src, w.Code, want)
		}
		if w.Code == 200 && (w.Header().Get("X-Content-Type-Options") != "nosniff" ||
			!strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox") ||
			!strings.HasPrefix(w.Header().Get("Content-Type"), "image/")) {
			t.Errorf("%q headers: %v", src, w.Header())
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/local-image?doc=1&src=v.svg", nil))
	if w.Code != 404 {
		t.Error("POST", w.Code)
	}
	for _, query := range []string{"src=v.svg", "doc=2&src=v.svg", "doc=x&src=v.svg"} {
		w = httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/local-image?"+query, nil))
		if w.Code != 404 {
			t.Error(query, w.Code)
		}
	}
}
