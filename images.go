package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

const maxImageSize = 50 << 20

var imageTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".bmp": "image/bmp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
	".avif": "image/avif",
}

// imageHandler serves /local-image?src=... for images the document refers to.
func imageHandler(docDir func() string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/local-image" || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
			http.NotFound(w, r)
			return
		}
		path, err := resolveLocal(r.URL.Query().Get("src"), docDir())
		if err != nil {
			http.Error(w, "blocked", http.StatusForbidden)
			return
		}
		ctype, ok := imageTypes[strings.ToLower(filepath.Ext(path))]
		if !ok {
			http.Error(w, "not an image", http.StatusForbidden)
			return
		}
		fi, err := os.Stat(path)
		if err != nil || !fi.Mode().IsRegular() || fi.Size() > maxImageSize {
			http.NotFound(w, r)
			return
		}
		f, err := os.Open(path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		h := w.Header()
		h.Set("Content-Type", ctype)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
		h.Set("Cache-Control", "no-cache")
		http.ServeContent(w, r, "", fi.ModTime(), f)
	})
}
