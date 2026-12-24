package main

import (
	"compress/gzip"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const maxImageSize = 50 << 20

var imageTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".bmp": "image/bmp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
	".avif": "image/avif",
}

// assetHandler serves what is not a plain file in frontend/dist: the diagram library, kept compressed, and local images.
func assetHandler(docDir func(id int) (string, bool)) http.Handler {
	images := imageHandler(docDir)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/mermaid.js" {
			images.ServeHTTP(w, r)
			return
		}
		f, err := assets.Open("frontend/dist/mermaid.min.js.gz")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		library, err := gzip.NewReader(f)
		if err != nil {
			http.Error(w, "unreadable", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = io.Copy(w, library)
	})
}

// imageHandler serves /local-image?doc=<id>&src=... for images that open document refers to.
func imageHandler(docDir func(id int) (string, bool)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/local-image" || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
			http.NotFound(w, r)
			return
		}
		id, err := strconv.Atoi(r.URL.Query().Get("doc"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		dir, ok := docDir(id)
		if !ok {
			http.NotFound(w, r)
			return
		}
		path, err := resolveLocal(r.URL.Query().Get("src"), dir)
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
